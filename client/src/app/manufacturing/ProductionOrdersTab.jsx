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
import { manufacturingService } from '../../services';
import styles from './manufacturing.module.css';

const { DEFAULT_CURRENCY_CODE, MFG_ORDER_PRIORITIES, PERMISSIONS, formatCurrencyDisplay } = shared;

export function ProductionOrdersTab({
  tenantContext,
  orders = [],
  products = [],
  warehouses = [],
  routings = [],
  boms = [],
  currencyCode = DEFAULT_CURRENCY_CODE,
  onRefresh
}) {
  const notify = useNotifications();
  const [busy, setBusy] = useState(false);
  const [selectedOrder, setSelectedOrder] = useState(null);

  const productOptions = products.map((p) => ({ value: p.id, label: `${p.sku} - ${p.name}` }));
  const locationOptions = warehouses
    .filter((w) => w.locationId)
    .map((w) => ({ value: w.locationId, label: `${w.code} - ${w.name}` }));

  const [moForm, setMoForm] = useState({
    productId: '',
    routingId: '',
    bomHeaderId: '',
    sourceLocationId: '',
    destinationLocationId: '',
    plannedQty: '10',
    componentProductId: '',
    componentQty: '20',
    priority: 'NORMAL',
    submitImmediately: true
  });

  async function inspectOrder(orderId) {
    try {
      const detail = await manufacturingService.getProductionOrderById(tenantContext, orderId);
      setSelectedOrder(detail);
    } catch (err) {
      notify.error(err?.message || 'Unable to load manufacturing order details.');
    }
  }

  async function handleCreateOrder(e) {
    e.preventDefault();
    const fgId = moForm.productId || productOptions[0]?.value;
    const compId = moForm.componentProductId || productOptions[1]?.value || fgId;
    const srcLoc = moForm.sourceLocationId || locationOptions[0]?.value;
    const destLoc = moForm.destinationLocationId || locationOptions[0]?.value;
    if (!fgId || !compId || !srcLoc || !destLoc) {
      notify.error('Select products and active warehouse locations first.');
      return;
    }
    setBusy(true);
    try {
      const payload = {
        productId: fgId,
        routingId: moForm.routingId || null,
        bomHeaderId: moForm.bomHeaderId || null,
        sourceLocationId: srcLoc,
        destinationLocationId: destLoc,
        plannedQty: moForm.plannedQty,
        priority: moForm.priority,
        currencyCode,
        submitImmediately: moForm.submitImmediately
      };
      if (!moForm.bomHeaderId) {
        payload.materials = [
          {
            componentProductId: compId,
            plannedQty: moForm.componentQty
          }
        ];
      }
      const created = await manufacturingService.createProductionOrder(tenantContext, payload);
      notify.success(`Production order "${created.moNumber}" created (${created.status}).`);
      setSelectedOrder(created);
      await onRefresh();
    } catch (err) {
      notify.error(err?.message || 'Unable to create manufacturing order.');
    } finally {
      setBusy(false);
    }
  }

  async function handleApproveRelease(order) {
    setBusy(true);
    try {
      const updated = await manufacturingService.decideProductionOrder(tenantContext, order.id, {
        decision: 'APPROVE_AND_RELEASE',
        expectedVersion: order.version
      });
      notify.success(`Released ${updated.moNumber} with inventory reservation check.`);
      setSelectedOrder(updated);
      await onRefresh();
    } catch (err) {
      notify.error(err?.message || 'Unable to release production order.');
    } finally {
      setBusy(false);
    }
  }

  async function handleIssueAll(order) {
    const issueLines = (order.materials || [])
      .filter((m) => Number(m.plannedQty) - Number(m.issuedQty) > 0)
      .map((m) => ({
        materialLineId: m.id,
        quantity: String(Number(m.plannedQty) - Number(m.issuedQty))
      }));
    if (issueLines.length === 0) return;
    setBusy(true);
    try {
      const updated = await manufacturingService.issueMaterials(tenantContext, order.id, {
        lines: issueLines,
        expectedVersion: order.version
      });
      notify.success(`Issued raw materials for ${updated.moNumber} and posted WIP GL journal.`);
      setSelectedOrder(updated);
      await onRefresh();
    } catch (err) {
      notify.error(err?.message || 'Unable to issue materials.');
    } finally {
      setBusy(false);
    }
  }

  async function handleRecordCompletion(order) {
    const rem = Math.max(1, Number(order.plannedQty) - Number(order.completedQty));
    setBusy(true);
    try {
      const updated = await manufacturingService.recordProductionOutput(tenantContext, order.id, {
        outputType: 'FINISHED_GOOD',
        quantity: String(rem),
        wastageQty: '0',
        closeOrder: true,
        expectedVersion: order.version
      });
      notify.success(`Received finished goods and closed ${updated.moNumber}.`);
      setSelectedOrder(updated);
      await onRefresh();
    } catch (err) {
      notify.error(err?.message || 'Unable to record finished goods output.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className={styles.stack}>
      <PermissionGate permission={PERMISSIONS.MFG_ORDER_MANAGE}>
        <form onSubmit={handleCreateOrder} className={styles.stack}>
          <h3>Create Manufacturing Order ({currencyCode})</h3>
          <div className={styles.formGrid}>
            <FormField label="Finished Product" required>
              <SelectInput
                value={moForm.productId || productOptions[0]?.value || ''}
                onChange={(e) => setMoForm((p) => ({ ...p, productId: e.target.value }))}
                options={
                  productOptions.length > 0
                    ? productOptions
                    : [{ value: '', label: 'Add products first' }]
                }
              />
            </FormField>
            <FormField label="Planned Qty" required>
              <TextInput
                type="number"
                step="0.01"
                value={moForm.plannedQty}
                onChange={(e) => setMoForm((p) => ({ ...p, plannedQty: e.target.value }))}
                required
              />
            </FormField>
            <FormField label="Component Product" required>
              <SelectInput
                value={
                  moForm.componentProductId ||
                  productOptions[1]?.value ||
                  productOptions[0]?.value ||
                  ''
                }
                onChange={(e) => setMoForm((p) => ({ ...p, componentProductId: e.target.value }))}
                options={
                  productOptions.length > 0
                    ? productOptions
                    : [{ value: '', label: 'Add products first' }]
                }
              />
            </FormField>
            <FormField label="Component Qty" required>
              <TextInput
                type="number"
                step="0.01"
                value={moForm.componentQty}
                onChange={(e) => setMoForm((p) => ({ ...p, componentQty: e.target.value }))}
                required
              />
            </FormField>
            <FormField label="Warehouse Location" required>
              <SelectInput
                value={moForm.sourceLocationId || locationOptions[0]?.value || ''}
                onChange={(e) =>
                  setMoForm((p) => ({
                    ...p,
                    sourceLocationId: e.target.value,
                    destinationLocationId: e.target.value
                  }))
                }
                options={
                  locationOptions.length > 0
                    ? locationOptions
                    : [{ value: '', label: 'Configure warehouse first' }]
                }
              />
            </FormField>
            <FormField label="Routing">
              <SelectInput
                value={moForm.routingId}
                onChange={(e) => setMoForm((p) => ({ ...p, routingId: e.target.value }))}
                options={[
                  { value: '', label: 'Auto-select default routing' },
                  ...routings.map((r) => ({ value: r.id, label: `${r.routingCode} - ${r.name}` }))
                ]}
              />
            </FormField>
            <FormField label="BOM (Optional)">
              <SelectInput
                value={moForm.bomHeaderId}
                onChange={(e) => setMoForm((p) => ({ ...p, bomHeaderId: e.target.value }))}
                options={[
                  { value: '', label: 'Manual Component Entry' },
                  ...boms
                    .filter((b) => b.activeRevision)
                    .map((b) => ({
                      value: b.id,
                      label: `${b.bomCode}/${b.activeRevision.revisionCode} - ${b.name}`
                    }))
                ]}
              />
            </FormField>
            <FormField label="Priority">
              <SelectInput
                value={moForm.priority}
                onChange={(e) => setMoForm((p) => ({ ...p, priority: e.target.value }))}
                options={MFG_ORDER_PRIORITIES.map((p) => ({ value: p, label: p }))}
              />
            </FormField>
          </div>
          <div className={styles.actionsRow}>
            <Button
              type="submit"
              disabled={busy || productOptions.length === 0 || locationOptions.length === 0}
            >
              Create Production Order
            </Button>
          </div>
        </form>
      </PermissionGate>

      <div>
        <h3>Production Orders ({orders.length})</h3>
        {orders.length === 0 ? (
          <EmptyState
            title="No manufacturing orders yet"
            description="Create a manufacturing order above or convert a Production Suggestion from the MRP tab."
          />
        ) : (
          <DataTable
            columns={[
              { key: 'moNumber', label: 'MO #' },
              { key: 'productSku', label: 'Product' },
              { key: 'plannedQty', label: 'Planned' },
              { key: 'completedQty', label: 'Completed' },
              {
                key: 'totalWipCost',
                label: 'WIP Cost',
                render: (row) =>
                  formatCurrencyDisplay(row.totalWipCost, row.currencyCode || currencyCode)
              },
              {
                key: 'status',
                label: 'Status',
                render: (row) => <StatusBadge status={row.status} />
              },
              {
                key: 'actions',
                label: 'Actions',
                render: (row) => (
                  <Button size="sm" variant="secondary" onClick={() => inspectOrder(row.id)}>
                    Inspect
                  </Button>
                )
              }
            ]}
            rows={orders}
          />
        )}
      </div>

      {selectedOrder ? (
        <div className={styles.detailCard}>
          <div className={styles.actionsRow}>
            <strong>
              {selectedOrder.moNumber} · {selectedOrder.productSku} ({selectedOrder.status})
            </strong>
            <PermissionGate permission={PERMISSIONS.MFG_ORDER_APPROVE}>
              {(selectedOrder.status === 'DRAFT' ||
                selectedOrder.status === 'PENDING_APPROVAL') && (
                <Button
                  size="sm"
                  disabled={busy}
                  onClick={() => handleApproveRelease(selectedOrder)}
                >
                  Approve & Release
                </Button>
              )}
            </PermissionGate>
            <PermissionGate permission={PERMISSIONS.MFG_EXECUTION_POST}>
              {(selectedOrder.status === 'RELEASED' || selectedOrder.status === 'IN_PROGRESS') && (
                <>
                  <Button size="sm" disabled={busy} onClick={() => handleIssueAll(selectedOrder)}>
                    Issue Materials to WIP
                  </Button>
                  <Button
                    size="sm"
                    disabled={busy}
                    onClick={() => handleRecordCompletion(selectedOrder)}
                  >
                    Receive Finished Goods & Close
                  </Button>
                </>
              )}
            </PermissionGate>
          </div>
          <p className={styles.muted}>
            Material Cost: {formatCurrencyDisplay(selectedOrder.actualMaterialCost, currencyCode)} ·
            Overhead: {formatCurrencyDisplay(selectedOrder.actualOverheadCost, currencyCode)} ·
            Scrap: {formatCurrencyDisplay(selectedOrder.scrapCost, currencyCode)}
          </p>
        </div>
      ) : null}
    </div>
  );
}
