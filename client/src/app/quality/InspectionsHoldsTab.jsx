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
import { qualityService } from '../../services';
import styles from './quality.module.css';

const { PERMISSIONS, QM_INSPECTION_STAGES, QM_SOURCE_TYPES } = shared;

export function InspectionsHoldsTab({
  tenantContext,
  plans = [],
  inspections = [],
  holds = [],
  products = [],
  warehouses = [],
  onRefresh
}) {
  const notify = useNotifications();
  const [busy, setBusy] = useState(false);
  const [selectedCoa, setSelectedCoa] = useState(null);

  const productOptions = products.map((p) => ({ value: p.id, label: `${p.sku} - ${p.name}` }));
  const locationOptions = warehouses
    .filter((w) => w.locationId)
    .map((w) => ({ value: w.locationId, label: `${w.code} - ${w.name}` }));
  const planOptions = plans.map((p) => ({ value: p.id, label: `${p.plan_code} - ${p.plan_name}` }));

  const [form, setForm] = useState({
    planId: '',
    inspectionStage: 'INCOMING',
    sourceType: 'PURCHASE_RECEIPT',
    sourceReference: '',
    productId: '',
    locationId: '',
    batchNumber: '',
    inspectedQty: '10',
    measuredValue: '10.0',
    submitForApproval: true
  });

  async function handleCreateInspection(e) {
    e.preventDefault();
    if (!tenantContext?.companyId || !form.productId || !form.locationId) {
      notify.error('Select company scope, product, and location.');
      return;
    }
    const product = products.find((p) => p.id === form.productId);
    const uomId = product?.defaultUomId || product?.default_uom_id;
    if (!uomId) {
      notify.error('Selected product has no default UOM.');
      return;
    }
    setBusy(true);
    try {
      const created = await qualityService.createInspection(tenantContext, {
        companyId: tenantContext.companyId,
        branchId: tenantContext.branchId || null,
        planId: form.planId || null,
        inspectionStage: form.inspectionStage,
        sourceType: form.sourceType,
        sourceReference: form.sourceReference.trim() || null,
        productId: form.productId,
        uomId,
        locationId: form.locationId,
        batchNumber: form.batchNumber.trim() || null,
        inspectedQty: form.inspectedQty
      });

      if (created?.id) {
        await qualityService.recordInspectionResults(
          tenantContext,
          created.id,
          {
            submitForApproval: Boolean(form.submitForApproval),
            results: [
              {
                lineNo: 1,
                checkpointCode: 'DIM-01',
                checkpointName: 'Quality Measurement',
                checkType: 'NUMERIC_RANGE',
                measuredValue: form.measuredValue || '10.0'
              }
            ]
          },
          { expectedVersion: created.version }
        );
      }

      notify.success(`Inspection ${created.inspection_number} recorded.`);
      onRefresh?.();
    } catch (err) {
      notify.error(err?.message || 'Unable to create inspection.');
    } finally {
      setBusy(false);
    }
  }

  async function handleDisposition(row, disposition) {
    setBusy(true);
    try {
      await qualityService.approveDisposition(tenantContext, row.id, {
        disposition,
        createHoldOnReject: disposition !== 'ACCEPT',
        createNcrOnReject: disposition === 'REJECT' || disposition === 'QUARANTINE',
        dispositionNotes: `Dispositioned via UI (${disposition})`
      });
      notify.success(`Inspection ${row.inspection_number} dispositioned as ${disposition}.`);
      onRefresh?.();
    } catch (err) {
      notify.error(err?.message || 'Disposition failed.');
    } finally {
      setBusy(false);
    }
  }

  async function handleViewCoa(row) {
    try {
      const coa = await qualityService.getCertificateOfAnalysis(tenantContext, row.id);
      setSelectedCoa(coa);
    } catch (err) {
      notify.error(err?.message || 'Unable to load COA.');
    }
  }

  async function handleResolveHold(holdRow, action) {
    setBusy(true);
    try {
      await qualityService.resolveQualityHold(tenantContext, holdRow.id, {
        action,
        reason: `Quality hold ${action.toLowerCase()} authorized by operator`
      });
      notify.success(`Hold ${holdRow.hold_number} updated (${action}).`);
      onRefresh?.();
    } catch (err) {
      notify.error(err?.message || 'Unable to resolve quality hold.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className={styles.stack}>
      <PermissionGate permission={PERMISSIONS.QUALITY_INSPECTION_EXECUTE}>
        <form onSubmit={handleCreateInspection} className={styles.detailCard}>
          <h3>Log & Evaluate Quality Inspection</h3>
          <div className={styles.formGrid}>
            <FormField label="Inspection Plan">
              <SelectInput
                value={form.planId}
                onChange={(e) => setForm((p) => ({ ...p, planId: e.target.value }))}
                options={[{ value: '', label: 'Ad-hoc / No Plan' }, ...planOptions]}
              />
            </FormField>
            <FormField label="Stage">
              <SelectInput
                value={form.inspectionStage}
                onChange={(e) => setForm((p) => ({ ...p, inspectionStage: e.target.value }))}
                options={QM_INSPECTION_STAGES.map((s) => ({ value: s, label: s }))}
              />
            </FormField>
            <FormField label="Source">
              <SelectInput
                value={form.sourceType}
                onChange={(e) => setForm((p) => ({ ...p, sourceType: e.target.value }))}
                options={QM_SOURCE_TYPES.map((s) => ({ value: s, label: s }))}
              />
            </FormField>
            <FormField label="Product" required>
              <SelectInput
                value={form.productId}
                onChange={(e) => setForm((p) => ({ ...p, productId: e.target.value }))}
                options={[{ value: '', label: 'Select Product' }, ...productOptions]}
              />
            </FormField>
            <FormField label="Location" required>
              <SelectInput
                value={form.locationId}
                onChange={(e) => setForm((p) => ({ ...p, locationId: e.target.value }))}
                options={[{ value: '', label: 'Select Location' }, ...locationOptions]}
              />
            </FormField>
            <FormField label="Batch / Lot">
              <TextInput
                value={form.batchNumber}
                onChange={(e) => setForm((p) => ({ ...p, batchNumber: e.target.value }))}
                placeholder="LOT-2026-01"
              />
            </FormField>
            <FormField label="Inspected Qty" required>
              <TextInput
                value={form.inspectedQty}
                onChange={(e) => setForm((p) => ({ ...p, inspectedQty: e.target.value }))}
              />
            </FormField>
            <FormField label="Measured Value">
              <TextInput
                value={form.measuredValue}
                onChange={(e) => setForm((p) => ({ ...p, measuredValue: e.target.value }))}
              />
            </FormField>
            <FormField label="Source Ref">
              <TextInput
                value={form.sourceReference}
                onChange={(e) => setForm((p) => ({ ...p, sourceReference: e.target.value }))}
                placeholder="GRN-00012 / MO-0004"
              />
            </FormField>
          </div>
          <div className={styles.actionsRow} style={{ marginTop: '0.75rem' }}>
            <Button type="submit" disabled={busy}>
              Create & Submit Inspection
            </Button>
            <a
              href={qualityService.getInspectionsExportUrl()}
              target="_blank"
              rel="noreferrer"
              className={styles.muted}
            >
              Export Inspections CSV
            </a>
          </div>
        </form>
      </PermissionGate>

      {selectedCoa && (
        <div className={styles.detailCard}>
          <div className={styles.actionsRow} style={{ justifyContent: 'space-between' }}>
            <strong>
              Certificate of Analysis: {selectedCoa.certificateNumber} (
              {selectedCoa.inspectionNumber})
            </strong>
            <Button size="sm" variant="secondary" onClick={() => setSelectedCoa(null)}>
              Close
            </Button>
          </div>
          <p className={styles.muted}>
            {selectedCoa.productSku} — {selectedCoa.productName} | Batch:{' '}
            {selectedCoa.batchNumber || 'N/A'} | Passed Qty: {selectedCoa.passedQty}{' '}
            {selectedCoa.uomCode}
          </p>
        </div>
      )}

      <div>
        <h3>Quality Inspections & Disposition Queue</h3>
        {inspections.length === 0 ? (
          <EmptyState
            title="No inspections recorded"
            description="Create an inspection for an incoming receipt, production order, or lot."
          />
        ) : (
          <DataTable
            rows={inspections}
            columns={[
              { key: 'inspection_number', label: 'Inspection #' },
              { key: 'inspection_stage', label: 'Stage' },
              { key: 'source_type', label: 'Source' },
              {
                key: 'product_sku',
                label: 'Product / Batch',
                render: (r) => `${r.product_sku} (${r.batch_number || 'Unbatched'})`
              },
              {
                key: 'passed_qty',
                label: 'Pass / Fail',
                render: (r) => `${r.passed_qty} / ${r.failed_qty}`
              },
              {
                key: 'status',
                label: 'Status',
                render: (r) => <StatusBadge status={r.status} />
              },
              { key: 'disposition', label: 'Disposition' },
              {
                key: 'actions',
                label: 'Actions',
                render: (r) => (
                  <div className={styles.actionsRow}>
                    {r.status === 'PENDING_APPROVAL' && r.disposition === 'PENDING' && (
                      <PermissionGate permission={PERMISSIONS.QUALITY_DISPOSITION_APPROVE}>
                        <Button
                          size="sm"
                          disabled={busy}
                          onClick={() => handleDisposition(r, 'ACCEPT')}
                        >
                          Accept & Issue COA
                        </Button>
                        <Button
                          size="sm"
                          variant="danger"
                          disabled={busy}
                          onClick={() => handleDisposition(r, 'QUARANTINE')}
                        >
                          Quarantine
                        </Button>
                      </PermissionGate>
                    )}
                    {r.certificate_number && (
                      <Button size="sm" variant="secondary" onClick={() => handleViewCoa(r)}>
                        View COA ({r.certificate_number})
                      </Button>
                    )}
                  </div>
                )
              }
            ]}
          />
        )}
      </div>

      <div>
        <h3>Active & Historical Quality Holds</h3>
        {holds.length === 0 ? (
          <EmptyState
            title="No quality holds placed"
            description="Rejected or quarantined inspections automatically place operational holds here."
          />
        ) : (
          <DataTable
            rows={holds}
            columns={[
              { key: 'hold_number', label: 'Hold #' },
              { key: 'hold_type', label: 'Type' },
              {
                key: 'product_sku',
                label: 'Product / Batch',
                render: (r) => `${r.product_sku} (${r.batch_number || 'All Batches'})`
              },
              { key: 'held_qty', label: 'Held Qty' },
              { key: 'reason', label: 'Reason' },
              {
                key: 'status',
                label: 'Status',
                render: (r) => <StatusBadge status={r.status} />
              },
              {
                key: 'actions',
                label: 'Governance',
                render: (r) =>
                  r.status === 'ACTIVE' ? (
                    <PermissionGate permission={PERMISSIONS.QUALITY_HOLD_OVERRIDE}>
                      <div className={styles.actionsRow}>
                        <Button
                          size="sm"
                          disabled={busy}
                          onClick={() => handleResolveHold(r, 'RELEASE')}
                        >
                          Release Hold
                        </Button>
                        <Button
                          size="sm"
                          variant="secondary"
                          disabled={busy}
                          onClick={() => handleResolveHold(r, 'OVERRIDE')}
                        >
                          Restricted Override
                        </Button>
                      </div>
                    </PermissionGate>
                  ) : (
                    <span className={styles.muted}>{r.status}</span>
                  )
              }
            ]}
          />
        )}
      </div>
    </div>
  );
}
