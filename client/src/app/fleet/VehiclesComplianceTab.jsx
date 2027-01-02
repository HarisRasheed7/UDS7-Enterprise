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

export function VehiclesComplianceTab({
  tenantContext,
  vehicles = [],
  complianceRules = [],
  warehouses = [],
  currencyCode = 'PKR',
  onRefresh
}) {
  const notify = useNotifications();
  const [busy, setBusy] = useState(false);

  const locationOptions = warehouses
    .filter((w) => w.locationId)
    .map((w) => ({ value: w.locationId, label: `${w.code} - ${w.name}` }));
  const vehicleOptions = vehicles.map((v) => ({
    value: v.id,
    label: `${v.plateNumber} (${v.make} ${v.model})`
  }));

  const [vehForm, setVehForm] = useState({
    homeLocationId: '',
    plateNumber: '',
    make: '',
    model: '',
    modelYear: '2026',
    vehicleType: 'VAN',
    fuelType: 'DIESEL',
    jurisdictionCode: 'PK-FED',
    currentOdometerKm: '0.00'
  });

  const [ruleForm, setRuleForm] = useState({
    ruleCode: '',
    jurisdictionCode: 'PK-FED',
    jurisdictionName: 'Pakistan Federal',
    documentType: 'REGISTRATION',
    warningDaysBeforeExpiry: '30',
    blockDispatchOnExpiry: 'true'
  });

  const [docForm, setDocForm] = useState({
    vehicleId: '',
    documentType: 'REGISTRATION',
    jurisdictionCode: 'PK-FED',
    documentNumber: '',
    issueDate: new Date().toISOString().slice(0, 10),
    expiryDate: '',
    renewalCostPkr: '0.0000'
  });

  async function handleCreateVehicle(e) {
    e.preventDefault();
    if (!vehForm.homeLocationId || !vehForm.plateNumber || !vehForm.make || !vehForm.model) {
      notify.error('Home depot location, plate number, make, and model are required.');
      return;
    }
    setBusy(true);
    try {
      await fleetService.createVehicle(tenantContext, {
        homeLocationId: vehForm.homeLocationId,
        plateNumber: vehForm.plateNumber,
        make: vehForm.make,
        model: vehForm.model,
        modelYear: Number(vehForm.modelYear),
        vehicleType: vehForm.vehicleType,
        fuelType: vehForm.fuelType,
        jurisdictionCode: vehForm.jurisdictionCode,
        currentOdometerKm: vehForm.currentOdometerKm
      });
      notify.success(`Registered vehicle ${vehForm.plateNumber}.`);
      setVehForm((prev) => ({ ...prev, plateNumber: '' }));
      await onRefresh();
    } catch (err) {
      notify.error(err?.message || 'Unable to register vehicle.');
    } finally {
      setBusy(false);
    }
  }

  async function handleCreateRule(e) {
    e.preventDefault();
    if (!ruleForm.ruleCode || !ruleForm.jurisdictionCode || !ruleForm.jurisdictionName) {
      notify.error('Rule code, jurisdiction code, and jurisdiction name are required.');
      return;
    }
    setBusy(true);
    try {
      await fleetService.createComplianceRule(tenantContext, {
        ruleCode: ruleForm.ruleCode,
        jurisdictionCode: ruleForm.jurisdictionCode,
        jurisdictionName: ruleForm.jurisdictionName,
        documentType: ruleForm.documentType,
        warningDaysBeforeExpiry: Number(ruleForm.warningDaysBeforeExpiry),
        isMandatory: true,
        blockDispatchOnExpiry: ruleForm.blockDispatchOnExpiry === 'true'
      });
      notify.success(`Compliance rule ${ruleForm.ruleCode} configured.`);
      setRuleForm((prev) => ({ ...prev, ruleCode: '' }));
      await onRefresh();
    } catch (err) {
      notify.error(err?.message || 'Unable to save compliance rule.');
    } finally {
      setBusy(false);
    }
  }

  async function handleAddDocument(e) {
    e.preventDefault();
    if (!docForm.vehicleId || !docForm.documentNumber || !docForm.expiryDate) {
      notify.error('Select vehicle, document number, and expiry date.');
      return;
    }
    setBusy(true);
    try {
      await fleetService.addVehicleDocument(tenantContext, docForm.vehicleId, {
        documentType: docForm.documentType,
        jurisdictionCode: docForm.jurisdictionCode,
        documentNumber: docForm.documentNumber,
        issueDate: docForm.issueDate,
        expiryDate: docForm.expiryDate,
        renewalCostPkr: docForm.renewalCostPkr
      });
      notify.success(`Recorded ${docForm.documentType} document.`);
      setDocForm((prev) => ({ ...prev, documentNumber: '' }));
      await onRefresh();
    } catch (err) {
      notify.error(err?.message || 'Unable to record compliance document.');
    } finally {
      setBusy(false);
    }
  }

  const vehicleCols = [
    { key: 'vehicleCode', label: 'Code' },
    { key: 'plateNumber', label: 'Plate #' },
    {
      key: 'model',
      label: 'Vehicle',
      render: (r) => `${r.make} ${r.model} (${r.modelYear})`
    },
    { key: 'jurisdictionCode', label: 'Jurisdiction' },
    { key: 'currentOdometerKm', label: 'Odometer (km)' },
    {
      key: 'status',
      label: 'Operational',
      render: (r) => <StatusBadge status={r.status} />
    },
    {
      key: 'complianceStatus',
      label: 'Compliance',
      render: (r) => <StatusBadge status={r.complianceStatus} />
    }
  ];

  const ruleCols = [
    { key: 'rule_code', label: 'Rule Code' },
    { key: 'jurisdiction_code', label: 'Jurisdiction' },
    { key: 'document_type', label: 'Document Type' },
    { key: 'warning_days_before_expiry', label: 'Warn Days' },
    {
      key: 'block_dispatch_on_expiry',
      label: 'Dispatch Guard',
      render: (r) => (r.block_dispatch_on_expiry ? 'BLOCKING' : 'ADVISORY')
    }
  ];

  return (
    <div className={styles.stack}>
      <PermissionGate permission={PERMISSIONS.FLEET_VEHICLE_MANAGE}>
        <div className={styles.panelGrid}>
          <form className={`${styles.detailCard} ${styles.stack}`} onSubmit={handleCreateVehicle}>
            <h3>Register Fleet Vehicle</h3>
            <div className={styles.formGrid}>
              <FormField label="Home Depot Location">
                <SelectInput
                  value={vehForm.homeLocationId}
                  onChange={(e) => setVehForm({ ...vehForm, homeLocationId: e.target.value })}
                  options={[{ value: '', label: 'Select location...' }, ...locationOptions]}
                />
              </FormField>
              <FormField label="Plate Number">
                <TextInput
                  value={vehForm.plateNumber}
                  onChange={(e) => setVehForm({ ...vehForm, plateNumber: e.target.value })}
                  placeholder="LEA-26-4410"
                />
              </FormField>
              <FormField label="Make">
                <TextInput
                  value={vehForm.make}
                  onChange={(e) => setVehForm({ ...vehForm, make: e.target.value })}
                  placeholder="Suzuki"
                />
              </FormField>
              <FormField label="Model">
                <TextInput
                  value={vehForm.model}
                  onChange={(e) => setVehForm({ ...vehForm, model: e.target.value })}
                  placeholder="Ravi Delivery"
                />
              </FormField>
              <FormField label="Jurisdiction Code">
                <TextInput
                  value={vehForm.jurisdictionCode}
                  onChange={(e) => setVehForm({ ...vehForm, jurisdictionCode: e.target.value })}
                />
              </FormField>
              <FormField label="Initial Odometer (km)">
                <TextInput
                  value={vehForm.currentOdometerKm}
                  onChange={(e) => setVehForm({ ...vehForm, currentOdometerKm: e.target.value })}
                />
              </FormField>
            </div>
            <div className={styles.actionsRow}>
              <Button type="submit" disabled={busy}>
                Register Vehicle
              </Button>
            </div>
          </form>

          <form className={`${styles.detailCard} ${styles.stack}`} onSubmit={handleAddDocument}>
            <h3>Record Compliance Document</h3>
            <div className={styles.formGrid}>
              <FormField label="Vehicle">
                <SelectInput
                  value={docForm.vehicleId}
                  onChange={(e) => setDocForm({ ...docForm, vehicleId: e.target.value })}
                  options={[{ value: '', label: 'Select vehicle...' }, ...vehicleOptions]}
                />
              </FormField>
              <FormField label="Document Type">
                <SelectInput
                  value={docForm.documentType}
                  onChange={(e) => setDocForm({ ...docForm, documentType: e.target.value })}
                  options={[
                    { value: 'REGISTRATION', label: 'Registration' },
                    { value: 'INSURANCE', label: 'Insurance' },
                    { value: 'FITNESS_CERT', label: 'Fitness Certificate' },
                    { value: 'ROUTE_PERMIT', label: 'Route Permit' },
                    { value: 'EMISSIONS', label: 'Emissions' },
                    { value: 'TAX_TOKEN', label: 'Tax Token' }
                  ]}
                />
              </FormField>
              <FormField label="Document Number">
                <TextInput
                  value={docForm.documentNumber}
                  onChange={(e) => setDocForm({ ...docForm, documentNumber: e.target.value })}
                  placeholder="REG-PK-2027-01"
                />
              </FormField>
              <FormField label="Expiry Date">
                <TextInput
                  type="date"
                  value={docForm.expiryDate}
                  onChange={(e) => setDocForm({ ...docForm, expiryDate: e.target.value })}
                />
              </FormField>
              <FormField label={`Renewal Fee (${currencyCode})`}>
                <TextInput
                  value={docForm.renewalCostPkr}
                  onChange={(e) => setDocForm({ ...docForm, renewalCostPkr: e.target.value })}
                />
              </FormField>
            </div>
            <div className={styles.actionsRow}>
              <Button type="submit" disabled={busy}>
                Save Compliance Doc
              </Button>
            </div>
          </form>
        </div>

        <form className={`${styles.detailCard} ${styles.stack}`} onSubmit={handleCreateRule}>
          <h3>Configure Jurisdiction Compliance Rule</h3>
          <div className={styles.formGrid}>
            <FormField label="Rule Code">
              <TextInput
                value={ruleForm.ruleCode}
                onChange={(e) => setRuleForm({ ...ruleForm, ruleCode: e.target.value })}
                placeholder="PK-FED-REG"
              />
            </FormField>
            <FormField label="Jurisdiction Code">
              <TextInput
                value={ruleForm.jurisdictionCode}
                onChange={(e) => setRuleForm({ ...ruleForm, jurisdictionCode: e.target.value })}
              />
            </FormField>
            <FormField label="Document Type">
              <SelectInput
                value={ruleForm.documentType}
                onChange={(e) => setRuleForm({ ...ruleForm, documentType: e.target.value })}
                options={[
                  { value: 'REGISTRATION', label: 'Registration' },
                  { value: 'INSURANCE', label: 'Insurance' },
                  { value: 'FITNESS_CERT', label: 'Fitness Certificate' },
                  { value: 'ROUTE_PERMIT', label: 'Route Permit' }
                ]}
              />
            </FormField>
            <FormField label="Dispatch Block on Expiry">
              <SelectInput
                value={ruleForm.blockDispatchOnExpiry}
                onChange={(e) =>
                  setRuleForm({ ...ruleForm, blockDispatchOnExpiry: e.target.value })
                }
                options={[
                  { value: 'true', label: 'Block Dispatch' },
                  { value: 'false', label: 'Advisory Only' }
                ]}
              />
            </FormField>
          </div>
          <div className={styles.actionsRow}>
            <Button type="submit" disabled={busy} variant="secondary">
              Add Jurisdiction Rule
            </Button>
          </div>
        </form>
      </PermissionGate>

      {vehicles.length === 0 ? (
        <EmptyState title="No vehicles registered" description="Register fleet vehicles above." />
      ) : (
        <DataTable columns={vehicleCols} rows={vehicles} rowKey="id" />
      )}

      {complianceRules.length > 0 && (
        <DataTable columns={ruleCols} rows={complianceRules} rowKey="id" />
      )}
    </div>
  );
}
