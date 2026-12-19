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

const {
  BUDGET_CONSUMPTION_EVENT_TYPES,
  BUDGET_ENFORCEMENT_MODES,
  BUDGET_POLICY_DIMENSIONS,
  DEFAULT_CURRENCY_CODE,
  PERMISSIONS,
  formatCurrencyDisplay
} = shared;

export function PoliciesConsumptionsTab({
  tenantContext,
  policies = [],
  budgets = [],
  consumptions = [],
  auditEvents = [],
  currencyCode = DEFAULT_CURRENCY_CODE,
  onRefresh
}) {
  const notify = useNotifications();
  const [busy, setBusy] = useState(false);

  const [polForm, setPolForm] = useState({
    policyCode: '',
    name: '',
    dimensionType: 'ORGANIZATION',
    enforcementMode: 'WARN',
    warningThresholdPct: '80',
    blockThresholdPct: '100'
  });

  const activeBudgets = budgets.filter((b) => b.status === 'ACTIVE' && b.active_version_id);
  const [checkForm, setCheckForm] = useState({
    budgetId: activeBudgets[0]?.id || '',
    eventType: 'COMMITMENT',
    transactionDate: new Date().toISOString().slice(0, 10),
    amount: '',
    sourceDocumentNumber: '',
    notes: ''
  });

  async function handleCreatePolicy(e) {
    e.preventDefault();
    setBusy(true);
    try {
      await budgetingService.createPolicy(tenantContext, {
        ...polForm,
        warningThresholdPct: Number(polForm.warningThresholdPct || 80),
        blockThresholdPct: Number(polForm.blockThresholdPct || 100),
        defaultCurrency: currencyCode
      });
      notify.success(`Policy ${polForm.policyCode} saved.`);
      setPolForm((p) => ({ ...p, policyCode: '', name: '' }));
      await onRefresh();
    } catch (err) {
      notify.error(err?.message || 'Unable to create budget control policy.');
    } finally {
      setBusy(false);
    }
  }

  async function handleCheckOrConsume(e) {
    e.preventDefault();
    setBusy(true);
    try {
      const res = await budgetingService.checkOrConsumeBudget(tenantContext, {
        budgetId: checkForm.budgetId || activeBudgets[0]?.id,
        eventType: checkForm.eventType,
        transactionDate: checkForm.transactionDate,
        amount: checkForm.amount,
        commit: true,
        sourceDocumentNumber: checkForm.sourceDocumentNumber || null,
        notes: checkForm.notes || null
      });
      notify.success(
        `Budget check ${res.evaluation.policyOutcome} (Utilization: ${res.evaluation.utilizationPct}%).`
      );
      setCheckForm((p) => ({ ...p, amount: '', sourceDocumentNumber: '', notes: '' }));
      await onRefresh();
    } catch (err) {
      notify.error(err?.message || 'Budget threshold blocked this commitment.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className={styles.stack}>
      <div className={styles.panelGrid}>
        <PermissionGate requiredPermissions={[PERMISSIONS.FINANCE_BUDGETING_POLICY_MANAGE]}>
          <form onSubmit={handleCreatePolicy} className={styles.stack}>
            <h3>Define Budget Control Policy</h3>
            <div className={styles.formGrid}>
              <FormField label="Policy Code" required>
                <TextInput
                  value={polForm.policyCode}
                  onChange={(e) => setPolForm((p) => ({ ...p, policyCode: e.target.value }))}
                  placeholder="POL-STRICT-100"
                  required
                />
              </FormField>
              <FormField label="Name" required>
                <TextInput
                  value={polForm.name}
                  onChange={(e) => setPolForm((p) => ({ ...p, name: e.target.value }))}
                  placeholder="Strict Departmental Cap"
                  required
                />
              </FormField>
              <FormField label="Dimension">
                <SelectInput
                  value={polForm.dimensionType}
                  onChange={(e) => setPolForm((p) => ({ ...p, dimensionType: e.target.value }))}
                >
                  {BUDGET_POLICY_DIMENSIONS.map((d) => (
                    <option key={d} value={d}>
                      {d}
                    </option>
                  ))}
                </SelectInput>
              </FormField>
              <FormField label="Enforcement Mode">
                <SelectInput
                  value={polForm.enforcementMode}
                  onChange={(e) => setPolForm((p) => ({ ...p, enforcementMode: e.target.value }))}
                >
                  {BUDGET_ENFORCEMENT_MODES.map((m) => (
                    <option key={m} value={m}>
                      {m}
                    </option>
                  ))}
                </SelectInput>
              </FormField>
              <FormField label="Warn Threshold (%)">
                <TextInput
                  value={polForm.warningThresholdPct}
                  onChange={(e) =>
                    setPolForm((p) => ({ ...p, warningThresholdPct: e.target.value }))
                  }
                />
              </FormField>
              <FormField label="Block Threshold (%)">
                <TextInput
                  value={polForm.blockThresholdPct}
                  onChange={(e) => setPolForm((p) => ({ ...p, blockThresholdPct: e.target.value }))}
                />
              </FormField>
            </div>
            <Button type="submit" disabled={busy}>
              Save Control Policy
            </Button>
          </form>
        </PermissionGate>

        <PermissionGate requiredPermissions={[PERMISSIONS.FINANCE_BUDGETING_CONSUME]}>
          <form onSubmit={handleCheckOrConsume} className={styles.stack}>
            <h3>Check & Record Budget Commitment</h3>
            <div className={styles.formGrid}>
              <FormField label="Active Budget" required>
                <SelectInput
                  value={checkForm.budgetId}
                  onChange={(e) => setCheckForm((p) => ({ ...p, budgetId: e.target.value }))}
                >
                  <option value="">Select active budget</option>
                  {activeBudgets.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.budget_code} — {b.name}
                    </option>
                  ))}
                </SelectInput>
              </FormField>
              <FormField label="Event Type">
                <SelectInput
                  value={checkForm.eventType}
                  onChange={(e) => setCheckForm((p) => ({ ...p, eventType: e.target.value }))}
                >
                  {BUDGET_CONSUMPTION_EVENT_TYPES.map((t) => (
                    <option key={t} value={t}>
                      {t}
                    </option>
                  ))}
                </SelectInput>
              </FormField>
              <FormField label="Date" required>
                <TextInput
                  type="date"
                  value={checkForm.transactionDate}
                  onChange={(e) => setCheckForm((p) => ({ ...p, transactionDate: e.target.value }))}
                  required
                />
              </FormField>
              <FormField label="Amount" required>
                <TextInput
                  value={checkForm.amount}
                  onChange={(e) => setCheckForm((p) => ({ ...p, amount: e.target.value }))}
                  placeholder="15000.0000"
                  required
                />
              </FormField>
              <FormField label="Reference #">
                <TextInput
                  value={checkForm.sourceDocumentNumber}
                  onChange={(e) =>
                    setCheckForm((p) => ({ ...p, sourceDocumentNumber: e.target.value }))
                  }
                  placeholder="PO-2026-001"
                />
              </FormField>
            </div>
            <Button type="submit" disabled={busy || activeBudgets.length === 0}>
              Evaluate & Post Commitment
            </Button>
          </form>
        </PermissionGate>
      </div>

      <h3>Explicit Threshold Policies ({policies.length})</h3>
      {policies.length === 0 ? (
        <EmptyState
          title="No budget control policies defined"
          description="Policies define explicit WARN or BLOCK enforcement."
        />
      ) : (
        <DataTable
          rows={policies}
          columns={[
            { key: 'policy_code', label: 'Code' },
            { key: 'name', label: 'Name' },
            { key: 'dimension_type', label: 'Dimension' },
            {
              key: 'enforcement_mode',
              label: 'Mode',
              render: (r) => (
                <StatusBadge
                  variant={
                    r.enforcement_mode === 'BLOCK'
                      ? 'danger'
                      : r.enforcement_mode === 'WARN'
                        ? 'warning'
                        : 'neutral'
                  }
                >
                  {r.enforcement_mode}
                </StatusBadge>
              )
            },
            { key: 'warning_threshold_pct', label: 'Warn %' },
            { key: 'block_threshold_pct', label: 'Block %' }
          ]}
        />
      )}

      <h3>Traceable Budget Consumptions ({consumptions.length})</h3>
      {consumptions.length > 0 && (
        <DataTable
          rows={consumptions}
          columns={[
            { key: 'consumption_number', label: 'Ref #' },
            { key: 'budget_code', label: 'Budget' },
            { key: 'event_type', label: 'Event' },
            { key: 'source_document_number', label: 'Source Doc' },
            {
              key: 'signed_amount',
              label: 'Amount',
              render: (r) => formatCurrencyDisplay(r.signed_amount, r.currency_code || currencyCode)
            },
            {
              key: 'policy_outcome',
              label: 'Outcome',
              render: (r) => (
                <StatusBadge variant={r.policy_outcome === 'WARNED' ? 'warning' : 'success'}>
                  {r.policy_outcome}
                </StatusBadge>
              )
            }
          ]}
        />
      )}

      <h3>Recent Budgeting Audit Trail ({auditEvents.length})</h3>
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
