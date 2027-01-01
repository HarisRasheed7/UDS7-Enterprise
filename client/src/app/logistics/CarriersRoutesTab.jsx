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

const { LOG_CARRIER_TYPES, PERMISSIONS } = shared;

export function CarriersRoutesTab({
  tenantContext,
  carriers = [],
  routes = [],
  warehouses = [],
  onRefresh
}) {
  const notify = useNotifications();
  const [busy, setBusy] = useState(false);

  const locationOptions = warehouses
    .filter((w) => w.locationId)
    .map((w) => ({ value: w.locationId, label: `${w.code} - ${w.name}` }));

  const [carrierForm, setCarrierForm] = useState({
    carrierCode: '',
    carrierName: '',
    carrierType: 'COURIER',
    integrationConnectorKey: 'carrier.tcs.pk',
    defaultChargePkr: '350.0000'
  });

  const [routeForm, setRouteForm] = useState({
    routeCode: '',
    routeName: '',
    originLocationId: '',
    destinationZone: '',
    distanceKm: '280',
    baseRatePkr: '500.0000'
  });

  async function handleCreateCarrier(e) {
    e.preventDefault();
    if (!carrierForm.carrierCode.trim() || !carrierForm.carrierName.trim()) {
      notify.error('Carrier code and name are required.');
      return;
    }
    setBusy(true);
    try {
      await logisticsService.createCarrier(tenantContext, {
        carrierCode: carrierForm.carrierCode.trim(),
        carrierName: carrierForm.carrierName.trim(),
        carrierType: carrierForm.carrierType,
        integrationConnectorKey: carrierForm.integrationConnectorKey.trim() || null,
        defaultChargePkr: carrierForm.defaultChargePkr
      });
      notify.success('Carrier configured.');
      setCarrierForm((p) => ({ ...p, carrierCode: '', carrierName: '' }));
      onRefresh?.();
    } catch (err) {
      notify.error(err?.message || 'Unable to create carrier.');
    } finally {
      setBusy(false);
    }
  }

  async function handleCreateRoute(e) {
    e.preventDefault();
    if (
      !routeForm.routeCode.trim() ||
      !routeForm.originLocationId ||
      !routeForm.destinationZone.trim()
    ) {
      notify.error('Route code, origin, and destination zone are required.');
      return;
    }
    setBusy(true);
    try {
      await logisticsService.createRoute(tenantContext, {
        routeCode: routeForm.routeCode.trim(),
        routeName: routeForm.routeName.trim() || routeForm.destinationZone.trim(),
        originLocationId: routeForm.originLocationId,
        destinationZone: routeForm.destinationZone.trim(),
        distanceKm: routeForm.distanceKm,
        baseRatePkr: routeForm.baseRatePkr
      });
      notify.success('Delivery route added.');
      setRouteForm((p) => ({ ...p, routeCode: '', routeName: '', destinationZone: '' }));
      onRefresh?.();
    } catch (err) {
      notify.error(err?.message || 'Unable to create route.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className={styles.stack}>
      <div className={styles.panelGrid}>
        <PermissionGate permission={PERMISSIONS.LOGISTICS_CARRIER_MANAGE}>
          <form onSubmit={handleCreateCarrier} className={styles.detailCard}>
            <h3>Register Carrier (Connector-Key Integration)</h3>
            <div className={styles.formGrid}>
              <FormField label="Carrier Code" required>
                <TextInput
                  value={carrierForm.carrierCode}
                  onChange={(e) => setCarrierForm((p) => ({ ...p, carrierCode: e.target.value }))}
                  placeholder="TCS-EXP"
                />
              </FormField>
              <FormField label="Carrier Name" required>
                <TextInput
                  value={carrierForm.carrierName}
                  onChange={(e) => setCarrierForm((p) => ({ ...p, carrierName: e.target.value }))}
                  placeholder="TCS Express Logistics"
                />
              </FormField>
              <FormField label="Type">
                <SelectInput
                  value={carrierForm.carrierType}
                  onChange={(e) => setCarrierForm((p) => ({ ...p, carrierType: e.target.value }))}
                  options={LOG_CARRIER_TYPES.map((t) => ({ value: t, label: t }))}
                />
              </FormField>
              <FormField label="Connector Key">
                <TextInput
                  value={carrierForm.integrationConnectorKey}
                  onChange={(e) =>
                    setCarrierForm((p) => ({ ...p, integrationConnectorKey: e.target.value }))
                  }
                />
              </FormField>
              <FormField label="Default Charge (PKR)">
                <TextInput
                  value={carrierForm.defaultChargePkr}
                  onChange={(e) =>
                    setCarrierForm((p) => ({ ...p, defaultChargePkr: e.target.value }))
                  }
                />
              </FormField>
            </div>
            <div className={styles.actionsRow} style={{ marginTop: '0.75rem' }}>
              <Button type="submit" disabled={busy}>
                Save Carrier
              </Button>
            </div>
          </form>

          <form onSubmit={handleCreateRoute} className={styles.detailCard}>
            <h3>Define Delivery Route</h3>
            <div className={styles.formGrid}>
              <FormField label="Route Code" required>
                <TextInput
                  value={routeForm.routeCode}
                  onChange={(e) => setRouteForm((p) => ({ ...p, routeCode: e.target.value }))}
                  placeholder="RT-KHI-LHR"
                />
              </FormField>
              <FormField label="Route Name">
                <TextInput
                  value={routeForm.routeName}
                  onChange={(e) => setRouteForm((p) => ({ ...p, routeName: e.target.value }))}
                  placeholder="Karachi-Lahore Express Corridor"
                />
              </FormField>
              <FormField label="Origin Location" required>
                <SelectInput
                  value={routeForm.originLocationId}
                  onChange={(e) =>
                    setRouteForm((p) => ({ ...p, originLocationId: e.target.value }))
                  }
                  options={[{ value: '', label: 'Select Origin' }, ...locationOptions]}
                />
              </FormField>
              <FormField label="Destination Zone" required>
                <TextInput
                  value={routeForm.destinationZone}
                  onChange={(e) => setRouteForm((p) => ({ ...p, destinationZone: e.target.value }))}
                  placeholder="Punjab North"
                />
              </FormField>
              <FormField label="Distance (km)">
                <TextInput
                  value={routeForm.distanceKm}
                  onChange={(e) => setRouteForm((p) => ({ ...p, distanceKm: e.target.value }))}
                />
              </FormField>
              <FormField label="Base Rate (PKR)">
                <TextInput
                  value={routeForm.baseRatePkr}
                  onChange={(e) => setRouteForm((p) => ({ ...p, baseRatePkr: e.target.value }))}
                />
              </FormField>
            </div>
            <div className={styles.actionsRow} style={{ marginTop: '0.75rem' }}>
              <Button type="submit" disabled={busy}>
                Save Route
              </Button>
            </div>
          </form>
        </PermissionGate>
      </div>

      <div>
        <h3>Configured Carriers</h3>
        {carriers.length === 0 ? (
          <EmptyState
            title="No carriers registered"
            description="Register carriers using framework connector keys."
          />
        ) : (
          <DataTable
            rows={carriers}
            columns={[
              { key: 'carrier_code', label: 'Code' },
              { key: 'carrier_name', label: 'Name' },
              { key: 'carrier_type', label: 'Type' },
              { key: 'integration_connector_key', label: 'Connector Key' },
              { key: 'default_charge_pkr', label: 'Base Charge (PKR)' },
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
        <h3>Delivery Routes</h3>
        {routes.length === 0 ? (
          <EmptyState
            title="No routes defined"
            description="Define transit zones and lane rates in PKR."
          />
        ) : (
          <DataTable
            rows={routes}
            columns={[
              { key: 'route_code', label: 'Code' },
              { key: 'route_name', label: 'Route' },
              { key: 'origin_location_code', label: 'Origin' },
              { key: 'destination_zone', label: 'Zone' },
              { key: 'base_rate_pkr', label: 'Base Rate (PKR)' },
              {
                key: 'status',
                label: 'Status',
                render: (r) => <StatusBadge status={r.status} />
              }
            ]}
          />
        )}
      </div>
    </div>
  );
}
