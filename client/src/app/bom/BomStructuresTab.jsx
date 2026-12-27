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
import { bomService } from '../../services';
import styles from './bom.module.css';

const { BOM_ROUNDING_MODES, BOM_TYPES, DEFAULT_CURRENCY_CODE, PERMISSIONS, formatCurrencyDisplay } =
  shared;

export function BomStructuresTab({
  tenantContext,
  boms = [],
  products = [],
  currencyCode = DEFAULT_CURRENCY_CODE,
  onSelectRevisionForExplode,
  onRefresh
}) {
  const notify = useNotifications();
  const [busy, setBusy] = useState(false);
  const [selectedBom, setSelectedBom] = useState(null);

  const productOptions = products.map((p) => ({ value: p.id, label: `${p.sku} - ${p.name}` }));

  const [form, setForm] = useState({
    name: '',
    productId: '',
    bomType: 'STANDARD',
    baseQuantity: '1',
    revisionCode: 'REV-01',
    effectiveFrom: new Date().toISOString().slice(0, 10),
    yieldPct: '100',
    componentProductId: '',
    componentQty: '2',
    scrapFactorPct: '5',
    roundingMode: 'ROUND_4',
    substituteProductId: ''
  });

  async function inspectBom(headerId) {
    try {
      const detail = await bomService.getBomHeaderById(tenantContext, headerId);
      setSelectedBom(detail);
    } catch (err) {
      notify.error(err?.message || 'Unable to inspect BOM details.');
    }
  }

  async function handleCreateBom(e) {
    e.preventDefault();
    const fgId = form.productId || productOptions[0]?.value;
    const compId = form.componentProductId || productOptions[1]?.value || fgId;
    if (!fgId || !compId) {
      notify.error('Select parent and component products first.');
      return;
    }
    setBusy(true);
    try {
      const created = await bomService.createBomHeader(tenantContext, {
        name: form.name,
        productId: fgId,
        bomType: form.bomType,
        baseQuantity: form.baseQuantity,
        currencyCode,
        revisionCode: form.revisionCode,
        effectiveFrom: form.effectiveFrom,
        yieldPct: Number(form.yieldPct || 100),
        submitImmediately: true,
        lines: [
          {
            componentProductId: compId,
            quantity: form.componentQty,
            scrapFactorPct: Number(form.scrapFactorPct || 0),
            roundingMode: form.roundingMode,
            substitutes: form.substituteProductId
              ? [{ substituteProductId: form.substituteProductId, priorityRank: 1 }]
              : []
          }
        ]
      });
      notify.success(`BOM "${created.bomCode}" created (${created.revisions?.[0]?.status}).`);
      setForm((p) => ({ ...p, name: '' }));
      setSelectedBom(created);
      await onRefresh();
    } catch (err) {
      notify.error(err?.message || 'Unable to create BOM.');
    } finally {
      setBusy(false);
    }
  }

  async function handleDecideRevision(rev, decision) {
    setBusy(true);
    try {
      await bomService.decideBomRevision(tenantContext, rev.id, {
        decision,
        expectedVersion: rev.version
      });
      notify.success(`Revision "${rev.revisionCode}" -> ${decision}.`);
      if (selectedBom) await inspectBom(selectedBom.id);
      await onRefresh();
    } catch (err) {
      notify.error(err?.message || 'Unable to update revision decision.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className={styles.stack}>
      <PermissionGate permission={PERMISSIONS.BOM_BOM_MANAGE}>
        <form onSubmit={handleCreateBom} className={styles.stack}>
          <h3>Create Versioned Bill of Materials ({currencyCode})</h3>
          <div className={styles.formGrid}>
            <FormField label="BOM Name" required>
              <TextInput
                value={form.name}
                onChange={(e) => setForm((p) => ({ ...p, name: e.target.value }))}
                placeholder="Steel Panel Assembly Structure"
                required
              />
            </FormField>
            <FormField label="Finished Product" required>
              <SelectInput
                value={form.productId || productOptions[0]?.value || ''}
                onChange={(e) => setForm((p) => ({ ...p, productId: e.target.value }))}
                options={
                  productOptions.length > 0
                    ? productOptions
                    : [{ value: '', label: 'Add products first' }]
                }
              />
            </FormField>
            <FormField label="BOM Type">
              <SelectInput
                value={form.bomType}
                onChange={(e) => setForm((p) => ({ ...p, bomType: e.target.value }))}
                options={BOM_TYPES.map((t) => ({ value: t, label: t }))}
              />
            </FormField>
            <FormField label="Revision Code">
              <TextInput
                value={form.revisionCode}
                onChange={(e) => setForm((p) => ({ ...p, revisionCode: e.target.value }))}
              />
            </FormField>
            <FormField label="Effective From">
              <TextInput
                type="date"
                value={form.effectiveFrom}
                onChange={(e) => setForm((p) => ({ ...p, effectiveFrom: e.target.value }))}
              />
            </FormField>
            <FormField label="Component Product" required>
              <SelectInput
                value={
                  form.componentProductId ||
                  productOptions[1]?.value ||
                  productOptions[0]?.value ||
                  ''
                }
                onChange={(e) => setForm((p) => ({ ...p, componentProductId: e.target.value }))}
                options={
                  productOptions.length > 0
                    ? productOptions
                    : [{ value: '', label: 'Add products first' }]
                }
              />
            </FormField>
            <FormField label="Qty per Base">
              <TextInput
                type="number"
                step="0.01"
                value={form.componentQty}
                onChange={(e) => setForm((p) => ({ ...p, componentQty: e.target.value }))}
              />
            </FormField>
            <FormField label="Scrap %">
              <TextInput
                type="number"
                step="0.1"
                value={form.scrapFactorPct}
                onChange={(e) => setForm((p) => ({ ...p, scrapFactorPct: e.target.value }))}
              />
            </FormField>
            <FormField label="Rounding">
              <SelectInput
                value={form.roundingMode}
                onChange={(e) => setForm((p) => ({ ...p, roundingMode: e.target.value }))}
                options={BOM_ROUNDING_MODES.map((m) => ({ value: m, label: m }))}
              />
            </FormField>
            <FormField label="Alternative Substitute">
              <SelectInput
                value={form.substituteProductId}
                onChange={(e) => setForm((p) => ({ ...p, substituteProductId: e.target.value }))}
                options={[{ value: '', label: 'None' }, ...productOptions]}
              />
            </FormField>
          </div>
          <div className={styles.actionsRow}>
            <Button type="submit" disabled={busy || productOptions.length === 0}>
              Create BOM & Submit Revision
            </Button>
          </div>
        </form>
      </PermissionGate>

      <div>
        <h3>BOM Headers ({boms.length})</h3>
        {boms.length === 0 ? (
          <EmptyState
            title="No Bills of Materials defined yet"
            description="Create a BOM header and engineering revision above."
          />
        ) : (
          <DataTable
            columns={[
              { key: 'bomCode', label: 'BOM Code' },
              { key: 'name', label: 'Name' },
              { key: 'productSku', label: 'Product SKU' },
              { key: 'bomType', label: 'Type' },
              {
                key: 'activeRevision',
                label: 'Active Revision',
                render: (row) => row.activeRevision?.revisionCode || 'None'
              },
              {
                key: 'cost',
                label: 'Est. Unit Cost',
                render: (row) =>
                  row.activeRevision
                    ? formatCurrencyDisplay(row.activeRevision.estimatedUnitCost, currencyCode)
                    : '-'
              },
              {
                key: 'actions',
                label: 'Inspect',
                render: (row) => (
                  <Button size="sm" variant="secondary" onClick={() => inspectBom(row.id)}>
                    Revisions
                  </Button>
                )
              }
            ]}
            rows={boms}
          />
        )}
      </div>

      {selectedBom ? (
        <div className={styles.detailCard}>
          <h3>
            {selectedBom.bomCode} · {selectedBom.name} ({selectedBom.productSku})
          </h3>
          <DataTable
            columns={[
              { key: 'revisionCode', label: 'Revision' },
              { key: 'effectiveFrom', label: 'Effective From' },
              { key: 'effectiveTo', label: 'Effective To', render: (r) => r.effectiveTo || 'Open' },
              {
                key: 'estimatedUnitCost',
                label: 'Rollup Unit Cost',
                render: (r) => formatCurrencyDisplay(r.estimatedUnitCost, currencyCode)
              },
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
                    <PermissionGate permission={PERMISSIONS.BOM_BOM_APPROVE}>
                      {(r.status === 'DRAFT' || r.status === 'PENDING_APPROVAL') && (
                        <Button
                          size="sm"
                          disabled={busy}
                          onClick={() => handleDecideRevision(r, 'APPROVE_AND_ACTIVATE')}
                        >
                          Approve & Activate
                        </Button>
                      )}
                      {r.status === 'ACTIVE' && (
                        <Button
                          size="sm"
                          variant="secondary"
                          disabled={busy}
                          onClick={() => handleDecideRevision(r, 'OBSOLETE')}
                        >
                          Mark Obsolete
                        </Button>
                      )}
                    </PermissionGate>
                    <PermissionGate permission={PERMISSIONS.BOM_BOM_EXPLODE}>
                      {r.status === 'ACTIVE' && (
                        <Button
                          size="sm"
                          variant="secondary"
                          onClick={() => onSelectRevisionForExplode(r)}
                        >
                          Explode
                        </Button>
                      )}
                    </PermissionGate>
                  </div>
                )
              }
            ]}
            rows={selectedBom.revisions || []}
          />
        </div>
      ) : null}
    </div>
  );
}
