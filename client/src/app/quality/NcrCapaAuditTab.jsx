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

const { PERMISSIONS, QM_DEFECT_CATEGORIES, QM_SEVERITIES, QM_CAPA_TYPES } = shared;

export function NcrCapaAuditTab({
  tenantContext,
  ncrs = [],
  capas = [],
  auditEvents = [],
  products = [],
  onRefresh
}) {
  const notify = useNotifications();
  const [busy, setBusy] = useState(false);

  const productOptions = products.map((p) => ({ value: p.id, label: `${p.sku} - ${p.name}` }));

  const [ncrForm, setNcrForm] = useState({
    productId: '',
    defectCategory: 'FUNCTIONAL',
    severity: 'MAJOR',
    affectedQty: '5',
    estimatedCostPkr: '2500.0000',
    problemStatement: ''
  });

  const [capaForm, setCapaForm] = useState({
    ncrId: '',
    actionType: 'CORRECTIVE',
    title: '',
    actionPlan: '',
    dueDate: new Date(Date.now() + 7 * 86400000).toISOString().slice(0, 10)
  });

  async function handleCreateNcr(e) {
    e.preventDefault();
    if (!tenantContext?.companyId || !ncrForm.productId || !ncrForm.problemStatement.trim()) {
      notify.error('Product and problem statement are required.');
      return;
    }
    setBusy(true);
    try {
      await qualityService.createNcr(tenantContext, {
        companyId: tenantContext.companyId,
        branchId: tenantContext.branchId || null,
        productId: ncrForm.productId,
        defectCategory: ncrForm.defectCategory,
        severity: ncrForm.severity,
        affectedQty: ncrForm.affectedQty,
        estimatedCostPkr: ncrForm.estimatedCostPkr,
        problemStatement: ncrForm.problemStatement.trim()
      });
      notify.success('Nonconformance report opened.');
      setNcrForm((p) => ({ ...p, problemStatement: '' }));
      onRefresh?.();
    } catch (err) {
      notify.error(err?.message || 'Unable to create NCR.');
    } finally {
      setBusy(false);
    }
  }

  async function handleCreateCapa(e) {
    e.preventDefault();
    if (!capaForm.ncrId || !capaForm.title.trim() || !capaForm.actionPlan.trim()) {
      notify.error('Select an NCR and provide CAPA title and action plan.');
      return;
    }
    setBusy(true);
    try {
      await qualityService.createCapa(tenantContext, capaForm.ncrId, {
        actionType: capaForm.actionType,
        title: capaForm.title.trim(),
        actionPlan: capaForm.actionPlan.trim(),
        dueDate: capaForm.dueDate
      });
      notify.success('CAPA created and linked to NCR.');
      setCapaForm((p) => ({ ...p, title: '', actionPlan: '' }));
      onRefresh?.();
    } catch (err) {
      notify.error(err?.message || 'Unable to create CAPA.');
    } finally {
      setBusy(false);
    }
  }

  async function handleVerifyCapa(capa) {
    setBusy(true);
    try {
      await qualityService.updateCapa(tenantContext, capa.id, {
        status: 'VERIFIED',
        verificationNotes: 'Effectiveness verified cleanly'
      });
      notify.success(`CAPA ${capa.capa_number} marked VERIFIED.`);
      onRefresh?.();
    } catch (err) {
      notify.error(err?.message || 'Unable to verify CAPA.');
    } finally {
      setBusy(false);
    }
  }

  async function handleCloseNcr(ncr) {
    setBusy(true);
    try {
      await qualityService.updateNcr(tenantContext, ncr.id, {
        status: 'CLOSED',
        rootCause: ncr.root_cause || 'Corrective action verified and contained'
      });
      notify.success(`NCR ${ncr.ncr_number} closed.`);
      onRefresh?.();
    } catch (err) {
      notify.error(err?.message || 'Unable to close NCR.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className={styles.stack}>
      <PermissionGate permission={PERMISSIONS.QUALITY_NCR_CAPA_MANAGE}>
        <div className={styles.panelGrid}>
          <form onSubmit={handleCreateNcr} className={styles.detailCard}>
            <h3>Open Nonconformance Report (NCR)</h3>
            <div className={styles.formGrid}>
              <FormField label="Product" required>
                <SelectInput
                  value={ncrForm.productId}
                  onChange={(e) => setNcrForm((p) => ({ ...p, productId: e.target.value }))}
                  options={[{ value: '', label: 'Select Product' }, ...productOptions]}
                />
              </FormField>
              <FormField label="Category">
                <SelectInput
                  value={ncrForm.defectCategory}
                  onChange={(e) => setNcrForm((p) => ({ ...p, defectCategory: e.target.value }))}
                  options={QM_DEFECT_CATEGORIES.map((c) => ({ value: c, label: c }))}
                />
              </FormField>
              <FormField label="Severity">
                <SelectInput
                  value={ncrForm.severity}
                  onChange={(e) => setNcrForm((p) => ({ ...p, severity: e.target.value }))}
                  options={QM_SEVERITIES.map((s) => ({ value: s, label: s }))}
                />
              </FormField>
              <FormField label="Affected Qty">
                <TextInput
                  value={ncrForm.affectedQty}
                  onChange={(e) => setNcrForm((p) => ({ ...p, affectedQty: e.target.value }))}
                />
              </FormField>
              <FormField label="Est. Cost (PKR)">
                <TextInput
                  value={ncrForm.estimatedCostPkr}
                  onChange={(e) => setNcrForm((p) => ({ ...p, estimatedCostPkr: e.target.value }))}
                />
              </FormField>
              <FormField label="Problem Statement" required>
                <TextInput
                  value={ncrForm.problemStatement}
                  onChange={(e) => setNcrForm((p) => ({ ...p, problemStatement: e.target.value }))}
                  placeholder="Describe nonconformance"
                />
              </FormField>
            </div>
            <div className={styles.actionsRow} style={{ marginTop: '0.75rem' }}>
              <Button type="submit" disabled={busy}>
                Open NCR
              </Button>
            </div>
          </form>

          <form onSubmit={handleCreateCapa} className={styles.detailCard}>
            <h3>Create Corrective / Preventive Action (CAPA)</h3>
            <div className={styles.formGrid}>
              <FormField label="Linked NCR" required>
                <SelectInput
                  value={capaForm.ncrId}
                  onChange={(e) => setCapaForm((p) => ({ ...p, ncrId: e.target.value }))}
                  options={[
                    { value: '', label: 'Select Open NCR' },
                    ...ncrs
                      .filter((n) => n.status !== 'CLOSED' && n.status !== 'CANCELLED')
                      .map((n) => ({
                        value: n.id,
                        label: `${n.ncr_number} (${n.severity})`
                      }))
                  ]}
                />
              </FormField>
              <FormField label="Action Type">
                <SelectInput
                  value={capaForm.actionType}
                  onChange={(e) => setCapaForm((p) => ({ ...p, actionType: e.target.value }))}
                  options={QM_CAPA_TYPES.map((t) => ({ value: t, label: t }))}
                />
              </FormField>
              <FormField label="Due Date" required>
                <TextInput
                  type="date"
                  value={capaForm.dueDate}
                  onChange={(e) => setCapaForm((p) => ({ ...p, dueDate: e.target.value }))}
                />
              </FormField>
              <FormField label="CAPA Title" required>
                <TextInput
                  value={capaForm.title}
                  onChange={(e) => setCapaForm((p) => ({ ...p, title: e.target.value }))}
                  placeholder="Recalibrate supplier gauge"
                />
              </FormField>
              <FormField label="Action Plan" required>
                <TextInput
                  value={capaForm.actionPlan}
                  onChange={(e) => setCapaForm((p) => ({ ...p, actionPlan: e.target.value }))}
                  placeholder="Detailed containment & root fix"
                />
              </FormField>
            </div>
            <div className={styles.actionsRow} style={{ marginTop: '0.75rem' }}>
              <Button type="submit" disabled={busy}>
                Assign CAPA
              </Button>
            </div>
          </form>
        </div>
      </PermissionGate>

      <div>
        <h3>Nonconformance Reports (NCR)</h3>
        {ncrs.length === 0 ? (
          <EmptyState
            title="No NCR records"
            description="Nonconformance reports track defective material root causes and PKR cost impacts."
          />
        ) : (
          <DataTable
            rows={ncrs}
            columns={[
              { key: 'ncr_number', label: 'NCR #' },
              { key: 'defect_category', label: 'Category' },
              { key: 'severity', label: 'Severity' },
              { key: 'product_sku', label: 'Product' },
              { key: 'estimated_cost_pkr', label: 'Est. Cost (PKR)' },
              {
                key: 'status',
                label: 'Status',
                render: (r) => <StatusBadge status={r.status} />
              },
              {
                key: 'actions',
                label: 'Actions',
                render: (r) =>
                  r.status !== 'CLOSED' ? (
                    <PermissionGate permission={PERMISSIONS.QUALITY_NCR_CAPA_MANAGE}>
                      <Button size="sm" disabled={busy} onClick={() => handleCloseNcr(r)}>
                        Close NCR
                      </Button>
                    </PermissionGate>
                  ) : (
                    <span className={styles.muted}>Closed</span>
                  )
              }
            ]}
          />
        )}
      </div>

      <div>
        <h3>CAPA Register</h3>
        {capas.length === 0 ? (
          <EmptyState
            title="No CAPA records"
            description="Assign corrective or preventive actions against open NCRs."
          />
        ) : (
          <DataTable
            rows={capas}
            columns={[
              { key: 'capa_number', label: 'CAPA #' },
              { key: 'ncr_number', label: 'NCR #' },
              { key: 'action_type', label: 'Type' },
              { key: 'title', label: 'Title' },
              { key: 'due_date', label: 'Due Date' },
              {
                key: 'status',
                label: 'Status',
                render: (r) => <StatusBadge status={r.status} />
              },
              {
                key: 'actions',
                label: 'Actions',
                render: (r) =>
                  r.status === 'OPEN' || r.status === 'IN_PROGRESS' ? (
                    <PermissionGate permission={PERMISSIONS.QUALITY_NCR_CAPA_MANAGE}>
                      <Button size="sm" disabled={busy} onClick={() => handleVerifyCapa(r)}>
                        Verify CAPA
                      </Button>
                    </PermissionGate>
                  ) : (
                    <span className={styles.muted}>{r.status}</span>
                  )
              }
            ]}
          />
        )}
      </div>

      <div>
        <h3>Immutable Quality Audit Trail</h3>
        <DataTable
          rows={auditEvents}
          columns={[
            { key: 'sequence_no', label: 'Seq #' },
            { key: 'entity_type', label: 'Entity' },
            { key: 'document_number', label: 'Document #' },
            { key: 'event_type', label: 'Event' },
            { key: 'summary', label: 'Summary' }
          ]}
        />
      </div>
    </div>
  );
}
