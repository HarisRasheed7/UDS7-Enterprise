'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import shared from '@platform/shared';
import { MetricCard, RouteAccessGuard, Tabs } from '../../components';
import { useNotifications } from '../../hooks/useNotifications';
import { useOrganization } from '../../hooks/useOrganization';
import { ListWorkspaceTemplate } from '../../layouts';
import { masterDataService, scmService, supplierService, warehouseService } from '../../services';
import { PoliciesSuppliersTab } from './PoliciesSuppliersTab';
import { ReplenishmentTab } from './ReplenishmentTab';
import { RisksAuditTab } from './RisksAuditTab';
import styles from './supply-chain.module.css';

const { DEFAULT_CURRENCY_CODE, PERMISSIONS } = shared;

function unwrapList(res, key = null) {
  if (Array.isArray(res)) return res;
  if (key && Array.isArray(res?.[key])) return res[key];
  if (Array.isArray(res?.items)) return res.items;
  if (Array.isArray(res?.data?.items)) return res.data.items;
  if (Array.isArray(res?.data)) return res.data;
  return [];
}

function SupplyChainWorkspaceBody() {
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
  const [activeTab, setActiveTab] = useState('replenishment');
  const [overview, setOverview] = useState(null);
  const [policies, setPolicies] = useState([]);
  const [runs, setRuns] = useState([]);
  const [selectedRun, setSelectedRun] = useState(null);
  const [scorecards, setScorecards] = useState([]);
  const [risks, setRisks] = useState([]);
  const [auditEvents, setAuditEvents] = useState([]);
  const [products, setProducts] = useState([]);
  const [warehouses, setWarehouses] = useState([]);
  const [suppliers, setSuppliers] = useState([]);

  const handleSelectRun = useCallback(
    async (runId) => {
      if (!tenantContext || !runId) return;
      try {
        const detail = await scmService.getRunById(tenantContext, runId);
        setSelectedRun(detail);
      } catch (err) {
        notify.error(err?.message || 'Unable to load replenishment run details.');
      }
    },
    [tenantContext, notify]
  );

  const refreshAll = useCallback(async () => {
    if (!tenantContext) return;
    try {
      const [ovRes, polRes, runRes, scRes, rskRes, audRes, prodRes, whRes, supRes] =
        await Promise.all([
          scmService.getOverview(tenantContext).catch(() => null),
          scmService.listPolicies(tenantContext).catch(() => []),
          scmService.listRuns(tenantContext).catch(() => []),
          scmService.listSupplierScorecards(tenantContext).catch(() => []),
          scmService.listSupplyRisks(tenantContext).catch(() => []),
          scmService.listAuditEvents(tenantContext).catch(() => []),
          masterDataService.listProducts(tenantContext).catch(() => []),
          warehouseService.listWarehouses(tenantContext).catch(() => []),
          supplierService.listSuppliers(tenantContext).catch(() => [])
        ]);
      setOverview(ovRes);
      setPolicies(unwrapList(polRes));
      const runList = unwrapList(runRes);
      setRuns(runList);
      if (runList[0]?.id && !selectedRun) {
        const detail = await scmService.getRunById(tenantContext, runList[0].id).catch(() => null);
        if (detail) setSelectedRun(detail);
      }
      setScorecards(unwrapList(scRes));
      setRisks(unwrapList(rskRes));
      setAuditEvents(unwrapList(audRes));
      setProducts(unwrapList(prodRes, 'products'));
      setWarehouses(unwrapList(whRes, 'warehouses'));
      setSuppliers(unwrapList(supRes, 'suppliers'));
    } catch (err) {
      notify.error(err?.message || 'Unable to load Supply Chain workspace.');
    }
  }, [tenantContext, notify, selectedRun]);

  useEffect(() => {
    refreshAll();
  }, [refreshAll]);

  const metrics = overview?.metrics || {};
  const tabs = [
    {
      id: 'replenishment',
      label: `Replenishment Runs (${runs.length})`,
      content: (
        <ReplenishmentTab
          tenantContext={tenantContext}
          runs={runs}
          selectedRun={selectedRun}
          onSelectRun={handleSelectRun}
          onRefresh={refreshAll}
        />
      )
    },
    {
      id: 'policies',
      label: `Policies & Suppliers (${policies.length})`,
      content: (
        <PoliciesSuppliersTab
          tenantContext={tenantContext}
          policies={policies}
          scorecards={scorecards}
          products={products}
          warehouses={warehouses}
          suppliers={suppliers}
          onRefresh={refreshAll}
        />
      )
    },
    {
      id: 'risks',
      label: `Risks & Audit (${risks.length})`,
      content: (
        <RisksAuditTab
          tenantContext={tenantContext}
          risks={risks}
          auditEvents={auditEvents}
          onRefresh={refreshAll}
        />
      )
    }
  ];

  return (
    <ListWorkspaceTemplate
      title="Supply Chain Management"
      subtitle={`Safety stock/EOQ replenishment simulations, SoD approval, supplier scorecards, and supply risks (${currencyCode})`}
    >
      <div className={styles.stack}>
        <div className={styles.kpiGrid}>
          <MetricCard
            label="Active Policies"
            value={String(metrics.active_policies_count ?? policies.length)}
          />
          <MetricCard
            label="Pending Executions"
            value={String(metrics.pending_execution_count ?? 0)}
          />
          <MetricCard
            label="Avg Supplier Score"
            value={`${metrics.avg_supplier_score_pct ?? '100.00'}%`}
          />
          <MetricCard label="Avg OTD Rate" value={`${metrics.avg_on_time_pct ?? '100.00'}%`} />
          <MetricCard label="Open Risks" value={String(metrics.open_risks_count ?? risks.length)} />
        </div>

        <Tabs tabs={tabs} activeTab={activeTab} onChange={setActiveTab} />
      </div>
    </ListWorkspaceTemplate>
  );
}

export default function SupplyChainPage() {
  return (
    <RouteAccessGuard
      anyPermissions={[
        PERMISSIONS.SCM_SUPPLY_CHAIN_VIEW,
        PERMISSIONS.SCM_POLICY_MANAGE,
        PERMISSIONS.SCM_PLAN_RUN
      ]}
    >
      <SupplyChainWorkspaceBody />
    </RouteAccessGuard>
  );
}
