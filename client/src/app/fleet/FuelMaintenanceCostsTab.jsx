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
import { fleetService } from '../../services';
import styles from './fleet.module.css';

const { PERMISSIONS } = shared;

export function FuelMaintenanceCostsTab({
  tenantContext,
  vehicles = [],
  fuelAndExpenses = [],
  maintenanceSchedules = [],
  utilizationCosts = [],
  auditEvents = [],
  currencyCode = 'PKR',
  onRefresh
}) {
  const notify = useNotifications();
  const [busy, setBusy] = useState(false);

  const vehicleOptions = vehicles.map((v) => ({ value: v.id, label: v.plateNumber }));

  const [fuelForm, setFuelForm] = useState({
    vehicleId: '',
    entryKind: 'FUEL',
    fuelLiters: '45.000',
    totalAmountPkr: '12600.0000',
    odometerKm: ''
  });

  const [maintForm, setMaintForm] = useState({
    vehicleId: '',
    serviceName: '10,000 km Oil & Filter Service',
    maintenanceType: 'PREVENTIVE',
    intervalKm: '10000',
    estimatedCostPkr: '8500.0000'
  });

  async function handleSubmitFuel(e) {
    e.preventDefault();
    if (!fuelForm.vehicleId || !fuelForm.totalAmountPkr) {
      notify.error('Select vehicle and amount in PKR.');
      return;
    }
    setBusy(true);
    try {
      await fleetService.createFuelOrExpense(tenantContext, {
        vehicleId: fuelForm.vehicleId,
        entryKind: fuelForm.entryKind,
        fuelLiters: fuelForm.entryKind === 'FUEL' ? fuelForm.fuelLiters : undefined,
        totalAmountPkr: fuelForm.totalAmountPkr,
        odometerKm: fuelForm.odometerKm || undefined
      });
      notify.success('Fleet cost entry submitted for approval.');
      await onRefresh();
    } catch (err) {
      notify.error(err?.message || 'Unable to log fleet fuel/expense.');
    } finally {
      setBusy(false);
    }
  }

  async function handleCreateMaint(e) {
    e.preventDefault();
    if (!maintForm.vehicleId || !maintForm.serviceName) {
      notify.error('Select vehicle and maintenance description.');
      return;
    }
    setBusy(true);
    try {
      await fleetService.createMaintenanceSchedule(tenantContext, maintForm);
      notify.success('Maintenance schedule created.');
      await onRefresh();
    } catch (err) {
      notify.error(err?.message || 'Unable to schedule maintenance.');
    } finally {
      setBusy(false);
    }
  }

  async function handleApproveExpense(entry) {
    setBusy(true);
    try {
      await fleetService.decideFuelOrExpense(tenantContext, entry.id, {
        expectedVersion: entry.version,
        decision: 'APPROVE'
      });
      notify.success(`Approved ${entry.entryNumber}.`);
      await onRefresh();
    } catch (err) {
      notify.error(err?.message || 'Unable to approve expense.');
    } finally {
      setBusy(false);
    }
  }

  const expenseCols = [
    { key: 'entryNumber', label: 'Entry #' },
    { key: 'plateNumber', label: 'Vehicle' },
    { key: 'entryKind', label: 'Type' },
    {
      key: 'totalAmountPkr',
      label: `Amount (${currencyCode})`,
      render: (r) => `${currencyCode} ${r.totalAmountPkr}`
    },
    {
      key: 'status',
      label: 'Status',
      render: (r) => <StatusBadge status={r.status} />
    },
    {
      key: 'actions',
      label: 'Review',
      render: (r) =>
        r.status === 'SUBMITTED' ? (
          <PermissionGate permission={PERMISSIONS.FLEET_FUEL_EXPENSE_APPROVE}>
            <Button
              size="sm"
              variant="secondary"
              disabled={busy}
              onClick={() => handleApproveExpense(r)}
            >
              Approve
            </Button>
          </PermissionGate>
        ) : (
          <span>-</span>
        )
    }
  ];

  const utilCols = [
    { key: 'plateNumber', label: 'Vehicle' },
    { key: 'completedTripsCount', label: 'Trips' },
    { key: 'totalDistanceKm', label: 'Distance (km)' },
    { key: 'fuelEfficiencyKmPerL', label: 'km/L' },
    {
      key: 'totalTcoPkr',
      label: `Total TCO (${currencyCode})`,
      render: (r) => `${currencyCode} ${r.totalTcoPkr}`
    }
  ];

  return (
    <div className={styles.stack}>
      <div className={styles.panelGrid}>
        <PermissionGate permission={PERMISSIONS.FLEET_FUEL_EXPENSE_CREATE}>
          <form className={`${styles.detailCard} ${styles.stack}`} onSubmit={handleSubmitFuel}>
            <h3>Log Fuel or Operating Expense</h3>
            <div className={styles.formGrid}>
              <FormField label="Vehicle">
                <SelectInput
                  value={fuelForm.vehicleId}
                  onChange={(e) => setFuelForm({ ...fuelForm, vehicleId: e.target.value })}
                  options={[{ value: '', label: 'Select vehicle...' }, ...vehicleOptions]}
                />
              </FormField>
              <FormField label="Kind">
                <SelectInput
                  value={fuelForm.entryKind}
                  onChange={(e) => setFuelForm({ ...fuelForm, entryKind: e.target.value })}
                  options={[
                    { value: 'FUEL', label: 'Fuel Fill' },
                    { value: 'TOLL', label: 'Toll' },
                    { value: 'REPAIR', label: 'Minor Repair' },
                    { value: 'OTHER', label: 'Other' }
                  ]}
                />
              </FormField>
              <FormField label="Fuel Liters">
                <TextInput
                  value={fuelForm.fuelLiters}
                  onChange={(e) => setFuelForm({ ...fuelForm, fuelLiters: e.target.value })}
                />
              </FormField>
              <FormField label={`Total (${currencyCode})`}>
                <TextInput
                  value={fuelForm.totalAmountPkr}
                  onChange={(e) => setFuelForm({ ...fuelForm, totalAmountPkr: e.target.value })}
                />
              </FormField>
            </div>
            <div className={styles.actionsRow}>
              <Button type="submit" disabled={busy}>
                Submit Expense
              </Button>
            </div>
          </form>
        </PermissionGate>

        <PermissionGate permission={PERMISSIONS.FLEET_VEHICLE_MANAGE}>
          <form className={`${styles.detailCard} ${styles.stack}`} onSubmit={handleCreateMaint}>
            <h3>Schedule Preventive Maintenance</h3>
            <div className={styles.formGrid}>
              <FormField label="Vehicle">
                <SelectInput
                  value={maintForm.vehicleId}
                  onChange={(e) => setMaintForm({ ...maintForm, vehicleId: e.target.value })}
                  options={[{ value: '', label: 'Select vehicle...' }, ...vehicleOptions]}
                />
              </FormField>
              <FormField label="Service Description">
                <TextInput
                  value={maintForm.serviceName}
                  onChange={(e) => setMaintForm({ ...maintForm, serviceName: e.target.value })}
                />
              </FormField>
              <FormField label="Interval (km)">
                <TextInput
                  value={maintForm.intervalKm}
                  onChange={(e) => setMaintForm({ ...maintForm, intervalKm: e.target.value })}
                />
              </FormField>
              <FormField label={`Estimated Cost (${currencyCode})`}>
                <TextInput
                  value={maintForm.estimatedCostPkr}
                  onChange={(e) => setMaintForm({ ...maintForm, estimatedCostPkr: e.target.value })}
                />
              </FormField>
            </div>
            <div className={styles.actionsRow}>
              <Button type="submit" disabled={busy} variant="secondary">
                Create Service Schedule
              </Button>
            </div>
          </form>
        </PermissionGate>
      </div>

      <div className={styles.actionsRow}>
        <a href={fleetService.getUtilizationCsvExportUrl()} target="_blank" rel="noreferrer">
          <Button variant="secondary" size="sm">
            Export Fleet Costs CSV
          </Button>
        </a>
      </div>

      {fuelAndExpenses.length === 0 ? (
        <EmptyState
          title="No fuel or expense logs"
          description="Submit fuel or vehicle operating expenses above."
        />
      ) : (
        <DataTable columns={expenseCols} rows={fuelAndExpenses} rowKey="id" />
      )}

      {utilizationCosts.length > 0 && (
        <DataTable columns={utilCols} rows={utilizationCosts} rowKey="vehicleId" />
      )}

      {maintenanceSchedules.length > 0 && (
        <p className={styles.muted}>
          Maintenance schedules: {maintenanceSchedules.length} | Immutable audit events:{' '}
          {auditEvents.length}
        </p>
      )}
    </div>
  );
}
