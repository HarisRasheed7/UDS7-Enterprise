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
  TextInput
} from '../../components';
import { useNotifications } from '../../hooks/useNotifications';
import { bomService } from '../../services';
import styles from './bom.module.css';

const { DEFAULT_CURRENCY_CODE, PERMISSIONS, formatCurrencyDisplay } = shared;

export function BomExplosionTab({
  tenantContext,
  boms = [],
  warehouses = [],
  auditEvents = [],
  initialRevisionId = '',
  currencyCode = DEFAULT_CURRENCY_CODE
}) {
  const notify = useNotifications();
  const [busy, setBusy] = useState(false);
  const [explosion, setExplosion] = useState(null);

  const activeRevisions = boms
    .filter((b) => b.activeRevision)
    .map((b) => ({
      value: b.activeRevision.id,
      label: `${b.bomCode}/${b.activeRevision.revisionCode} - ${b.productSku || b.name}`
    }));

  const locationOptions = warehouses
    .filter((w) => w.locationId)
    .map((w) => ({ value: w.locationId, label: `${w.code} - ${w.name}` }));

  const [revisionId, setRevisionId] = useState(initialRevisionId || '');
  const [quantity, setQuantity] = useState('10');
  const [effectiveDate, setEffectiveDate] = useState(new Date().toISOString().slice(0, 10));
  const [locationId, setLocationId] = useState('');

  async function handleExplode(e) {
    e.preventDefault();
    const targetRev = revisionId || initialRevisionId || activeRevisions[0]?.value;
    if (!targetRev) {
      notify.error('Activate a BOM revision before running explosion.');
      return;
    }
    setBusy(true);
    try {
      const res = await bomService.explodeBomRevision(tenantContext, targetRev, {
        quantity,
        effectiveDate,
        locationId: locationId || null
      });
      setExplosion(res);
      notify.success(
        `Exploded ${res.bomCode}/${res.revisionCode}: PKR ${res.estimatedTotalCost} total cost.`
      );
    } catch (err) {
      notify.error(err?.message || 'Unable to explode BOM revision.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className={styles.stack}>
      <PermissionGate permission={PERMISSIONS.BOM_BOM_EXPLODE}>
        <form onSubmit={handleExplode} className={styles.stack}>
          <h3>Multi-Level BOM Explosion & Shortage Check</h3>
          <div className={styles.formGrid}>
            <FormField label="Active BOM Revision" required>
              <SelectInput
                value={revisionId || initialRevisionId || activeRevisions[0]?.value || ''}
                onChange={(e) => setRevisionId(e.target.value)}
                options={
                  activeRevisions.length > 0
                    ? activeRevisions
                    : [{ value: '', label: 'Activate a BOM revision first' }]
                }
              />
            </FormField>
            <FormField label="Target Production Qty" required>
              <TextInput
                type="number"
                step="0.01"
                value={quantity}
                onChange={(e) => setQuantity(e.target.value)}
                required
              />
            </FormField>
            <FormField label="Effective Date" required>
              <TextInput
                type="date"
                value={effectiveDate}
                onChange={(e) => setEffectiveDate(e.target.value)}
                required
              />
            </FormField>
            <FormField label="Warehouse Stock Scope">
              <SelectInput
                value={locationId}
                onChange={(e) => setLocationId(e.target.value)}
                options={[{ value: '', label: 'All Organization Stock' }, ...locationOptions]}
              />
            </FormField>
          </div>
          <div className={styles.actionsRow}>
            <Button type="submit" disabled={busy || activeRevisions.length === 0}>
              Run Multi-Level Explosion
            </Button>
          </div>
        </form>
      </PermissionGate>

      {explosion ? (
        <div className={styles.stack}>
          <div className={styles.detailCard}>
            <strong>
              {explosion.bomCode}/{explosion.revisionCode} · Target {explosion.targetQuantity} ·
              Unit Cost: {formatCurrencyDisplay(explosion.estimatedUnitCost, currencyCode)} · Total:{' '}
              {formatCurrencyDisplay(explosion.estimatedTotalCost, currencyCode)}
            </strong>
          </div>
          <DataTable
            columns={[
              { key: 'componentSku', label: 'Component SKU' },
              { key: 'componentName', label: 'Component Name' },
              { key: 'requiredQty', label: 'Required Qty' },
              { key: 'availableQty', label: 'Available' },
              { key: 'shortageQty', label: 'Shortage' },
              {
                key: 'estimatedTotalCost',
                label: 'Cost',
                render: (row) => formatCurrencyDisplay(row.estimatedTotalCost, currencyCode)
              },
              {
                key: 'substitutes',
                label: 'Substitutes',
                render: (row) =>
                  (row.substitutes || []).length > 0
                    ? row.substitutes
                        .map((s) => `${s.substituteSku || 'ALT'} (${s.availableQty})`)
                        .join(', ')
                    : '-'
              }
            ]}
            rows={explosion.consolidatedComponents || []}
          />
        </div>
      ) : null}

      <div>
        <h3>BOM Engineering Audit Trail ({auditEvents.length})</h3>
        {auditEvents.length === 0 ? (
          <EmptyState
            title="No BOM audit events yet"
            description="Header creations, revision approvals, obsoletions, explosions, and CSV exports are recorded here immutably."
          />
        ) : (
          <DataTable
            columns={[
              { key: 'documentNumber', label: 'Document #' },
              { key: 'eventType', label: 'Event' },
              { key: 'summary', label: 'Summary' }
            ]}
            rows={auditEvents.slice(0, 20)}
          />
        )}
      </div>
    </div>
  );
}
