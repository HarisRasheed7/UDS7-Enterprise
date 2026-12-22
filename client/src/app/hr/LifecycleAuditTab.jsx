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
import { hrService } from '../../services';
import styles from './hr.module.css';

const { DEFAULT_CURRENCY_CODE, HR_LIFECYCLE_EVENT_TYPES, PERMISSIONS } = shared;

function eventVariant(status) {
  switch (String(status || '').toUpperCase()) {
    case 'APPLIED':
    case 'APPROVED':
      return 'success';
    case 'SUBMITTED':
      return 'warning';
    case 'REJECTED':
      return 'danger';
    default:
      return 'neutral';
  }
}

export function LifecycleAuditTab({
  tenantContext,
  employees = [],
  positions = [],
  departments = [],
  lifecycleEvents = [],
  auditEvents = [],
  currencyCode = DEFAULT_CURRENCY_CODE,
  onRefresh
}) {
  const notify = useNotifications();
  const [busy, setBusy] = useState(false);

  const [evForm, setEvForm] = useState({
    employeeId: '',
    eventType: 'PROMOTION',
    effectiveDate: new Date().toISOString().slice(0, 10),
    targetDepartmentId: '',
    targetPositionId: '',
    newBaseSalary: '',
    reason: ''
  });

  async function handleSubmitEvent(e) {
    e.preventDefault();
    const targetEmpId = evForm.employeeId || employees[0]?.id;
    if (!targetEmpId) return;
    setBusy(true);
    try {
      await hrService.createLifecycleEvent(tenantContext, targetEmpId, {
        eventType: evForm.eventType,
        effectiveDate: evForm.effectiveDate,
        targetDepartmentId: evForm.targetDepartmentId || null,
        targetPositionId: evForm.targetPositionId || null,
        newBaseSalary: evForm.newBaseSalary ? evForm.newBaseSalary : null,
        currencyCode,
        reason: evForm.reason,
        submitImmediately: true
      });
      notify.success('Lifecycle change submitted for SoD approval.');
      setEvForm((p) => ({ ...p, newBaseSalary: '', reason: '' }));
      await onRefresh();
    } catch (err) {
      notify.error(err?.message || 'Unable to submit lifecycle event.');
    } finally {
      setBusy(false);
    }
  }

  async function handleDecide(ev, decision) {
    setBusy(true);
    try {
      await hrService.decideLifecycleEvent(tenantContext, ev.id, {
        decision,
        expectedVersion: ev.version
      });
      notify.success(`Lifecycle event ${ev.eventNumber} updated (${decision}).`);
      await onRefresh();
    } catch (err) {
      notify.error(err?.message || 'Unable to decide lifecycle event.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className={styles.stack}>
      <PermissionGate permission={PERMISSIONS.HR_EMPLOYEES_LIFECYCLE_MANAGE}>
        <form onSubmit={handleSubmitEvent} className={styles.stack}>
          <h3>Submit Governed Employment Lifecycle Change</h3>
          <div className={styles.formGrid}>
            <FormField label="Employee" required>
              <SelectInput
                value={evForm.employeeId || employees[0]?.id || ''}
                onChange={(e) => setEvForm((p) => ({ ...p, employeeId: e.target.value }))}
                options={
                  employees.length > 0
                    ? employees.map((e) => ({
                        value: e.id,
                        label: `${e.employeeCode} - ${e.fullName}`
                      }))
                    : [{ value: '', label: 'Create an employee first' }]
                }
              />
            </FormField>
            <FormField label="Event Type">
              <SelectInput
                value={evForm.eventType}
                onChange={(e) => setEvForm((p) => ({ ...p, eventType: e.target.value }))}
                options={HR_LIFECYCLE_EVENT_TYPES.map((v) => ({ value: v, label: v }))}
              />
            </FormField>
            <FormField label="Effective Date" required>
              <TextInput
                type="date"
                value={evForm.effectiveDate}
                onChange={(e) => setEvForm((p) => ({ ...p, effectiveDate: e.target.value }))}
                required
              />
            </FormField>
            <FormField label="Target Department">
              <SelectInput
                value={evForm.targetDepartmentId}
                onChange={(e) => setEvForm((p) => ({ ...p, targetDepartmentId: e.target.value }))}
                options={[
                  { value: '', label: 'Unchanged' },
                  ...departments.map((d) => ({ value: d.id, label: d.name }))
                ]}
              />
            </FormField>
            <FormField label="Target Position">
              <SelectInput
                value={evForm.targetPositionId}
                onChange={(e) => setEvForm((p) => ({ ...p, targetPositionId: e.target.value }))}
                options={[
                  { value: '', label: 'Unchanged' },
                  ...positions.map((p) => ({ value: p.id, label: p.title }))
                ]}
              />
            </FormField>
            <FormField label="New Base Salary (Optional)">
              <TextInput
                type="number"
                step="0.01"
                value={evForm.newBaseSalary}
                onChange={(e) => setEvForm((p) => ({ ...p, newBaseSalary: e.target.value }))}
              />
            </FormField>
            <FormField label="Reason" required>
              <TextInput
                value={evForm.reason}
                onChange={(e) => setEvForm((p) => ({ ...p, reason: e.target.value }))}
                placeholder="Annual merit promotion / dept transfer"
                required
              />
            </FormField>
          </div>
          <div className={styles.actionsRow}>
            <Button type="submit" disabled={busy || employees.length === 0}>
              Submit Change Request
            </Button>
          </div>
        </form>
      </PermissionGate>

      <h3>Employment Lifecycle Events ({lifecycleEvents.length})</h3>
      {lifecycleEvents.length === 0 ? (
        <EmptyState
          title="No lifecycle events"
          description="Submit employment confirmations, promotions, transfers, or terminations for SoD approval."
        />
      ) : (
        <DataTable
          rows={lifecycleEvents}
          columns={[
            { key: 'eventNumber', label: 'Event #' },
            { key: 'employeeCode', label: 'Emp #' },
            { key: 'employeeName', label: 'Employee' },
            { key: 'eventType', label: 'Type' },
            { key: 'effectiveDate', label: 'Effective Date' },
            { key: 'reason', label: 'Reason' },
            {
              key: 'status',
              label: 'Status',
              render: (r) => <StatusBadge variant={eventVariant(r.status)}>{r.status}</StatusBadge>
            },
            {
              key: 'actions',
              label: 'Actions',
              render: (r) =>
                ['DRAFT', 'SUBMITTED'].includes(r.status) ? (
                  <PermissionGate permission={PERMISSIONS.HR_EMPLOYEES_LIFECYCLE_APPROVE}>
                    <div className={styles.actionsRow}>
                      <Button
                        size="sm"
                        disabled={busy}
                        onClick={() => handleDecide(r, 'APPROVE_AND_APPLY')}
                      >
                        Approve & Apply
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

      <h3>HR Audit Log ({auditEvents.length})</h3>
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
