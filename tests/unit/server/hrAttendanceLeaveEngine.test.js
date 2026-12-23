'use strict';

const hrTimeDomain = require('../../../server/src/modules/hr-time/domain');

describe('Phase 37 Attendance, Leave & Scheduling Domain Engine', () => {
  it('calculates overnight shifts, interval rounding, late grace periods, and overtime accurately', () => {
    const nightShift = {
      startTime: '22:00:00',
      endTime: '06:00:00',
      isOvernight: true,
      breakMinutes: 30,
      graceLateMinutes: 15,
      roundingIntervalMinutes: 15,
      overtimeThresholdMinutes: 480
    };

    // Clocked 22:00 Dec 1 -> 07:00 Dec 2 = 540 elapsed - 30 break = 510 net => 480 reg + 30 OT
    const overnight = hrTimeDomain.evaluateAttendanceCapture({
      attendanceDate: '2026-12-01',
      checkInAt: '2026-12-01T22:00:00+05:00',
      checkOutAt: '2026-12-02T07:00:00+05:00',
      shift: nightShift
    });
    expect(overnight.attendanceStatus).toBe('PRESENT');
    expect(overnight.regularMinutes).toBe(480);
    expect(overnight.overtimeMinutes).toBe(30);
    expect(overnight.lateMinutes).toBe(0);

    // Late arrival (22:25 > 22:15 grace) and rounded to nearest 15 mins (442m net -> 435m)
    const lateCapture = hrTimeDomain.evaluateAttendanceCapture({
      attendanceDate: '2026-12-01',
      checkInAt: '2026-12-01T22:25:00+05:00',
      checkOutAt: '2026-12-02T06:17:00+05:00',
      shift: nightShift
    });
    expect(lateCapture.attendanceStatus).toBe('LATE');
    expect(lateCapture.lateMinutes).toBe(25);
    expect(lateCapture.regularMinutes).toBe(435);
    expect(lateCapture.overtimeMinutes).toBe(0);
  });

  it('prevents overlapping leave dates, enforces balance checks, and computes half/multi-day durations', () => {
    expect(hrTimeDomain.computeInclusiveDayCount('2026-12-10', '2026-12-12', false)).toBe('3.0000');
    expect(hrTimeDomain.computeInclusiveDayCount('2026-12-10', '2026-12-10', true)).toBe('0.5000');

    expect(() =>
      hrTimeDomain.assertNoOverlappingLeave('2026-12-11', '2026-12-14', [
        {
          requestNumber: 'LRQ-000001',
          startDate: '2026-12-10',
          endDate: '2026-12-12',
          status: 'APPROVED'
        }
      ])
    ).toThrow(/overlap existing APPROVED request/);

    // Cancelled/Rejected requests do not block new dates
    expect(() =>
      hrTimeDomain.assertNoOverlappingLeave('2026-12-11', '2026-12-12', [
        {
          requestNumber: 'LRQ-000002',
          startDate: '2026-12-10',
          endDate: '2026-12-12',
          status: 'CANCELLED'
        }
      ])
    ).not.toThrow();

    expect(() =>
      hrTimeDomain.assertLeaveBalanceAvailable(
        { allowNegativeBalance: false },
        {
          allocatedDays: '5.0000',
          carriedOverDays: '0.0000',
          usedDays: '3.0000',
          pendingDays: '1.0000'
        },
        '2.0000'
      )
    ).toThrow(/Insufficient leave balance/);
  });

  it('enforces SoD on attendance and leave approvals and rolls up locked payroll snapshot totals', () => {
    expect(() =>
      hrTimeDomain.assertAttendanceDecidable(
        { recordNumber: 'ATT-000001', status: 'SUBMITTED', createdBy: 'u-1' },
        'u-1'
      )
    ).toThrow(/SOD_HR_ATTENDANCE_APPROVAL/);

    expect(() =>
      hrTimeDomain.assertLeaveDecisionAllowed(
        { requestNumber: 'LRQ-000001', status: 'SUBMITTED', createdBy: 'u-1' },
        'APPROVE',
        'u-1'
      )
    ).toThrow(/SOD_HR_LEAVE_APPROVAL/);

    const snapshot = hrTimeDomain.buildPayrollTimesheetLines({
      attendanceLogs: [
        {
          employeeId: 'e1',
          status: 'APPROVED',
          attendanceStatus: 'PRESENT',
          regularMinutes: 480,
          overtimeMinutes: 90,
          lateMinutes: 0
        },
        {
          employeeId: 'e1',
          status: 'DRAFT', // unapproved attendance excluded from payroll snapshot
          attendanceStatus: 'PRESENT',
          regularMinutes: 480,
          overtimeMinutes: 0,
          lateMinutes: 0
        }
      ],
      leaveRequests: [
        { employeeId: 'e1', status: 'APPROVED', isPaid: true, totalDays: '2.0000' },
        { employeeId: 'e1', status: 'SUBMITTED', isPaid: true, totalDays: '5.0000' }
      ]
    });

    expect(snapshot.totalEmployees).toBe(1);
    expect(snapshot.totalRegularHours).toBe('8.0000');
    expect(snapshot.totalOvertimeHours).toBe('1.5000');
    expect(snapshot.totalPaidLeaveDays).toBe('2.0000');
  });
});
