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

const {
  DEFAULT_CURRENCY_CODE,
  HR_PAYROLL_CALC_METHODS,
  HR_PAYROLL_COMPONENT_TYPES,
  HR_PAYROLL_FREQUENCIES,
  HR_PAYROLL_ROUNDING_MODES,
  PERMISSIONS
} = shared;

export function PayrollSetupTab({
  tenantContext,
  controlSettings = null,
  components = [],
  structures = [],
  payPeriods = [],
  snapshots = [],
  glAccounts = [],
  currencyCode = DEFAULT_CURRENCY_CODE,
  onRefresh
}) {
  const notify = useNotifications();
  const [busy, setBusy] = useState(false);

  const activeGlOptions = glAccounts
    .filter((a) => a.status === 'ACTIVE')
    .map((a) => ({ value: a.id, label: `${a.accountCode || a.account_code} - ${a.name}` }));

  const [ctrlForm, setCtrlForm] = useState({
    payrollExpenseAccountId: controlSettings?.payrollExpenseAccountId || '',
    payrollPayableAccountId: controlSettings?.payrollPayableAccountId || '',
    taxWithheldAccountId: controlSettings?.taxWithheldAccountId || '',
    loanReceivableAccountId: controlSettings?.loanReceivableAccountId || '',
    disbursementBankGlAccountId: controlSettings?.disbursementBankGlAccountId || '',
    workingDaysPerMonth: String(controlSettings?.workingDaysPerMonth || 26),
    roundingMode: controlSettings?.roundingMode || 'HALF_UP'
  });

  const [compForm, setCompForm] = useState({
    componentCode: '',
    name: '',
    componentType: 'ALLOWANCE',
    calculationMethod: 'PERCENT_OF_BASE',
    defaultValue: '10'
  });

  const [periodForm, setPeriodForm] = useState({
    periodCode: '',
    name: '',
    payFrequency: 'MONTHLY',
    periodStart: new Date().toISOString().slice(0, 8) + '01',
    periodEnd: new Date().toISOString().slice(0, 10),
    payDate: new Date().toISOString().slice(0, 10),
    timesheetSnapshotId: ''
  });

  async function handleSaveControl(e) {
    e.preventDefault();
    const expId = ctrlForm.payrollExpenseAccountId || activeGlOptions[0]?.value;
    const payId = ctrlForm.payrollPayableAccountId || activeGlOptions[0]?.value;
    if (!expId || !payId) {
      notify.error('Configure Expense and Payable GL accounts first.');
      return;
    }
    setBusy(true);
    try {
      await hrPayrollService.upsertControlSettings(tenantContext, {
        currencyCode,
        payrollExpenseAccountId: expId,
        payrollPayableAccountId: payId,
        taxWithheldAccountId: ctrlForm.taxWithheldAccountId || null,
        loanReceivableAccountId: ctrlForm.loanReceivableAccountId || null,
        disbursementBankGlAccountId: ctrlForm.disbursementBankGlAccountId || null,
        workingDaysPerMonth: Number(ctrlForm.workingDaysPerMonth || 26),
        roundingMode: ctrlForm.roundingMode,
        expectedVersion: controlSettings?.version
      });
      notify.success('Payroll GL control settings saved.');
      await onRefresh();
    } catch (err) {
      notify.error(err?.message || 'Unable to save control settings.');
    } finally {
      setBusy(false);
    }
  }

  async function handleCreateComponent(e) {
    e.preventDefault();
    setBusy(true);
    try {
      await hrPayrollService.createComponent(tenantContext, compForm);
      notify.success(`Pay component "${compForm.componentCode}" created.`);
      setCompForm((p) => ({ ...p, componentCode: '', name: '' }));
      await onRefresh();
    } catch (err) {
      notify.error(err?.message || 'Unable to create pay component.');
    } finally {
      setBusy(false);
    }
  }

  async function handleCreatePeriod(e) {
    e.preventDefault();
    setBusy(true);
    try {
      await hrPayrollService.createPayPeriod(tenantContext, {
        ...periodForm,
        timesheetSnapshotId: periodForm.timesheetSnapshotId || null
      });
      notify.success(`Pay period "${periodForm.periodCode}" created.`);
      setPeriodForm((p) => ({ ...p, periodCode: '', name: '' }));
      await onRefresh();
    } catch (err) {
      notify.error(err?.message || 'Unable to create pay period.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className={styles.stack}>
      <PermissionGate permission={PERMISSIONS.HR_PAYROLL_CONFIG_MANAGE}>
        <form onSubmit={handleSaveControl} className={styles.stack}>
          <h3>Payroll GL Control Mapping ({currencyCode})</h3>
          <div className={styles.formGrid}>
            <FormField label="Payroll Expense GL" required>
              <SelectInput
                value={ctrlForm.payrollExpenseAccountId || activeGlOptions[0]?.value || ''}
                onChange={(e) =>
                  setCtrlForm((p) => ({ ...p, payrollExpenseAccountId: e.target.value }))
                }
                options={
                  activeGlOptions.length > 0
                    ? activeGlOptions
                    : [{ value: '', label: 'Create GL accounts first' }]
                }
              />
            </FormField>
            <FormField label="Salaries Payable GL" required>
              <SelectInput
                value={ctrlForm.payrollPayableAccountId || activeGlOptions[0]?.value || ''}
                onChange={(e) =>
                  setCtrlForm((p) => ({ ...p, payrollPayableAccountId: e.target.value }))
                }
                options={
                  activeGlOptions.length > 0
                    ? activeGlOptions
                    : [{ value: '', label: 'Create GL accounts first' }]
                }
              />
            </FormField>
            <FormField label="Tax Withheld GL">
              <SelectInput
                value={ctrlForm.taxWithheldAccountId}
                onChange={(e) =>
                  setCtrlForm((p) => ({ ...p, taxWithheldAccountId: e.target.value }))
                }
                options={[{ value: '', label: 'Fallback to Payable GL' }, ...activeGlOptions]}
              />
            </FormField>
            <FormField label="Bank Disbursement GL">
              <SelectInput
                value={ctrlForm.disbursementBankGlAccountId}
                onChange={(e) =>
                  setCtrlForm((p) => ({ ...p, disbursementBankGlAccountId: e.target.value }))
                }
                options={[{ value: '', label: 'Select at Pay Time' }, ...activeGlOptions]}
              />
            </FormField>
            <FormField label="Working Days/Mo">
              <TextInput
                type="number"
                value={ctrlForm.workingDaysPerMonth}
                onChange={(e) =>
                  setCtrlForm((p) => ({ ...p, workingDaysPerMonth: e.target.value }))
                }
              />
            </FormField>
            <FormField label="Rounding Mode">
              <SelectInput
                value={ctrlForm.roundingMode}
                onChange={(e) => setCtrlForm((p) => ({ ...p, roundingMode: e.target.value }))}
                options={HR_PAYROLL_ROUNDING_MODES.map((v) => ({ value: v, label: v }))}
              />
            </FormField>
          </div>
          <div className={styles.actionsRow}>
            <Button type="submit" disabled={busy || activeGlOptions.length === 0}>
              Save GL Controls
            </Button>
          </div>
        </form>

        <div className={styles.panelGrid}>
          <form onSubmit={handleCreateComponent} className={styles.stack}>
            <h3>Create Pay Component</h3>
            <div className={styles.formGrid}>
              <FormField label="Code" required>
                <TextInput
                  value={compForm.componentCode}
                  onChange={(e) => setCompForm((p) => ({ ...p, componentCode: e.target.value }))}
                  placeholder="MED_ALLOW"
                  required
                />
              </FormField>
              <FormField label="Name" required>
                <TextInput
                  value={compForm.name}
                  onChange={(e) => setCompForm((p) => ({ ...p, name: e.target.value }))}
                  placeholder="Medical Allowance"
                  required
                />
              </FormField>
              <FormField label="Type">
                <SelectInput
                  value={compForm.componentType}
                  onChange={(e) => setCompForm((p) => ({ ...p, componentType: e.target.value }))}
                  options={HR_PAYROLL_COMPONENT_TYPES.map((v) => ({ value: v, label: v }))}
                />
              </FormField>
              <FormField label="Method">
                <SelectInput
                  value={compForm.calculationMethod}
                  onChange={(e) =>
                    setCompForm((p) => ({ ...p, calculationMethod: e.target.value }))
                  }
                  options={HR_PAYROLL_CALC_METHODS.map((v) => ({ value: v, label: v }))}
                />
              </FormField>
              <FormField label="Value / % / Multiplier" required>
                <TextInput
                  type="number"
                  step="0.01"
                  value={compForm.defaultValue}
                  onChange={(e) => setCompForm((p) => ({ ...p, defaultValue: e.target.value }))}
                  required
                />
              </FormField>
            </div>
            <div className={styles.actionsRow}>
              <Button type="submit" disabled={busy}>
                Save Component
              </Button>
            </div>
          </form>

          <form onSubmit={handleCreatePeriod} className={styles.stack}>
            <h3>Create Pay Period</h3>
            <div className={styles.formGrid}>
              <FormField label="Period Code" required>
                <TextInput
                  value={periodForm.periodCode}
                  onChange={(e) => setPeriodForm((p) => ({ ...p, periodCode: e.target.value }))}
                  placeholder="2026-12"
                  required
                />
              </FormField>
              <FormField label="Name" required>
                <TextInput
                  value={periodForm.name}
                  onChange={(e) => setPeriodForm((p) => ({ ...p, name: e.target.value }))}
                  placeholder="December 2026 Monthly Payroll"
                  required
                />
              </FormField>
              <FormField label="Frequency">
                <SelectInput
                  value={periodForm.payFrequency}
                  onChange={(e) => setPeriodForm((p) => ({ ...p, payFrequency: e.target.value }))}
                  options={HR_PAYROLL_FREQUENCIES.map((v) => ({ value: v, label: v }))}
                />
              </FormField>
              <FormField label="Start Date" required>
                <TextInput
                  type="date"
                  value={periodForm.periodStart}
                  onChange={(e) => setPeriodForm((p) => ({ ...p, periodStart: e.target.value }))}
                  required
                />
              </FormField>
              <FormField label="End Date" required>
                <TextInput
                  type="date"
                  value={periodForm.periodEnd}
                  onChange={(e) => setPeriodForm((p) => ({ ...p, periodEnd: e.target.value }))}
                  required
                />
              </FormField>
              <FormField label="Pay Date" required>
                <TextInput
                  type="date"
                  value={periodForm.payDate}
                  onChange={(e) => setPeriodForm((p) => ({ ...p, payDate: e.target.value }))}
                  required
                />
              </FormField>
              <FormField label="Locked Timesheet Snapshot">
                <SelectInput
                  value={periodForm.timesheetSnapshotId}
                  onChange={(e) =>
                    setPeriodForm((p) => ({ ...p, timesheetSnapshotId: e.target.value }))
                  }
                  options={[
                    { value: '', label: 'None (Salaried Base Only)' },
                    ...snapshots.map((s) => ({
                      value: s.id,
                      label: `${s.snapshotNumber} (${s.periodStart}..${s.periodEnd})`
                    }))
                  ]}
                />
              </FormField>
            </div>
            <div className={styles.actionsRow}>
              <Button type="submit" disabled={busy}>
                Save Pay Period
              </Button>
            </div>
          </form>
        </div>
      </PermissionGate>

      <h3>
        Pay Components ({components.length}) & Structures ({structures.length})
      </h3>
      {components.length === 0 ? (
        <EmptyState
          title="No pay components"
          description="Create configurable earnings, overtime, and deduction elements."
        />
      ) : (
        <DataTable
          rows={components}
          columns={[
            { key: 'componentCode', label: 'Code' },
            { key: 'name', label: 'Name' },
            { key: 'componentType', label: 'Type' },
            { key: 'calculationMethod', label: 'Method' },
            { key: 'defaultValue', label: 'Value' }
          ]}
        />
      )}

      <h3>Pay Periods ({payPeriods.length})</h3>
      {payPeriods.length > 0 && (
        <DataTable
          rows={payPeriods}
          columns={[
            { key: 'periodCode', label: 'Code' },
            { key: 'name', label: 'Name' },
            { key: 'dates', label: 'Period', render: (r) => `${r.periodStart} .. ${r.periodEnd}` },
            { key: 'payDate', label: 'Pay Date' },
            {
              key: 'status',
              label: 'Status',
              render: (r) => (
                <StatusBadge variant={r.status === 'OPEN' ? 'success' : 'neutral'}>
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
