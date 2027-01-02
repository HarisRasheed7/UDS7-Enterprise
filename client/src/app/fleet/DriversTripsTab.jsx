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

export function DriversTripsTab({
  tenantContext,
  vehicles = [],
  drivers = [],
  assignments = [],
  trips = [],
  sensitiveUnmasked = false,
  onRefresh
}) {
  const notify = useNotifications();
  const [busy, setBusy] = useState(false);

  const vehicleOptions = vehicles.map((v) => ({ value: v.id, label: v.plateNumber }));
  const driverOptions = drivers.map((d) => ({
    value: d.id,
    label: `${d.driverCode} - ${d.fullName}`
  }));

  const [drvForm, setDrvForm] = useState({
    fullName: '',
    licenseClass: 'LTV',
    licenseNumber: '',
    licenseExpiryDate: ''
  });

  const [tripForm, setTripForm] = useState({
    vehicleId: '',
    driverId: '',
    originLabel: 'Lahore Hub',
    destinationLabel: 'Karachi Central',
    startOdometerKm: ''
  });

  async function handleCreateDriver(e) {
    e.preventDefault();
    if (!drvForm.fullName || !drvForm.licenseNumber || !drvForm.licenseExpiryDate) {
      notify.error('Driver name, license number, and license expiry date are required.');
      return;
    }
    setBusy(true);
    try {
      await fleetService.createDriver(tenantContext, drvForm);
      notify.success(`Onboarded driver ${drvForm.fullName}.`);
      setDrvForm((prev) => ({ ...prev, fullName: '', licenseNumber: '' }));
      await onRefresh();
    } catch (err) {
      notify.error(err?.message || 'Unable to onboard driver.');
    } finally {
      setBusy(false);
    }
  }

  async function handleCreateTrip(e) {
    e.preventDefault();
    if (!tripForm.vehicleId || !tripForm.originLabel || !tripForm.destinationLabel) {
      notify.error('Select vehicle, origin, and destination.');
      return;
    }
    setBusy(true);
    try {
      await fleetService.createTrip(tenantContext, {
        vehicleId: tripForm.vehicleId,
        driverId: tripForm.driverId || null,
        originLabel: tripForm.originLabel,
        destinationLabel: tripForm.destinationLabel,
        startOdometerKm: tripForm.startOdometerKm || undefined,
        dispatchNow: true
      });
      notify.success('Trip dispatched.');
      await onRefresh();
    } catch (err) {
      notify.error(err?.message || 'Unable to dispatch trip.');
    } finally {
      setBusy(false);
    }
  }

  const driverCols = [
    { key: 'driverCode', label: 'Code' },
    { key: 'fullName', label: 'Driver Name' },
    { key: 'licenseClass', label: 'Class' },
    { key: 'licenseNumber', label: 'License #' },
    { key: 'licenseExpiryDate', label: 'Expiry' },
    {
      key: 'status',
      label: 'Status',
      render: (r) => <StatusBadge status={r.status} />
    }
  ];

  const tripCols = [
    { key: 'tripNumber', label: 'Trip #' },
    { key: 'plateNumber', label: 'Vehicle' },
    { key: 'driverName', label: 'Driver' },
    {
      key: 'route',
      label: 'Route',
      render: (r) => `${r.originLabel} -> ${r.destinationLabel}`
    },
    { key: 'distanceKm', label: 'Distance (km)' },
    {
      key: 'status',
      label: 'Status',
      render: (r) => <StatusBadge status={r.status} />
    }
  ];

  return (
    <div className={styles.stack}>
      <p className={styles.muted}>
        Driver & precise location visibility:{' '}
        <strong>{sensitiveUnmasked ? 'Unmasked (Authorized)' : 'Restricted PII Masked'}</strong>
      </p>

      <div className={styles.panelGrid}>
        <PermissionGate permission={PERMISSIONS.FLEET_DRIVER_MANAGE}>
          <form className={`${styles.detailCard} ${styles.stack}`} onSubmit={handleCreateDriver}>
            <h3>Onboard Fleet Driver</h3>
            <div className={styles.formGrid}>
              <FormField label="Full Name">
                <TextInput
                  value={drvForm.fullName}
                  onChange={(e) => setDrvForm({ ...drvForm, fullName: e.target.value })}
                  placeholder="Kamran Tariq"
                />
              </FormField>
              <FormField label="License Class">
                <SelectInput
                  value={drvForm.licenseClass}
                  onChange={(e) => setDrvForm({ ...drvForm, licenseClass: e.target.value })}
                  options={[
                    { value: 'LTV', label: 'LTV' },
                    { value: 'HTV', label: 'HTV' },
                    { value: 'PSV', label: 'PSV' }
                  ]}
                />
              </FormField>
              <FormField label="License Number">
                <TextInput
                  value={drvForm.licenseNumber}
                  onChange={(e) => setDrvForm({ ...drvForm, licenseNumber: e.target.value })}
                  placeholder="LHR-992104"
                />
              </FormField>
              <FormField label="License Expiry">
                <TextInput
                  type="date"
                  value={drvForm.licenseExpiryDate}
                  onChange={(e) => setDrvForm({ ...drvForm, licenseExpiryDate: e.target.value })}
                />
              </FormField>
            </div>
            <div className={styles.actionsRow}>
              <Button type="submit" disabled={busy}>
                Save Driver
              </Button>
            </div>
          </form>
        </PermissionGate>

        <PermissionGate permission={PERMISSIONS.FLEET_TRIP_MANAGE}>
          <form className={`${styles.detailCard} ${styles.stack}`} onSubmit={handleCreateTrip}>
            <h3>Dispatch Trip & Mileage Log</h3>
            <div className={styles.formGrid}>
              <FormField label="Vehicle">
                <SelectInput
                  value={tripForm.vehicleId}
                  onChange={(e) => setTripForm({ ...tripForm, vehicleId: e.target.value })}
                  options={[{ value: '', label: 'Select vehicle...' }, ...vehicleOptions]}
                />
              </FormField>
              <FormField label="Driver">
                <SelectInput
                  value={tripForm.driverId}
                  onChange={(e) => setTripForm({ ...tripForm, driverId: e.target.value })}
                  options={[{ value: '', label: 'Optional driver...' }, ...driverOptions]}
                />
              </FormField>
              <FormField label="Origin">
                <TextInput
                  value={tripForm.originLabel}
                  onChange={(e) => setTripForm({ ...tripForm, originLabel: e.target.value })}
                />
              </FormField>
              <FormField label="Destination">
                <TextInput
                  value={tripForm.destinationLabel}
                  onChange={(e) => setTripForm({ ...tripForm, destinationLabel: e.target.value })}
                />
              </FormField>
            </div>
            <div className={styles.actionsRow}>
              <Button type="submit" disabled={busy}>
                Dispatch Trip
              </Button>
            </div>
          </form>
        </PermissionGate>
      </div>

      {drivers.length === 0 ? (
        <EmptyState title="No fleet drivers" description="Add fleet drivers above." />
      ) : (
        <DataTable columns={driverCols} rows={drivers} rowKey="id" />
      )}

      {trips.length > 0 && <DataTable columns={tripCols} rows={trips} rowKey="id" />}
      {assignments.length > 0 && (
        <p className={styles.muted}>Active assignments tracked: {assignments.length}</p>
      )}
    </div>
  );
}
