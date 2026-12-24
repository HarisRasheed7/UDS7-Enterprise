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

const { DEFAULT_CURRENCY_CODE, HR_PAYROLL_RUN_TYPES, PERMISSIONS, formatCurrencyDisplay } = shared;

function runVariant(status) {
  switch (String(status || '').toUpperCase()) {
    case 'PAID':
    case 'POSTED':
    case 'APPROVED':
      return 'success';
    case 'CALCULATED':
      return 'warning';
    case 'REVERSED':
    case 'REJECTED':
      return 'danger';
    default:
      return 'neutral';
  }
}

export function PayrollRunsPayslipsTab({
  tenantContext,
  payPeriods = [],
  structures = [],
  runs = [],
  currencyCode = DEFAULT_CURRENCY_CODE,
  onRefresh
}) {
  const notify = useNotifications();
  const [busy, setBusy] = useState(false);
  const [selectedRun, setSelectedRun] = useState(null);

  const [runForm, setRunForm] = useState({
    payPeriodId: '',
    salaryStructureId: '',
    runType: 'REGULAR',
    notes: ''
  });

  async function handleCalculateRun(e) {
    e.preventDefault();
    const pid = runForm.payPeriodId || payPeriods[0]?.id;
    if (!pid) return;
    setBusy(true);
    try {
      const created = await hrPayrollService.createPayrollRun(tenantContext, {
        payPeriodId: pid,
        salaryStructureId: runForm.salaryStructureId || null,
        runType: runForm.runType,
        notes: runForm.notes || null
      });
      setSelectedRun(created);
      notify.success(`Payroll run ${created.runNumber} calculated.`);
      await onRefresh();
    } catch (err) {
      notify.error(err?.message || 'Unable to calculate payroll run.');
    } finally {
      setBusy(false);
    }
  }

  async function handleInspectRun(run) {
    try {
      const detail = await hrPayrollService.getPayrollRunById(tenantContext, run.id);
      setSelectedRun(detail);
    } catch (err) {
      notify.error(err?.message || 'Unable to load payroll run payslips.');
    }
  }

  async function handleDecide(run, decision) {
    setBusy(true);
    try {
      const updated = await hrPayrollService.decidePayrollRun(tenantContext, run.id, {
        decision,
        expectedVersion: run.version
      });
      setSelectedRun(updated);
      notify.success(`Payroll run ${run.runNumber} ${decision.toLowerCase()}d.`);
      await onRefresh();
    } catch (err) {
      notify.error(err?.message || 'Unable to decide payroll run.');
    } finally {
      setBusy(false);
    }
  }

  async function handlePostGl(run) {
    setBusy(true);
    try {
      const posted = await hrPayrollService.postPayrollRun(tenantContext, run.id, {
        expectedVersion: run.version
      });
      setSelectedRun(posted);
      notify.success(`Payroll run ${run.runNumber} posted to GL.`);
      await onRefresh();
    } catch (err) {
      notify.error(err?.message || 'Unable to post payroll run to GL.');
    } finally {
      setBusy(false);
    }
  }

  async function handlePay(run) {
    setBusy(true);
    try {
      const paid = await hrPayrollService.payPayrollRun(tenantContext, run.id, {
        expectedVersion: run.version
      });
      setSelectedRun(paid);
      notify.success(`Payroll run ${run.runNumber} disbursed cleanly.`);
      await onRefresh();
    } catch (err) {
      notify.error(err?.message || 'Unable to disburse payroll run.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className={styles.stack}>
      <PermissionGate permission={PERMISSIONS.HR_PAYROLL_CALCULATE}>
        <form onSubmit={handleCalculateRun} className={styles.stack}>
          <h3>Calculate Payroll Run ({currencyCode})</h3>
          <div className={styles.formGrid}>
            <FormField label="Pay Period" required>
              <SelectInput
                value={runForm.payPeriodId || payPeriods[0]?.id || ''}
                onChange={(e) => setRunForm((p) => ({ ...p, payPeriodId: e.target.value }))}
                options={
                  payPeriods.length > 0
                    ? payPeriods.map((p) => ({ value: p.id, label: `${p.periodCode} - ${p.name}` }))
                    : [{ value: '', label: 'Create pay period in Setup first' }]
                }
              />
            </FormField>
            <FormField label="Salary Structure">
              <SelectInput
                value={runForm.salaryStructureId}
                onChange={(e) => setRunForm((p) => ({ ...p, salaryStructureId: e.target.value }))}
                options={[
                  { value: '', label: 'Base Contract Only' },
                  ...structures.map((s) => ({
                    value: s.id,
                    label: `${s.structureCode} - ${s.name}`
                  }))
                ]}
              />
            </FormField>
            <FormField label="Run Type">
              <SelectInput
                value={runForm.runType}
                onChange={(e) => setRunForm((p) => ({ ...p, runType: e.target.value }))}
                options={HR_PAYROLL_RUN_TYPES.map((v) => ({ value: v, label: v }))}
              />
            </FormField>
            <FormField label="Notes">
              <TextInput
                value={runForm.notes}
                onChange={(e) => setRunForm((p) => ({ ...p, notes: e.target.value }))}
                placeholder="Monthly payroll run"
              />
            </FormField>
          </div>
          <div className={styles.actionsRow}>
            <Button type="submit" disabled={busy || payPeriods.length === 0}>
              Calculate Payroll Run
            </Button>
          </div>
        </form>
      </PermissionGate>

      <h3>Payroll Runs ({runs.length})</h3>
      {runs.length === 0 ? (
        <EmptyState
          title="No payroll runs"
          description="Calculate a pay period batch to review and post payslips."
        />
      ) : (
        <DataTable
          rows={runs}
          columns={[
            { key: 'runNumber', label: 'Run #' },
            { key: 'periodCode', label: 'Period' },
            { key: 'runType', label: 'Type' },
            { key: 'totalEmployees', label: 'Payslips' },
            {
              key: 'totalGrossPay',
              label: 'Gross',
              render: (r) => formatCurrencyDisplay(r.totalGrossPay, r.currencyCode || currencyCode)
            },
            {
              key: 'totalNetPay',
              label: 'Net Pay',
              render: (r) => formatCurrencyDisplay(r.totalNetPay, r.currencyCode || currencyCode)
            },
            {
              key: 'status',
              label: 'Status',
              render: (r) => <StatusBadge variant={runVariant(r.status)}>{r.status}</StatusBadge>
            },
            {
              key: 'actions',
              label: 'Actions',
              render: (r) => (
                <div className={styles.actionsRow}>
                  <Button size="sm" variant="secondary" onClick={() => handleInspectRun(r)}>
                    Payslips
                  </Button>
                  {r.status === 'CALCULATED' && (
                    <PermissionGate permission={PERMISSIONS.HR_PAYROLL_APPROVE}>
                      <Button size="sm" disabled={busy} onClick={() => handleDecide(r, 'APPROVE')}>
                        Approve
                      </Button>
                    </PermissionGate>
                  )}
                  {r.status === 'APPROVED' && (
                    <PermissionGate permission={PERMISSIONS.HR_PAYROLL_POST_PAY}>
                      <Button size="sm" disabled={busy} onClick={() => handlePostGl(r)}>
                        Post GL
                      </Button>
                    </PermissionGate>
                  )}
                  {r.status === 'POSTED' && (
                    <PermissionGate permission={PERMISSIONS.HR_PAYROLL_POST_PAY}>
                      <Button size="sm" disabled={busy} onClick={() => handlePay(r)}>
                        Pay Batch
                      </Button>
                    </PermissionGate>
                  )}
                </div>
              )
            }
          ]}
        />
      )}

      {selectedRun && Array.isArray(selectedRun.payslips) && (
        <div className={styles.detailCard}>
          <h4>
            Payslips for {selectedRun.runNumber} ({selectedRun.status})
          </h4>
          <DataTable
            rows={selectedRun.payslips}
            columns={[
              { key: 'payslipNumber', label: 'Payslip #' },
              { key: 'employeeCodeSnapshot', label: 'Emp #' },
              { key: 'employeeNameSnapshot', label: 'Employee' },
              {
                key: 'grossEarnings',
                label: 'Gross',
                render: (ps) =>
                  formatCurrencyDisplay(ps.grossEarnings, ps.currencyCode || currencyCode)
              },
              {
                key: 'taxDeducted',
                label: 'Tax',
                render: (ps) =>
                  formatCurrencyDisplay(ps.taxDeducted, ps.currencyCode || currencyCode)
              },
              {
                key: 'loanDeducted',
                label: 'Loan',
                render: (ps) =>
                  formatCurrencyDisplay(ps.loanDeducted, ps.currencyCode || currencyCode)
              },
              {
                key: 'netPay',
                label: 'Net Pay',
                render: (ps) => formatCurrencyDisplay(ps.netPay, ps.currencyCode || currencyCode)
              }
            ]}
          />
        </div>
      )}
    </div>
  );
}
