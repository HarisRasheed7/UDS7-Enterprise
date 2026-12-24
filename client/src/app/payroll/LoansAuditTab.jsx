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
import { hrPayrollService } from '../../services';
import styles from './payroll.module.css';

const { DEFAULT_CURRENCY_CODE, PERMISSIONS, formatCurrencyDisplay } = shared;

export function LoansAuditTab({
  tenantContext,
  employees = [],
  loans = [],
  auditEvents = [],
  currencyCode = DEFAULT_CURRENCY_CODE,
  onRefresh
}) {
  const notify = useNotifications();
  const [busy, setBusy] = useState(false);

  const [loanForm, setLoanForm] = useState({
    employeeId: '',
    principalAmount: '50000',
    installmentAmount: '10000',
    startDate: new Date().toISOString().slice(0, 10),
    reason: ''
  });

  async function handleCreateLoan(e) {
    e.preventDefault();
    const empId = loanForm.employeeId || employees[0]?.id;
    if (!empId) return;
    setBusy(true);
    try {
      await hrPayrollService.createLoan(tenantContext, {
        employeeId: empId,
        currencyCode,
        principalAmount: loanForm.principalAmount,
        installmentAmount: loanForm.installmentAmount,
        startDate: loanForm.startDate,
        reason: loanForm.reason || null
      });
      notify.success('Employee salary loan / advance issued.');
      setLoanForm((p) => ({ ...p, reason: '' }));
      await onRefresh();
    } catch (err) {
      notify.error(err?.message || 'Unable to issue loan.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className={styles.stack}>
      <PermissionGate permission={PERMISSIONS.HR_PAYROLL_CONFIG_MANAGE}>
        <form onSubmit={handleCreateLoan} className={styles.stack}>
          <h3>Issue Employee Salary Loan / Advance ({currencyCode})</h3>
          <div className={styles.formGrid}>
            <FormField label="Employee" required>
              <SelectInput
                value={loanForm.employeeId || employees[0]?.id || ''}
                onChange={(e) => setLoanForm((p) => ({ ...p, employeeId: e.target.value }))}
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
            <FormField label="Principal Amount" required>
              <TextInput
                type="number"
                step="0.01"
                value={loanForm.principalAmount}
                onChange={(e) => setLoanForm((p) => ({ ...p, principalAmount: e.target.value }))}
                required
              />
            </FormField>
            <FormField label="Monthly Installment" required>
              <TextInput
                type="number"
                step="0.01"
                value={loanForm.installmentAmount}
                onChange={(e) => setLoanForm((p) => ({ ...p, installmentAmount: e.target.value }))}
                required
              />
            </FormField>
            <FormField label="Start Date" required>
              <TextInput
                type="date"
                value={loanForm.startDate}
                onChange={(e) => setLoanForm((p) => ({ ...p, startDate: e.target.value }))}
                required
              />
            </FormField>
            <FormField label="Reason">
              <TextInput
                value={loanForm.reason}
                onChange={(e) => setLoanForm((p) => ({ ...p, reason: e.target.value }))}
                placeholder="Salary advance"
              />
            </FormField>
          </div>
          <div className={styles.actionsRow}>
            <Button type="submit" disabled={busy || employees.length === 0}>
              Issue Loan
            </Button>
          </div>
        </form>
      </PermissionGate>

      <h3>Employee Loans & Advances ({loans.length})</h3>
      {loans.length === 0 ? (
        <EmptyState
          title="No employee loans"
          description="Active loans auto-deduct installments on payroll runs."
        />
      ) : (
        <DataTable
          rows={loans}
          columns={[
            { key: 'loanNumber', label: 'Loan #' },
            { key: 'employeeName', label: 'Employee' },
            {
              key: 'principalAmount',
              label: 'Principal',
              render: (r) =>
                formatCurrencyDisplay(r.principalAmount, r.currencyCode || currencyCode)
            },
            {
              key: 'installmentAmount',
              label: 'Installment',
              render: (r) =>
                formatCurrencyDisplay(r.installmentAmount, r.currencyCode || currencyCode)
            },
            {
              key: 'remainingBalance',
              label: 'Balance',
              render: (r) =>
                formatCurrencyDisplay(r.remainingBalance, r.currencyCode || currencyCode)
            },
            {
              key: 'status',
              label: 'Status',
              render: (r) => (
                <StatusBadge variant={r.status === 'ACTIVE' ? 'warning' : 'success'}>
                  {r.status}
                </StatusBadge>
              )
            }
          ]}
        />
      )}

      <h3>Payroll Audit Trail ({auditEvents.length})</h3>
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
