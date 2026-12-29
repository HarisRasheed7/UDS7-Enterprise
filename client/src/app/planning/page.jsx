'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import shared from '@platform/shared';
import { MetricCard, RouteAccessGuard, Tabs } from '../../components';
import { useNotifications } from '../../hooks/useNotifications';
import { useOrganization } from '../../hooks/useOrganization';
import { ListWorkspaceTemplate } from '../../layouts';
import {
  manufacturingService,
  masterDataService,
  productionPlanningService,
  warehouseService
} from '../../services';
import { DemandCapacityTab } from './DemandCapacityTab';
import { SchedulesBottlenecksTab } from './SchedulesBottlenecksTab';
import styles from './planning.module.css';

const { DEFAULT_CURRENCY_CODE, PERMISSIONS } = shared;

function unwrapList(res, key = null) {
  if (Array.isArray(res)) return res;
  if (key && Array.isArray(res?.[key])) return res[key];
  if (Array.isArray(res?.items)) return res.items;
  if (Array.isArray(res?.data?.items)) return res.data.items;
  if (Array.isArray(res?.data)) return res.data;
  return [];
}

function PlanningWorkspaceBody() {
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

  const [activeTab, setActiveTab] = useState('schedules');
  const [demandPlans, setDemandPlans] = useState([]);
  const [capacityCalendars, setCapacityCalendars] = useState([]);
  const [schedules, setSchedules] = useState([]);
  const [workCenters, setWorkCenters] = useState([]);
  const [products, setProducts] = useState([]);
  const [warehouses, setWarehouses] = useState([]);
  const [auditEvents, setAuditEvents] = useState([]);

  const refreshAll = useCallback(async () => {
    if (!tenantContext) return;
    try {
      const [dmdRes, calRes, schRes, wcRes, prodRes, whRes, audRes] = await Promise.all([
        productionPlanningService.listDemandPlans(tenantContext).catch(() => []),
        productionPlanningService.listCapacityCalendars(tenantContext).catch(() => []),
        productionPlanningService.listSchedules(tenantContext).catch(() => []),
        manufacturingService.listWorkCenters(tenantContext).catch(() => []),
        masterDataService.listProducts(tenantContext).catch(() => []),
        warehouseService.listWarehouses(tenantContext).catch(() => []),
        productionPlanningService.listPlanningAuditEvents(tenantContext).catch(() => [])
      ]);
      setDemandPlans(unwrapList(dmdRes));
      setCapacityCalendars(unwrapList(calRes));
      setSchedules(unwrapList(schRes));
      setWorkCenters(unwrapList(wcRes));
      setProducts(unwrapList(prodRes, 'products'));
      setWarehouses(unwrapList(whRes, 'warehouses'));
      setAuditEvents(unwrapList(audRes));
    } catch (err) {
      notify.error(err?.message || 'Unable to load Production Planning workspace.');
    }
  }, [tenantContext, notify]);

  useEffect(() => {
    refreshAll();
  }, [refreshAll]);

  const totalBottlenecks = useMemo(
    () => schedules.reduce((acc, s) => acc + Number(s.totalBottleneckCount || 0), 0),
    [schedules]
  );

  return (
    <ListWorkspaceTemplate
      title="Production Planning & Finite Scheduling"
      subtitle="Model work-center shift capacity, sequence prioritized demand without altering committed inventory, spot bottlenecks early, and release approved planned orders into Manufacturing."
    >
      <div className={styles.stack}>
        <div className={styles.kpiGrid}>
          <MetricCard label="Active Demand Plans" value={String(demandPlans.length)} />
          <MetricCard label="Production Schedules" value={String(schedules.length)} />
          <MetricCard label="Bottleneck Alerts" value={String(totalBottlenecks)} />
          <MetricCard label="Capacity Overrides" value={String(capacityCalendars.length)} />
        </div>

        <Tabs
          activeId={activeTab}
          onChange={setActiveTab}
          tabs={[
            {
              id: 'schedules',
              label: 'Schedules & Bottlenecks',
              content: (
                <SchedulesBottlenecksTab
                  tenantContext={tenantContext}
                  schedules={schedules}
                  auditEvents={auditEvents}
                  currencyCode={currencyCode}
                  onRefresh={refreshAll}
                />
              )
            },
            {
              id: 'demand',
              label: 'Demand & Capacity Calendars',
              content: (
                <DemandCapacityTab
                  tenantContext={tenantContext}
                  demandPlans={demandPlans}
                  capacityCalendars={capacityCalendars}
                  workCenters={workCenters}
                  products={products}
                  warehouses={warehouses}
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

export default function PlanningPage() {
  return (
    <RouteAccessGuard
      anyPermissions={[
        PERMISSIONS.PLANNING_SCHEDULE_VIEW,
        PERMISSIONS.PLANNING_SCHEDULE_MANAGE,
        PERMISSIONS.PLANNING_SCHEDULE_APPROVE
      ]}
    >
      <PlanningWorkspaceBody />
    </RouteAccessGuard>
  );
}
