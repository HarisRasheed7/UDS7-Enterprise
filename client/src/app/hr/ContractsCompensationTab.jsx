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

const {
  DEFAULT_CURRENCY_CODE,
  HR_CONTRACT_TYPES,
  HR_PAY_FREQUENCIES,
  PERMISSIONS,
  formatCurrencyDisplay
} = shared;

export function ContractsCompensationTab({
  tenantContext,
  employees = [],
  contracts = [],
  compensationVisible = false,
  currencyCode = DEFAULT_CURRENCY_CODE,
  onRefresh
}) {
  const notify = useNotifications();
  const [busy, setBusy] = useState(false);

  const [form, setForm] = useState({
    employeeId: '',
    contractType: 'PERMANENT',
    baseSalary: '150000',
    allowancesAmount: '25000',
    payFrequency: 'MONTHLY',
    effectiveFrom: new Date().toISOString().slice(0, 10),
    notes: ''
  });

  async function handleCreateContract(e) {
    e.preventDefault();
    const targetEmpId = form.employeeId || employees[0]?.id;
    if (!targetEmpId) return;
    setBusy(true);
    try {
      await hrService.createEmployeeContract(tenantContext, targetEmpId, {
        contractType: form.contractType,
        currencyCode,
        baseSalary: form.baseSalary,
        allowancesAmount: form.allowancesAmount || '0',
        payFrequency: form.payFrequency,
        effectiveFrom: form.effectiveFrom,
        notes: form.notes || null
      });
      notify.success('Compensation contract issued.');
      setForm((p) => ({ ...p, notes: '' }));
      await onRefresh();
    } catch (err) {
      notify.error(err?.message || 'Unable to issue compensation contract.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className={styles.stack}>
      <PermissionGate permission={PERMISSIONS.HR_EMPLOYEES_MANAGE}>
        <form onSubmit={handleCreateContract} className={styles.stack}>
          <h3>Issue Employment Contract & Compensation Package ({currencyCode})</h3>
          <div className={styles.formGrid}>
            <FormField label="Employee" required>
              <SelectInput
                value={form.employeeId || employees[0]?.id || ''}
                onChange={(e) => setForm((p) => ({ ...p, employeeId: e.target.value }))}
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
            <FormField label="Contract Type">
              <SelectInput
                value={form.contractType}
                onChange={(e) => setForm((p) => ({ ...p, contractType: e.target.value }))}
                options={HR_CONTRACT_TYPES.map((v) => ({ value: v, label: v }))}
              />
            </FormField>
            <FormField label="Base Salary" required>
              <TextInput
                type="number"
                step="0.01"
                value={form.baseSalary}
                onChange={(e) => setForm((p) => ({ ...p, baseSalary: e.target.value }))}
                required
              />
            </FormField>
            <FormField label="Allowances">
              <TextInput
                type="number"
                step="0.01"
                value={form.allowancesAmount}
                onChange={(e) => setForm((p) => ({ ...p, allowancesAmount: e.target.value }))}
              />
            </FormField>
            <FormField label="Pay Frequency">
              <SelectInput
                value={form.payFrequency}
                onChange={(e) => setForm((p) => ({ ...p, payFrequency: e.target.value }))}
                options={HR_PAY_FREQUENCIES.map((v) => ({ value: v, label: v }))}
              />
            </FormField>
            <FormField label="Effective From" required>
              <TextInput
                type="date"
                value={form.effectiveFrom}
                onChange={(e) => setForm((p) => ({ ...p, effectiveFrom: e.target.value }))}
                required
              />
            </FormField>
          </div>
          <div className={styles.actionsRow}>
            <Button type="submit" disabled={busy || employees.length === 0}>
              Save Contract
            </Button>
          </div>
        </form>
      </PermissionGate>

      <h3>Compensation Contracts ({contracts.length})</h3>
      {!compensationVisible ? (
        <EmptyState
          title="Compensation records restricted"
          description="Requires hr.employees.compensation_view permission."
        />
      ) : contracts.length === 0 ? (
        <EmptyState
          title="No compensation contracts"
          description="Issue a contract to establish employee pay packages."
        />
      ) : (
        <DataTable
          rows={contracts}
          columns={[
            { key: 'contractNumber', label: 'Contract #' },
            { key: 'contractType', label: 'Type' },
            { key: 'payFrequency', label: 'Frequency' },
            {
              key: 'baseSalary',
              label: 'Base Salary',
              render: (r) => formatCurrencyDisplay(r.baseSalary, r.currencyCode || currencyCode)
            },
            {
              key: 'allowancesAmount',
              label: 'Allowances',
              render: (r) =>
                formatCurrencyDisplay(r.allowancesAmount, r.currencyCode || currencyCode)
            },
            { key: 'effectiveFrom', label: 'Effective From' },
            {
              key: 'status',
              label: 'Status',
              render: (r) => (
                <StatusBadge variant={r.status === 'ACTIVE' ? 'success' : 'neutral'}>
                  {r.status}
                </StatusBadge>
              )
            }
          ]}
        />
      )}
    </div>
  );
}
