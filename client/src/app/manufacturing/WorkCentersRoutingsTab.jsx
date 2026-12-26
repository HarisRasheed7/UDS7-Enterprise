'use client';

import { useState } from 'react';
import shared from '@platform/shared';
import {
  Button,
  DataTable,
  EmptyState,
  FormField,
  PermissionGate,
  SelectInput,
  StatusBadge,
  TextInput
} from '../../components';
import { useNotifications } from '../../hooks/useNotifications';
import { manufacturingService } from '../../services';
import styles from './manufacturing.module.css';

const { DEFAULT_CURRENCY_CODE, MFG_WORK_CENTER_TYPES, PERMISSIONS, formatCurrencyDisplay } = shared;

export function WorkCentersRoutingsTab({
  tenantContext,
  controlSettings = null,
  workCenters = [],
  routings = [],
  products = [],
  glAccounts = [],
  currencyCode = DEFAULT_CURRENCY_CODE,
  onRefresh
}) {
  const notify = useNotifications();
  const [busy, setBusy] = useState(false);

  const activeGlOptions = glAccounts
    .filter((a) => a.status === 'ACTIVE')
    .map((a) => ({ value: a.id, label: `${a.accountCode || a.account_code} - ${a.name}` }));

  const productOptions = products.map((p) => ({
    value: p.id,
    label: `${p.sku} - ${p.name}`
  }));

  const [ctrlForm, setCtrlForm] = useState({
    rawMaterialAccountId: controlSettings?.rawMaterialAccountId || '',
    wipAccountId: controlSettings?.wipAccountId || '',
    finishedGoodsAccountId: controlSettings?.finishedGoodsAccountId || '',
    overheadAbsorptionAccountId: controlSettings?.overheadAbsorptionAccountId || '',
    scrapVarianceAccountId: controlSettings?.scrapVarianceAccountId || ''
  });

  const [wcForm, setWcForm] = useState({
    workCenterCode: '',
    name: '',
    workCenterType: 'ASSEMBLY',
    hourlyRate: '1500',
    capacityUnits: '2',
    shiftHoursPerDay: '8'
  });

  const [rtForm, setRtForm] = useState({
    routingCode: '',
    name: '',
    productId: '',
    operationName: 'Main Assembly',
    workCenterId: '',
    setupMinutes: '15',
    runMinutesPerUnit: '10'
  });

  async function handleSaveControl(e) {
    e.preventDefault();
    const rmId = ctrlForm.rawMaterialAccountId || activeGlOptions[0]?.value;
    const wipId = ctrlForm.wipAccountId || activeGlOptions[0]?.value;
    const fgId = ctrlForm.finishedGoodsAccountId || activeGlOptions[0]?.value;
    if (!rmId || !wipId || !fgId) {
      notify.error('Select Raw Material, WIP, and Finished Goods GL accounts first.');
      return;
    }
    setBusy(true);
    try {
      await manufacturingService.upsertControlSettings(tenantContext, {
        defaultCurrency: currencyCode,
        rawMaterialAccountId: rmId,
        wipAccountId: wipId,
        finishedGoodsAccountId: fgId,
        overheadAbsorptionAccountId: ctrlForm.overheadAbsorptionAccountId || null,
        scrapVarianceAccountId: ctrlForm.scrapVarianceAccountId || null,
        expectedVersion: controlSettings?.version
      });
      notify.success('Manufacturing GL control settings saved.');
      await onRefresh();
    } catch (err) {
      notify.error(err?.message || 'Unable to save manufacturing GL settings.');
    } finally {
      setBusy(false);
    }
  }

  async function handleCreateWorkCenter(e) {
    e.preventDefault();
    setBusy(true);
    try {
      await manufacturingService.createWorkCenter(tenantContext, {
        ...wcForm,
        currencyCode,
        shiftHoursPerDay: Number(wcForm.shiftHoursPerDay || 8)
      });
      notify.success(`Work center "${wcForm.workCenterCode}" created.`);
      setWcForm((p) => ({ ...p, workCenterCode: '', name: '' }));
      await onRefresh();
    } catch (err) {
      notify.error(err?.message || 'Unable to create work center.');
    } finally {
      setBusy(false);
    }
  }

  async function handleCreateRouting(e) {
    e.preventDefault();
    const prodId = rtForm.productId || productOptions[0]?.value;
    const wcId = rtForm.workCenterId || workCenters[0]?.id;
    if (!prodId || !wcId) {
      notify.error('Select a product and work center for the routing.');
      return;
    }
    setBusy(true);
    try {
      await manufacturingService.createRouting(tenantContext, {
        routingCode: rtForm.routingCode,
        name: rtForm.name,
        productId: prodId,
        operations: [
          {
            operationSeq: 10,
            operationName: rtForm.operationName,
            workCenterId: wcId,
            setupMinutes: Number(rtForm.setupMinutes || 0),
            runMinutesPerUnit: rtForm.runMinutesPerUnit || '1'
          }
        ]
      });
      notify.success(`Routing "${rtForm.routingCode}" created.`);
      setRtForm((p) => ({ ...p, routingCode: '', name: '' }));
      await onRefresh();
    } catch (err) {
      notify.error(err?.message || 'Unable to create routing.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className={styles.stack}>
      <PermissionGate permission={PERMISSIONS.MFG_CONFIG_MANAGE}>
        <form onSubmit={handleSaveControl} className={styles.stack}>
          <h3>Manufacturing GL Control Mapping ({currencyCode})</h3>
          <div className={styles.formGrid}>
            <FormField label="Raw Material Inventory GL" required>
              <SelectInput
                value={ctrlForm.rawMaterialAccountId || activeGlOptions[0]?.value || ''}
                onChange={(e) =>
                  setCtrlForm((p) => ({ ...p, rawMaterialAccountId: e.target.value }))
                }
                options={
                  activeGlOptions.length > 0
                    ? activeGlOptions
                    : [{ value: '', label: 'Create GL accounts first' }]
                }
              />
            </FormField>
            <FormField label="WIP Control GL" required>
              <SelectInput
                value={ctrlForm.wipAccountId || activeGlOptions[0]?.value || ''}
                onChange={(e) => setCtrlForm((p) => ({ ...p, wipAccountId: e.target.value }))}
                options={
                  activeGlOptions.length > 0
                    ? activeGlOptions
                    : [{ value: '', label: 'Create GL accounts first' }]
                }
              />
            </FormField>
            <FormField label="Finished Goods Inventory GL" required>
              <SelectInput
                value={ctrlForm.finishedGoodsAccountId || activeGlOptions[0]?.value || ''}
                onChange={(e) =>
                  setCtrlForm((p) => ({ ...p, finishedGoodsAccountId: e.target.value }))
                }
                options={
                  activeGlOptions.length > 0
                    ? activeGlOptions
                    : [{ value: '', label: 'Create GL accounts first' }]
                }
              />
            </FormField>
            <FormField label="Overhead Absorption GL">
              <SelectInput
                value={ctrlForm.overheadAbsorptionAccountId}
                onChange={(e) =>
                  setCtrlForm((p) => ({ ...p, overheadAbsorptionAccountId: e.target.value }))
                }
                options={[{ value: '', label: 'Fallback to WIP' }, ...activeGlOptions]}
              />
            </FormField>
            <FormField label="Scrap / Variance GL">
              <SelectInput
                value={ctrlForm.scrapVarianceAccountId}
                onChange={(e) =>
                  setCtrlForm((p) => ({ ...p, scrapVarianceAccountId: e.target.value }))
                }
                options={[{ value: '', label: 'Fallback to WIP' }, ...activeGlOptions]}
              />
            </FormField>
          </div>
          <div className={styles.actionsRow}>
            <Button type="submit" disabled={busy || activeGlOptions.length === 0}>
              Save Manufacturing GL Controls
            </Button>
          </div>
        </form>

        <div className={styles.panelGrid}>
          <form onSubmit={handleCreateWorkCenter} className={styles.stack}>
            <h3>Create Work Center</h3>
            <div className={styles.formGrid}>
              <FormField label="Code" required>
                <TextInput
                  value={wcForm.workCenterCode}
                  onChange={(e) => setWcForm((p) => ({ ...p, workCenterCode: e.target.value }))}
                  placeholder="WC-ASM-01"
                  required
                />
              </FormField>
              <FormField label="Name" required>
                <TextInput
                  value={wcForm.name}
                  onChange={(e) => setWcForm((p) => ({ ...p, name: e.target.value }))}
                  placeholder="Assembly Line 1"
                  required
                />
              </FormField>
              <FormField label="Type">
                <SelectInput
                  value={wcForm.workCenterType}
                  onChange={(e) => setWcForm((p) => ({ ...p, workCenterType: e.target.value }))}
                  options={MFG_WORK_CENTER_TYPES.map((v) => ({ value: v, label: v }))}
                />
              </FormField>
              <FormField label={`Hourly Rate (${currencyCode})`}>
                <TextInput
                  type="number"
                  step="0.01"
                  value={wcForm.hourlyRate}
                  onChange={(e) => setWcForm((p) => ({ ...p, hourlyRate: e.target.value }))}
                />
              </FormField>
              <FormField label="Capacity Units">
                <TextInput
                  type="number"
                  step="0.01"
                  value={wcForm.capacityUnits}
                  onChange={(e) => setWcForm((p) => ({ ...p, capacityUnits: e.target.value }))}
                />
              </FormField>
            </div>
            <div className={styles.actionsRow}>
              <Button type="submit" disabled={busy}>
                Create Work Center
              </Button>
            </div>
          </form>

          <form onSubmit={handleCreateRouting} className={styles.stack}>
            <h3>Create Product Routing</h3>
            <div className={styles.formGrid}>
              <FormField label="Routing Code" required>
                <TextInput
                  value={rtForm.routingCode}
                  onChange={(e) => setRtForm((p) => ({ ...p, routingCode: e.target.value }))}
                  placeholder="RT-FG-01"
                  required
                />
              </FormField>
              <FormField label="Routing Name" required>
                <TextInput
                  value={rtForm.name}
                  onChange={(e) => setRtForm((p) => ({ ...p, name: e.target.value }))}
                  placeholder="Standard Assembly Routing"
                  required
                />
              </FormField>
              <FormField label="Finished Product" required>
                <SelectInput
                  value={rtForm.productId || productOptions[0]?.value || ''}
                  onChange={(e) => setRtForm((p) => ({ ...p, productId: e.target.value }))}
                  options={
                    productOptions.length > 0
                      ? productOptions
                      : [{ value: '', label: 'Add products first' }]
                  }
                />
              </FormField>
              <FormField label="Work Center" required>
                <SelectInput
                  value={rtForm.workCenterId || workCenters[0]?.id || ''}
                  onChange={(e) => setRtForm((p) => ({ ...p, workCenterId: e.target.value }))}
                  options={
                    workCenters.length > 0
                      ? workCenters.map((w) => ({
                          value: w.id,
                          label: `${w.workCenterCode} - ${w.name}`
                        }))
                      : [{ value: '', label: 'Create work center first' }]
                  }
                />
              </FormField>
              <FormField label="Operation Name" required>
                <TextInput
                  value={rtForm.operationName}
                  onChange={(e) => setRtForm((p) => ({ ...p, operationName: e.target.value }))}
                  required
                />
              </FormField>
              <FormField label="Run Mins / Unit">
                <TextInput
                  type="number"
                  step="0.1"
                  value={rtForm.runMinutesPerUnit}
                  onChange={(e) => setRtForm((p) => ({ ...p, runMinutesPerUnit: e.target.value }))}
                />
              </FormField>
            </div>
            <div className={styles.actionsRow}>
              <Button
                type="submit"
                disabled={busy || productOptions.length === 0 || workCenters.length === 0}
              >
                Create Routing
              </Button>
            </div>
          </form>
        </div>
      </PermissionGate>

      <div>
        <h3>Work Centers ({workCenters.length})</h3>
        {workCenters.length === 0 ? (
          <EmptyState
            title="No work centers yet"
            description="Create a manufacturing work center to allocate capacity and hourly overhead rates."
          />
        ) : (
          <DataTable
            columns={[
              { key: 'workCenterCode', label: 'Code' },
              { key: 'name', label: 'Name' },
              { key: 'workCenterType', label: 'Type' },
              { key: 'capacityUnits', label: 'Capacity' },
              {
                key: 'hourlyRate',
                label: 'Hourly Rate',
                render: (row) =>
                  formatCurrencyDisplay(row.hourlyRate, row.currencyCode || currencyCode)
              },
              {
                key: 'status',
                label: 'Status',
                render: (row) => <StatusBadge status={row.status} />
              }
            ]}
            rows={workCenters}
          />
        )}
      </div>

      <div>
        <h3>Routings ({routings.length})</h3>
        {routings.length === 0 ? (
          <EmptyState
            title="No routings configured"
            description="Create product routings linking work-center operations."
          />
        ) : (
          <DataTable
            columns={[
              { key: 'routingCode', label: 'Code' },
              { key: 'name', label: 'Name' },
              { key: 'productSku', label: 'Product SKU' },
              {
                key: 'operations',
                label: 'Operations',
                render: (row) => `${(row.operations || []).length} step(s)`
              },
              {
                key: 'status',
                label: 'Status',
                render: (row) => <StatusBadge status={row.status} />
              }
            ]}
            rows={routings}
          />
        )}
      </div>
    </div>
  );
}
