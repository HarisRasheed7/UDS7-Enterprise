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
import { taxService } from '../../services';
import styles from './tax.module.css';

const {
  DEFAULT_CURRENCY_CODE,
  PERMISSIONS,
  TAX_DIRECTIONS,
  TAX_EXEMPTION_PARTY_TYPES,
  formatCurrencyDisplay
} = shared;

function statusVariant(status) {
  switch (String(status || '').toUpperCase()) {
    case 'APPROVED':
      return 'success';
    case 'SUBMITTED':
      return 'warning';
    case 'REVOKED':
    case 'EXPIRED':
      return 'danger';
    default:
      return 'neutral';
  }
}

export function ExemptionsCalcTab({
  tenantContext,
  taxCodes = [],
  taxGroups = [],
  exemptions = [],
  currencyCode = DEFAULT_CURRENCY_CODE,
  onRefresh
}) {
  const notify = useNotifications();
  const [busy, setBusy] = useState(false);
  const [previewResult, setPreviewResult] = useState(null);

  const [exForm, setExForm] = useState({
    certificateNumber: '',
    partyType: 'TRANSACTION',
    taxCodeId: '',
    exemptionRatePct: '100',
    effectiveFrom: new Date().toISOString().slice(0, 10),
    reason: ''
  });

  const [calcForm, setCalcForm] = useState({
    transactionDate: new Date().toISOString().slice(0, 10),
    direction: 'OUTPUT_SALE',
    targetType: 'CODE',
    taxCodeId: '',
    taxGroupId: '',
    baseAmount: '1000',
    exemptionId: '',
    sourceDocumentNumber: ''
  });

  async function handleCreateExemption(e) {
    e.preventDefault();
    setBusy(true);
    try {
      await taxService.createExemption(tenantContext, {
        ...exForm,
        taxCodeId: exForm.taxCodeId || null,
        submitImmediately: true
      });
      notify.success(`Exemption "${exForm.certificateNumber}" submitted for approval.`);
      setExForm((p) => ({ ...p, certificateNumber: '', reason: '' }));
      await onRefresh();
    } catch (err) {
      notify.error(err?.message || 'Unable to create tax exemption.');
    } finally {
      setBusy(false);
    }
  }

  async function handleDecideExemption(ex, decision) {
    setBusy(true);
    try {
      await taxService.decideExemption(tenantContext, ex.id, {
        decision,
        expectedVersion: ex.version
      });
      notify.success(`Exemption ${ex.certificateNumber} ${decision.toLowerCase()}d.`);
      await onRefresh();
    } catch (err) {
      notify.error(err?.message || 'Unable to update exemption status.');
    } finally {
      setBusy(false);
    }
  }

  async function handleRunCalculation(persistTransaction) {
    setBusy(true);
    try {
      const payload = {
        transactionDate: calcForm.transactionDate,
        direction: calcForm.direction,
        currencyCode,
        functionalCurrency: currencyCode,
        taxCodeId: calcForm.targetType === 'CODE' ? calcForm.taxCodeId || taxCodes[0]?.id : null,
        taxGroupId:
          calcForm.targetType === 'GROUP' ? calcForm.taxGroupId || taxGroups[0]?.id : null,
        baseAmount: calcForm.baseAmount,
        exemptionId: calcForm.exemptionId || null,
        sourceDocumentNumber: calcForm.sourceDocumentNumber || null,
        persistTransaction
      };
      const res = await taxService.calculateTax(tenantContext, payload);
      setPreviewResult(res);
      if (persistTransaction) {
        notify.success(`Persisted tax transaction ${res?.transaction?.taxTxNumber || ''}.`);
        await onRefresh();
      } else {
        notify.success('Deterministic tax breakdown evaluated.');
      }
    } catch (err) {
      notify.error(err?.message || 'Tax calculation failed.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className={styles.stack}>
      <div className={styles.panelGrid}>
        <PermissionGate permission={PERMISSIONS.FINANCE_TAX_EXEMPTION_MANAGE}>
          <form onSubmit={handleCreateExemption} className={styles.stack}>
            <h3>Register Tax Exemption Certificate</h3>
            <div className={styles.formGrid}>
              <FormField label="Certificate #" required>
                <TextInput
                  value={exForm.certificateNumber}
                  onChange={(e) => setExForm((p) => ({ ...p, certificateNumber: e.target.value }))}
                  placeholder="EX-2026-001"
                  required
                />
              </FormField>
              <FormField label="Party / Scope">
                <SelectInput
                  value={exForm.partyType}
                  onChange={(e) => setExForm((p) => ({ ...p, partyType: e.target.value }))}
                  options={TAX_EXEMPTION_PARTY_TYPES.map((v) => ({ value: v, label: v }))}
                />
              </FormField>
              <FormField label="Tax Code (Optional)">
                <SelectInput
                  value={exForm.taxCodeId}
                  onChange={(e) => setExForm((p) => ({ ...p, taxCodeId: e.target.value }))}
                  options={[
                    { value: '', label: 'All Tax Codes' },
                    ...taxCodes.map((c) => ({ value: c.id, label: c.taxCode }))
                  ]}
                />
              </FormField>
              <FormField label="Exemption %" required>
                <TextInput
                  type="number"
                  step="0.01"
                  value={exForm.exemptionRatePct}
                  onChange={(e) => setExForm((p) => ({ ...p, exemptionRatePct: e.target.value }))}
                  required
                />
              </FormField>
              <FormField label="Effective From" required>
                <TextInput
                  type="date"
                  value={exForm.effectiveFrom}
                  onChange={(e) => setExForm((p) => ({ ...p, effectiveFrom: e.target.value }))}
                  required
                />
              </FormField>
              <FormField label="Reason" required>
                <TextInput
                  value={exForm.reason}
                  onChange={(e) => setExForm((p) => ({ ...p, reason: e.target.value }))}
                  placeholder="Export zero-rated statutory certificate"
                  required
                />
              </FormField>
            </div>
            <div className={styles.actionsRow}>
              <Button type="submit" disabled={busy}>
                Submit Exemption
              </Button>
            </div>
          </form>
        </PermissionGate>

        <div className={styles.stack}>
          <h3>Tax Calculation Workbench</h3>
          <div className={styles.formGrid}>
            <FormField label="Transaction Date" required>
              <TextInput
                type="date"
                value={calcForm.transactionDate}
                onChange={(e) => setCalcForm((p) => ({ ...p, transactionDate: e.target.value }))}
              />
            </FormField>
            <FormField label="Direction">
              <SelectInput
                value={calcForm.direction}
                onChange={(e) => setCalcForm((p) => ({ ...p, direction: e.target.value }))}
                options={TAX_DIRECTIONS.map((v) => ({ value: v, label: v }))}
              />
            </FormField>
            <FormField label="Tax Code">
              <SelectInput
                value={calcForm.taxCodeId || taxCodes[0]?.id || ''}
                onChange={(e) =>
                  setCalcForm((p) => ({ ...p, targetType: 'CODE', taxCodeId: e.target.value }))
                }
                options={
                  taxCodes.length > 0
                    ? taxCodes.map((c) => ({ value: c.id, label: `${c.taxCode} - ${c.name}` }))
                    : [{ value: '', label: 'Create tax code first' }]
                }
              />
            </FormField>
            <FormField label="Base Amount">
              <TextInput
                type="number"
                step="0.01"
                value={calcForm.baseAmount}
                onChange={(e) => setCalcForm((p) => ({ ...p, baseAmount: e.target.value }))}
              />
            </FormField>
            <FormField label="Approved Exemption">
              <SelectInput
                value={calcForm.exemptionId}
                onChange={(e) => setCalcForm((p) => ({ ...p, exemptionId: e.target.value }))}
                options={[
                  { value: '', label: 'None' },
                  ...exemptions
                    .filter((ex) => ex.status === 'APPROVED')
                    .map((ex) => ({
                      value: ex.id,
                      label: `${ex.certificateNumber} (${ex.exemptionRatePct}%)`
                    }))
                ]}
              />
            </FormField>
            <FormField label="Source Ref #">
              <TextInput
                value={calcForm.sourceDocumentNumber}
                onChange={(e) =>
                  setCalcForm((p) => ({ ...p, sourceDocumentNumber: e.target.value }))
                }
                placeholder="INV-2026-001"
              />
            </FormField>
          </div>
          <div className={styles.actionsRow}>
            <Button
              type="button"
              variant="secondary"
              disabled={busy || taxCodes.length === 0}
              onClick={() => handleRunCalculation(false)}
            >
              Preview Breakdown
            </Button>
            <PermissionGate permission={PERMISSIONS.FINANCE_TAX_CALCULATE}>
              <Button
                type="button"
                disabled={busy || taxCodes.length === 0}
                onClick={() => handleRunCalculation(true)}
              >
                Calculate & Save Transaction
              </Button>
            </PermissionGate>
          </div>

          {previewResult && (
            <div className={styles.previewBox}>
              {(() => {
                const d = previewResult.transaction || previewResult;
                return (
                  <p className={styles.muted}>
                    Base: {formatCurrencyDisplay(d.baseAmount, currencyCode)} | Taxable:{' '}
                    {formatCurrencyDisplay(d.taxableAmount, currencyCode)} | Exempt:{' '}
                    {formatCurrencyDisplay(d.exemptAmount, currencyCode)} | Tax:{' '}
                    {formatCurrencyDisplay(d.taxAmount, currencyCode)} | Gross:{' '}
                    {formatCurrencyDisplay(d.grossAmount, currencyCode)}
                  </p>
                );
              })()}
            </div>
          )}
        </div>
      </div>

      <h3>Tax Exemptions ({exemptions.length})</h3>
      {exemptions.length === 0 ? (
        <EmptyState
          title="No tax exemptions"
          description="Register exemption certificates for SoD approval."
        />
      ) : (
        <DataTable
          rows={exemptions}
          columns={[
            { key: 'certificateNumber', label: 'Certificate #' },
            { key: 'partyType', label: 'Scope' },
            { key: 'exemptionRatePct', label: 'Exempt %', render: (r) => `${r.exemptionRatePct}%` },
            { key: 'effectiveFrom', label: 'Effective From' },
            { key: 'reason', label: 'Reason' },
            {
              key: 'status',
              label: 'Status',
              render: (r) => <StatusBadge variant={statusVariant(r.status)}>{r.status}</StatusBadge>
            },
            {
              key: 'actions',
              label: 'Actions',
              render: (r) => (
                <div className={styles.actionsRow}>
                  {['DRAFT', 'SUBMITTED'].includes(r.status) && (
                    <PermissionGate permission={PERMISSIONS.FINANCE_TAX_EXEMPTION_APPROVE}>
                      <Button size="sm" onClick={() => handleDecideExemption(r, 'APPROVE')}>
                        Approve
                      </Button>
                    </PermissionGate>
                  )}
                  {r.status === 'APPROVED' && (
                    <PermissionGate permission={PERMISSIONS.FINANCE_TAX_EXEMPTION_MANAGE}>
                      <Button
                        size="sm"
                        variant="secondary"
                        onClick={() => handleDecideExemption(r, 'REVOKE')}
                      >
                        Revoke
                      </Button>
                    </PermissionGate>
                  )}
                </div>
              )
            }
          ]}
        />
      )}
    </div>
  );
}
