'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import shared from '@platform/shared';
import { MetricCard, RouteAccessGuard, Tabs } from '../../components';
import { useNotifications } from '../../hooks/useNotifications';
import { useOrganization } from '../../hooks/useOrganization';
import { ListWorkspaceTemplate } from '../../layouts';
import { hrService } from '../../services';
import { ContractsCompensationTab } from './ContractsCompensationTab';
import { DirectoryPositionsTab } from './DirectoryPositionsTab';
import { LifecycleAuditTab } from './LifecycleAuditTab';
import styles from './hr.module.css';

const { DEFAULT_CURRENCY_CODE, PERMISSIONS, formatCurrencyDisplay } = shared;

function unwrapList(res) {
  if (Array.isArray(res)) return res;
  if (Array.isArray(res?.items)) return res.items;
  if (Array.isArray(res?.data)) return res.data;
  return [];
}

function HrWorkspaceBody() {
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

  const [activeTab, setActiveTab] = useState('directory');
  const [departments, setDepartments] = useState([]);
  const [positions, setPositions] = useState([]);
  const [skills, setSkills] = useState([]);
  const [employees, setEmployees] = useState([]);
  const [contracts, setContracts] = useState([]);
  const [lifecycleEvents, setLifecycleEvents] = useState([]);
  const [summaryReport, setSummaryReport] = useState(null);
  const [auditEvents, setAuditEvents] = useState([]);

  const refreshAll = useCallback(async () => {
    if (!tenantContext) return;
    try {
      const [deptRes, posRes, skillRes, empRes, cntRes, lcRes, repRes, audRes] = await Promise.all([
        hrService.listDepartments(tenantContext).catch(() => []),
        hrService.listPositions(tenantContext).catch(() => []),
        hrService.listSkills(tenantContext).catch(() => []),
        hrService.listEmployees(tenantContext).catch(() => []),
        hrService.listContracts(tenantContext).catch(() => []),
        hrService.listLifecycleEvents(tenantContext).catch(() => []),
        hrService.getHrSummaryReport(tenantContext).catch(() => null),
        hrService.listHrAuditEvents(tenantContext).catch(() => [])
      ]);
      setDepartments(unwrapList(deptRes));
      setPositions(unwrapList(posRes));
      setSkills(unwrapList(skillRes));
      setEmployees(unwrapList(empRes));
      setContracts(unwrapList(cntRes));
      setLifecycleEvents(unwrapList(lcRes));
      setSummaryReport(repRes || null);
      setAuditEvents(unwrapList(audRes));
    } catch (err) {
      notify.error(err?.message || 'Unable to load HR & Employee Records workspace.');
    }
  }, [tenantContext, notify]);

  useEffect(() => {
    refreshAll();
  }, [refreshAll]);

  const kpi = summaryReport?.summary || {
    activeCount: 0,
    probationCount: 0,
    terminatedOrArchived: 0,
    totalMonthlyPayrollCommitment: null
  };
  const compensationVisible = Boolean(summaryReport?.compensationIncluded);

  return (
    <ListWorkspaceTemplate
      title="HR & Employee Records"
      subtitle="Manage employee profiles, organizational hierarchy, positions, privacy-masked PII/bank details, PKR contracts, and SoD lifecycle workflows."
    >
      <div className={styles.stack}>
        <div className={styles.kpiGrid}>
          <MetricCard label="Active Headcount" value={String(kpi.activeCount || 0)} />
          <MetricCard
            label="Probation / Onboarding"
            value={String((kpi.probationCount || 0) + (kpi.onboardingCount || 0))}
          />
          <MetricCard
            label="Monthly Pay Commitment"
            value={
              compensationVisible && kpi.totalMonthlyPayrollCommitment !== null
                ? formatCurrencyDisplay(kpi.totalMonthlyPayrollCommitment, currencyCode)
                : 'Restricted'
            }
          />
          <MetricCard label="Positions Defined" value={String(positions.length)} />
        </div>

        <Tabs
          label="HR Workspace Sections"
          activeTabId={activeTab}
          onSelectTab={setActiveTab}
          tabs={[
            { id: 'directory', label: 'Employee Directory & Positions', count: employees.length },
            { id: 'contracts', label: 'Contracts & Compensation', count: contracts.length },
            { id: 'lifecycle', label: 'Lifecycle Approvals & Audit', count: lifecycleEvents.length }
          ]}
        />

        {activeTab === 'directory' && (
          <DirectoryPositionsTab
            tenantContext={tenantContext}
            departments={departments}
            positions={positions}
            skills={skills}
            employees={employees}
            onRefresh={refreshAll}
          />
        )}

        {activeTab === 'contracts' && (
          <ContractsCompensationTab
            tenantContext={tenantContext}
            employees={employees}
            contracts={contracts}
            compensationVisible={compensationVisible}
            currencyCode={currencyCode}
            onRefresh={refreshAll}
          />
        )}

        {activeTab === 'lifecycle' && (
          <LifecycleAuditTab
            tenantContext={tenantContext}
            employees={employees}
            positions={positions}
            departments={departments}
            lifecycleEvents={lifecycleEvents}
            auditEvents={auditEvents}
            currencyCode={currencyCode}
            onRefresh={refreshAll}
          />
        )}
      </div>
    </ListWorkspaceTemplate>
  );
}

export default function HrPage() {
  return (
    <RouteAccessGuard
      anyPermissions={[
        PERMISSIONS.HR_EMPLOYEES_BASIC_VIEW,
        PERMISSIONS.HR_EMPLOYEES_MANAGE,
        PERMISSIONS.HR_EMPLOYEES_LIFECYCLE_MANAGE
      ]}
    >
      <HrWorkspaceBody />
    </RouteAccessGuard>
  );
}
