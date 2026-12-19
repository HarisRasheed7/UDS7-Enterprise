'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import shared from '@platform/shared';
import { MetricCard, RouteAccessGuard, Tabs } from '../../components';
import { useNotifications } from '../../hooks/useNotifications';
import { useOrganization } from '../../hooks/useOrganization';
import { ListWorkspaceTemplate } from '../../layouts';
import { accountingService, bankingService, expenseService } from '../../services';
import { AdvancesReimbursementsTab } from './AdvancesReimbursementsTab';
import { ClaimsApprovalsTab } from './ClaimsApprovalsTab';
import { SetupReconciliationTab } from './SetupReconciliationTab';
import styles from './expenses.module.css';

const { DEFAULT_CURRENCY_CODE, PERMISSIONS, formatCurrencyDisplay } = shared;

function unwrapList(res) {
  if (Array.isArray(res)) return res;
  if (Array.isArray(res?.items)) return res.items;
  if (Array.isArray(res?.data)) return res.data;
  if (Array.isArray(res?.data?.items)) return res.data.items;
  return [];
}

function ExpensesWorkspaceBody() {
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

  const [activeTab, setActiveTab] = useState('claims');
  const [settings, setSettings] = useState(null);
  const [categories, setCategories] = useState([]);
  const [costCenters, setCostCenters] = useState([]);
  const [claims, setClaims] = useState([]);
  const [advances, setAdvances] = useState([]);
  const [reimbursements, setReimbursements] = useState([]);
  const [glAccounts, setGlAccounts] = useState([]);
  const [bankAccounts, setBankAccounts] = useState([]);
  const [reconciliation, setReconciliation] = useState(null);
  const [auditEvents, setAuditEvents] = useState([]);

  const refreshAll = useCallback(async () => {
    if (!tenantContext) return;
    try {
      const [
        settingsRes,
        catRes,
        ccRes,
        claimsRes,
        advRes,
        reimbRes,
        glRes,
        bankRes,
        auditRes,
        reconRes
      ] = await Promise.all([
        expenseService.getControlSettings(tenantContext).catch(() => null),
        expenseService.listCategories(tenantContext).catch(() => []),
        expenseService.listCostCenters(tenantContext).catch(() => []),
        expenseService.listClaims(tenantContext).catch(() => []),
        expenseService.listAdvances(tenantContext).catch(() => []),
        expenseService.listReimbursements(tenantContext).catch(() => []),
        accountingService.listAccounts(tenantContext).catch(() => []),
        bankingService.listBankAccounts(tenantContext).catch(() => []),
        expenseService.listAuditEvents(tenantContext).catch(() => []),
        expenseService.reconcileExpensesToGl(tenantContext).catch(() => null)
      ]);
      setSettings(settingsRes || null);
      setCategories(unwrapList(catRes));
      setCostCenters(unwrapList(ccRes));
      setClaims(unwrapList(claimsRes));
      setAdvances(unwrapList(advRes));
      setReimbursements(unwrapList(reimbRes));
      setGlAccounts(unwrapList(glRes));
      setBankAccounts(unwrapList(bankRes));
      setAuditEvents(unwrapList(auditRes));
      setReconciliation(reconRes?.data || reconRes || null);
    } catch (err) {
      notify.error(err?.message || 'Unable to load Expense Management workspace');
    }
  }, [tenantContext, notify]);

  useEffect(() => {
    refreshAll();
  }, [refreshAll]);

  const totalPendingClearing = useMemo(() => {
    return claims
      .filter((c) => ['APPROVED', 'POSTED'].includes(c.status))
      .reduce(
        (sum, c) =>
          sum + Math.max(0, Number(c.reimbursable_amount) - Number(c.reimbursed_amount || 0)),
        0
      )
      .toFixed(4);
  }, [claims]);

  return (
    <ListWorkspaceTemplate
      title="Expense Management & Reimbursements"
      subtitle="Manage expense categories, mileage, receipt rules, cost centers, SoD claim approvals, employee advances, reimbursements, and GL reconciliation."
    >
      <div className={styles.stack}>
        <div className={styles.kpiGrid}>
          <MetricCard label="Expense Claims" value={String(claims.length)} />
          <MetricCard
            label="Pending Reimbursements"
            value={formatCurrencyDisplay(totalPendingClearing, currencyCode)}
          />
          <MetricCard
            label="Total Posted Spend"
            value={formatCurrencyDisplay(
              reconciliation?.totalPostedSpend || '0.0000',
              currencyCode
            )}
          />
          <MetricCard
            label="GL Clearing Variance"
            value={
              reconciliation
                ? formatCurrencyDisplay(reconciliation.variance || '0.0000', currencyCode)
                : 'Not Configured'
            }
          />
        </div>

        <Tabs
          label="Expense Management Sections"
          activeTabId={activeTab}
          onSelectTab={setActiveTab}
          tabs={[
            { id: 'claims', label: 'Claims & Approvals', count: claims.length },
            {
              id: 'reimbursements',
              label: 'Advances & Reimbursements',
              count: reimbursements.length
            },
            { id: 'setup', label: 'Setup, Policies & GL Recon', count: categories.length }
          ]}
        />

        {activeTab === 'claims' && (
          <ClaimsApprovalsTab
            tenantContext={tenantContext}
            claims={claims}
            categories={categories}
            costCenters={costCenters}
            advances={advances}
            currencyCode={currencyCode}
            onRefresh={refreshAll}
          />
        )}

        {activeTab === 'reimbursements' && (
          <AdvancesReimbursementsTab
            tenantContext={tenantContext}
            claims={claims}
            advances={advances}
            reimbursements={reimbursements}
            bankAccounts={bankAccounts}
            currencyCode={currencyCode}
            onRefresh={refreshAll}
          />
        )}

        {activeTab === 'setup' && (
          <SetupReconciliationTab
            tenantContext={tenantContext}
            glAccounts={glAccounts}
            settings={settings}
            categories={categories}
            costCenters={costCenters}
            reconciliation={reconciliation}
            auditEvents={auditEvents}
            currencyCode={currencyCode}
            onRefresh={refreshAll}
          />
        )}
      </div>
    </ListWorkspaceTemplate>
  );
}

export default function ExpensesPage() {
  return (
    <RouteAccessGuard
      anyPermissions={[
        PERMISSIONS.FINANCE_EXPENSES_VIEW,
        PERMISSIONS.FINANCE_EXPENSES_CLAIM_MANAGE,
        PERMISSIONS.FINANCE_EXPENSES_REIMBURSE
      ]}
    >
      <ExpensesWorkspaceBody />
    </RouteAccessGuard>
  );
}
