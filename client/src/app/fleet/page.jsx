'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import shared from '@platform/shared';
import { MetricCard, RouteAccessGuard, Tabs } from '../../components';
import { useNotifications } from '../../hooks/useNotifications';
import { useOrganization } from '../../hooks/useOrganization';
import { ListWorkspaceTemplate } from '../../layouts';
import { fleetService, warehouseService } from '../../services';
import { DriversTripsTab } from './DriversTripsTab';
import { FuelMaintenanceCostsTab } from './FuelMaintenanceCostsTab';
import { VehiclesComplianceTab } from './VehiclesComplianceTab';
import styles from './fleet.module.css';

const { DEFAULT_CURRENCY_CODE, PERMISSIONS } = shared;

function unwrapList(res, key = null) {
  if (Array.isArray(res)) return res;
  if (key && Array.isArray(res?.[key])) return res[key];
  if (Array.isArray(res?.items)) return res.items;
  if (Array.isArray(res?.data?.items)) return res.data.items;
  if (Array.isArray(res?.data)) return res.data;
  return [];
}

function FleetWorkspaceBody() {
  const { activeOrganization, activeScope } = useOrganization();
  const notify = useNotifications();

  const tenantContext = useMemo(
    () =>
      activeOrganization
        ? {
            organizationId: activeOrganization.id,
            companyId: activeScope?.companyId || null,
            branchId: activeScope?.branchId || null
          }
        : null,
    [activeOrganization, activeScope]
  );

  const currencyCode = activeOrganization?.defaultCurrency || DEFAULT_CURRENCY_CODE;
  const [activeTab, setActiveTab] = useState('vehicles');
  const [overview, setOverview] = useState(null);
  const [warehouses, setWarehouses] = useState([]);
  const [auditEvents, setAuditEvents] = useState([]);

  const refreshAll = useCallback(async () => {
    if (!tenantContext) return;
    try {
      const [ovRes, whRes, audRes] = await Promise.all([
        fleetService.getOverview(tenantContext).catch(() => null),
        warehouseService.listWarehouses(tenantContext).catch(() => []),
        fleetService.listAuditEvents(tenantContext).catch(() => [])
      ]);
      setOverview(ovRes);
      setWarehouses(unwrapList(whRes, 'warehouses'));
      setAuditEvents(unwrapList(audRes));
    } catch (err) {
      notify.error(err?.message || 'Unable to load Fleet Management workspace.');
    }
  }, [tenantContext, notify]);

  useEffect(() => {
    refreshAll();
  }, [refreshAll]);

  const kpis = overview?.kpis || {};
  const vehicles = overview?.vehicles || [];
  const drivers = overview?.drivers || [];
  const trips = overview?.trips || [];

  const tabs = [
    {
      id: 'vehicles',
      label: `Vehicles & Compliance (${vehicles.length})`,
      content: (
        <VehiclesComplianceTab
          tenantContext={tenantContext}
          vehicles={vehicles}
          complianceRules={overview?.complianceRules || []}
          warehouses={warehouses}
          currencyCode={currencyCode}
          onRefresh={refreshAll}
        />
      )
    },
    {
      id: 'drivers-trips',
      label: `Drivers & Trips (${trips.length})`,
      content: (
        <DriversTripsTab
          tenantContext={tenantContext}
          vehicles={vehicles}
          drivers={drivers}
          assignments={overview?.assignments || []}
          trips={trips}
          sensitiveUnmasked={Boolean(kpis.sensitiveFieldsUnmasked)}
          onRefresh={refreshAll}
        />
      )
    },
    {
      id: 'fuel-costs',
      label: `Fuel, Maintenance & Costs`,
      content: (
        <FuelMaintenanceCostsTab
          tenantContext={tenantContext}
          vehicles={vehicles}
          fuelAndExpenses={overview?.fuelAndExpenses || []}
          maintenanceSchedules={overview?.maintenanceSchedules || []}
          utilizationCosts={overview?.utilizationCosts || []}
          auditEvents={auditEvents}
          currencyCode={currencyCode}
          onRefresh={refreshAll}
        />
      )
    }
  ];

  return (
    <ListWorkspaceTemplate
      title="Fleet Management"
      subtitle={`Vehicle registry, jurisdiction compliance, protected driver/location records, trips, fuel & preventive maintenance (${currencyCode})`}
    >
      <div className={styles.stack}>
        <div className={styles.kpiGrid}>
          <MetricCard label="Active Vehicles" value={String(kpis.activeVehicles ?? 0)} />
          <MetricCard label="Active Trips" value={String(kpis.activeTrips ?? 0)} />
          <MetricCard label="Compliance Alerts" value={String(kpis.complianceAlerts ?? 0)} />
          <MetricCard label="Maintenance Due" value={String(kpis.maintenanceDueCount ?? 0)} />
          <MetricCard
            label="Total Fleet Cost"
            value={`${currencyCode} ${kpis.totalFleetCostPkr ?? '0.0000'}`}
          />
        </div>

        <Tabs tabs={tabs} activeTab={activeTab} onChange={setActiveTab} />
      </div>
    </ListWorkspaceTemplate>
  );
}

export default function FleetPage() {
  return (
    <RouteAccessGuard
      anyPermissions={[
        PERMISSIONS.FLEET_FLEET_VIEW,
        PERMISSIONS.FLEET_VEHICLE_MANAGE,
        PERMISSIONS.FLEET_TRIP_MANAGE
      ]}
    >
      <FleetWorkspaceBody />
    </RouteAccessGuard>
  );
}
