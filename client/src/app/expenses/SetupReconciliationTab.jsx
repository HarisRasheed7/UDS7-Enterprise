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
import { expenseService } from '../../services';
import styles from './expenses.module.css';

const {
  DEFAULT_CURRENCY_CODE,
  EXPENSE_CATEGORY_TYPES,
  EXPENSE_COST_CENTER_TYPES,
  PERMISSIONS,
  formatCurrencyDisplay
} = shared;

export function SetupReconciliationTab({
  tenantContext,
  glAccounts = [],
  settings = null,
  categories = [],
  costCenters = [],
  reconciliation = null,
  auditEvents = [],
  currencyCode = DEFAULT_CURRENCY_CODE,
  onRefresh
}) {
  const notify = useNotifications();
  const [busy, setBusy] = useState(false);

  const expenseAccounts = glAccounts.filter((a) => a.account_type === 'EXPENSE');
  const assetAccounts = glAccounts.filter((a) => a.account_type === 'ASSET');
  const liabilityAccounts = glAccounts.filter((a) => a.account_type === 'LIABILITY');

  const [ctrlForm, setCtrlForm] = useState({
    expenseClearingAccountId:
      settings?.expense_clearing_account_id || liabilityAccounts[0]?.id || '',
    defaultExpenseAccountId: settings?.default_expense_account_id || expenseAccounts[0]?.id || '',
    taxReceivableAccountId: settings?.tax_receivable_account_id || '',
    advancesAccountId: settings?.advances_account_id || '',
    cashClearingAccountId: settings?.cash_clearing_account_id || assetAccounts[0]?.id || '',
    defaultCurrency: settings?.default_currency || currencyCode || DEFAULT_CURRENCY_CODE,
    requireReceiptAbove: settings?.require_receipt_above || '1000.0000'
  });

  const [catForm, setCatForm] = useState({
    code: '',
    name: '',
    categoryType: 'TRAVEL',
    glAccountId: expenseAccounts[0]?.id || '',
    maxAmountPerItem: '',
    mileageRatePerKm: '',
    defaultTaxRatePct: '0'
  });

  const [ccForm, setCcForm] = useState({
    code: '',
    name: '',
    costCenterType: 'COST_CENTER',
    projectCode: '',
    budgetLimit: ''
  });

  async function handleSaveControl(e) {
    e.preventDefault();
    setBusy(true);
    try {
      await expenseService.upsertControlSettings(tenantContext, {
        expenseClearingAccountId: ctrlForm.expenseClearingAccountId || liabilityAccounts[0]?.id,
        defaultExpenseAccountId: ctrlForm.defaultExpenseAccountId || expenseAccounts[0]?.id,
        taxReceivableAccountId: ctrlForm.taxReceivableAccountId || null,
        advancesAccountId: ctrlForm.advancesAccountId || null,
        cashClearingAccountId: ctrlForm.cashClearingAccountId || assetAccounts[0]?.id,
        defaultCurrency: ctrlForm.defaultCurrency || DEFAULT_CURRENCY_CODE,
        requireReceiptAbove: ctrlForm.requireReceiptAbove || '1000.0000',
        ...(settings?.version ? { expectedVersion: settings.version } : {})
      });
      notify.success('Expense control settings saved.');
      await onRefresh();
    } catch (err) {
      notify.error(err?.message || 'Unable to save expense settings.');
    } finally {
      setBusy(false);
    }
  }

  async function handleCreateCategory(e) {
    e.preventDefault();
    setBusy(true);
    try {
      await expenseService.createCategory(tenantContext, {
        ...catForm,
        glAccountId: catForm.glAccountId || expenseAccounts[0]?.id,
        maxAmountPerItem: catForm.maxAmountPerItem ? catForm.maxAmountPerItem : null,
        mileageRatePerKm: catForm.mileageRatePerKm ? catForm.mileageRatePerKm : null,
        defaultTaxRatePct: Number(catForm.defaultTaxRatePct || 0)
      });
      notify.success(`Expense category ${catForm.code} created.`);
      setCatForm((p) => ({ ...p, code: '', name: '', maxAmountPerItem: '', mileageRatePerKm: '' }));
      await onRefresh();
    } catch (err) {
      notify.error(err?.message || 'Failed to create expense category.');
    } finally {
      setBusy(false);
    }
  }

  async function handleCreateCostCenter(e) {
    e.preventDefault();
    setBusy(true);
    try {
      await expenseService.createCostCenter(tenantContext, {
        ...ccForm,
        currencyCode,
        projectCode: ccForm.projectCode || null,
        budgetLimit: ccForm.budgetLimit ? ccForm.budgetLimit : null
      });
      notify.success(`Cost center ${ccForm.code} created.`);
      setCcForm((p) => ({ ...p, code: '', name: '', projectCode: '', budgetLimit: '' }));
      await onRefresh();
    } catch (err) {
      notify.error(err?.message || 'Failed to create cost center.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className={styles.stack}>
      <div className={styles.panelGrid}>
        <PermissionGate requiredPermissions={[PERMISSIONS.FINANCE_EXPENSES_CONFIG_MANAGE]}>
          <form onSubmit={handleSaveControl} className={styles.stack}>
            <h3>Expense Control Settings</h3>
            <div className={styles.formGrid}>
              <FormField label="Clearing Payable Account" required>
                <SelectInput
                  value={ctrlForm.expenseClearingAccountId}
                  onChange={(e) =>
                    setCtrlForm((p) => ({ ...p, expenseClearingAccountId: e.target.value }))
                  }
                >
                  <option value="">Select liability clearing</option>
                  {glAccounts.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.account_code} — {a.name}
                    </option>
                  ))}
                </SelectInput>
              </FormField>
              <FormField label="Default Expense Account" required>
                <SelectInput
                  value={ctrlForm.defaultExpenseAccountId}
                  onChange={(e) =>
                    setCtrlForm((p) => ({ ...p, defaultExpenseAccountId: e.target.value }))
                  }
                >
                  <option value="">Select expense GL</option>
                  {expenseAccounts.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.account_code} — {a.name}
                    </option>
                  ))}
                </SelectInput>
              </FormField>
              <FormField label="Cash Clearing Account" required>
                <SelectInput
                  value={ctrlForm.cashClearingAccountId}
                  onChange={(e) =>
                    setCtrlForm((p) => ({ ...p, cashClearingAccountId: e.target.value }))
                  }
                >
                  <option value="">Select asset GL</option>
                  {assetAccounts.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.account_code} — {a.name}
                    </option>
                  ))}
                </SelectInput>
              </FormField>
              <FormField label="Receipt Required Above">
                <TextInput
                  value={ctrlForm.requireReceiptAbove}
                  onChange={(e) =>
                    setCtrlForm((p) => ({ ...p, requireReceiptAbove: e.target.value }))
                  }
                />
              </FormField>
            </div>
            <Button type="submit" disabled={busy}>
              Save Control Settings
            </Button>
          </form>
        </PermissionGate>

        <PermissionGate requiredPermissions={[PERMISSIONS.FINANCE_EXPENSES_CONFIG_MANAGE]}>
          <form onSubmit={handleCreateCategory} className={styles.stack}>
            <h3>Create Expense Category</h3>
            <div className={styles.formGrid}>
              <FormField label="Code" required>
                <TextInput
                  value={catForm.code}
                  onChange={(e) => setCatForm((p) => ({ ...p, code: e.target.value }))}
                  placeholder="TRV-LOCAL"
                  required
                />
              </FormField>
              <FormField label="Name" required>
                <TextInput
                  value={catForm.name}
                  onChange={(e) => setCatForm((p) => ({ ...p, name: e.target.value }))}
                  placeholder="Local Travel"
                  required
                />
              </FormField>
              <FormField label="Type">
                <SelectInput
                  value={catForm.categoryType}
                  onChange={(e) => setCatForm((p) => ({ ...p, categoryType: e.target.value }))}
                >
                  {EXPENSE_CATEGORY_TYPES.map((t) => (
                    <option key={t} value={t}>
                      {t}
                    </option>
                  ))}
                </SelectInput>
              </FormField>
              <FormField label="GL Expense Account" required>
                <SelectInput
                  value={catForm.glAccountId}
                  onChange={(e) => setCatForm((p) => ({ ...p, glAccountId: e.target.value }))}
                >
                  <option value="">Select expense GL</option>
                  {expenseAccounts.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.account_code} — {a.name}
                    </option>
                  ))}
                </SelectInput>
              </FormField>
              <FormField label="Per-Item Cap">
                <TextInput
                  value={catForm.maxAmountPerItem}
                  onChange={(e) => setCatForm((p) => ({ ...p, maxAmountPerItem: e.target.value }))}
                  placeholder="25000.0000"
                />
              </FormField>
              <FormField label="Mileage Rate / km">
                <TextInput
                  value={catForm.mileageRatePerKm}
                  onChange={(e) => setCatForm((p) => ({ ...p, mileageRatePerKm: e.target.value }))}
                  placeholder="35.0000"
                />
              </FormField>
            </div>
            <Button type="submit" disabled={busy}>
              Add Category
            </Button>
          </form>
        </PermissionGate>
      </div>

      <PermissionGate requiredPermissions={[PERMISSIONS.FINANCE_EXPENSES_CONFIG_MANAGE]}>
        <form onSubmit={handleCreateCostCenter} className={styles.stack}>
          <h3>Register Cost Center / Project</h3>
          <div className={styles.formGrid}>
            <FormField label="Code" required>
              <TextInput
                value={ccForm.code}
                onChange={(e) => setCcForm((p) => ({ ...p, code: e.target.value }))}
                placeholder="CC-OPS"
                required
              />
            </FormField>
            <FormField label="Name" required>
              <TextInput
                value={ccForm.name}
                onChange={(e) => setCcForm((p) => ({ ...p, name: e.target.value }))}
                placeholder="Field Operations"
                required
              />
            </FormField>
            <FormField label="Dimension Type">
              <SelectInput
                value={ccForm.costCenterType}
                onChange={(e) => setCcForm((p) => ({ ...p, costCenterType: e.target.value }))}
              >
                {EXPENSE_COST_CENTER_TYPES.map((t) => (
                  <option key={t} value={t}>
                    {t}
                  </option>
                ))}
              </SelectInput>
            </FormField>
            <FormField label="Budget Cap">
              <TextInput
                value={ccForm.budgetLimit}
                onChange={(e) => setCcForm((p) => ({ ...p, budgetLimit: e.target.value }))}
                placeholder="250000.0000"
              />
            </FormField>
          </div>
          <Button type="submit" variant="secondary" disabled={busy}>
            Create Cost Center
          </Button>
        </form>
      </PermissionGate>

      {reconciliation && (
        <div className={styles.actionsRow}>
          <StatusBadge variant={reconciliation.reconciled ? 'success' : 'danger'}>
            {reconciliation.reconciled ? 'GL RECONCILED' : 'VARIANCE DETECTED'}
          </StatusBadge>
          <span className={styles.muted}>
            Open Clearing:{' '}
            {formatCurrencyDisplay(reconciliation.subledgerOpenClearingBalance, currencyCode)} | GL
            Control: {formatCurrencyDisplay(reconciliation.glControlBalance, currencyCode)} |
            Variance: {formatCurrencyDisplay(reconciliation.variance, currencyCode)}
          </span>
        </div>
      )}

      <h3>Expense Categories ({categories.length})</h3>
      {categories.length === 0 ? (
        <EmptyState title="No expense categories configured" description="Add categories above." />
      ) : (
        <DataTable
          rows={categories}
          columns={[
            { key: 'code', label: 'Code' },
            { key: 'name', label: 'Name' },
            { key: 'category_type', label: 'Type' },
            { key: 'gl_account_code', label: 'GL Account' },
            {
              key: 'max_amount_per_item',
              label: 'Item Cap',
              render: (r) =>
                r.max_amount_per_item
                  ? formatCurrencyDisplay(r.max_amount_per_item, currencyCode)
                  : 'Unlimited'
            }
          ]}
        />
      )}

      <h3>Cost Centers & Projects ({costCenters.length})</h3>
      {costCenters.length > 0 && (
        <DataTable
          rows={costCenters}
          columns={[
            { key: 'code', label: 'Code' },
            { key: 'name', label: 'Name' },
            { key: 'cost_center_type', label: 'Type' },
            {
              key: 'spent_amount',
              label: 'Posted Spend',
              render: (r) => formatCurrencyDisplay(r.spent_amount, r.currency_code || currencyCode)
            },
            {
              key: 'budget_limit',
              label: 'Budget Cap',
              render: (r) =>
                r.budget_limit
                  ? formatCurrencyDisplay(r.budget_limit, r.currency_code || currencyCode)
                  : 'None'
            }
          ]}
        />
      )}

      <h3>Recent Expense Audit Events ({auditEvents.length})</h3>
      {auditEvents.length > 0 && (
        <DataTable
          rows={auditEvents.slice(0, 15)}
          columns={[
            { key: 'entity_type', label: 'Entity' },
            { key: 'document_number', label: 'Document' },
            { key: 'event_type', label: 'Event' },
            { key: 'summary', label: 'Summary' }
          ]}
        />
      )}
    </div>
  );
}
