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
import { productionPlanningService } from '../../services';
import styles from './planning.module.css';

const { DEFAULT_CURRENCY_CODE, PERMISSIONS, PP_DEMAND_SOURCES, PP_PRIORITIES } = shared;

export function DemandCapacityTab({
  tenantContext,
  demandPlans = [],
  capacityCalendars = [],
  workCenters = [],
  products = [],
  warehouses = [],
  currencyCode = DEFAULT_CURRENCY_CODE,
  onRefresh
}) {
  const notify = useNotifications();
  const [busy, setBusy] = useState(false);

  const productOptions = products.map((p) => ({ value: p.id, label: `${p.sku} - ${p.name}` }));
  const locationOptions = warehouses
    .filter((w) => w.locationId)
    .map((w) => ({ value: w.locationId, label: `${w.code} - ${w.name}` }));
  const wcOptions = workCenters.map((w) => ({
    value: w.id,
    label: `${w.workCenterCode} - ${w.name}`
  }));

  const [demandForm, setDemandForm] = useState({
    productId: '',
    locationId: '',
    demandSource: 'MANUAL_FORECAST',
    requiredQty: '10',
    requiredDate: new Date().toISOString().slice(0, 10),
    priority: 'NORMAL'
  });

  const [calForm, setCalForm] = useState({
    workCenterId: '',
    calendarDate: new Date().toISOString().slice(0, 10),
    shiftHours: '8',
    efficiencyPct: '100',
    maintenanceDowntimeMinutes: '0'
  });

  async function handleCreateDemand(e) {
    e.preventDefault();
    const productId = demandForm.productId || productOptions[0]?.value;
    const locationId = demandForm.locationId || locationOptions[0]?.value;
    if (!productId || !locationId) {
      notify.error('Select a product and active location first.');
      return;
    }
    setBusy(true);
    try {
      await productionPlanningService.createDemandPlan(tenantContext, {
        ...demandForm,
        productId,
        locationId,
        currencyCode
      });
      notify.success('Demand plan entry added.');
      await onRefresh();
    } catch (err) {
      notify.error(err?.message || 'Unable to create demand plan.');
    } finally {
      setBusy(false);
    }
  }

  async function handleSaveCalendar(e) {
    e.preventDefault();
    const workCenterId = calForm.workCenterId || wcOptions[0]?.value;
    if (!workCenterId) {
      notify.error('Create a work center in Manufacturing first.');
      return;
    }
    setBusy(true);
    try {
      await productionPlanningService.upsertCapacityCalendar(tenantContext, {
        workCenterId,
        calendarDate: calForm.calendarDate,
        shiftHours: Number(calForm.shiftHours || 8),
        efficiencyPct: Number(calForm.efficiencyPct || 100),
        maintenanceDowntimeMinutes: Number(calForm.maintenanceDowntimeMinutes || 0),
        isWorkingDay: Number(calForm.shiftHours || 0) > 0
      });
      notify.success('Work-center capacity calendar saved.');
      await onRefresh();
    } catch (err) {
      notify.error(err?.message || 'Unable to save capacity calendar.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className={styles.stack}>
      <PermissionGate permission={PERMISSIONS.PLANNING_SCHEDULE_MANAGE}>
        <div className={styles.panelGrid}>
          <form onSubmit={handleCreateDemand} className={styles.stack}>
            <h3>Create Demand Forecast ({currencyCode})</h3>
            <div className={styles.formGrid}>
              <FormField label="Product" required>
                <SelectInput
                  value={demandForm.productId || productOptions[0]?.value || ''}
                  onChange={(e) => setDemandForm((p) => ({ ...p, productId: e.target.value }))}
                  options={
                    productOptions.length > 0
                      ? productOptions
                      : [{ value: '', label: 'Add products first' }]
                  }
                />
              </FormField>
              <FormField label="Warehouse Location" required>
                <SelectInput
                  value={demandForm.locationId || locationOptions[0]?.value || ''}
                  onChange={(e) => setDemandForm((p) => ({ ...p, locationId: e.target.value }))}
                  options={
                    locationOptions.length > 0
                      ? locationOptions
                      : [{ value: '', label: 'Add warehouse first' }]
                  }
                />
              </FormField>
              <FormField label="Demand Source">
                <SelectInput
                  value={demandForm.demandSource}
                  onChange={(e) => setDemandForm((p) => ({ ...p, demandSource: e.target.value }))}
                  options={PP_DEMAND_SOURCES.map((s) => ({ value: s, label: s }))}
                />
              </FormField>
              <FormField label="Quantity" required>
                <TextInput
                  type="number"
                  step="0.01"
                  value={demandForm.requiredQty}
                  onChange={(e) => setDemandForm((p) => ({ ...p, requiredQty: e.target.value }))}
                  required
                />
              </FormField>
              <FormField label="Required Date" required>
                <TextInput
                  type="date"
                  value={demandForm.requiredDate}
                  onChange={(e) => setDemandForm((p) => ({ ...p, requiredDate: e.target.value }))}
                  required
                />
              </FormField>
              <FormField label="Priority">
                <SelectInput
                  value={demandForm.priority}
                  onChange={(e) => setDemandForm((p) => ({ ...p, priority: e.target.value }))}
                  options={PP_PRIORITIES.map((p) => ({ value: p, label: p }))}
                />
              </FormField>
            </div>
            <div className={styles.actionsRow}>
              <Button
                type="submit"
                disabled={busy || productOptions.length === 0 || locationOptions.length === 0}
              >
                Add Demand Plan
              </Button>
            </div>
          </form>

          <form onSubmit={handleSaveCalendar} className={styles.stack}>
            <h3>Work-Center Capacity Calendar</h3>
            <div className={styles.formGrid}>
              <FormField label="Work Center" required>
                <SelectInput
                  value={calForm.workCenterId || wcOptions[0]?.value || ''}
                  onChange={(e) => setCalForm((p) => ({ ...p, workCenterId: e.target.value }))}
                  options={
                    wcOptions.length > 0
                      ? wcOptions
                      : [{ value: '', label: 'Add work center in Manufacturing' }]
                  }
                />
              </FormField>
              <FormField label="Calendar Date" required>
                <TextInput
                  type="date"
                  value={calForm.calendarDate}
                  onChange={(e) => setCalForm((p) => ({ ...p, calendarDate: e.target.value }))}
                  required
                />
              </FormField>
              <FormField label="Shift Hours">
                <TextInput
                  type="number"
                  step="0.5"
                  value={calForm.shiftHours}
                  onChange={(e) => setCalForm((p) => ({ ...p, shiftHours: e.target.value }))}
                />
              </FormField>
              <FormField label="Efficiency %">
                <TextInput
                  type="number"
                  step="1"
                  value={calForm.efficiencyPct}
                  onChange={(e) => setCalForm((p) => ({ ...p, efficiencyPct: e.target.value }))}
                />
              </FormField>
              <FormField label="Downtime Mins">
                <TextInput
                  type="number"
                  step="1"
                  value={calForm.maintenanceDowntimeMinutes}
                  onChange={(e) =>
                    setCalForm((p) => ({ ...p, maintenanceDowntimeMinutes: e.target.value }))
                  }
                />
              </FormField>
            </div>
            <div className={styles.actionsRow}>
              <Button type="submit" disabled={busy || wcOptions.length === 0}>
                Save Capacity Slot
              </Button>
            </div>
          </form>
        </div>
      </PermissionGate>

      <div>
        <h3>Demand Inputs ({demandPlans.length})</h3>
        {demandPlans.length === 0 ? (
          <EmptyState
            title="No demand forecasts configured"
            description="Add manual forecast inputs above; confirmed sales orders can also be included automatically during scheduling."
          />
        ) : (
          <DataTable
            columns={[
              { key: 'demandNumber', label: 'Demand #' },
              { key: 'productSku', label: 'Product' },
              { key: 'demandSource', label: 'Source' },
              { key: 'requiredQty', label: 'Qty' },
              { key: 'requiredDate', label: 'Required By' },
              { key: 'priority', label: 'Priority' },
              {
                key: 'status',
                label: 'Status',
                render: (row) => <StatusBadge status={row.status} />
              }
            ]}
            rows={demandPlans}
          />
        )}
      </div>

      <div>
        <h3>Capacity Overrides ({capacityCalendars.length})</h3>
        {capacityCalendars.length > 0 ? (
          <DataTable
            columns={[
              { key: 'workCenterCode', label: 'Work Center' },
              {
                key: 'calendarDate',
                label: 'Date',
                render: (r) => r.calendarDate || `DOW ${r.dayOfWeek}`
              },
              { key: 'shiftHours', label: 'Shift Hrs' },
              { key: 'efficiencyPct', label: 'Efficiency %' },
              { key: 'maintenanceDowntimeMinutes', label: 'Downtime (m)' }
            ]}
            rows={capacityCalendars}
          />
        ) : null}
      </div>
    </div>
  );
}
