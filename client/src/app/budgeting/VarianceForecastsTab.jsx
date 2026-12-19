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
import { budgetingService } from '../../services';
import styles from './budgeting.module.css';

const { BUDGET_SCENARIO_TYPES, DEFAULT_CURRENCY_CODE, PERMISSIONS, formatCurrencyDisplay } = shared;

function alertVariant(level) {
  switch (String(level || '').toUpperCase()) {
    case 'CRITICAL_OVER_BUDGET':
    case 'OVER_BUDGET_WARN':
      return 'danger';
    case 'WARNING':
      return 'warning';
    default:
      return 'success';
  }
}

export function VarianceForecastsTab({
  tenantContext,
  budgets = [],
  varianceReports = [],
  forecasts = [],
  currencyCode = DEFAULT_CURRENCY_CODE,
  onRefresh
}) {
  const notify = useNotifications();
  const [busy, setBusy] = useState(false);

  const [fcForm, setFcForm] = useState({
    budgetId: budgets[0]?.id || '',
    name: '',
    scenarioType: 'OPTIMISTIC',
    growthAdjustmentPct: '10',
    costAdjustmentPct: '-5'
  });

  async function handleCreateForecast(e) {
    e.preventDefault();
    setBusy(true);
    try {
      await budgetingService.createForecast(tenantContext, {
        budgetId: fcForm.budgetId || budgets[0]?.id,
        name: fcForm.name,
        scenarioType: fcForm.scenarioType,
        growthAdjustmentPct: Number(fcForm.growthAdjustmentPct || 0),
        costAdjustmentPct: Number(fcForm.costAdjustmentPct || 0)
      });
      notify.success(`Forecast scenario "${fcForm.name}" created.`);
      setFcForm((p) => ({ ...p, name: '' }));
      await onRefresh();
    } catch (err) {
      notify.error(err?.message || 'Unable to create forecast scenario.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className={styles.stack}>
      <h3>Actual-vs-Budget Variance Analysis ({varianceReports.length})</h3>
      {varianceReports.length === 0 ? (
        <EmptyState
          title="No active variance rows"
          description="Create and approve a budget to compare posted GL and Expense actuals."
        />
      ) : (
        <DataTable
          rows={varianceReports}
          columns={[
            { key: 'budgetCode', label: 'Budget' },
            { key: 'budgetName', label: 'Name' },
            {
              key: 'budgeted',
              label: 'Budgeted',
              render: (r) =>
                formatCurrencyDisplay(r.summary.budgetedAmount, r.currencyCode || currencyCode)
            },
            {
              key: 'committed',
              label: 'Committed',
              render: (r) =>
                formatCurrencyDisplay(r.summary.committedAmount, r.currencyCode || currencyCode)
            },
            {
              key: 'actual',
              label: 'Actual (GL/Exp)',
              render: (r) =>
                formatCurrencyDisplay(r.summary.actualAmount, r.currencyCode || currencyCode)
            },
            {
              key: 'available',
              label: 'Available',
              render: (r) =>
                formatCurrencyDisplay(r.summary.availableAmount, r.currencyCode || currencyCode)
            },
            {
              key: 'utilization',
              label: 'Utilization',
              render: (r) => `${r.summary.utilizationPct}%`
            },
            {
              key: 'alert',
              label: 'Status',
              render: (r) => (
                <StatusBadge variant={alertVariant(r.summary.alertLevel)}>
                  {r.summary.alertLevel}
                </StatusBadge>
              )
            }
          ]}
        />
      )}

      <PermissionGate requiredPermissions={[PERMISSIONS.FINANCE_BUDGETING_FORECAST_MANAGE]}>
        <form onSubmit={handleCreateForecast} className={styles.stack}>
          <h3>Model Forecast & Scenario Plan</h3>
          <div className={styles.formGrid}>
            <FormField label="Target Budget" required>
              <SelectInput
                value={fcForm.budgetId}
                onChange={(e) => setFcForm((p) => ({ ...p, budgetId: e.target.value }))}
              >
                <option value="">Select budget</option>
                {budgets.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.budget_code} — {b.name}
                  </option>
                ))}
              </SelectInput>
            </FormField>
            <FormField label="Scenario Name" required>
              <TextInput
                value={fcForm.name}
                onChange={(e) => setFcForm((p) => ({ ...p, name: e.target.value }))}
                placeholder="FY26 Q4 Expansion Scenario"
                required
              />
            </FormField>
            <FormField label="Scenario Type">
              <SelectInput
                value={fcForm.scenarioType}
                onChange={(e) => setFcForm((p) => ({ ...p, scenarioType: e.target.value }))}
              >
                {BUDGET_SCENARIO_TYPES.map((s) => (
                  <option key={s} value={s}>
                    {s}
                  </option>
                ))}
              </SelectInput>
            </FormField>
            <FormField label="Volume Adj (%)">
              <TextInput
                value={fcForm.growthAdjustmentPct}
                onChange={(e) => setFcForm((p) => ({ ...p, growthAdjustmentPct: e.target.value }))}
              />
            </FormField>
            <FormField label="Cost Adj (%)">
              <TextInput
                value={fcForm.costAdjustmentPct}
                onChange={(e) => setFcForm((p) => ({ ...p, costAdjustmentPct: e.target.value }))}
              />
            </FormField>
          </div>
          <Button type="submit" disabled={busy || budgets.length === 0}>
            Run Scenario Projection
          </Button>
        </form>
      </PermissionGate>

      <h3>Forecast Scenarios ({forecasts.length})</h3>
      {forecasts.length > 0 && (
        <DataTable
          rows={forecasts}
          columns={[
            { key: 'forecast_code', label: 'Code' },
            { key: 'budget_code', label: 'Budget' },
            { key: 'name', label: 'Scenario' },
            { key: 'scenario_type', label: 'Type' },
            {
              key: 'projected_total',
              label: 'Projected Total',
              render: (r) =>
                formatCurrencyDisplay(r.projected_total, r.currency_code || currencyCode)
            },
            {
              key: 'variance_vs_budget',
              label: 'Variance vs Baseline',
              render: (r) =>
                formatCurrencyDisplay(r.variance_vs_budget, r.currency_code || currencyCode)
            }
          ]}
        />
      )}
    </div>
  );
}
