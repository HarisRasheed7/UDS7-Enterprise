'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import shared from '@platform/shared';
import { MetricCard, RouteAccessGuard, Tabs } from '../../components';
import { useNotifications } from '../../hooks/useNotifications';
import { useOrganization } from '../../hooks/useOrganization';
import { ListWorkspaceTemplate } from '../../layouts';
import {
  accountingService,
  bomService,
  manufacturingService,
  masterDataService,
  warehouseService
} from '../../services';
import { MrpPlanningTab } from './MrpPlanningTab';
import { ProductionOrdersTab } from './ProductionOrdersTab';
import { WorkCentersRoutingsTab } from './WorkCentersRoutingsTab';
import styles from './manufacturing.module.css';

const { DEFAULT_CURRENCY_CODE, PERMISSIONS, formatCurrencyDisplay } = shared;

function unwrapList(res, key = null) {
  if (Array.isArray(res)) return res;
  if (key && Array.isArray(res?.[key])) return res[key];
  if (Array.isArray(res?.items)) return res.items;
  if (Array.isArray(res?.data?.items)) return res.data.items;
  if (Array.isArray(res?.data)) return res.data;
  return [];
}

function ManufacturingWorkspaceBody() {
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

  const [activeTab, setActiveTab] = useState('orders');
  const [controlSettings, setControlSettings] = useState(null);
  const [workCenters, setWorkCenters] = useState([]);
  const [routings, setRoutings] = useState([]);
  const [orders, setOrders] = useState([]);
  const [mrpRuns, setMrpRuns] = useState([]);
  const [products, setProducts] = useState([]);
  const [warehouses, setWarehouses] = useState([]);
  const [boms, setBoms] = useState([]);
  const [glAccounts, setGlAccounts] = useState([]);
  const [auditEvents, setAuditEvents] = useState([]);

  const refreshAll = useCallback(async () => {
    if (!tenantContext) return;
    try {
      const [ctrlRes, wcRes, rtRes, ordRes, mrpRes, prodRes, whRes, bomRes, glRes, audRes] =
        await Promise.all([
          manufacturingService.getControlSettings(tenantContext).catch(() => null),
          manufacturingService.listWorkCenters(tenantContext).catch(() => []),
          manufacturingService.listRoutings(tenantContext).catch(() => []),
          manufacturingService.listProductionOrders(tenantContext).catch(() => []),
          manufacturingService.listMrpRuns(tenantContext).catch(() => []),
          masterDataService.listProducts(tenantContext).catch(() => []),
          warehouseService.listWarehouses(tenantContext).catch(() => []),
          bomService.listBomHeaders(tenantContext).catch(() => []),
          accountingService.listAccounts(tenantContext).catch(() => []),
          manufacturingService.listMfgAuditEvents(tenantContext).catch(() => [])
        ]);
      setControlSettings(ctrlRes || null);
      setWorkCenters(unwrapList(wcRes));
      setRoutings(unwrapList(rtRes));
      setOrders(unwrapList(ordRes));
      setMrpRuns(unwrapList(mrpRes));
      setProducts(unwrapList(prodRes, 'products'));
      setWarehouses(unwrapList(whRes, 'warehouses'));
      setBoms(unwrapList(bomRes));
      setGlAccounts(unwrapList(glRes));
      setAuditEvents(unwrapList(audRes));
    } catch (err) {
      notify.error(err?.message || 'Unable to load Manufacturing workspace.');
    }
  }, [tenantContext, notify]);

  useEffect(() => {
    refreshAll();
  }, [refreshAll]);

  const kpi = useMemo(() => {
    let activeWip = 0;
    let activeCount = 0;
    for (const o of orders) {
      if (['RELEASED', 'IN_PROGRESS'].includes(o.status)) {
        activeCount += 1;
        activeWip += Number(o.totalWipCost || 0);
      }
    }
    return {
      activeCount,
      activeWip: activeWip.toFixed(4)
    };
  }, [orders]);

  return (
    <ListWorkspaceTemplate
      title="Manufacturing & MRP"
      subtitle="Plan production capacity, reserve raw materials through the Inventory Engine, absorb WIP & overhead into PKR GL accounts, and convert MRP shortages into requisitions or orders."
    >
      <div className={styles.stack}>
        <div className={styles.kpiGrid}>
          <MetricCard label="Active Production Orders" value={String(kpi.activeCount)} />
          <MetricCard
            label="Active Shop-Floor WIP"
            value={formatCurrencyDisplay(kpi.activeWip, currencyCode)}
          />
          <MetricCard label="Work Centers" value={String(workCenters.length)} />
          <MetricCard label="MRP Runs" value={String(mrpRuns.length)} />
        </div>

        <Tabs
          activeId={activeTab}
          onChange={setActiveTab}
          tabs={[
            {
              id: 'orders',
              label: 'Production Orders',
              content: (
                <ProductionOrdersTab
                  tenantContext={tenantContext}
                  orders={orders}
                  products={products}
                  warehouses={warehouses}
                  routings={routings}
                  boms={boms}
                  currencyCode={currencyCode}
                  onRefresh={refreshAll}
                />
              )
            },
            {
              id: 'mrp',
              label: 'MRP & Audit Trail',
              content: (
                <MrpPlanningTab
                  tenantContext={tenantContext}
                  mrpRuns={mrpRuns}
                  warehouses={warehouses}
                  auditEvents={auditEvents}
                  currencyCode={currencyCode}
                  onRefresh={refreshAll}
                />
              )
            },
            {
              id: 'setup',
              label: 'Work Centers, Routings & GL',
              content: (
                <WorkCentersRoutingsTab
                  tenantContext={tenantContext}
                  controlSettings={controlSettings}
                  workCenters={workCenters}
                  routings={routings}
                  products={products}
                  glAccounts={glAccounts}
                  currencyCode={currencyCode}
                  onRefresh={refreshAll}
                />
              )
            }
          ]}
        />
      </div>
    </ListWorkspaceTemplate>
  );
}

export default function ManufacturingPage() {
  return (
    <RouteAccessGuard
      anyPermissions={[
        PERMISSIONS.MFG_MANUFACTURING_VIEW,
        PERMISSIONS.MFG_CONFIG_MANAGE,
        PERMISSIONS.MFG_ORDER_MANAGE,
        PERMISSIONS.MFG_MRP_RUN
      ]}
    >
      <ManufacturingWorkspaceBody />
    </RouteAccessGuard>
  );
}
