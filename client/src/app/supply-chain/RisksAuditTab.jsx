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

const { PERMISSIONS, SCM_RISK_SEVERITIES, SCM_RISK_TYPES } = shared;

export function RisksAuditTab({ tenantContext, risks = [], auditEvents = [], onRefresh }) {
  const notify = useNotifications();
  const [busy, setBusy] = useState(false);

  const [form, setForm] = useState({
    riskType: 'SINGLE_SOURCE',
    severity: 'HIGH',
    title: '',
    description: '',
    estimatedExposurePkr: '25000.0000'
  });

  async function handleScan() {
    if (!tenantContext?.companyId) {
      notify.error('Select company scope first.');
      return;
    }
    setBusy(true);
    try {
      const res = await scmService.scanSupplyRisks(tenantContext, {
        companyId: tenantContext.companyId,
        branchId: tenantContext.branchId || null
      });
      notify.success(
        `Risk scan detected ${res.detectedCount} alert(s), created ${res.createdCount} risk(s).`
      );
      onRefresh?.();
    } catch (err) {
      notify.error(err?.message || 'Unable to run risk scan.');
    } finally {
      setBusy(false);
    }
  }

  async function handleCreateRisk(e) {
    e.preventDefault();
    if (!tenantContext?.companyId || !form.title.trim() || !form.description.trim()) {
      notify.error('Title and description are required.');
      return;
    }
    setBusy(true);
    try {
      await scmService.createSupplyRisk(tenantContext, {
        companyId: tenantContext.companyId,
        branchId: tenantContext.branchId || null,
        riskType: form.riskType,
        severity: form.severity,
        title: form.title.trim(),
        description: form.description.trim(),
        estimatedExposurePkr: form.estimatedExposurePkr
      });
      notify.success('Supply risk logged.');
      setForm((p) => ({ ...p, title: '', description: '' }));
      onRefresh?.();
    } catch (err) {
      notify.error(err?.message || 'Unable to create risk.');
    } finally {
      setBusy(false);
    }
  }

  async function handleMitigate(risk) {
    setBusy(true);
    try {
      await scmService.updateSupplyRisk(
        tenantContext,
        risk.id,
        {
          status: 'MITIGATED',
          mitigationPlan: 'Alternate safety buffer and secondary vendor activated'
        },
        { expectedVersion: risk.version }
      );
      notify.success(`Risk ${risk.risk_number} marked MITIGATED.`);
      onRefresh?.();
    } catch (err) {
      notify.error(err?.message || 'Unable to update risk.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className={styles.stack}>
      <PermissionGate permission={PERMISSIONS.SCM_RISK_MANAGE}>
        <form onSubmit={handleCreateRisk} className={styles.detailCard}>
          <div className={styles.actionsRow} style={{ justifyContent: 'space-between' }}>
            <h3>Supply Chain Risk Register & Exception Scanner</h3>
            <Button type="button" variant="secondary" disabled={busy} onClick={handleScan}>
              Run Automated Risk Scan
            </Button>
          </div>
          <div className={styles.formGrid} style={{ marginTop: '0.75rem' }}>
            <FormField label="Risk Type">
              <SelectInput
                value={form.riskType}
                onChange={(e) => setForm((p) => ({ ...p, riskType: e.target.value }))}
                options={SCM_RISK_TYPES.map((t) => ({ value: t, label: t }))}
              />
            </FormField>
            <FormField label="Severity">
              <SelectInput
                value={form.severity}
                onChange={(e) => setForm((p) => ({ ...p, severity: e.target.value }))}
                options={SCM_RISK_SEVERITIES.map((s) => ({ value: s, label: s }))}
              />
            </FormField>
            <FormField label="Exposure (PKR)">
              <TextInput
                value={form.estimatedExposurePkr}
                onChange={(e) => setForm((p) => ({ ...p, estimatedExposurePkr: e.target.value }))}
              />
            </FormField>
            <FormField label="Title" required>
              <TextInput
                value={form.title}
                onChange={(e) => setForm((p) => ({ ...p, title: e.target.value }))}
                placeholder="Single-source API shortage"
              />
            </FormField>
            <FormField label="Description" required>
              <TextInput
                value={form.description}
                onChange={(e) => setForm((p) => ({ ...p, description: e.target.value }))}
                placeholder="Mitigation plan notes"
              />
            </FormField>
          </div>
          <div className={styles.actionsRow} style={{ marginTop: '0.75rem' }}>
            <Button type="submit" disabled={busy}>
              Log Supply Risk
            </Button>
          </div>
        </form>
      </PermissionGate>

      <div>
        <h3>Active & Mitigated Supply Risks</h3>
        {risks.length === 0 ? (
          <EmptyState
            title="No supply chain risks logged"
            description="Run an automated scan or register manual supply disruption alerts."
          />
        ) : (
          <DataTable
            rows={risks}
            columns={[
              { key: 'risk_number', label: 'Risk #' },
              { key: 'risk_type', label: 'Type' },
              { key: 'severity', label: 'Severity' },
              { key: 'title', label: 'Title' },
              { key: 'estimated_exposure_pkr', label: 'Exposure (PKR)' },
              {
                key: 'status',
                label: 'Status',
                render: (r) => <StatusBadge status={r.status} />
              },
              {
                key: 'actions',
                label: 'Actions',
                render: (r) =>
                  r.status === 'OPEN' || r.status === 'MITIGATING' ? (
                    <PermissionGate permission={PERMISSIONS.SCM_RISK_MANAGE}>
                      <Button size="sm" disabled={busy} onClick={() => handleMitigate(r)}>
                        Mark Mitigated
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
        <h3>Immutable Supply Chain Audit Trail</h3>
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
