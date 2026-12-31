'use client';

import { useState } from 'react';
import shared from '@platform/shared';
import {
  Button,
  DataTable,
  EmptyState,
  FormField,
  PermissionGate,
  StatusBadge,
  TextInput
} from '../../components';
import { useNotifications } from '../../hooks/useNotifications';
import { scmService } from '../../services';
import styles from './supply-chain.module.css';

const { PERMISSIONS } = shared;

export function ReplenishmentTab({
  tenantContext,
  runs = [],
  selectedRun = null,
  onSelectRun,
  onRefresh
}) {
  const notify = useNotifications();
  const [busy, setBusy] = useState(false);

  const [form, setForm] = useState({
    runName: 'Weekly Replenishment Simulation',
    horizonStart: new Date().toISOString().slice(0, 10),
    horizonEnd: new Date(Date.now() + 14 * 86400000).toISOString().slice(0, 10),
    submitImmediately: true
  });

  async function handleRunSimulation(e) {
    e.preventDefault();
    if (!tenantContext?.companyId || !form.runName.trim()) {
      notify.error('Company scope and run name are required.');
      return;
    }
    setBusy(true);
    try {
      const created = await scmService.createReplenishmentRun(tenantContext, {
        companyId: tenantContext.companyId,
        branchId: tenantContext.branchId || null,
        runName: form.runName.trim(),
        horizonStart: form.horizonStart,
        horizonEnd: form.horizonEnd,
        submitImmediately: Boolean(form.submitImmediately)
      });
      notify.success(
        `Replenishment simulation ${created.run_number} completed (no stock mutated).`
      );
      onSelectRun?.(created.id);
      onRefresh?.();
    } catch (err) {
      notify.error(err?.message || 'Unable to run replenishment simulation.');
    } finally {
      setBusy(false);
    }
  }

  async function handleDecide(run, decision) {
    setBusy(true);
    try {
      await scmService.decideRun(
        tenantContext,
        run.id,
        { decision },
        { expectedVersion: run.version }
      );
      notify.success(`Run ${run.run_number} updated (${decision}).`);
      onSelectRun?.(run.id);
      onRefresh?.();
    } catch (err) {
      notify.error(err?.message || `Unable to ${decision.toLowerCase()} run.`);
    } finally {
      setBusy(false);
    }
  }

  async function handleConvert(rec) {
    setBusy(true);
    try {
      const res = await scmService.convertRecommendation(tenantContext, rec.id, {});
      notify.success(
        `Converted ${rec.recommendation_number} -> ${res.convertedEntityType} (${res.convertedDocumentNumber}).`
      );
      if (selectedRun?.id) onSelectRun?.(selectedRun.id);
      onRefresh?.();
    } catch (err) {
      notify.error(err?.message || 'Unable to convert recommendation.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className={styles.stack}>
      <PermissionGate permission={PERMISSIONS.SCM_PLAN_RUN}>
        <form onSubmit={handleRunSimulation} className={styles.detailCard}>
          <h3>Run Supply-Demand Replenishment Simulation (Non-Mutating)</h3>
          <div className={styles.formGrid}>
            <FormField label="Simulation Name" required>
              <TextInput
                value={form.runName}
                onChange={(e) => setForm((p) => ({ ...p, runName: e.target.value }))}
              />
            </FormField>
            <FormField label="Horizon Start" required>
              <TextInput
                type="date"
                value={form.horizonStart}
                onChange={(e) => setForm((p) => ({ ...p, horizonStart: e.target.value }))}
              />
            </FormField>
            <FormField label="Horizon End" required>
              <TextInput
                type="date"
                value={form.horizonEnd}
                onChange={(e) => setForm((p) => ({ ...p, horizonEnd: e.target.value }))}
              />
            </FormField>
          </div>
          <div className={styles.actionsRow} style={{ marginTop: '0.75rem' }}>
            <Button type="submit" disabled={busy}>
              Simulate Replenishment
            </Button>
          </div>
        </form>
      </PermissionGate>

      <div>
        <h3>Replenishment Runs</h3>
        {runs.length === 0 ? (
          <EmptyState
            title="No replenishment simulations run yet"
            description="Create active replenishment policies and run a supply-demand simulation."
          />
        ) : (
          <DataTable
            rows={runs}
            columns={[
              { key: 'run_number', label: 'Run #' },
              { key: 'run_name', label: 'Name' },
              {
                key: 'horizon_start',
                label: 'Horizon',
                render: (r) => `${r.horizon_start} -> ${r.horizon_end}`
              },
              { key: 'total_recommendations_count', label: 'Recommendations' },
              { key: 'estimated_total_cost_pkr', label: 'Est. Cost (PKR)' },
              {
                key: 'status',
                label: 'Status',
                render: (r) => <StatusBadge status={r.status} />
              },
              {
                key: 'actions',
                label: 'Actions',
                render: (r) => (
                  <div className={styles.actionsRow}>
                    <Button size="sm" variant="secondary" onClick={() => onSelectRun?.(r.id)}>
                      Inspect
                    </Button>
                    {(r.status === 'DRAFT' || r.status === 'PENDING_APPROVAL') && (
                      <PermissionGate permission={PERMISSIONS.SCM_RECOMMENDATION_APPROVE}>
                        <Button
                          size="sm"
                          disabled={busy}
                          onClick={() => handleDecide(r, 'APPROVE')}
                        >
                          Approve (SoD)
                        </Button>
                      </PermissionGate>
                    )}
                    <a
                      href={scmService.getRunExportUrl(r.id)}
                      target="_blank"
                      rel="noreferrer"
                      className={styles.muted}
                    >
                      CSV
                    </a>
                  </div>
                )
              }
            ]}
          />
        )}
      </div>

      {selectedRun && (
        <div className={styles.detailCard}>
          <div className={styles.actionsRow} style={{ justifyContent: 'space-between' }}>
            <h3>
              Explainable Recommendations — {selectedRun.run_number} ({selectedRun.status})
            </h3>
          </div>
          {selectedRun.recommendations?.length ? (
            <DataTable
              rows={selectedRun.recommendations}
              columns={[
                { key: 'recommendation_number', label: 'Rec #' },
                { key: 'product_sku', label: 'Product' },
                { key: 'action_type', label: 'Action' },
                { key: 'net_available_qty', label: 'Net Avail' },
                { key: 'recommended_qty', label: 'Recommend Qty' },
                { key: 'estimated_total_cost_pkr', label: 'Est. PKR' },
                { key: 'explanation', label: 'Explanation' },
                {
                  key: 'status',
                  label: 'Status',
                  render: (rec) => <StatusBadge status={rec.status} />
                },
                {
                  key: 'actions',
                  label: 'Commit',
                  render: (rec) =>
                    rec.status === 'APPROVED' ? (
                      <PermissionGate permission={PERMISSIONS.SCM_RECOMMENDATION_EXECUTE}>
                        <Button size="sm" disabled={busy} onClick={() => handleConvert(rec)}>
                          Convert to {rec.action_type === 'TRANSFER' ? 'Transfer' : 'PR'}
                        </Button>
                      </PermissionGate>
                    ) : (
                      <span className={styles.muted}>
                        {rec.converted_document_number || rec.status}
                      </span>
                    )
                }
              ]}
            />
          ) : (
            <p className={styles.muted}>All evaluated items have sufficient net stock.</p>
          )}
        </div>
      )}
    </div>
  );
}
