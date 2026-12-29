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

const { PERMISSIONS, QM_CHECK_TYPES, QM_INSPECTION_STAGES, QM_SAMPLING_TYPES } = shared;

export function InspectionPlansTab({ tenantContext, plans = [], products = [], onRefresh }) {
  const notify = useNotifications();
  const [busy, setBusy] = useState(false);

  const productOptions = products.map((p) => ({ value: p.id, label: `${p.sku} - ${p.name}` }));

  const [form, setForm] = useState({
    planName: '',
    inspectionStage: 'INCOMING',
    productId: '',
    samplingType: 'FIXED_QTY',
    sampleSizeValue: '5',
    aqlPercent: '0',
    autoHoldOnFail: true,
    checkpointCode: 'DIM-01',
    checkpointName: 'Dimension Tolerance',
    checkType: 'NUMERIC_RANGE',
    minValue: '9.5',
    maxValue: '10.5',
    targetValue: '10.0',
    isCritical: true
  });

  async function handleCreatePlan(e) {
    e.preventDefault();
    if (!tenantContext?.companyId) {
      notify.error('Select a company scope first.');
      return;
    }
    if (!form.planName.trim()) {
      notify.error('Plan name is required.');
      return;
    }
    setBusy(true);
    try {
      const checkpoint = {
        lineNo: 1,
        checkpointCode: form.checkpointCode.trim() || 'CHK-01',
        checkpointName: form.checkpointName.trim() || 'Primary Quality Check',
        checkType: form.checkType,
        isCritical: Boolean(form.isCritical)
      };
      if (form.checkType === 'NUMERIC_RANGE') {
        checkpoint.minValue = form.minValue || '0';
        checkpoint.maxValue = form.maxValue || '100';
        checkpoint.targetValue = form.targetValue || null;
      } else if (form.checkType === 'BOOLEAN_PASS_FAIL') {
        checkpoint.expectedBoolean = true;
      } else {
        checkpoint.acceptableGrades = ['A', 'B'];
      }

      await qualityService.createPlan(tenantContext, {
        companyId: tenantContext.companyId,
        branchId: tenantContext.branchId || null,
        planName: form.planName.trim(),
        inspectionStage: form.inspectionStage,
        productId: form.productId || null,
        samplingType: form.samplingType,
        sampleSizeValue: form.sampleSizeValue,
        aqlPercent: form.aqlPercent,
        autoHoldOnFail: Boolean(form.autoHoldOnFail),
        checkpoints: [checkpoint]
      });

      notify.success('Inspection plan created.');
      setForm((prev) => ({ ...prev, planName: '' }));
      onRefresh?.();
    } catch (err) {
      notify.error(err?.message || 'Unable to create inspection plan.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className={styles.stack}>
      <PermissionGate permission={PERMISSIONS.QUALITY_PLAN_MANAGE}>
        <form onSubmit={handleCreatePlan} className={styles.detailCard}>
          <h3>New Inspection Plan & Checkpoint</h3>
          <div className={styles.formGrid}>
            <FormField label="Plan Name" required>
              <TextInput
                value={form.planName}
                onChange={(e) => setForm((p) => ({ ...p, planName: e.target.value }))}
                placeholder="e.g. Incoming Raw Material QC"
              />
            </FormField>
            <FormField label="Stage" required>
              <SelectInput
                value={form.inspectionStage}
                onChange={(e) => setForm((p) => ({ ...p, inspectionStage: e.target.value }))}
                options={QM_INSPECTION_STAGES.map((s) => ({ value: s, label: s }))}
              />
            </FormField>
            <FormField label="Product (Optional)">
              <SelectInput
                value={form.productId}
                onChange={(e) => setForm((p) => ({ ...p, productId: e.target.value }))}
                options={[{ value: '', label: 'All / Generic Product' }, ...productOptions]}
              />
            </FormField>
            <FormField label="Sampling Method">
              <SelectInput
                value={form.samplingType}
                onChange={(e) => setForm((p) => ({ ...p, samplingType: e.target.value }))}
                options={QM_SAMPLING_TYPES.map((s) => ({ value: s, label: s }))}
              />
            </FormField>
            <FormField label="Sample Size / %">
              <TextInput
                value={form.sampleSizeValue}
                onChange={(e) => setForm((p) => ({ ...p, sampleSizeValue: e.target.value }))}
              />
            </FormField>
            <FormField label="AQL %">
              <TextInput
                value={form.aqlPercent}
                onChange={(e) => setForm((p) => ({ ...p, aqlPercent: e.target.value }))}
              />
            </FormField>
            <FormField label="Checkpoint Code">
              <TextInput
                value={form.checkpointCode}
                onChange={(e) => setForm((p) => ({ ...p, checkpointCode: e.target.value }))}
              />
            </FormField>
            <FormField label="Checkpoint Name">
              <TextInput
                value={form.checkpointName}
                onChange={(e) => setForm((p) => ({ ...p, checkpointName: e.target.value }))}
              />
            </FormField>
            <FormField label="Check Type">
              <SelectInput
                value={form.checkType}
                onChange={(e) => setForm((p) => ({ ...p, checkType: e.target.value }))}
                options={QM_CHECK_TYPES.map((c) => ({ value: c, label: c }))}
              />
            </FormField>
            {form.checkType === 'NUMERIC_RANGE' && (
              <>
                <FormField label="Min Value">
                  <TextInput
                    value={form.minValue}
                    onChange={(e) => setForm((p) => ({ ...p, minValue: e.target.value }))}
                  />
                </FormField>
                <FormField label="Max Value">
                  <TextInput
                    value={form.maxValue}
                    onChange={(e) => setForm((p) => ({ ...p, maxValue: e.target.value }))}
                  />
                </FormField>
              </>
            )}
          </div>
          <div className={styles.actionsRow} style={{ marginTop: '0.75rem' }}>
            <Button type="submit" disabled={busy}>
              Create Inspection Plan
            </Button>
          </div>
        </form>
      </PermissionGate>

      {plans.length === 0 ? (
        <EmptyState
          title="No inspection plans configured"
          description="Create inspection plans with numeric tolerance, boolean, or visual grade checkpoints."
        />
      ) : (
        <DataTable
          rows={plans}
          columns={[
            { key: 'plan_code', label: 'Code' },
            { key: 'plan_name', label: 'Plan Name' },
            { key: 'inspection_stage', label: 'Stage' },
            {
              key: 'product_sku',
              label: 'Product',
              render: (r) =>
                r.product_sku ? `${r.product_sku} - ${r.product_name}` : 'All Products'
            },
            {
              key: 'sampling_type',
              label: 'Sampling',
              render: (r) => `${r.sampling_type} (${r.sample_size_value})`
            },
            { key: 'checkpoint_count', label: 'Checkpoints' },
            {
              key: 'status',
              label: 'Status',
              render: (r) => <StatusBadge status={r.status} />
            }
          ]}
        />
      )}
    </div>
  );
}
