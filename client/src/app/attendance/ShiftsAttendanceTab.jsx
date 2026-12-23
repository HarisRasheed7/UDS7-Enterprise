'use client';

import { useState } from 'react';
import shared from '@platform/shared';
import {
  Button,
  DataTable,
  EmptyState,
  FormField,
  PermissionGate,
  SelectInput,
  StatusBadge,
  TextInput
} from '../../components';
import { useNotifications } from '../../hooks/useNotifications';
import { hrTimeService } from '../../services';
import styles from './attendance.module.css';

const { HR_HOLIDAY_TYPES, PERMISSIONS } = shared;

function attVariant(status) {
  switch (String(status || '').toUpperCase()) {
    case 'APPROVED':
    case 'LOCKED':
      return 'success';
    case 'SUBMITTED':
      return 'warning';
    case 'REJECTED':
      return 'danger';
    default:
      return 'neutral';
  }
}

export function ShiftsAttendanceTab({
  tenantContext,
  employees = [],
  shifts = [],
  holidays = [],
  attendanceLogs = [],
  onRefresh
}) {
  const notify = useNotifications();
  const [busy, setBusy] = useState(false);

  const [shiftForm, setShiftForm] = useState({
    shiftCode: '',
    name: '',
    startTime: '09:00',
    endTime: '18:00',
    isOvernight: false,
    breakMinutes: '60',
    graceLateMinutes: '15',
    roundingIntervalMinutes: '15',
    overtimeThresholdMinutes: '480'
  });

  const [holidayForm, setHolidayForm] = useState({
    holidayDate: new Date().toISOString().slice(0, 10),
    name: '',
    holidayType: 'PUBLIC',
    isPaid: true
  });

  const [capForm, setCapForm] = useState({
    employeeId: '',
    shiftId: '',
    attendanceDate: new Date().toISOString().slice(0, 10),
    checkInTime: '09:05',
    checkOutTime: '18:30'
  });

  async function handleCreateShift(e) {
    e.preventDefault();
    setBusy(true);
    try {
      await hrTimeService.createShift(tenantContext, {
        shiftCode: shiftForm.shiftCode,
        name: shiftForm.name,
        timezone: 'Asia/Karachi',
        startTime: shiftForm.startTime,
        endTime: shiftForm.endTime,
        isOvernight: Boolean(shiftForm.isOvernight),
        breakMinutes: Number(shiftForm.breakMinutes || 0),
        graceLateMinutes: Number(shiftForm.graceLateMinutes || 0),
        roundingIntervalMinutes: Number(shiftForm.roundingIntervalMinutes || 15),
        overtimeThresholdMinutes: Number(shiftForm.overtimeThresholdMinutes || 480)
      });
      notify.success(`Shift "${shiftForm.shiftCode}" created.`);
      setShiftForm((p) => ({ ...p, shiftCode: '', name: '' }));
      await onRefresh();
    } catch (err) {
      notify.error(err?.message || 'Unable to create shift.');
    } finally {
      setBusy(false);
    }
  }

  async function handleCreateHoliday(e) {
    e.preventDefault();
    setBusy(true);
    try {
      await hrTimeService.createHoliday(tenantContext, holidayForm);
      notify.success(`Holiday "${holidayForm.name}" added.`);
      setHolidayForm((p) => ({ ...p, name: '' }));
      await onRefresh();
    } catch (err) {
      notify.error(err?.message || 'Unable to create holiday.');
    } finally {
      setBusy(false);
    }
  }

  async function handleCaptureAttendance(e) {
    e.preventDefault();
    const empId = capForm.employeeId || employees[0]?.id;
    if (!empId) return;
    setBusy(true);
    try {
      const checkInAt = `${capForm.attendanceDate}T${capForm.checkInTime}:00+05:00`;
      const checkOutAt = `${capForm.attendanceDate}T${capForm.checkOutTime}:00+05:00`;
      await hrTimeService.captureAttendance(tenantContext, {
        employeeId: empId,
        shiftId: capForm.shiftId || shifts[0]?.id || null,
        attendanceDate: capForm.attendanceDate,
        checkInAt,
        checkOutAt,
        sourceType: 'MANUAL',
        submitForApproval: true
      });
      notify.success('Attendance record captured.');
      await onRefresh();
    } catch (err) {
      notify.error(err?.message || 'Unable to capture attendance.');
    } finally {
      setBusy(false);
    }
  }

  async function handleDecide(log, decision) {
    setBusy(true);
    try {
      await hrTimeService.decideAttendance(tenantContext, log.id, {
        decision,
        expectedVersion: log.version
      });
      notify.success(`Attendance ${log.recordNumber} ${decision.toLowerCase()}d.`);
      await onRefresh();
    } catch (err) {
      notify.error(err?.message || 'Unable to update attendance decision.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className={styles.stack}>
      <PermissionGate permission={PERMISSIONS.HR_ATTENDANCE_MANAGE}>
        <div className={styles.panelGrid}>
          <form onSubmit={handleCreateShift} className={styles.stack}>
            <h3>Create Shift Policy</h3>
            <div className={styles.formGrid}>
              <FormField label="Shift Code" required>
                <TextInput
                  value={shiftForm.shiftCode}
                  onChange={(e) => setShiftForm((p) => ({ ...p, shiftCode: e.target.value }))}
                  placeholder="SHF-DAY"
                  required
                />
              </FormField>
              <FormField label="Name" required>
                <TextInput
                  value={shiftForm.name}
                  onChange={(e) => setShiftForm((p) => ({ ...p, name: e.target.value }))}
                  placeholder="Standard 9-to-6 Shift"
                  required
                />
              </FormField>
              <FormField label="Start Time" required>
                <TextInput
                  type="time"
                  value={shiftForm.startTime}
                  onChange={(e) => setShiftForm((p) => ({ ...p, startTime: e.target.value }))}
                  required
                />
              </FormField>
              <FormField label="End Time" required>
                <TextInput
                  type="time"
                  value={shiftForm.endTime}
                  onChange={(e) => setShiftForm((p) => ({ ...p, endTime: e.target.value }))}
                  required
                />
              </FormField>
              <FormField label="Rounding (mins)">
                <SelectInput
                  value={shiftForm.roundingIntervalMinutes}
                  onChange={(e) =>
                    setShiftForm((p) => ({ ...p, roundingIntervalMinutes: e.target.value }))
                  }
                  options={[1, 5, 10, 15, 30].map((v) => ({ value: String(v), label: `${v} min` }))}
                />
              </FormField>
              <FormField label="Overtime Threshold (mins)">
                <TextInput
                  type="number"
                  value={shiftForm.overtimeThresholdMinutes}
                  onChange={(e) =>
                    setShiftForm((p) => ({ ...p, overtimeThresholdMinutes: e.target.value }))
                  }
                />
              </FormField>
            </div>
            <div className={styles.actionsRow}>
              <Button type="submit" disabled={busy}>
                Save Shift
              </Button>
            </div>
          </form>

          <form onSubmit={handleCreateHoliday} className={styles.stack}>
            <h3>Add Organization Holiday</h3>
            <div className={styles.formGrid}>
              <FormField label="Date" required>
                <TextInput
                  type="date"
                  value={holidayForm.holidayDate}
                  onChange={(e) => setHolidayForm((p) => ({ ...p, holidayDate: e.target.value }))}
                  required
                />
              </FormField>
              <FormField label="Holiday Name" required>
                <TextInput
                  value={holidayForm.name}
                  onChange={(e) => setHolidayForm((p) => ({ ...p, name: e.target.value }))}
                  placeholder="Pakistan Day"
                  required
                />
              </FormField>
              <FormField label="Type">
                <SelectInput
                  value={holidayForm.holidayType}
                  onChange={(e) => setHolidayForm((p) => ({ ...p, holidayType: e.target.value }))}
                  options={HR_HOLIDAY_TYPES.map((v) => ({ value: v, label: v }))}
                />
              </FormField>
            </div>
            <div className={styles.actionsRow}>
              <Button type="submit" disabled={busy}>
                Add Holiday
              </Button>
            </div>
          </form>
        </div>

        <form onSubmit={handleCaptureAttendance} className={styles.stack}>
          <h3>Capture Employee Check-In / Out</h3>
          <div className={styles.formGrid}>
            <FormField label="Employee" required>
              <SelectInput
                value={capForm.employeeId || employees[0]?.id || ''}
                onChange={(e) => setCapForm((p) => ({ ...p, employeeId: e.target.value }))}
                options={
                  employees.length > 0
                    ? employees.map((e) => ({
                        value: e.id,
                        label: `${e.employeeCode} - ${e.fullName}`
                      }))
                    : [{ value: '', label: 'Onboard employees in /hr first' }]
                }
              />
            </FormField>
            <FormField label="Shift">
              <SelectInput
                value={capForm.shiftId || shifts[0]?.id || ''}
                onChange={(e) => setCapForm((p) => ({ ...p, shiftId: e.target.value }))}
                options={
                  shifts.length > 0
                    ? shifts.map((s) => ({ value: s.id, label: `${s.shiftCode} - ${s.name}` }))
                    : [{ value: '', label: 'Default 8h' }]
                }
              />
            </FormField>
            <FormField label="Date" required>
              <TextInput
                type="date"
                value={capForm.attendanceDate}
                onChange={(e) => setCapForm((p) => ({ ...p, attendanceDate: e.target.value }))}
                required
              />
            </FormField>
            <FormField label="Check-In">
              <TextInput
                type="time"
                value={capForm.checkInTime}
                onChange={(e) => setCapForm((p) => ({ ...p, checkInTime: e.target.value }))}
              />
            </FormField>
            <FormField label="Check-Out">
              <TextInput
                type="time"
                value={capForm.checkOutTime}
                onChange={(e) => setCapForm((p) => ({ ...p, checkOutTime: e.target.value }))}
              />
            </FormField>
          </div>
          <div className={styles.actionsRow}>
            <Button type="submit" disabled={busy || employees.length === 0}>
              Capture Attendance
            </Button>
          </div>
        </form>
      </PermissionGate>

      <h3>Attendance Logs ({attendanceLogs.length})</h3>
      {attendanceLogs.length === 0 ? (
        <EmptyState
          title="No attendance captures"
          description="Capture or import daily clock logs."
        />
      ) : (
        <DataTable
          rows={attendanceLogs}
          columns={[
            { key: 'recordNumber', label: 'Ref #' },
            { key: 'employeeName', label: 'Employee' },
            { key: 'attendanceDate', label: 'Date' },
            { key: 'attendanceStatus', label: 'Attendance' },
            { key: 'regularMinutes', label: 'Reg (min)' },
            { key: 'overtimeMinutes', label: 'OT (min)' },
            { key: 'lateMinutes', label: 'Late (min)' },
            {
              key: 'status',
              label: 'Workflow',
              render: (r) => <StatusBadge variant={attVariant(r.status)}>{r.status}</StatusBadge>
            },
            {
              key: 'actions',
              label: 'Actions',
              render: (r) =>
                ['DRAFT', 'SUBMITTED'].includes(r.status) ? (
                  <PermissionGate permission={PERMISSIONS.HR_ATTENDANCE_APPROVE}>
                    <div className={styles.actionsRow}>
                      <Button size="sm" disabled={busy} onClick={() => handleDecide(r, 'APPROVE')}>
                        Approve
                      </Button>
                      <Button
                        size="sm"
                        variant="secondary"
                        disabled={busy}
                        onClick={() => handleDecide(r, 'REJECT')}
                      >
                        Reject
                      </Button>
                    </div>
                  </PermissionGate>
                ) : (
                  <span>-</span>
                )
            }
          ]}
        />
      )}

      <h3>
        Configured Shifts ({shifts.length}) & Holidays ({holidays.length})
      </h3>
      {shifts.length > 0 && (
        <DataTable
          rows={shifts}
          columns={[
            { key: 'shiftCode', label: 'Code' },
            { key: 'name', label: 'Name' },
            { key: 'timezone', label: 'Timezone' },
            { key: 'window', label: 'Hours', render: (r) => `${r.startTime} - ${r.endTime}` },
            {
              key: 'isOvernight',
              label: 'Overnight',
              render: (r) => (r.isOvernight ? 'Yes' : 'No')
            },
            {
              key: 'roundingIntervalMinutes',
              label: 'Rounding',
              render: (r) => `${r.roundingIntervalMinutes}m`
            }
          ]}
        />
      )}
    </div>
  );
}
