'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import shared from '@platform/shared';
import { MetricCard, RouteAccessGuard, Tabs } from '../../components';
import { useNotifications } from '../../hooks/useNotifications';
import { useOrganization } from '../../hooks/useOrganization';
import { ListWorkspaceTemplate } from '../../layouts';
import { hrService, hrTimeService } from '../../services';
import { LeaveManagementTab } from './LeaveManagementTab';
import { PayrollSnapshotsTab } from './PayrollSnapshotsTab';
import { ShiftsAttendanceTab } from './ShiftsAttendanceTab';
import styles from './attendance.module.css';

const { PERMISSIONS } = shared;

function unwrapList(res) {
  if (Array.isArray(res)) return res;
  if (Array.isArray(res?.items)) return res.items;
  if (Array.isArray(res?.data)) return res.data;
  return [];
}

function AttendanceWorkspaceBody() {
  const { activeOrganization, activeScope } = useOrganization();
  const notify = useNotifications();

  const tenantContext = useMemo(
    () =>
      activeOrganization
        ? {
            organizationId: activeOrganization.id,
            companyId: activeScope?.companyId || null,
            branchId: activeScope?.branchId || null
          }
        : null,
    [activeOrganization, activeScope]
  );

  const [activeTab, setActiveTab] = useState('attendance');
  const [employees, setEmployees] = useState([]);
  const [shifts, setShifts] = useState([]);
  const [holidays, setHolidays] = useState([]);
  const [attendanceLogs, setAttendanceLogs] = useState([]);
  const [leaveTypes, setLeaveTypes] = useState([]);
  const [leaveBalances, setLeaveBalances] = useState([]);
  const [leaveRequests, setLeaveRequests] = useState([]);
  const [snapshots, setSnapshots] = useState([]);
  const [auditEvents, setAuditEvents] = useState([]);

  const refreshAll = useCallback(async () => {
    if (!tenantContext) return;
    try {
      const [empRes, shRes, holRes, attRes, ltRes, lbRes, lrRes, snRes, audRes] = await Promise.all(
        [
          hrService.listEmployees(tenantContext).catch(() => []),
          hrTimeService.listShifts(tenantContext).catch(() => []),
          hrTimeService.listHolidays(tenantContext).catch(() => []),
          hrTimeService.listAttendance(tenantContext).catch(() => []),
          hrTimeService.listLeaveTypes(tenantContext).catch(() => []),
          hrTimeService.listLeaveBalances(tenantContext).catch(() => []),
          hrTimeService.listLeaveRequests(tenantContext).catch(() => []),
          hrTimeService.listPayrollSnapshots(tenantContext).catch(() => []),
          hrTimeService.listTimeAuditEvents(tenantContext).catch(() => [])
        ]
      );
      setEmployees(unwrapList(empRes));
      setShifts(unwrapList(shRes));
      setHolidays(unwrapList(holRes));
      setAttendanceLogs(unwrapList(attRes));
      setLeaveTypes(unwrapList(ltRes));
      setLeaveBalances(unwrapList(lbRes));
      setLeaveRequests(unwrapList(lrRes));
      setSnapshots(unwrapList(snRes));
      setAuditEvents(unwrapList(audRes));
    } catch (err) {
      notify.error(err?.message || 'Unable to load Attendance & Leave workspace.');
    }
  }, [tenantContext, notify]);

  useEffect(() => {
    refreshAll();
  }, [refreshAll]);

  const pendingApprovals = useMemo(() => {
    const attPending = attendanceLogs.filter((l) => l.status === 'SUBMITTED').length;
    const leavePending = leaveRequests.filter((l) => l.status === 'SUBMITTED').length;
    return attPending + leavePending;
  }, [attendanceLogs, leaveRequests]);

  return (
    <ListWorkspaceTemplate
      title="Attendance, Leave & Scheduling"
      subtitle="Manage shifts, overnight rules, holiday calendars, attendance capture, overlap-protected leave approvals, and locked payroll snapshots."
    >
      <div className={styles.stack}>
        <div className={styles.kpiGrid}>
          <MetricCard label="Shifts Configured" value={String(shifts.length)} />
          <MetricCard label="Attendance Captures" value={String(attendanceLogs.length)} />
          <MetricCard label="Pending Approvals" value={String(pendingApprovals)} />
          <MetricCard label="Locked Payroll Snapshots" value={String(snapshots.length)} />
        </div>

        <Tabs
          label="Attendance Sections"
          activeTabId={activeTab}
          onSelectTab={setActiveTab}
          tabs={[
            { id: 'attendance', label: 'Shifts & Attendance', count: attendanceLogs.length },
            { id: 'leave', label: 'Leave & Balances', count: leaveRequests.length },
            { id: 'snapshots', label: 'Payroll Snapshots & Audit', count: snapshots.length }
          ]}
        />

        {activeTab === 'attendance' && (
          <ShiftsAttendanceTab
            tenantContext={tenantContext}
            employees={employees}
            shifts={shifts}
            holidays={holidays}
            attendanceLogs={attendanceLogs}
            onRefresh={refreshAll}
          />
        )}

        {activeTab === 'leave' && (
          <LeaveManagementTab
            tenantContext={tenantContext}
            employees={employees}
            leaveTypes={leaveTypes}
            leaveBalances={leaveBalances}
            leaveRequests={leaveRequests}
            onRefresh={refreshAll}
          />
        )}

        {activeTab === 'snapshots' && (
          <PayrollSnapshotsTab
            tenantContext={tenantContext}
            snapshots={snapshots}
            auditEvents={auditEvents}
            onRefresh={refreshAll}
          />
        )}
      </div>
    </ListWorkspaceTemplate>
  );
}

export default function AttendancePage() {
  return (
    <RouteAccessGuard
      anyPermissions={[
        PERMISSIONS.HR_ATTENDANCE_VIEW,
        PERMISSIONS.HR_ATTENDANCE_MANAGE,
        PERMISSIONS.HR_LEAVE_MANAGE
      ]}
    >
      <AttendanceWorkspaceBody />
    </RouteAccessGuard>
  );
}
