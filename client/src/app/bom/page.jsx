'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import shared from '@platform/shared';
import { MetricCard, RouteAccessGuard, Tabs } from '../../components';
import { useNotifications } from '../../hooks/useNotifications';
import { useOrganization } from '../../hooks/useOrganization';
import { ListWorkspaceTemplate } from '../../layouts';
import { bomService, masterDataService, warehouseService } from '../../services';
import { BomExplosionTab } from './BomExplosionTab';
import { BomStructuresTab } from './BomStructuresTab';
import styles from './bom.module.css';

const { DEFAULT_CURRENCY_CODE, PERMISSIONS } = shared;

function unwrapList(res, key = null) {
  if (Array.isArray(res)) return res;
  if (key && Array.isArray(res?.[key])) return res[key];
  if (Array.isArray(res?.items)) return res.items;
  if (Array.isArray(res?.data?.items)) return res.data.items;
  if (Array.isArray(res?.data)) return res.data;
  return [];
}

function BomWorkspaceBody() {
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

  const [activeTab, setActiveTab] = useState('structures');
  const [boms, setBoms] = useState([]);
  const [products, setProducts] = useState([]);
  const [warehouses, setWarehouses] = useState([]);
  const [auditEvents, setAuditEvents] = useState([]);
  const [selectedRevisionId, setSelectedRevisionId] = useState('');

  const refreshAll = useCallback(async () => {
    if (!tenantContext) return;
    try {
      const [bomRes, prodRes, whRes, audRes] = await Promise.all([
        bomService.listBomHeaders(tenantContext).catch(() => []),
        masterDataService.listProducts(tenantContext).catch(() => []),
        warehouseService.listWarehouses(tenantContext).catch(() => []),
        bomService.listBomAuditEvents(tenantContext).catch(() => [])
      ]);
      setBoms(unwrapList(bomRes));
      setProducts(unwrapList(prodRes, 'products'));
      setWarehouses(unwrapList(whRes, 'warehouses'));
      setAuditEvents(unwrapList(audRes));
    } catch (err) {
      notify.error(err?.message || 'Unable to load Bill of Materials workspace.');
    }
  }, [tenantContext, notify]);

  useEffect(() => {
    refreshAll();
  }, [refreshAll]);

  const activeCount = useMemo(() => boms.filter((b) => Boolean(b.activeRevision)).length, [boms]);

  return (
    <ListWorkspaceTemplate
      title="Bill of Materials & Product Structures"
      subtitle="Define versioned component hierarchies, scrap factors, rounding rules, effective-dated revisions, and alternative substitutes for Manufacturing & MRP."
    >
      <div className={styles.stack}>
        <div className={styles.kpiGrid}>
          <MetricCard label="Total BOM Headers" value={String(boms.length)} />
          <MetricCard label="Active Revisions" value={String(activeCount)} />
          <MetricCard label="Catalog Products" value={String(products.length)} />
          <MetricCard label="Audit Events" value={String(auditEvents.length)} />
        </div>

        <Tabs
          activeId={activeTab}
          onChange={setActiveTab}
          tabs={[
            {
              id: 'structures',
              label: 'BOM Headers & Revisions',
              content: (
                <BomStructuresTab
                  tenantContext={tenantContext}
                  boms={boms}
                  products={products}
                  currencyCode={currencyCode}
                  onSelectRevisionForExplode={(rev) => {
                    setSelectedRevisionId(rev.id);
                    setActiveTab('explosion');
                  }}
                  onRefresh={refreshAll}
                />
              )
            },
            {
              id: 'explosion',
              label: 'Explosion & Audit Log',
              content: (
                <BomExplosionTab
                  tenantContext={tenantContext}
                  boms={boms}
                  warehouses={warehouses}
                  auditEvents={auditEvents}
                  initialRevisionId={selectedRevisionId}
                  currencyCode={currencyCode}
                />
              )
            }
          ]}
        />
      </div>
    </ListWorkspaceTemplate>
  );
}

export default function BomPage() {
  return (
    <RouteAccessGuard
      anyPermissions={[
        PERMISSIONS.BOM_BOM_VIEW,
        PERMISSIONS.BOM_BOM_MANAGE,
        PERMISSIONS.BOM_BOM_EXPLODE
      ]}
    >
      <BomWorkspaceBody />
    </RouteAccessGuard>
  );
}
