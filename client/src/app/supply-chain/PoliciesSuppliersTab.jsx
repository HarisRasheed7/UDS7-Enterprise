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
import { scmService } from '../../services';
import styles from './supply-chain.module.css';

const { PERMISSIONS, SCM_REPLENISHMENT_METHODS } = shared;

export function PoliciesSuppliersTab({
  tenantContext,
  policies = [],
  scorecards = [],
  products = [],
  warehouses = [],
  suppliers = [],
  onRefresh
}) {
  const notify = useNotifications();
  const [busy, setBusy] = useState(false);

  const productOptions = products.map((p) => ({ value: p.id, label: `${p.sku} - ${p.name}` }));
  const locationOptions = warehouses
    .filter((w) => w.locationId)
    .map((w) => ({ value: w.locationId, label: `${w.code} - ${w.name}` }));
  const supplierOptions = suppliers.map((s) => ({
    value: s.id,
    label: `${s.supplierCode || s.supplier_code} - ${s.displayName || s.display_name || s.legalName}`
  }));

  const [policyForm, setPolicyForm] = useState({
    productId: '',
    locationId: '',
    preferredSupplierId: '',
    replenishmentMethod: 'EOQ',
    reorderPointQty: '15',
    safetyStockQty: '5',
    maxStockQty: '50',
    annualDemandQty: '600',
    orderMultipleQty: '5',
    leadTimeDays: '7'
  });

  const [scoreForm, setScoreForm] = useState({
    supplierId: '',
    evaluationPeriod: 'Q4-2026',
    periodStart: new Date(Date.now() - 90 * 86400000).toISOString().slice(0, 10),
    periodEnd: new Date().toISOString().slice(0, 10),
    promisedLeadTimeDays: '7'
  });

  async function handleCreatePolicy(e) {
    e.preventDefault();
    if (!tenantContext?.companyId || !policyForm.productId || !policyForm.locationId) {
      notify.error('Select company scope, product, and location.');
      return;
    }
    const product = products.find((p) => p.id === policyForm.productId);
    const uomId = product?.defaultUomId || product?.default_uom_id;
    const wh = warehouses.find((w) => w.locationId === policyForm.locationId);
    if (!uomId) {
      notify.error('Product default UOM missing.');
      return;
    }
    setBusy(true);
    try {
      await scmService.createPolicy(tenantContext, {
        companyId: tenantContext.companyId,
        branchId: tenantContext.branchId || null,
        productId: policyForm.productId,
        uomId,
        locationId: policyForm.locationId,
        warehouseId: wh?.id || null,
        preferredSupplierId: policyForm.preferredSupplierId || null,
        replenishmentMethod: policyForm.replenishmentMethod,
        reorderPointQty: policyForm.reorderPointQty,
        safetyStockQty: policyForm.safetyStockQty,
        maxStockQty: policyForm.maxStockQty,
        annualDemandQty: policyForm.annualDemandQty,
        orderMultipleQty: policyForm.orderMultipleQty,
        leadTimeDays: Number(policyForm.leadTimeDays || 7)
      });
      notify.success('Replenishment policy created.');
      onRefresh?.();
    } catch (err) {
      notify.error(err?.message || 'Unable to create policy.');
    } finally {
      setBusy(false);
    }
  }

  async function handleEvaluateSupplier(e) {
    e.preventDefault();
    if (!tenantContext?.companyId || !scoreForm.supplierId) {
      notify.error('Select a supplier.');
      return;
    }
    setBusy(true);
    try {
      await scmService.evaluateSupplierScorecard(tenantContext, {
        companyId: tenantContext.companyId,
        supplierId: scoreForm.supplierId,
        evaluationPeriod: scoreForm.evaluationPeriod,
        periodStart: scoreForm.periodStart,
        periodEnd: scoreForm.periodEnd,
        promisedLeadTimeDays: Number(scoreForm.promisedLeadTimeDays || 7)
      });
      notify.success('Supplier performance scorecard evaluated.');
      onRefresh?.();
    } catch (err) {
      notify.error(err?.message || 'Unable to evaluate supplier.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className={styles.stack}>
      <div className={styles.panelGrid}>
        <PermissionGate permission={PERMISSIONS.SCM_POLICY_MANAGE}>
          <form onSubmit={handleCreatePolicy} className={styles.detailCard}>
            <h3>Define Replenishment Policy (Safety Stock / EOQ)</h3>
            <div className={styles.formGrid}>
              <FormField label="Product" required>
                <SelectInput
                  value={policyForm.productId}
                  onChange={(e) => setPolicyForm((p) => ({ ...p, productId: e.target.value }))}
                  options={[{ value: '', label: 'Select Product' }, ...productOptions]}
                />
              </FormField>
              <FormField label="Location" required>
                <SelectInput
                  value={policyForm.locationId}
                  onChange={(e) => setPolicyForm((p) => ({ ...p, locationId: e.target.value }))}
                  options={[{ value: '', label: 'Select Location' }, ...locationOptions]}
                />
              </FormField>
              <FormField label="Preferred Supplier">
                <SelectInput
                  value={policyForm.preferredSupplierId}
                  onChange={(e) =>
                    setPolicyForm((p) => ({ ...p, preferredSupplierId: e.target.value }))
                  }
                  options={[{ value: '', label: 'Unassigned' }, ...supplierOptions]}
                />
              </FormField>
              <FormField label="Method">
                <SelectInput
                  value={policyForm.replenishmentMethod}
                  onChange={(e) =>
                    setPolicyForm((p) => ({ ...p, replenishmentMethod: e.target.value }))
                  }
                  options={SCM_REPLENISHMENT_METHODS.map((m) => ({ value: m, label: m }))}
                />
              </FormField>
              <FormField label="Reorder Point">
                <TextInput
                  value={policyForm.reorderPointQty}
                  onChange={(e) =>
                    setPolicyForm((p) => ({ ...p, reorderPointQty: e.target.value }))
                  }
                />
              </FormField>
              <FormField label="Safety Stock">
                <TextInput
                  value={policyForm.safetyStockQty}
                  onChange={(e) => setPolicyForm((p) => ({ ...p, safetyStockQty: e.target.value }))}
                />
              </FormField>
              <FormField label="Max Stock">
                <TextInput
                  value={policyForm.maxStockQty}
                  onChange={(e) => setPolicyForm((p) => ({ ...p, maxStockQty: e.target.value }))}
                />
              </FormField>
              <FormField label="Lead Time (Days)">
                <TextInput
                  value={policyForm.leadTimeDays}
                  onChange={(e) => setPolicyForm((p) => ({ ...p, leadTimeDays: e.target.value }))}
                />
              </FormField>
            </div>
            <div className={styles.actionsRow} style={{ marginTop: '0.75rem' }}>
              <Button type="submit" disabled={busy}>
                Save Policy
              </Button>
            </div>
          </form>
        </PermissionGate>

        <PermissionGate permission={PERMISSIONS.SCM_PLAN_RUN}>
          <form onSubmit={handleEvaluateSupplier} className={styles.detailCard}>
            <h3>Evaluate Supplier Scorecard</h3>
            <div className={styles.formGrid}>
              <FormField label="Supplier" required>
                <SelectInput
                  value={scoreForm.supplierId}
                  onChange={(e) => setScoreForm((p) => ({ ...p, supplierId: e.target.value }))}
                  options={[{ value: '', label: 'Select Supplier' }, ...supplierOptions]}
                />
              </FormField>
              <FormField label="Period">
                <TextInput
                  value={scoreForm.evaluationPeriod}
                  onChange={(e) =>
                    setScoreForm((p) => ({ ...p, evaluationPeriod: e.target.value }))
                  }
                />
              </FormField>
              <FormField label="From Date">
                <TextInput
                  type="date"
                  value={scoreForm.periodStart}
                  onChange={(e) => setScoreForm((p) => ({ ...p, periodStart: e.target.value }))}
                />
              </FormField>
              <FormField label="To Date">
                <TextInput
                  type="date"
                  value={scoreForm.periodEnd}
                  onChange={(e) => setScoreForm((p) => ({ ...p, periodEnd: e.target.value }))}
                />
              </FormField>
              <FormField label="Promised Lead Time (Days)">
                <TextInput
                  value={scoreForm.promisedLeadTimeDays}
                  onChange={(e) =>
                    setScoreForm((p) => ({ ...p, promisedLeadTimeDays: e.target.value }))
                  }
                />
              </FormField>
            </div>
            <div className={styles.actionsRow} style={{ marginTop: '0.75rem' }}>
              <Button type="submit" disabled={busy}>
                Compute Scorecard
              </Button>
            </div>
          </form>
        </PermissionGate>
      </div>

      <div>
        <h3>Replenishment Policies</h3>
        {policies.length === 0 ? (
          <EmptyState
            title="No replenishment policies defined"
            description="Configure safety stock, reorder point, min/max, or EOQ policies per location."
          />
        ) : (
          <DataTable
            rows={policies}
            columns={[
              { key: 'policy_code', label: 'Code' },
              {
                key: 'product_sku',
                label: 'Product',
                render: (r) => `${r.product_sku} - ${r.product_name}`
              },
              { key: 'location_code', label: 'Location' },
              { key: 'replenishment_method', label: 'Method' },
              { key: 'reorder_point_qty', label: 'ROP' },
              { key: 'safety_stock_qty', label: 'Safety' },
              { key: 'lead_time_days', label: 'Lead Time (d)' },
              {
                key: 'status',
                label: 'Status',
                render: (r) => <StatusBadge status={r.status} />
              }
            ]}
          />
        )}
      </div>

      <div>
        <h3>Supplier Performance Scorecards</h3>
        {scorecards.length === 0 ? (
          <EmptyState
            title="No supplier scorecards yet"
            description="Evaluate suppliers based on live POs, receipts, lead-time variance, and QC rates."
          />
        ) : (
          <DataTable
            rows={scorecards}
            columns={[
              { key: 'scorecard_number', label: 'Scorecard #' },
              {
                key: 'supplier_code',
                label: 'Supplier',
                render: (r) => `${r.supplier_code} - ${r.supplier_name}`
              },
              { key: 'on_time_delivery_rate_pct', label: 'OTD %' },
              { key: 'quality_pass_rate_pct', label: 'QC Pass %' },
              { key: 'fill_rate_pct', label: 'Fill %' },
              { key: 'avg_lead_time_days', label: 'Avg Lead (d)' },
              { key: 'overall_score_pct', label: 'Overall %' },
              {
                key: 'performance_tier',
                label: 'Tier',
                render: (r) => <StatusBadge status={r.performance_tier} />
              }
            ]}
          />
        )}
      </div>
    </div>
  );
}
