'use client';

import { useState } from 'react';
import shared from '@platform/shared';
import {
  Button,
  DataTable,
  EmptyState,
  FormField,
  PermissionGate,
  StatusBadge,
  TextInput
} from '../../components';
import { useNotifications } from '../../hooks/useNotifications';
import { hrTimeService } from '../../services';
import styles from './attendance.module.css';

const { PERMISSIONS } = shared;

export function PayrollSnapshotsTab({
  tenantContext,
  snapshots = [],
  auditEvents = [],
  onRefresh
}) {
  const notify = useNotifications();
  const [busy, setBusy] = useState(false);

  const today = new Date().toISOString().slice(0, 10);
  const monthStart = `${today.slice(0, 7)}-01`;

  const [form, setForm] = useState({
    periodStart: monthStart,
    periodEnd: today,
    notes: ''
  });

  async function handleLockSnapshot(e) {
    e.preventDefault();
    setBusy(true);
    try {
      const res = await hrTimeService.createPayrollSnapshot(tenantContext, {
        periodStart: form.periodStart,
        periodEnd: form.periodEnd,
        notes: form.notes || null
      });
      notify.success(
        `Locked payroll snapshot ${res.snapshotNumber} (${res.lockedAttendanceCount} attendance log(s) locked).`
      );
      setForm((p) => ({ ...p, notes: '' }));
      await onRefresh();
    } catch (err) {
      notify.error(err?.message || 'Unable to lock payroll snapshot.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className={styles.stack}>
      <PermissionGate permission={PERMISSIONS.HR_PAYROLL_SNAPSHOT_LOCK}>
        <form onSubmit={handleLockSnapshot} className={styles.stack}>
          <h3>Generate & Lock Validated Payroll Timesheet Snapshot</h3>
          <div className={styles.formGrid}>
            <FormField label="Period Start" required>
              <TextInput
                type="date"
                value={form.periodStart}
                onChange={(e) => setForm((p) => ({ ...p, periodStart: e.target.value }))}
                required
              />
            </FormField>
            <FormField label="Period End" required>
              <TextInput
                type="date"
                value={form.periodEnd}
                onChange={(e) => setForm((p) => ({ ...p, periodEnd: e.target.value }))}
                required
              />
            </FormField>
            <FormField label="Notes">
              <TextInput
                value={form.notes}
                onChange={(e) => setForm((p) => ({ ...p, notes: e.target.value }))}
                placeholder="Monthly payroll cutoff"
              />
            </FormField>
          </div>
          <div className={styles.actionsRow}>
            <Button type="submit" disabled={busy}>
              Lock Period Snapshot for Payroll
            </Button>
          </div>
        </form>
      </PermissionGate>

      <h3>Locked Payroll Timesheet Snapshots ({snapshots.length})</h3>
      {snapshots.length === 0 ? (
        <EmptyState
          title="No payroll timesheet snapshots"
          description="Lock an approved attendance and leave window to freeze inputs for Payroll."
        />
      ) : (
        <DataTable
          rows={snapshots}
          columns={[
            { key: 'snapshotNumber', label: 'Snapshot #' },
            { key: 'period', label: 'Period', render: (r) => `${r.periodStart} .. ${r.periodEnd}` },
            { key: 'totalEmployees', label: 'Employees' },
            { key: 'totalRegularHours', label: 'Regular Hours' },
            { key: 'totalOvertimeHours', label: 'Overtime Hours' },
            { key: 'totalPaidLeaveDays', label: 'Paid Leave (d)' },
            {
              key: 'status',
              label: 'Status',
              render: (r) => <StatusBadge variant="success">{r.status}</StatusBadge>
            }
          ]}
        />
      )}

      <h3>Attendance & Leave Audit Log ({auditEvents.length})</h3>
      {auditEvents.length > 0 && (
        <DataTable
          rows={auditEvents.slice(0, 15)}
          columns={[
            { key: 'sequenceNo', label: '#' },
            { key: 'entityType', label: 'Entity' },
            { key: 'documentNumber', label: 'Reference' },
            { key: 'eventType', label: 'Action' },
            { key: 'summary', label: 'Summary' }
          ]}
        />
      )}
    </div>
  );
}
