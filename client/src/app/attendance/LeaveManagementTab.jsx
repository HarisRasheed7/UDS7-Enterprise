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

const { PERMISSIONS } = shared;

function reqVariant(status) {
  switch (String(status || '').toUpperCase()) {
    case 'APPROVED':
      return 'success';
    case 'SUBMITTED':
      return 'warning';
    case 'REJECTED':
    case 'CANCELLED':
      return 'danger';
    default:
      return 'neutral';
  }
}

export function LeaveManagementTab({
  tenantContext,
  employees = [],
  leaveTypes = [],
  leaveBalances = [],
  leaveRequests = [],
  onRefresh
}) {
  const notify = useNotifications();
  const [busy, setBusy] = useState(false);

  const [ltForm, setLtForm] = useState({
    leaveCode: '',
    name: '',
    isPaid: true,
    accrualDaysPerYear: '20'
  });

  const [balForm, setBalForm] = useState({
    employeeId: '',
    leaveTypeId: '',
    leaveYear: String(new Date().getFullYear()),
    allocatedDays: '20'
  });

  const [reqForm, setReqForm] = useState({
    employeeId: '',
    leaveTypeId: '',
    startDate: new Date().toISOString().slice(0, 10),
    endDate: new Date().toISOString().slice(0, 10),
    reason: ''
  });

  async function handleCreateLeaveType(e) {
    e.preventDefault();
    setBusy(true);
    try {
      await hrTimeService.createLeaveType(tenantContext, {
        ...ltForm,
        accrualDaysPerYear: ltForm.accrualDaysPerYear || '0'
      });
      notify.success(`Leave type "${ltForm.leaveCode}" created.`);
      setLtForm((p) => ({ ...p, leaveCode: '', name: '' }));
      await onRefresh();
    } catch (err) {
      notify.error(err?.message || 'Unable to create leave type.');
    } finally {
      setBusy(false);
    }
  }

  async function handleAllocateBalance(e) {
    e.preventDefault();
    const empId = balForm.employeeId || employees[0]?.id;
    const ltId = balForm.leaveTypeId || leaveTypes[0]?.id;
    if (!empId || !ltId) return;
    setBusy(true);
    try {
      await hrTimeService.allocateLeaveBalance(tenantContext, {
        employeeId: empId,
        leaveTypeId: ltId,
        leaveYear: Number(balForm.leaveYear),
        allocatedDays: balForm.allocatedDays
      });
      notify.success('Leave balance allocated.');
      await onRefresh();
    } catch (err) {
      notify.error(err?.message || 'Unable to allocate leave balance.');
    } finally {
      setBusy(false);
    }
  }

  async function handleCreateRequest(e) {
    e.preventDefault();
    const empId = reqForm.employeeId || employees[0]?.id;
    const ltId = reqForm.leaveTypeId || leaveTypes[0]?.id;
    if (!empId || !ltId) return;
    setBusy(true);
    try {
      await hrTimeService.createLeaveRequest(tenantContext, {
        employeeId: empId,
        leaveTypeId: ltId,
        startDate: reqForm.startDate,
        endDate: reqForm.endDate,
        reason: reqForm.reason,
        submitImmediately: true
      });
      notify.success('Leave request submitted.');
      setReqForm((p) => ({ ...p, reason: '' }));
      await onRefresh();
    } catch (err) {
      notify.error(err?.message || 'Unable to submit leave request.');
    } finally {
      setBusy(false);
    }
  }

  async function handleDecideRequest(req, decision) {
    setBusy(true);
    try {
      await hrTimeService.decideLeaveRequest(tenantContext, req.id, {
        decision,
        expectedVersion: req.version
      });
      notify.success(`Leave request ${req.requestNumber} ${decision.toLowerCase()}ed.`);
      await onRefresh();
    } catch (err) {
      notify.error(err?.message || 'Unable to decide leave request.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className={styles.stack}>
      <PermissionGate permission={PERMISSIONS.HR_LEAVE_MANAGE}>
        <div className={styles.panelGrid}>
          <form onSubmit={handleCreateLeaveType} className={styles.stack}>
            <h3>Create Leave Policy Type</h3>
            <div className={styles.formGrid}>
              <FormField label="Leave Code" required>
                <TextInput
                  value={ltForm.leaveCode}
                  onChange={(e) => setLtForm((p) => ({ ...p, leaveCode: e.target.value }))}
                  placeholder="ANNUAL"
                  required
                />
              </FormField>
              <FormField label="Name" required>
                <TextInput
                  value={ltForm.name}
                  onChange={(e) => setLtForm((p) => ({ ...p, name: e.target.value }))}
                  placeholder="Annual Paid Leave"
                  required
                />
              </FormField>
              <FormField label="Paid / Unpaid">
                <SelectInput
                  value={ltForm.isPaid ? 'PAID' : 'UNPAID'}
                  onChange={(e) => setLtForm((p) => ({ ...p, isPaid: e.target.value === 'PAID' }))}
                  options={[
                    { value: 'PAID', label: 'Paid Leave' },
                    { value: 'UNPAID', label: 'Unpaid Leave' }
                  ]}
                />
              </FormField>
              <FormField label="Annual Days">
                <TextInput
                  type="number"
                  value={ltForm.accrualDaysPerYear}
                  onChange={(e) => setLtForm((p) => ({ ...p, accrualDaysPerYear: e.target.value }))}
                />
              </FormField>
            </div>
            <div className={styles.actionsRow}>
              <Button type="submit" disabled={busy}>
                Save Leave Type
              </Button>
            </div>
          </form>

          <form onSubmit={handleAllocateBalance} className={styles.stack}>
            <h3>Allocate Employee Leave Balance</h3>
            <div className={styles.formGrid}>
              <FormField label="Employee" required>
                <SelectInput
                  value={balForm.employeeId || employees[0]?.id || ''}
                  onChange={(e) => setBalForm((p) => ({ ...p, employeeId: e.target.value }))}
                  options={
                    employees.length > 0
                      ? employees.map((e) => ({ value: e.id, label: e.fullName }))
                      : [{ value: '', label: 'No employees' }]
                  }
                />
              </FormField>
              <FormField label="Leave Type" required>
                <SelectInput
                  value={balForm.leaveTypeId || leaveTypes[0]?.id || ''}
                  onChange={(e) => setBalForm((p) => ({ ...p, leaveTypeId: e.target.value }))}
                  options={
                    leaveTypes.length > 0
                      ? leaveTypes.map((lt) => ({ value: lt.id, label: lt.name }))
                      : [{ value: '', label: 'Create leave type first' }]
                  }
                />
              </FormField>
              <FormField label="Year" required>
                <TextInput
                  type="number"
                  value={balForm.leaveYear}
                  onChange={(e) => setBalForm((p) => ({ ...p, leaveYear: e.target.value }))}
                  required
                />
              </FormField>
              <FormField label="Allocated Days" required>
                <TextInput
                  type="number"
                  step="0.5"
                  value={balForm.allocatedDays}
                  onChange={(e) => setBalForm((p) => ({ ...p, allocatedDays: e.target.value }))}
                  required
                />
              </FormField>
            </div>
            <div className={styles.actionsRow}>
              <Button
                type="submit"
                disabled={busy || employees.length === 0 || leaveTypes.length === 0}
              >
                Allocate Balance
              </Button>
            </div>
          </form>
        </div>

        <form onSubmit={handleCreateRequest} className={styles.stack}>
          <h3>Submit Overlap-Checked Leave Request</h3>
          <div className={styles.formGrid}>
            <FormField label="Employee" required>
              <SelectInput
                value={reqForm.employeeId || employees[0]?.id || ''}
                onChange={(e) => setReqForm((p) => ({ ...p, employeeId: e.target.value }))}
                options={
                  employees.length > 0
                    ? employees.map((e) => ({ value: e.id, label: e.fullName }))
                    : [{ value: '', label: 'No employees' }]
                }
              />
            </FormField>
            <FormField label="Leave Type" required>
              <SelectInput
                value={reqForm.leaveTypeId || leaveTypes[0]?.id || ''}
                onChange={(e) => setReqForm((p) => ({ ...p, leaveTypeId: e.target.value }))}
                options={
                  leaveTypes.length > 0
                    ? leaveTypes.map((lt) => ({ value: lt.id, label: lt.name }))
                    : [{ value: '', label: 'No leave types' }]
                }
              />
            </FormField>
            <FormField label="Start Date" required>
              <TextInput
                type="date"
                value={reqForm.startDate}
                onChange={(e) => setReqForm((p) => ({ ...p, startDate: e.target.value }))}
                required
              />
            </FormField>
            <FormField label="End Date" required>
              <TextInput
                type="date"
                value={reqForm.endDate}
                onChange={(e) => setReqForm((p) => ({ ...p, endDate: e.target.value }))}
                required
              />
            </FormField>
            <FormField label="Reason" required>
              <TextInput
                value={reqForm.reason}
                onChange={(e) => setReqForm((p) => ({ ...p, reason: e.target.value }))}
                placeholder="Planned family leave"
                required
              />
            </FormField>
          </div>
          <div className={styles.actionsRow}>
            <Button
              type="submit"
              disabled={busy || employees.length === 0 || leaveTypes.length === 0}
            >
              Submit Leave Request
            </Button>
          </div>
        </form>
      </PermissionGate>

      <h3>Leave Requests ({leaveRequests.length})</h3>
      {leaveRequests.length === 0 ? (
        <EmptyState
          title="No leave requests"
          description="Submitted employee leave requests appear here."
        />
      ) : (
        <DataTable
          rows={leaveRequests}
          columns={[
            { key: 'requestNumber', label: 'Request #' },
            { key: 'employeeName', label: 'Employee' },
            { key: 'leaveCode', label: 'Leave Type' },
            { key: 'dates', label: 'Dates', render: (r) => `${r.startDate} -> ${r.endDate}` },
            { key: 'totalDays', label: 'Days', render: (r) => Number(r.totalDays).toFixed(1) },
            {
              key: 'status',
              label: 'Status',
              render: (r) => <StatusBadge variant={reqVariant(r.status)}>{r.status}</StatusBadge>
            },
            {
              key: 'actions',
              label: 'Actions',
              render: (r) =>
                ['DRAFT', 'SUBMITTED'].includes(r.status) ? (
                  <PermissionGate permission={PERMISSIONS.HR_LEAVE_APPROVE}>
                    <div className={styles.actionsRow}>
                      <Button
                        size="sm"
                        disabled={busy}
                        onClick={() => handleDecideRequest(r, 'APPROVE')}
                      >
                        Approve
                      </Button>
                      <Button
                        size="sm"
                        variant="secondary"
                        disabled={busy}
                        onClick={() => handleDecideRequest(r, 'REJECT')}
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

      <h3>Leave Balances ({leaveBalances.length})</h3>
      {leaveBalances.length > 0 && (
        <DataTable
          rows={leaveBalances}
          columns={[
            { key: 'employeeName', label: 'Employee' },
            { key: 'leaveTypeName', label: 'Leave Type' },
            { key: 'leaveYear', label: 'Year' },
            {
              key: 'allocatedDays',
              label: 'Allocated',
              render: (r) => Number(r.allocatedDays).toFixed(1)
            },
            { key: 'usedDays', label: 'Used', render: (r) => Number(r.usedDays).toFixed(1) },
            {
              key: 'pendingDays',
              label: 'Pending',
              render: (r) => Number(r.pendingDays).toFixed(1)
            }
          ]}
        />
      )}
    </div>
  );
}
