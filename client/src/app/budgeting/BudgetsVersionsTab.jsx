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
  BUDGET_SCOPE_TYPES,
  BUDGET_TYPES,
  DEFAULT_CURRENCY_CODE,
  PERMISSIONS,
  formatCurrencyDisplay
} = shared;

function versionVariant(status) {
  switch (String(status || '').toUpperCase()) {
    case 'ACTIVE':
    case 'APPROVED':
      return 'success';
    case 'SUBMITTED':
    case 'RETURNED':
      return 'warning';
    case 'REJECTED':
    case 'ARCHIVED':
      return 'danger';
    default:
      return 'neutral';
  }
}

export function BudgetsVersionsTab({
  tenantContext,
  budgets = [],
  glAccounts = [],
  policies = [],
  costCenters = [],
  currencyCode = DEFAULT_CURRENCY_CODE,
  onRefresh
}) {
  const notify = useNotifications();
  const [busy, setBusy] = useState(false);
  const [selectedDetail, setSelectedDetail] = useState(null);

  const yearStart = `${new Date().getFullYear()}-01-01`;
  const yearEnd = `${new Date().getFullYear()}-12-31`;

  const expenseAccounts = glAccounts.filter((a) => a.account_type === 'EXPENSE');

  const [form, setForm] = useState({
    name: '',
    budgetType: 'ANNUAL',
    scopeType: 'ORGANIZATION',
    startDate: yearStart,
    endDate: yearEnd,
    controlPolicyId: policies[0]?.id || '',
    costCenterId: '',
    glAccountId: expenseAccounts[0]?.id || '',
    allocatedAmount: '',
    submitImmediately: false
  });

  const [revReason, setRevReason] = useState('');

  async function handleCreateBudget(e) {
    e.preventDefault();
    setBusy(true);
    try {
      const created = await budgetingService.createBudget(tenantContext, {
        name: form.name,
        budgetType: form.budgetType,
        scopeType: form.scopeType,
        startDate: form.startDate,
        endDate: form.endDate,
        currencyCode,
        controlPolicyId: form.controlPolicyId || null,
        costCenterId: form.costCenterId || null,
        submitImmediately: form.submitImmediately,
        lines: [
          {
            glAccountId: form.glAccountId || null,
            costCenterId: form.costCenterId || null,
            periodStartDate: form.startDate,
            periodEndDate: form.endDate,
            allocatedAmount: form.allocatedAmount || '0.0000'
          }
        ]
      });
      notify.success(`Budget ${created.budget.budget_code} created.`);
      setForm((p) => ({ ...p, name: '', allocatedAmount: '' }));
      await onRefresh();
    } catch (err) {
      notify.error(err?.message || 'Unable to create budget.');
    } finally {
      setBusy(false);
    }
  }

  async function loadBudgetDetail(budgetId) {
    setBusy(true);
    try {
      const detail = await budgetingService.getBudgetById(tenantContext, budgetId);
      setSelectedDetail(detail);
    } catch (err) {
      notify.error(err?.message || 'Failed to load budget versions.');
    } finally {
      setBusy(false);
    }
  }

  async function handleVersionAction(ver, action, decision = null) {
    setBusy(true);
    try {
      if (action === 'SUBMIT') {
        await budgetingService.submitVersion(tenantContext, ver.id, {
          expectedVersion: ver.version
        });
      } else if (action === 'DECIDE') {
        await budgetingService.decideVersion(tenantContext, ver.id, {
          decision,
          expectedVersion: ver.version
        });
      } else if (action === 'ACTIVATE') {
        await budgetingService.activateVersion(tenantContext, ver.id, {
          expectedVersion: ver.version
        });
      }
      notify.success(`Budget version v${ver.version_number} updated.`);
      if (selectedDetail?.id) {
        await loadBudgetDetail(selectedDetail.id);
      }
      await onRefresh();
    } catch (err) {
      notify.error(err?.message || 'Budget version transition failed.');
    } finally {
      setBusy(false);
    }
  }

  async function handleCreateRevision(e) {
    e.preventDefault();
    if (!selectedDetail?.id) return;
    setBusy(true);
    try {
      await budgetingService.createBudgetRevision(tenantContext, selectedDetail.id, {
        revisionReason: revReason || 'Mid-cycle controlled budget revision'
      });
      notify.success(`Created new draft revision for ${selectedDetail.budget_code}.`);
      setRevReason('');
      await loadBudgetDetail(selectedDetail.id);
      await onRefresh();
    } catch (err) {
      notify.error(err?.message || 'Unable to create budget revision.');
    } finally {
      setBusy(false);
    }
  }

  async function handleArchiveToggle(row) {
    setBusy(true);
    try {
      if (row.status === 'ACTIVE') {
        await budgetingService.archiveBudget(tenantContext, row.id, {
          expectedVersion: row.version
        });
        notify.success(`Archived ${row.budget_code}.`);
      } else {
        await budgetingService.restoreBudget(tenantContext, row.id, {
          expectedVersion: row.version
        });
        notify.success(`Restored ${row.budget_code}.`);
      }
      await onRefresh();
    } catch (err) {
      notify.error(err?.message || 'Failed to toggle archive status.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className={styles.stack}>
      <PermissionGate requiredPermissions={[PERMISSIONS.FINANCE_BUDGETING_MANAGE]}>
        <form onSubmit={handleCreateBudget} className={styles.stack}>
          <h3>Create Multi-Dimensional Budget</h3>
          <div className={styles.formGrid}>
            <FormField label="Budget Name" required>
              <TextInput
                value={form.name}
                onChange={(e) => setForm((p) => ({ ...p, name: e.target.value }))}
                placeholder="FY 2026 Commercial Operations"
                required
              />
            </FormField>
            <FormField label="Budget Type">
              <SelectInput
                value={form.budgetType}
                onChange={(e) => setForm((p) => ({ ...p, budgetType: e.target.value }))}
              >
                {BUDGET_TYPES.map((t) => (
                  <option key={t} value={t}>
                    {t}
                  </option>
                ))}
              </SelectInput>
            </FormField>
            <FormField label="Scope Dimension">
              <SelectInput
                value={form.scopeType}
                onChange={(e) => setForm((p) => ({ ...p, scopeType: e.target.value }))}
              >
                {BUDGET_SCOPE_TYPES.map((t) => (
                  <option key={t} value={t}>
                    {t}
                  </option>
                ))}
              </SelectInput>
            </FormField>
            <FormField label="Control Policy">
              <SelectInput
                value={form.controlPolicyId}
                onChange={(e) => setForm((p) => ({ ...p, controlPolicyId: e.target.value }))}
              >
                <option value="">Default / None</option>
                {policies.map((pol) => (
                  <option key={pol.id} value={pol.id}>
                    {pol.policy_code} ({pol.enforcement_mode})
                  </option>
                ))}
              </SelectInput>
            </FormField>
            <FormField label="GL Expense Account">
              <SelectInput
                value={form.glAccountId}
                onChange={(e) => setForm((p) => ({ ...p, glAccountId: e.target.value }))}
              >
                <option value="">Any / Cost Center Based</option>
                {expenseAccounts.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.account_code} — {a.name}
                  </option>
                ))}
              </SelectInput>
            </FormField>
            <FormField label="Cost Center">
              <SelectInput
                value={form.costCenterId}
                onChange={(e) => setForm((p) => ({ ...p, costCenterId: e.target.value }))}
              >
                <option value="">Optional cost center</option>
                {costCenters.map((cc) => (
                  <option key={cc.id} value={cc.id}>
                    {cc.code} — {cc.name}
                  </option>
                ))}
              </SelectInput>
            </FormField>
            <FormField label="Start Date" required>
              <TextInput
                type="date"
                value={form.startDate}
                onChange={(e) => setForm((p) => ({ ...p, startDate: e.target.value }))}
                required
              />
            </FormField>
            <FormField label="End Date" required>
              <TextInput
                type="date"
                value={form.endDate}
                onChange={(e) => setForm((p) => ({ ...p, endDate: e.target.value }))}
                required
              />
            </FormField>
            <FormField label="Allocated Amount" required>
              <TextInput
                value={form.allocatedAmount}
                onChange={(e) => setForm((p) => ({ ...p, allocatedAmount: e.target.value }))}
                placeholder="500000.0000"
                required
              />
            </FormField>
          </div>
          <Button type="submit" disabled={busy}>
            Create Budget Baseline
          </Button>
        </form>
      </PermissionGate>

      <h3>Budgets ({budgets.length})</h3>
      {budgets.length === 0 ? (
        <EmptyState title="No budgets configured" description="Create a budget baseline above." />
      ) : (
        <DataTable
          rows={budgets}
          columns={[
            { key: 'budget_code', label: 'Code' },
            { key: 'name', label: 'Name' },
            { key: 'budget_type', label: 'Type' },
            {
              key: 'active_total_allocated',
              label: 'Active Allocation',
              render: (r) =>
                r.active_total_allocated
                  ? formatCurrencyDisplay(r.active_total_allocated, r.currency_code || currencyCode)
                  : 'Not Activated'
            },
            {
              key: 'status',
              label: 'Status',
              render: (r) => (
                <StatusBadge variant={versionVariant(r.status)}>{r.status}</StatusBadge>
              )
            },
            {
              key: 'actions',
              label: 'Actions',
              render: (r) => (
                <div className={styles.actionsRow}>
                  <Button
                    size="sm"
                    variant="secondary"
                    disabled={busy}
                    onClick={() => loadBudgetDetail(r.id)}
                  >
                    Versions
                  </Button>
                  <PermissionGate requiredPermissions={[PERMISSIONS.FINANCE_BUDGETING_MANAGE]}>
                    <Button
                      size="sm"
                      variant={r.status === 'ACTIVE' ? 'danger' : 'secondary'}
                      disabled={busy}
                      onClick={() => handleArchiveToggle(r)}
                    >
                      {r.status === 'ACTIVE' ? 'Archive' : 'Restore'}
                    </Button>
                  </PermissionGate>
                </div>
              )
            }
          ]}
        />
      )}

      {selectedDetail && (
        <div className={styles.stack}>
          <h3>
            Versions for {selectedDetail.budget_code} — {selectedDetail.name}
          </h3>
          <DataTable
            rows={selectedDetail.versions || []}
            columns={[
              { key: 'version_number', label: 'Ver', render: (v) => `v${v.version_number}` },
              { key: 'version_label', label: 'Label' },
              { key: 'version_kind', label: 'Kind' },
              {
                key: 'total_allocated',
                label: 'Allocated',
                render: (v) =>
                  formatCurrencyDisplay(v.total_allocated, v.currency_code || currencyCode)
              },
              {
                key: 'status',
                label: 'Status',
                render: (v) => (
                  <StatusBadge variant={versionVariant(v.status)}>{v.status}</StatusBadge>
                )
              },
              {
                key: 'actions',
                label: 'Workflow',
                render: (v) => (
                  <div className={styles.actionsRow}>
                    {(v.status === 'DRAFT' || v.status === 'RETURNED') && (
                      <PermissionGate requiredPermissions={[PERMISSIONS.FINANCE_BUDGETING_SUBMIT]}>
                        <Button
                          size="sm"
                          disabled={busy}
                          onClick={() => handleVersionAction(v, 'SUBMIT')}
                        >
                          Submit
                        </Button>
                      </PermissionGate>
                    )}
                    {v.status === 'SUBMITTED' && (
                      <PermissionGate requiredPermissions={[PERMISSIONS.FINANCE_BUDGETING_APPROVE]}>
                        <Button
                          size="sm"
                          disabled={busy}
                          onClick={() => handleVersionAction(v, 'DECIDE', 'APPROVE')}
                        >
                          Approve
                        </Button>
                        <Button
                          size="sm"
                          variant="danger"
                          disabled={busy}
                          onClick={() => handleVersionAction(v, 'DECIDE', 'REJECT')}
                        >
                          Reject
                        </Button>
                      </PermissionGate>
                    )}
                    {v.status === 'APPROVED' && (
                      <PermissionGate
                        requiredPermissions={[PERMISSIONS.FINANCE_BUDGETING_ACTIVATE]}
                      >
                        <Button
                          size="sm"
                          disabled={busy}
                          onClick={() => handleVersionAction(v, 'ACTIVATE')}
                        >
                          Activate
                        </Button>
                      </PermissionGate>
                    )}
                  </div>
                )
              }
            ]}
          />

          <PermissionGate requiredPermissions={[PERMISSIONS.FINANCE_BUDGETING_MANAGE]}>
            <form onSubmit={handleCreateRevision} className={styles.actionsRow}>
              <TextInput
                value={revReason}
                onChange={(e) => setRevReason(e.target.value)}
                placeholder="Revision reason (e.g. Q4 reallocation)"
              />
              <Button type="submit" variant="secondary" disabled={busy}>
                Clone Controlled Revision
              </Button>
            </form>
          </PermissionGate>
        </div>
      )}
    </div>
  );
}
