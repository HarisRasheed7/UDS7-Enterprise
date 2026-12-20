'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import shared from '@platform/shared';
import { MetricCard, RouteAccessGuard, Tabs } from '../../components';
import { useNotifications } from '../../hooks/useNotifications';
import { useOrganization } from '../../hooks/useOrganization';
import { ListWorkspaceTemplate } from '../../layouts';
import { accountingService, taxService } from '../../services';
import { ExemptionsCalcTab } from './ExemptionsCalcTab';
import { TaxConfigTab } from './TaxConfigTab';
import { TaxLedgerReportsTab } from './TaxLedgerReportsTab';
import styles from './tax.module.css';

const { DEFAULT_CURRENCY_CODE, PERMISSIONS, formatCurrencyDisplay } = shared;

function unwrapList(res) {
  if (Array.isArray(res)) return res;
  if (Array.isArray(res?.items)) return res.items;
  if (Array.isArray(res?.data)) return res.data;
  return [];
}

function TaxWorkspaceBody() {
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

  const [activeTab, setActiveTab] = useState('config');
  const [jurisdictions, setJurisdictions] = useState([]);
  const [taxCodes, setTaxCodes] = useState([]);
  const [taxGroups, setTaxGroups] = useState([]);
  const [exemptions, setExemptions] = useState([]);
  const [transactions, setTransactions] = useState([]);
  const [summaryReport, setSummaryReport] = useState(null);
  const [glAccounts, setGlAccounts] = useState([]);
  const [auditEvents, setAuditEvents] = useState([]);

  const refreshAll = useCallback(async () => {
    if (!tenantContext) return;
    try {
      const [jurRes, codeRes, grpRes, exRes, txRes, repRes, glRes, audRes] = await Promise.all([
        taxService.listJurisdictions(tenantContext).catch(() => []),
        taxService.listTaxCodes(tenantContext).catch(() => []),
        taxService.listTaxGroups(tenantContext).catch(() => []),
        taxService.listExemptions(tenantContext).catch(() => []),
        taxService.listTaxTransactions(tenantContext, { includeLines: 'true' }).catch(() => []),
        taxService.getTaxSummaryReport(tenantContext).catch(() => null),
        accountingService.listAccounts(tenantContext).catch(() => []),
        taxService.listTaxAuditEvents(tenantContext).catch(() => [])
      ]);
      setJurisdictions(unwrapList(jurRes));
      setTaxCodes(unwrapList(codeRes));
      setTaxGroups(unwrapList(grpRes));
      setExemptions(unwrapList(exRes));
      setTransactions(unwrapList(txRes));
      setSummaryReport(repRes || null);
      setGlAccounts(unwrapList(glRes));
      setAuditEvents(unwrapList(audRes));
    } catch (err) {
      notify.error(err?.message || 'Unable to load Tax & Compliance workspace.');
    }
  }, [tenantContext, notify]);

  useEffect(() => {
    refreshAll();
  }, [refreshAll]);

  const kpi = summaryReport?.summary || {
    outputTax: '0.0000',
    recoverableInputTax: '0.0000',
    withholdingTax: '0.0000',
    netPayableTax: '0.0000'
  };

  return (
    <ListWorkspaceTemplate
      title="Tax Configuration & Tax Processing"
      subtitle="Configure jurisdictions, tax codes, effective-dated rate versions, compound groups, exemptions, and statutory tax postings."
    >
      <div className={styles.stack}>
        <div className={styles.kpiGrid}>
          <MetricCard
            label="Output Tax Liability"
            value={formatCurrencyDisplay(kpi.outputTax, currencyCode)}
          />
          <MetricCard
            label="Recoverable Input Tax"
            value={formatCurrencyDisplay(kpi.recoverableInputTax, currencyCode)}
          />
          <MetricCard
            label="Withholding Payable"
            value={formatCurrencyDisplay(kpi.withholdingTax, currencyCode)}
          />
          <MetricCard
            label="Net Tax Payable"
            value={formatCurrencyDisplay(kpi.netPayableTax, currencyCode)}
          />
        </div>

        <Tabs
          label="Tax Workspace Sections"
          activeTabId={activeTab}
          onSelectTab={setActiveTab}
          tabs={[
            { id: 'config', label: 'Jurisdictions, Codes & Rates', count: taxCodes.length },
            { id: 'calc', label: 'Exemptions & Calculator', count: exemptions.length },
            { id: 'ledger', label: 'Posted Ledger & Reports', count: transactions.length }
          ]}
        />

        {activeTab === 'config' && (
          <TaxConfigTab
            tenantContext={tenantContext}
            jurisdictions={jurisdictions}
            taxCodes={taxCodes}
            taxGroups={taxGroups}
            glAccounts={glAccounts}
            currencyCode={currencyCode}
            onRefresh={refreshAll}
          />
        )}

        {activeTab === 'calc' && (
          <ExemptionsCalcTab
            tenantContext={tenantContext}
            taxCodes={taxCodes}
            taxGroups={taxGroups}
            exemptions={exemptions}
            currencyCode={currencyCode}
            onRefresh={refreshAll}
          />
        )}

        {activeTab === 'ledger' && (
          <TaxLedgerReportsTab
            tenantContext={tenantContext}
            transactions={transactions}
            summaryReport={summaryReport}
            glAccounts={glAccounts}
            auditEvents={auditEvents}
            currencyCode={currencyCode}
            onRefresh={refreshAll}
          />
        )}
      </div>
    </ListWorkspaceTemplate>
  );
}

export default function TaxPage() {
  return (
    <RouteAccessGuard
      anyPermissions={[
        PERMISSIONS.FINANCE_TAX_VIEW,
        PERMISSIONS.FINANCE_TAX_CONFIG_MANAGE,
        PERMISSIONS.FINANCE_TAX_CALCULATE
      ]}
    >
      <TaxWorkspaceBody />
    </RouteAccessGuard>
  );
}
