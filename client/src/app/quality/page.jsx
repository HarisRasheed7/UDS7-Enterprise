'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import shared from '@platform/shared';
import { MetricCard, RouteAccessGuard, Tabs } from '../../components';
import { useNotifications } from '../../hooks/useNotifications';
import { useOrganization } from '../../hooks/useOrganization';
import { ListWorkspaceTemplate } from '../../layouts';
import { masterDataService, qualityService, warehouseService } from '../../services';
import { InspectionPlansTab } from './InspectionPlansTab';
import { InspectionsHoldsTab } from './InspectionsHoldsTab';
import { NcrCapaAuditTab } from './NcrCapaAuditTab';
import styles from './quality.module.css';

const { DEFAULT_CURRENCY_CODE, PERMISSIONS } = shared;

function unwrapList(res, key = null) {
  if (Array.isArray(res)) return res;
  if (key && Array.isArray(res?.[key])) return res[key];
  if (Array.isArray(res?.items)) return res.items;
  if (Array.isArray(res?.data?.items)) return res.data.items;
  if (Array.isArray(res?.data)) return res.data;
  return [];
}

function QualityWorkspaceBody() {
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
  const [activeTab, setActiveTab] = useState('inspections');
  const [overview, setOverview] = useState(null);
  const [plans, setPlans] = useState([]);
  const [inspections, setInspections] = useState([]);
  const [holds, setHolds] = useState([]);
  const [ncrs, setNcrs] = useState([]);
  const [capas, setCapas] = useState([]);
  const [auditEvents, setAuditEvents] = useState([]);
  const [products, setProducts] = useState([]);
  const [warehouses, setWarehouses] = useState([]);

  const refreshAll = useCallback(async () => {
    if (!tenantContext) return;
    try {
      const [ovRes, planRes, inspRes, holdRes, ncrRes, capaRes, audRes, prodRes, whRes] =
        await Promise.all([
          qualityService.getOverview(tenantContext).catch(() => null),
          qualityService.listPlans(tenantContext).catch(() => []),
          qualityService.listInspections(tenantContext).catch(() => []),
          qualityService.listQualityHolds(tenantContext).catch(() => []),
          qualityService.listNcrs(tenantContext).catch(() => []),
          qualityService.listCapas(tenantContext).catch(() => []),
          qualityService.listAuditEvents(tenantContext).catch(() => []),
          masterDataService.listProducts(tenantContext).catch(() => []),
          warehouseService.listWarehouses(tenantContext).catch(() => [])
        ]);
      setOverview(ovRes);
      setPlans(unwrapList(planRes));
      setInspections(unwrapList(inspRes));
      setHolds(unwrapList(holdRes));
      setNcrs(unwrapList(ncrRes));
      setCapas(unwrapList(capaRes));
      setAuditEvents(unwrapList(audRes));
      setProducts(unwrapList(prodRes, 'products'));
      setWarehouses(unwrapList(whRes, 'warehouses'));
    } catch (err) {
      notify.error(err?.message || 'Unable to load Quality Management workspace.');
    }
  }, [tenantContext, notify]);

  useEffect(() => {
    refreshAll();
  }, [refreshAll]);

  const metrics = overview?.metrics || {};
  const tabs = [
    {
      id: 'inspections',
      label: `Inspections & Holds (${inspections.length})`,
      content: (
        <InspectionsHoldsTab
          tenantContext={tenantContext}
          plans={plans}
          inspections={inspections}
          holds={holds}
          products={products}
          warehouses={warehouses}
          onRefresh={refreshAll}
        />
      )
    },
    {
      id: 'plans',
      label: `Inspection Plans (${plans.length})`,
      content: (
        <InspectionPlansTab
          tenantContext={tenantContext}
          plans={plans}
          products={products}
          onRefresh={refreshAll}
        />
      )
    },
    {
      id: 'ncr',
      label: `NCR, CAPA & Audit (${ncrs.length})`,
      content: (
        <NcrCapaAuditTab
          tenantContext={tenantContext}
          ncrs={ncrs}
          capas={capas}
          auditEvents={auditEvents}
          products={products}
          onRefresh={refreshAll}
        />
      )
    }
  ];

  return (
    <ListWorkspaceTemplate
      title="Quality Management"
      subtitle={`Inspection plans, tolerance evaluation, SoD disposition, quality holds, NCR & CAPA (${currencyCode})`}
    >
      <div className={styles.stack}>
        <div className={styles.kpiGrid}>
          <MetricCard
            label="Active Plans"
            value={String(metrics.active_plans_count ?? plans.length)}
          />
          <MetricCard
            label="Inspections"
            value={String(metrics.total_inspections_count ?? inspections.length)}
          />
          <MetricCard
            label="Active Holds"
            value={String(
              metrics.active_holds_count ?? holds.filter((h) => h.status === 'ACTIVE').length
            )}
          />
          <MetricCard label="Open NCRs" value={String(metrics.open_ncr_count ?? ncrs.length)} />
          <MetricCard label="Open CAPAs" value={String(metrics.open_capa_count ?? capas.length)} />
        </div>

        <Tabs tabs={tabs} activeTab={activeTab} onChange={setActiveTab} />
      </div>
    </ListWorkspaceTemplate>
  );
}

export default function QualityPage() {
  return (
    <RouteAccessGuard
      anyPermissions={[
        PERMISSIONS.QUALITY_QUALITY_VIEW,
        PERMISSIONS.QUALITY_PLAN_MANAGE,
        PERMISSIONS.QUALITY_INSPECTION_EXECUTE
      ]}
    >
      <QualityWorkspaceBody />
    </RouteAccessGuard>
  );
}
