'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import shared from '@platform/shared';
import { MetricCard, RouteAccessGuard, Tabs } from '../../components';
import { useNotifications } from '../../hooks/useNotifications';
import { useOrganization } from '../../hooks/useOrganization';
import { ListWorkspaceTemplate } from '../../layouts';
import { accountingService, hrPayrollService, hrService, hrTimeService } from '../../services';
import { LoansAuditTab } from './LoansAuditTab';
import { PayrollRunsPayslipsTab } from './PayrollRunsPayslipsTab';
import { PayrollSetupTab } from './PayrollSetupTab';
import styles from './payroll.module.css';

const { DEFAULT_CURRENCY_CODE, PERMISSIONS, formatCurrencyDisplay } = shared;

function unwrapList(res) {
  if (Array.isArray(res)) return res;
  if (Array.isArray(res?.items)) return res.items;
  if (Array.isArray(res?.data)) return res.data;
  return [];
}

function PayrollWorkspaceBody() {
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

  const [activeTab, setActiveTab] = useState('runs');
  const [controlSettings, setControlSettings] = useState(null);
  const [components, setComponents] = useState([]);
  const [structures, setStructures] = useState([]);
  const [loans, setLoans] = useState([]);
  const [payPeriods, setPayPeriods] = useState([]);
  const [runs, setRuns] = useState([]);
  const [employees, setEmployees] = useState([]);
  const [snapshots, setSnapshots] = useState([]);
  const [glAccounts, setGlAccounts] = useState([]);
  const [auditEvents, setAuditEvents] = useState([]);

  const refreshAll = useCallback(async () => {
    if (!tenantContext) return;
    try {
      const [ctrlRes, compRes, stRes, lnRes, ppRes, runRes, empRes, snRes, glRes, audRes] =
        await Promise.all([
          hrPayrollService.getControlSettings(tenantContext).catch(() => null),
          hrPayrollService.listComponents(tenantContext).catch(() => []),
          hrPayrollService.listStructures(tenantContext).catch(() => []),
          hrPayrollService.listLoans(tenantContext).catch(() => []),
          hrPayrollService.listPayPeriods(tenantContext).catch(() => []),
          hrPayrollService.listPayrollRuns(tenantContext).catch(() => []),
          hrService.listEmployees(tenantContext).catch(() => []),
          hrTimeService.listPayrollSnapshots(tenantContext).catch(() => []),
          accountingService.listAccounts(tenantContext).catch(() => []),
          hrPayrollService.listPayrollAuditEvents(tenantContext).catch(() => [])
        ]);
      setControlSettings(ctrlRes || null);
      setComponents(unwrapList(compRes));
      setStructures(unwrapList(stRes));
      setLoans(unwrapList(lnRes));
      setPayPeriods(unwrapList(ppRes));
      setRuns(unwrapList(runRes));
      setEmployees(unwrapList(empRes));
      setSnapshots(unwrapList(snRes));
      setGlAccounts(unwrapList(glRes));
      setAuditEvents(unwrapList(audRes));
    } catch (err) {
      notify.error(err?.message || 'Unable to load Payroll workspace.');
    }
  }, [tenantContext, notify]);

  useEffect(() => {
    refreshAll();
  }, [refreshAll]);

  const kpi = useMemo(() => {
    let postedNet = 0;
    let activeLoanBal = 0;
    for (const r of runs) {
      if (r.status === 'POSTED' || r.status === 'PAID') {
        postedNet += Number(r.totalNetPay || 0);
      }
    }
    for (const ln of loans) {
      if (ln.status === 'ACTIVE') {
        activeLoanBal += Number(ln.remainingBalance || 0);
      }
    }
    return {
      postedNet: postedNet.toFixed(4),
      activeLoanBal: activeLoanBal.toFixed(4)
    };
  }, [runs, loans]);

  return (
    <ListWorkspaceTemplate
      title="Payroll Management & Payslips"
      subtitle="Calculate PKR payroll runs from HR contracts and locked timesheets, enforce SoD review/posting/payment separation, and generate official PDF payslips."
    >
      <div className={styles.stack}>
        <div className={styles.kpiGrid}>
          <MetricCard label="Payroll Runs" value={String(runs.length)} />
          <MetricCard
            label="Posted / Paid Net Payroll"
            value={formatCurrencyDisplay(kpi.postedNet, currencyCode)}
          />
          <MetricCard
            label="Active Employee Loans"
            value={formatCurrencyDisplay(kpi.activeLoanBal, currencyCode)}
          />
          <MetricCard label="Pay Periods" value={String(payPeriods.length)} />
        </div>

        <Tabs
          label="Payroll Sections"
          activeTabId={activeTab}
          onSelectTab={setActiveTab}
          tabs={[
            { id: 'runs', label: 'Payroll Runs & Payslips', count: runs.length },
            { id: 'setup', label: 'GL Controls, Components & Periods', count: payPeriods.length },
            { id: 'loans', label: 'Loans & Audit Trail', count: loans.length }
          ]}
        />

        {activeTab === 'runs' && (
          <PayrollRunsPayslipsTab
            tenantContext={tenantContext}
            payPeriods={payPeriods}
            structures={structures}
            runs={runs}
            currencyCode={currencyCode}
            onRefresh={refreshAll}
          />
        )}

        {activeTab === 'setup' && (
          <PayrollSetupTab
            tenantContext={tenantContext}
            controlSettings={controlSettings}
            components={components}
            structures={structures}
            payPeriods={payPeriods}
            snapshots={snapshots}
            glAccounts={glAccounts}
            currencyCode={currencyCode}
            onRefresh={refreshAll}
          />
        )}

        {activeTab === 'loans' && (
          <LoansAuditTab
            tenantContext={tenantContext}
            employees={employees}
            loans={loans}
            auditEvents={auditEvents}
            currencyCode={currencyCode}
            onRefresh={refreshAll}
          />
        )}
      </div>
    </ListWorkspaceTemplate>
  );
}

export default function PayrollPage() {
  return (
    <RouteAccessGuard
      anyPermissions={[
        PERMISSIONS.HR_PAYROLL_VIEW,
        PERMISSIONS.HR_PAYROLL_CONFIG_MANAGE,
        PERMISSIONS.HR_PAYROLL_CALCULATE
      ]}
    >
      <PayrollWorkspaceBody />
    </RouteAccessGuard>
  );
}
