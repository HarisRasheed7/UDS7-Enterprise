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
import { logisticsService } from '../../services';
import styles from './logistics.module.css';

const { PERMISSIONS } = shared;

export function ShipmentsTrackingTab({
  tenantContext,
  shipments = [],
  selectedShipment = null,
  carriers = [],
  routes = [],
  products = [],
  warehouses = [],
  onSelectShipment,
  onRefresh
}) {
  const notify = useNotifications();
  const [busy, setBusy] = useState(false);

  const carrierOptions = carriers.map((c) => ({
    value: c.id,
    label: `${c.carrier_code} - ${c.carrier_name}`
  }));
  const routeOptions = routes.map((r) => ({
    value: r.id,
    label: `${r.route_code} - ${r.destination_zone}`
  }));
  const productOptions = products.map((p) => ({ value: p.id, label: `${p.sku} - ${p.name}` }));
  const locationOptions = warehouses
    .filter((w) => w.locationId)
    .map((w) => ({ value: w.locationId, label: `${w.code} - ${w.name}` }));

  const [form, setForm] = useState({
    productId: '',
    originLocationId: '',
    carrierId: '',
    routeId: '',
    plannedQty: '5',
    scheduledDispatchDate: new Date().toISOString().slice(0, 10),
    destinationAddress: ''
  });

  async function handleCreateShipment(e) {
    e.preventDefault();
    if (!tenantContext?.companyId || !form.productId || !form.originLocationId) {
      notify.error('Select company scope, product, and origin location.');
      return;
    }
    const prod = products.find((p) => p.id === form.productId);
    const uomId = prod?.defaultUomId || prod?.default_uom_id;
    const wh = warehouses.find((w) => w.locationId === form.originLocationId);
    if (!uomId) {
      notify.error('Selected product lacks default UOM.');
      return;
    }
    setBusy(true);
    try {
      const created = await logisticsService.createShipment(tenantContext, {
        companyId: tenantContext.companyId,
        branchId: tenantContext.branchId || null,
        carrierId: form.carrierId || null,
        routeId: form.routeId || null,
        originLocationId: form.originLocationId,
        warehouseId: wh?.id || null,
        scheduledDispatchDate: form.scheduledDispatchDate,
        destinationAddress: form.destinationAddress.trim() || null,
        lines: [
          {
            productId: form.productId,
            uomId,
            plannedQty: form.plannedQty
          }
        ]
      });
      notify.success(`Shipment ${created.shipment_number} created.`);
      onSelectShipment?.(created.id);
      onRefresh?.();
    } catch (err) {
      notify.error(err?.message || 'Unable to create shipment.');
    } finally {
      setBusy(false);
    }
  }

  async function handlePackFull(row) {
    setBusy(true);
    try {
      const detail = await logisticsService.getShipmentById(tenantContext, row.id);
      await logisticsService.pickPackShipment(
        tenantContext,
        row.id,
        {
          stage: 'PACKED',
          lines: (detail.lines || []).map((ln) => ({
            lineId: ln.id,
            pickedQty: ln.planned_qty,
            packedQty: ln.planned_qty
          }))
        },
        { expectedVersion: detail.version }
      );
      notify.success(`Shipment ${row.shipment_number} packed.`);
      onSelectShipment?.(row.id);
      onRefresh?.();
    } catch (err) {
      notify.error(err?.message || 'Unable to pack shipment.');
    } finally {
      setBusy(false);
    }
  }

  async function handleDispatch(row) {
    setBusy(true);
    try {
      await logisticsService.dispatchShipment(
        tenantContext,
        row.id,
        {},
        { expectedVersion: row.version }
      );
      notify.success(`Shipment ${row.shipment_number} dispatched.`);
      onSelectShipment?.(row.id);
      onRefresh?.();
    } catch (err) {
      notify.error(err?.message || 'Unable to dispatch shipment.');
    } finally {
      setBusy(false);
    }
  }

  async function handleRetryCarrier(row) {
    setBusy(true);
    try {
      await logisticsService.retryCarrierDispatch(tenantContext, row.id, {});
      notify.success(`Retried carrier sync on ${row.shipment_number}.`);
      onSelectShipment?.(row.id);
      onRefresh?.();
    } catch (err) {
      notify.error(err?.message || 'Unable to retry carrier dispatch.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className={styles.stack}>
      <PermissionGate permission={PERMISSIONS.LOGISTICS_SHIPMENT_CREATE}>
        <form onSubmit={handleCreateShipment} className={styles.detailCard}>
          <h3>Stage Outbound Shipment</h3>
          <div className={styles.formGrid}>
            <FormField label="Product" required>
              <SelectInput
                value={form.productId}
                onChange={(e) => setForm((p) => ({ ...p, productId: e.target.value }))}
                options={[{ value: '', label: 'Select Product' }, ...productOptions]}
              />
            </FormField>
            <FormField label="Origin Location" required>
              <SelectInput
                value={form.originLocationId}
                onChange={(e) => setForm((p) => ({ ...p, originLocationId: e.target.value }))}
                options={[{ value: '', label: 'Select Origin' }, ...locationOptions]}
              />
            </FormField>
            <FormField label="Carrier">
              <SelectInput
                value={form.carrierId}
                onChange={(e) => setForm((p) => ({ ...p, carrierId: e.target.value }))}
                options={[{ value: '', label: 'Internal / Unassigned' }, ...carrierOptions]}
              />
            </FormField>
            <FormField label="Route">
              <SelectInput
                value={form.routeId}
                onChange={(e) => setForm((p) => ({ ...p, routeId: e.target.value }))}
                options={[{ value: '', label: 'Direct Route' }, ...routeOptions]}
              />
            </FormField>
            <FormField label="Planned Qty" required>
              <TextInput
                value={form.plannedQty}
                onChange={(e) => setForm((p) => ({ ...p, plannedQty: e.target.value }))}
              />
            </FormField>
            <FormField label="Dispatch Date" required>
              <TextInput
                type="date"
                value={form.scheduledDispatchDate}
                onChange={(e) => setForm((p) => ({ ...p, scheduledDispatchDate: e.target.value }))}
              />
            </FormField>
            <FormField label="Destination Address">
              <TextInput
                value={form.destinationAddress}
                onChange={(e) => setForm((p) => ({ ...p, destinationAddress: e.target.value }))}
                placeholder="Gulberg III, Lahore"
              />
            </FormField>
          </div>
          <div className={styles.actionsRow} style={{ marginTop: '0.75rem' }}>
            <Button type="submit" disabled={busy}>
              Create Shipment
            </Button>
            <a
              href={logisticsService.getShipmentsExportUrl()}
              target="_blank"
              rel="noreferrer"
              className={styles.muted}
            >
              Export Shipments CSV
            </a>
          </div>
        </form>
      </PermissionGate>

      <div>
        <h3>Outbound Shipments Queue</h3>
        {shipments.length === 0 ? (
          <EmptyState
            title="No shipments staged yet"
            description="Stage outbound shipments, pack lines, and dispatch to carriers."
          />
        ) : (
          <DataTable
            rows={shipments}
            columns={[
              { key: 'shipment_number', label: 'Shipment #' },
              { key: 'carrier_name', label: 'Carrier', render: (r) => r.carrier_name || 'Direct' },
              {
                key: 'tracking_number',
                label: 'Tracking #',
                render: (r) => r.tracking_number || '-'
              },
              { key: 'shipping_charge_pkr', label: 'Freight (PKR)' },
              { key: 'carrier_sync_status', label: 'Carrier Sync' },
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
                    <Button size="sm" variant="secondary" onClick={() => onSelectShipment?.(r.id)}>
                      Track
                    </Button>
                    {(r.status === 'DRAFT' || r.status === 'PICKING') && (
                      <PermissionGate permission={PERMISSIONS.LOGISTICS_SHIPMENT_PACK}>
                        <Button size="sm" disabled={busy} onClick={() => handlePackFull(r)}>
                          Confirm Packed
                        </Button>
                      </PermissionGate>
                    )}
                    {r.status === 'PACKED' && (
                      <PermissionGate permission={PERMISSIONS.LOGISTICS_SHIPMENT_DISPATCH}>
                        <Button size="sm" disabled={busy} onClick={() => handleDispatch(r)}>
                          Dispatch
                        </Button>
                      </PermissionGate>
                    )}
                    {r.carrier_sync_status === 'FAILED' && (
                      <PermissionGate permission={PERMISSIONS.LOGISTICS_SHIPMENT_DISPATCH}>
                        <Button
                          size="sm"
                          variant="secondary"
                          disabled={busy}
                          onClick={() => handleRetryCarrier(r)}
                        >
                          Retry Carrier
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

      {selectedShipment && (
        <div className={styles.detailCard}>
          <h3>
            Tracking Timeline — {selectedShipment.shipment_number} ({selectedShipment.status})
          </h3>
          <DataTable
            rows={selectedShipment.trackingEvents || []}
            columns={[
              { key: 'event_status', label: 'Status' },
              { key: 'location_label', label: 'Location' },
              { key: 'event_note', label: 'Event Note' }
            ]}
          />
        </div>
      )}
    </div>
  );
}
