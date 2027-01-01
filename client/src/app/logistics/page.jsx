'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import shared from '@platform/shared';
import { MetricCard, RouteAccessGuard, Tabs } from '../../components';
import { useNotifications } from '../../hooks/useNotifications';
import { useOrganization } from '../../hooks/useOrganization';
import { ListWorkspaceTemplate } from '../../layouts';
import { logisticsService, masterDataService, warehouseService } from '../../services';
import { CarriersRoutesTab } from './CarriersRoutesTab';
import { PodReturnsAuditTab } from './PodReturnsAuditTab';
import { ShipmentsTrackingTab } from './ShipmentsTrackingTab';
import styles from './logistics.module.css';

const { DEFAULT_CURRENCY_CODE, PERMISSIONS } = shared;

function unwrapList(res, key = null) {
  if (Array.isArray(res)) return res;
  if (key && Array.isArray(res?.[key])) return res[key];
  if (Array.isArray(res?.items)) return res.items;
  if (Array.isArray(res?.data?.items)) return res.data.items;
  if (Array.isArray(res?.data)) return res.data;
  return [];
}

function LogisticsWorkspaceBody() {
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
  const [activeTab, setActiveTab] = useState('shipments');
  const [overview, setOverview] = useState(null);
  const [carriers, setCarriers] = useState([]);
  const [routes, setRoutes] = useState([]);
  const [shipments, setShipments] = useState([]);
  const [selectedShipment, setSelectedShipment] = useState(null);
  const [auditEvents, setAuditEvents] = useState([]);
  const [products, setProducts] = useState([]);
  const [warehouses, setWarehouses] = useState([]);

  const handleSelectShipment = useCallback(
    async (shipmentId) => {
      if (!tenantContext || !shipmentId) return;
      try {
        const detail = await logisticsService.getShipmentById(tenantContext, shipmentId);
        setSelectedShipment(detail);
      } catch (err) {
        notify.error(err?.message || 'Unable to load shipment details.');
      }
    },
    [tenantContext, notify]
  );

  const refreshAll = useCallback(async () => {
    if (!tenantContext) return;
    try {
      const [ovRes, carRes, rtRes, shRes, audRes, prodRes, whRes] = await Promise.all([
        logisticsService.getOverview(tenantContext).catch(() => null),
        logisticsService.listCarriers(tenantContext).catch(() => []),
        logisticsService.listRoutes(tenantContext).catch(() => []),
        logisticsService.listShipments(tenantContext).catch(() => []),
        logisticsService.listAuditEvents(tenantContext).catch(() => []),
        masterDataService.listProducts(tenantContext).catch(() => []),
        warehouseService.listWarehouses(tenantContext).catch(() => [])
      ]);
      setOverview(ovRes);
      setCarriers(unwrapList(carRes));
      setRoutes(unwrapList(rtRes));
      const shList = unwrapList(shRes);
      setShipments(shList);
      if (shList[0]?.id && !selectedShipment) {
        const detail = await logisticsService
          .getShipmentById(tenantContext, shList[0].id)
          .catch(() => null);
        if (detail) setSelectedShipment(detail);
      }
      setAuditEvents(unwrapList(audRes));
      setProducts(unwrapList(prodRes, 'products'));
      setWarehouses(unwrapList(whRes, 'warehouses'));
    } catch (err) {
      notify.error(err?.message || 'Unable to load Logistics workspace.');
    }
  }, [tenantContext, notify, selectedShipment]);

  useEffect(() => {
    refreshAll();
  }, [refreshAll]);

  const metrics = overview?.metrics || {};
  const tabs = [
    {
      id: 'shipments',
      label: `Shipments & Tracking (${shipments.length})`,
      content: (
        <ShipmentsTrackingTab
          tenantContext={tenantContext}
          shipments={shipments}
          selectedShipment={selectedShipment}
          carriers={carriers}
          routes={routes}
          products={products}
          warehouses={warehouses}
          onSelectShipment={handleSelectShipment}
          onRefresh={refreshAll}
        />
      )
    },
    {
      id: 'carriers',
      label: `Carriers & Routes (${carriers.length})`,
      content: (
        <CarriersRoutesTab
          tenantContext={tenantContext}
          carriers={carriers}
          routes={routes}
          warehouses={warehouses}
          onRefresh={refreshAll}
        />
      )
    },
    {
      id: 'pod',
      label: `POD, Returns & Audit`,
      content: (
        <PodReturnsAuditTab
          tenantContext={tenantContext}
          shipments={shipments}
          auditEvents={auditEvents}
          onRefresh={refreshAll}
        />
      )
    }
  ];

  return (
    <ListWorkspaceTemplate
      title="Logistics & Shipment Tracking"
      subtitle={`Pick/pack fulfillment, carrier framework dispatch, live tracking, POD & failed delivery recovery (${currencyCode})`}
    >
      <div className={styles.stack}>
        <div className={styles.kpiGrid}>
          <MetricCard
            label="Active Carriers"
            value={String(metrics.active_carriers_count ?? carriers.length)}
          />
          <MetricCard label="In Transit" value={String(metrics.in_transit_count ?? 0)} />
          <MetricCard label="Delivered" value={String(metrics.delivered_count ?? 0)} />
          <MetricCard label="Failed Delivery" value={String(metrics.failed_delivery_count ?? 0)} />
          <MetricCard
            label="Total Freight"
            value={`${currencyCode} ${metrics.total_freight_pkr ?? '0.00'}`}
          />
        </div>

        <Tabs tabs={tabs} activeTab={activeTab} onChange={setActiveTab} />
      </div>
    </ListWorkspaceTemplate>
  );
}

export default function LogisticsPage() {
  return (
    <RouteAccessGuard
      anyPermissions={[
        PERMISSIONS.LOGISTICS_LOGISTICS_VIEW,
        PERMISSIONS.LOGISTICS_SHIPMENT_CREATE,
        PERMISSIONS.LOGISTICS_SHIPMENT_DISPATCH
      ]}
    >
      <LogisticsWorkspaceBody />
    </RouteAccessGuard>
  );
}
