'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import shared from '@platform/shared';
import { MetricCard, RouteAccessGuard, Tabs } from '../../components';
import { useNotifications } from '../../hooks/useNotifications';
import { useOrganization } from '../../hooks/useOrganization';
import { ListWorkspaceTemplate } from '../../layouts';
import { accountingService, budgetingService, expenseService } from '../../services';
import { BudgetsVersionsTab } from './BudgetsVersionsTab';
import { PoliciesConsumptionsTab } from './PoliciesConsumptionsTab';
import { VarianceForecastsTab } from './VarianceForecastsTab';
import styles from './budgeting.module.css';

const { DEFAULT_CURRENCY_CODE, PERMISSIONS, formatCurrencyDisplay } = shared;

function unwrapList(res) {
  if (Array.isArray(res)) return res;
  if (Array.isArray(res?.items)) return res.items;
  if (Array.isArray(res?.data)) return res.data;
  if (Array.isArray(res?.data?.items)) return res.data.items;
  return [];
}

function BudgetingWorkspaceBody() {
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

  const [activeTab, setActiveTab] = useState('budgets');
  const [policies, setPolicies] = useState([]);
  const [budgets, setBudgets] = useState([]);
  const [varianceReports, setVarianceReports] = useState([]);
  const [forecasts, setForecasts] = useState([]);
  const [consumptions, setConsumptions] = useState([]);
  const [glAccounts, setGlAccounts] = useState([]);
  const [costCenters, setCostCenters] = useState([]);
  const [auditEvents, setAuditEvents] = useState([]);

  const refreshAll = useCallback(async () => {
    if (!tenantContext) return;
    try {
      const [polRes, bdgRes, varRes, fcRes, consRes, glRes, ccRes, audRes] = await Promise.all([
        budgetingService.listPolicies(tenantContext).catch(() => []),
        budgetingService.listBudgets(tenantContext).catch(() => []),
        budgetingService.getVarianceAnalysis(tenantContext).catch(() => ({ budgets: [] })),
        budgetingService.listForecasts(tenantContext).catch(() => []),
        budgetingService.listConsumptions(tenantContext).catch(() => []),
        accountingService.listAccounts(tenantContext).catch(() => []),
        expenseService.listCostCenters(tenantContext).catch(() => []),
        budgetingService.listAuditEvents(tenantContext).catch(() => [])
      ]);
      setPolicies(unwrapList(polRes));
      setBudgets(unwrapList(bdgRes));
      setVarianceReports(Array.isArray(varRes?.budgets) ? varRes.budgets : []);
      setForecasts(unwrapList(fcRes));
      setConsumptions(unwrapList(consRes));
      setGlAccounts(unwrapList(glRes));
      setCostCenters(unwrapList(ccRes));
      setAuditEvents(unwrapList(audRes));
    } catch (err) {
      notify.error(err?.message || 'Unable to load Budgeting & Cost Controls workspace');
    }
  }, [tenantContext, notify]);

  useEffect(() => {
    refreshAll();
  }, [refreshAll]);

  const totals = useMemo(() => {
    let budgeted = 0;
    let actual = 0;
    let committed = 0;
    for (const r of varianceReports) {
      budgeted += Number(r?.summary?.budgetedAmount || 0);
      actual += Number(r?.summary?.actualAmount || 0);
      committed += Number(r?.summary?.committedAmount || 0);
    }
    return {
      budgeted: budgeted.toFixed(4),
      actualAndCommitted: (actual + committed).toFixed(4),
      remaining: (budgeted - actual - committed).toFixed(4)
    };
  }, [varianceReports]);

  return (
    <ListWorkspaceTemplate
      title="Budgeting & Cost Controls"
      subtitle="Plan multi-dimensional budgets, enforce explicit WARN/BLOCK policies, track commitments, model forecasts, and analyze GL/Expense variance."
    >
      <div className={styles.stack}>
        <div className={styles.kpiGrid}>
          <MetricCard label="Active Budgets" value={String(budgets.length)} />
          <MetricCard
            label="Total Budgeted"
            value={formatCurrencyDisplay(totals.budgeted, currencyCode)}
          />
          <MetricCard
            label="Actual + Committed"
            value={formatCurrencyDisplay(totals.actualAndCommitted, currencyCode)}
          />
          <MetricCard
            label="Remaining Available"
            value={formatCurrencyDisplay(totals.remaining, currencyCode)}
          />
        </div>

        <Tabs
          label="Budgeting Sections"
          activeTabId={activeTab}
          onSelectTab={setActiveTab}
          tabs={[
            { id: 'budgets', label: 'Budgets & Versions', count: budgets.length },
            { id: 'variance', label: 'Variance & Forecasts', count: varianceReports.length },
            { id: 'policies', label: 'Policies & Consumptions', count: policies.length }
          ]}
        />

        {activeTab === 'budgets' && (
          <BudgetsVersionsTab
            tenantContext={tenantContext}
            budgets={budgets}
            glAccounts={glAccounts}
            policies={policies}
            costCenters={costCenters}
            currencyCode={currencyCode}
            onRefresh={refreshAll}
          />
        )}

        {activeTab === 'variance' && (
          <VarianceForecastsTab
            tenantContext={tenantContext}
            budgets={budgets}
            varianceReports={varianceReports}
            forecasts={forecasts}
            currencyCode={currencyCode}
            onRefresh={refreshAll}
          />
        )}

        {activeTab === 'policies' && (
          <PoliciesConsumptionsTab
            tenantContext={tenantContext}
            policies={policies}
            budgets={budgets}
            consumptions={consumptions}
            auditEvents={auditEvents}
            currencyCode={currencyCode}
            onRefresh={refreshAll}
          />
        )}
      </div>
    </ListWorkspaceTemplate>
  );
}

export default function BudgetingPage() {
  return (
    <RouteAccessGuard
      anyPermissions={[
        PERMISSIONS.FINANCE_BUDGETING_VIEW,
        PERMISSIONS.FINANCE_BUDGETING_MANAGE,
        PERMISSIONS.FINANCE_BUDGETING_POLICY_MANAGE
      ]}
    >
      <BudgetingWorkspaceBody />
    </RouteAccessGuard>
  );
}
