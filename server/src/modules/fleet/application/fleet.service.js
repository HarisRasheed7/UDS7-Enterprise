'use strict';

const { PERMISSIONS, formatMoney, toDecimal } = require('@platform/shared');
const { withTenantTransaction } = require('../../../database');
const { BusinessRuleError, NotFoundError } = require('../../../utils/errors');
const domain = require('../domain');
const repo = require('../infrastructure/repositories');
const {
  assertVersion,
  authorizeFleet,
  emitFleetAudit,
  hasFleetPermission,
  runWithFleetIdempotency
} = require('./fleetSupport');

function formatVehicleRow(v, compliance = null) {
  if (!v) return null;
  return {
    id: v.id,
    organizationId: v.organization_id,
    companyId: v.company_id,
    branchId: v.branch_id || null,
    homeLocationId: v.home_location_id,
    homeLocationName: v.home_location_name || null,
    assetId: v.asset_id || null,
    vehicleCode: v.vehicle_code,
    plateNumber: v.plate_number,
    vinOrChassis: v.vin_or_chassis || null,
    make: v.make,
    model: v.model,
    modelYear: v.model_year,
    vehicleType: v.vehicle_type,
    fuelType: v.fuel_type,
    ownershipType: v.ownership_type,
    jurisdictionCode: v.jurisdiction_code,
    payloadCapacityKg: toDecimal(v.payload_capacity_kg || 0).toFixed(2),
    currentOdometerKm: toDecimal(v.current_odometer_km || 0).toFixed(2),
    acquisitionCostPkr: formatMoney(v.acquisition_cost_pkr || 0),
    currencyCode: v.currency_code || 'PKR',
    status: v.status,
    complianceStatus: compliance?.complianceStatus || 'COMPLIANT',
    dispatchBlocked: compliance?.dispatchBlocked || false,
    blockingReasons: compliance?.blockingReasons || [],
    ruleFindings: compliance?.ruleFindings || [],
    notes: v.notes || null,
    version: v.version,
    createdAt: v.created_at,
    updatedAt: v.updated_at
  };
}

function formatDocumentRow(d, warnDays = 30) {
  return {
    id: d.id,
    organizationId: d.organization_id,
    vehicleId: d.vehicle_id,
    documentType: d.document_type,
    jurisdictionCode: d.jurisdiction_code,
    documentNumber: d.document_number,
    issuerName: d.issuer_name || null,
    issueDate: domain.formatDateColumn(d.issue_date),
    expiryDate: domain.formatDateColumn(d.expiry_date),
    renewalCostPkr: formatMoney(d.renewal_cost_pkr || 0),
    currencyCode: d.currency_code || 'PKR',
    status: d.status,
    complianceState: domain.evaluateDocumentCompliance(d, warnDays),
    notes: d.notes || null,
    version: d.version,
    createdAt: d.created_at
  };
}

function formatFuelExpenseRow(f) {
  return {
    id: f.id,
    organizationId: f.organization_id,
    entryNumber: f.entry_number,
    entryKind: f.entry_kind,
    vehicleId: f.vehicle_id,
    plateNumber: f.plate_number || null,
    driverId: f.driver_id || null,
    driverName: f.driver_name || null,
    tripId: f.trip_id || null,
    entryDate: domain.formatDateColumn(f.entry_date),
    odometerKm: toDecimal(f.odometer_km || 0).toFixed(2),
    fuelLiters:
      f.fuel_liters !== null && f.fuel_liters !== undefined
        ? toDecimal(f.fuel_liters).toFixed(3)
        : null,
    unitPricePkr:
      f.unit_price_pkr !== null && f.unit_price_pkr !== undefined
        ? formatMoney(f.unit_price_pkr)
        : null,
    totalAmountPkr: formatMoney(f.total_amount_pkr || 0),
    currencyCode: f.currency_code || 'PKR',
    vendorName: f.vendor_name || null,
    invoiceRef: f.invoice_ref || null,
    status: f.status,
    notes: f.notes || null,
    decisionReason: f.decision_reason || null,
    approvedAt: f.approved_at || null,
    version: f.version,
    createdAt: f.created_at
  };
}

function formatMaintenanceRow(m) {
  const effectiveStatus = domain.evaluateMaintenanceDueStatus(m, m.current_odometer_km || 0);
  return {
    id: m.id,
    organizationId: m.organization_id,
    scheduleNumber: m.schedule_number,
    vehicleId: m.vehicle_id,
    plateNumber: m.plate_number || null,
    serviceName: m.service_name,
    maintenanceType: m.maintenance_type,
    intervalKm:
      m.interval_km !== null && m.interval_km !== undefined
        ? toDecimal(m.interval_km).toFixed(2)
        : null,
    intervalDays: m.interval_days || null,
    lastServiceDate: domain.formatDateColumn(m.last_service_date),
    lastServiceOdometerKm: toDecimal(m.last_service_odometer_km || 0).toFixed(2),
    nextDueDate: domain.formatDateColumn(m.next_due_date),
    nextDueOdometerKm:
      m.next_due_odometer_km !== null && m.next_due_odometer_km !== undefined
        ? toDecimal(m.next_due_odometer_km).toFixed(2)
        : null,
    estimatedCostPkr: formatMoney(m.estimated_cost_pkr || 0),
    actualCostPkr: formatMoney(m.actual_cost_pkr || 0),
    currencyCode: m.currency_code || 'PKR',
    maintenanceWorkOrderId: m.maintenance_work_order_id || null,
    status: effectiveStatus,
    completedAt: m.completed_at || null,
    notes: m.notes || null,
    version: m.version,
    createdAt: m.created_at
  };
}

async function resolveCompanyId(client, tenantContext) {
  if (tenantContext.companyId) return tenantContext.companyId;
  const res = await client.query(
    `SELECT id FROM companies WHERE organization_id = $1 ORDER BY is_default DESC, created_at ASC LIMIT 1`,
    [tenantContext.organizationId]
  );
  if (!res.rows[0]) throw new BusinessRuleError('No default company exists for organization.');
  return res.rows[0].id;
}

async function getOverview({ pool, tenantContext, tenantCache = null }) {
  await authorizeFleet({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.FLEET_FLEET_VIEW
  });
  const canViewSensitive = await hasFleetPermission({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.FLEET_DRIVER_SENSITIVE_VIEW
  });

  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const rules = await repo.listComplianceRules(client, orgId);
    const vehicles = await repo.listVehicles(client, orgId);
    const docs = await repo.listVehicleDocuments(client, orgId);
    const drivers = await repo.listDrivers(client, orgId);
    const assignments = await repo.listAssignments(client, orgId);
    const trips = await repo.listTrips(client, orgId);
    const records = await repo.listInspectionsAndIncidents(client, orgId);
    const expenses = await repo.listFuelAndExpenses(client, orgId);
    const maintenance = await repo.listMaintenanceSchedules(client, orgId);

    const enrichedVehicles = vehicles.map((v) => {
      const vDocs = docs.filter((d) => d.vehicle_id === v.id);
      return formatVehicleRow(
        v,
        domain.evaluateVehicleCompliance({ vehicle: v, rules, documents: vDocs })
      );
    });

    const utilReports = vehicles.map((v) =>
      domain.computeVehicleUtilizationAndCosts({
        vehicle: v,
        trips,
        fuelExpenses: expenses,
        documents: docs,
        maintenanceSchedules: maintenance
      })
    );

    const totalCostPkr = utilReports.reduce((acc, r) => acc.plus(r.totalTcoPkr || 0), toDecimal(0));
    const formattedMaintenance = maintenance.map(formatMaintenanceRow);

    return {
      kpis: {
        totalVehicles: vehicles.length,
        activeVehicles: vehicles.filter((v) => v.status === 'ACTIVE').length,
        activeDrivers: drivers.filter((d) => d.status === 'ACTIVE').length,
        activeAssignments: assignments.filter((a) => a.status === 'ACTIVE').length,
        activeTrips: trips.filter((t) => t.status === 'IN_PROGRESS').length,
        complianceAlerts: enrichedVehicles.filter((v) => v.complianceStatus !== 'COMPLIANT').length,
        maintenanceDueCount: formattedMaintenance.filter((m) =>
          ['DUE_SOON', 'OVERDUE'].includes(m.status)
        ).length,
        openIncidentsCount: records.filter(
          (r) => r.record_kind === 'INCIDENT' && ['OPEN', 'ACTION_REQUIRED'].includes(r.status)
        ).length,
        pendingExpenseApprovals: expenses.filter((e) => e.status === 'SUBMITTED').length,
        totalFleetCostPkr: formatMoney(totalCostPkr),
        sensitiveFieldsUnmasked: canViewSensitive
      },
      complianceRules: rules,
      vehicles: enrichedVehicles,
      drivers: drivers.map((d) => domain.redactDriverRow(d, canViewSensitive)),
      assignments,
      trips: trips.map((t) => domain.redactTripRow(t, canViewSensitive)),
      inspectionsAndIncidents: records.map((r) =>
        domain.redactInspectionIncidentRow(r, canViewSensitive)
      ),
      fuelAndExpenses: expenses.map(formatFuelExpenseRow),
      maintenanceSchedules: formattedMaintenance,
      utilizationCosts: utilReports
    };
  });
}

async function listComplianceRules({ pool, tenantContext, tenantCache = null }) {
  await authorizeFleet({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.FLEET_FLEET_VIEW
  });
  return withTenantTransaction(pool, tenantContext, (client) =>
    repo.listComplianceRules(client, tenantContext.organizationId)
  );
}

async function createComplianceRule({
  pool,
  tenantContext,
  tenantCache = null,
  payload,
  context = {}
}) {
  await authorizeFleet({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.FLEET_VEHICLE_MANAGE
  });
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const created = await repo.insertComplianceRule(client, {
      organizationId: orgId,
      ...payload,
      actorUserId: tenantContext.userId
    });
    await emitFleetAudit(client, tenantContext, {
      action: 'FLEET_COMPLIANCE_RULE_CREATED',
      entityType: 'fleet_compliance_rule',
      auditEntityType: 'COMPLIANCE_RULE',
      entityId: created.id,
      documentNumber: created.rule_code,
      summary: `Created jurisdiction compliance rule ${created.rule_code} (${created.jurisdiction_code} / ${created.document_type}).`,
      context
    });
    return created;
  });
}

async function listVehicles({ pool, tenantContext, tenantCache = null, filters = {} }) {
  await authorizeFleet({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.FLEET_FLEET_VIEW
  });
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const rules = await repo.listComplianceRules(client, orgId);
    const vehicles = await repo.listVehicles(client, orgId, filters);
    const docs = await repo.listVehicleDocuments(client, orgId);
    return vehicles.map((v) =>
      formatVehicleRow(
        v,
        domain.evaluateVehicleCompliance({
          vehicle: v,
          rules,
          documents: docs.filter((d) => d.vehicle_id === v.id)
        })
      )
    );
  });
}

async function getVehicleById({ pool, tenantContext, tenantCache = null, vehicleId }) {
  await authorizeFleet({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.FLEET_FLEET_VIEW
  });
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const vehicle = await repo.findVehicleById(client, orgId, vehicleId);
    if (!vehicle) throw new NotFoundError('Fleet vehicle was not found.');
    const rules = await repo.listComplianceRules(client, orgId);
    const docs = await repo.listVehicleDocuments(client, orgId, vehicleId);
    const compliance = domain.evaluateVehicleCompliance({ vehicle, rules, documents: docs });
    return {
      ...formatVehicleRow(vehicle, compliance),
      documents: docs.map((d) => formatDocumentRow(d))
    };
  });
}

async function createVehicle({ pool, tenantContext, tenantCache = null, payload, context = {} }) {
  await authorizeFleet({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.FLEET_VEHICLE_MANAGE
  });
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const companyId = await resolveCompanyId(client, tenantContext);
    const vehicleCode = await repo.generateDocumentNumber(client, orgId, 'VEHICLE', 'VEH');
    const created = await repo.insertVehicle(client, {
      organizationId: orgId,
      companyId,
      branchId: tenantContext.branchId || null,
      vehicleCode,
      ...payload,
      actorUserId: tenantContext.userId
    });
    const rules = await repo.listComplianceRules(client, orgId);
    const compliance = domain.evaluateVehicleCompliance({
      vehicle: created,
      rules,
      documents: []
    });
    await emitFleetAudit(client, tenantContext, {
      action: 'FLEET_VEHICLE_CREATED',
      entityType: 'fleet_vehicle',
      auditEntityType: 'VEHICLE',
      entityId: created.id,
      documentNumber: created.vehicle_code,
      summary: `Registered vehicle ${created.plate_number} (${created.make} ${created.model}, ${created.jurisdiction_code}).`,
      outboxEventType: 'fleet.vehicle.created',
      outboxPayload: { vehicleId: created.id, plateNumber: created.plate_number },
      context
    });
    return formatVehicleRow(created, compliance);
  });
}

async function updateVehicle({
  pool,
  tenantContext,
  tenantCache = null,
  vehicleId,
  payload,
  context = {}
}) {
  await authorizeFleet({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.FLEET_VEHICLE_MANAGE
  });
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const existing = await repo.findVehicleById(client, orgId, vehicleId, true);
    if (!existing) throw new NotFoundError('Fleet vehicle was not found.');
    assertVersion(existing.version, payload.expectedVersion, 'fleet vehicle');
    if (payload.currentOdometerKm !== undefined) {
      domain.assertOdometerMonotonic(existing, payload.currentOdometerKm, 'update');
    }
    const updated = await repo.updateVehicle(client, orgId, vehicleId, {
      ...payload,
      actorUserId: tenantContext.userId
    });
    const rules = await repo.listComplianceRules(client, orgId);
    const docs = await repo.listVehicleDocuments(client, orgId, vehicleId);
    await emitFleetAudit(client, tenantContext, {
      action: 'FLEET_VEHICLE_UPDATED',
      entityType: 'fleet_vehicle',
      auditEntityType: 'VEHICLE',
      entityId: updated.id,
      documentNumber: updated.vehicle_code,
      summary: `Updated vehicle ${updated.plate_number} (status=${updated.status}, odo=${updated.current_odometer_km}).`,
      context
    });
    return formatVehicleRow(
      updated,
      domain.evaluateVehicleCompliance({ vehicle: updated, rules, documents: docs })
    );
  });
}

async function addVehicleDocument({
  pool,
  tenantContext,
  tenantCache = null,
  vehicleId,
  payload,
  context = {}
}) {
  await authorizeFleet({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.FLEET_VEHICLE_MANAGE
  });
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const vehicle = await repo.findVehicleById(client, orgId, vehicleId, true);
    if (!vehicle) throw new NotFoundError('Fleet vehicle was not found.');
    if (payload.expiryDate < payload.issueDate) {
      throw new BusinessRuleError('Document expiryDate cannot precede issueDate.');
    }
    await repo.supersedeVehicleDocsByType(
      client,
      orgId,
      vehicleId,
      payload.documentType,
      tenantContext.userId
    );
    const doc = await repo.insertVehicleDocument(client, {
      organizationId: orgId,
      vehicleId,
      ...payload,
      actorUserId: tenantContext.userId
    });
    await emitFleetAudit(client, tenantContext, {
      action: 'FLEET_VEHICLE_DOCUMENT_RECORDED',
      entityType: 'fleet_vehicle_document',
      auditEntityType: 'VEHICLE_DOC',
      entityId: doc.id,
      documentNumber: doc.document_number,
      summary: `Recorded ${doc.document_type} document ${doc.document_number} for ${vehicle.plate_number} expiring ${payload.expiryDate}.`,
      context
    });
    return formatDocumentRow(doc);
  });
}

async function listDrivers({ pool, tenantContext, tenantCache = null }) {
  await authorizeFleet({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.FLEET_FLEET_VIEW
  });
  const canViewSensitive = await hasFleetPermission({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.FLEET_DRIVER_SENSITIVE_VIEW
  });
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const rows = await repo.listDrivers(client, tenantContext.organizationId);
    return rows.map((d) => domain.redactDriverRow(d, canViewSensitive));
  });
}

async function createDriver({ pool, tenantContext, tenantCache = null, payload, context = {} }) {
  await authorizeFleet({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.FLEET_DRIVER_MANAGE
  });
  const canViewSensitive = await hasFleetPermission({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.FLEET_DRIVER_SENSITIVE_VIEW
  });
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const driverCode = await repo.generateDocumentNumber(client, orgId, 'DRIVER', 'DRV');
    const created = await repo.insertDriver(client, {
      organizationId: orgId,
      driverCode,
      ...payload,
      actorUserId: tenantContext.userId
    });
    await emitFleetAudit(client, tenantContext, {
      action: 'FLEET_DRIVER_CREATED',
      entityType: 'fleet_driver',
      auditEntityType: 'DRIVER',
      entityId: created.id,
      documentNumber: created.driver_code,
      summary: `Onboarded driver ${created.full_name} (${created.driver_code}, class ${created.license_class}).`,
      context
    });
    return domain.redactDriverRow(created, canViewSensitive);
  });
}

async function listAssignments({ pool, tenantContext, tenantCache = null }) {
  await authorizeFleet({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.FLEET_FLEET_VIEW
  });
  return withTenantTransaction(pool, tenantContext, (client) =>
    repo.listAssignments(client, tenantContext.organizationId)
  );
}

async function createAssignment({
  pool,
  tenantContext,
  tenantCache = null,
  payload,
  context = {}
}) {
  await authorizeFleet({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.FLEET_DRIVER_MANAGE
  });
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const vehicle = await repo.findVehicleById(client, orgId, payload.vehicleId, true);
    if (!vehicle) throw new NotFoundError('Fleet vehicle was not found.');
    const driver = await repo.findDriverById(client, orgId, payload.driverId, true);
    if (!driver) throw new NotFoundError('Fleet driver was not found.');

    const existingActive = await repo.findActiveAssignmentForVehicle(client, orgId, vehicle.id);
    if (existingActive) {
      throw new BusinessRuleError(
        `Vehicle ${vehicle.plate_number} already has active assignment ${existingActive.assignment_number}. Complete it first.`
      );
    }

    const startOdo = domain.assertOdometerMonotonic(
      vehicle,
      payload.startOdometerKm ?? vehicle.current_odometer_km,
      'assignment start'
    );
    const assignmentNumber = await repo.generateDocumentNumber(client, orgId, 'ASSIGNMENT', 'ASG');
    const created = await repo.insertAssignment(client, {
      organizationId: orgId,
      assignmentNumber,
      vehicleId: vehicle.id,
      driverId: driver.id,
      startDate: payload.startDate || domain.getTodayIsoDate(),
      startOdometerKm: startOdo,
      notes: payload.notes,
      actorUserId: tenantContext.userId
    });
    await emitFleetAudit(client, tenantContext, {
      action: 'FLEET_ASSIGNMENT_CREATED',
      entityType: 'fleet_assignment',
      auditEntityType: 'ASSIGNMENT',
      entityId: created.id,
      documentNumber: created.assignment_number,
      summary: `Assigned driver ${driver.full_name} to ${vehicle.plate_number} (${created.assignment_number}).`,
      context
    });
    return created;
  });
}

async function completeAssignment({
  pool,
  tenantContext,
  tenantCache = null,
  assignmentId,
  payload,
  context = {}
}) {
  await authorizeFleet({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.FLEET_DRIVER_MANAGE
  });
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const existing = await repo.findAssignmentById(client, orgId, assignmentId, true);
    if (!existing) throw new NotFoundError('Vehicle assignment was not found.');
    assertVersion(existing.version, payload.expectedVersion, 'vehicle assignment');
    if (existing.status !== 'ACTIVE') {
      throw new BusinessRuleError(
        `Assignment ${existing.assignment_number} is already ${existing.status}.`
      );
    }
    const vehicle = await repo.findVehicleById(client, orgId, existing.vehicle_id, true);
    const nextOdo = domain.assertOdometerMonotonic(
      vehicle,
      payload.endOdometerKm ?? vehicle.current_odometer_km,
      'assignment completion'
    );
    const updated = await repo.completeAssignment(client, orgId, assignmentId, {
      endDate: payload.endDate || domain.getTodayIsoDate(),
      endOdometerKm: nextOdo,
      notes: payload.notes,
      actorUserId: tenantContext.userId
    });
    if (toDecimal(nextOdo).gt(vehicle.current_odometer_km || 0)) {
      await repo.updateVehicle(client, orgId, vehicle.id, {
        currentOdometerKm: nextOdo,
        actorUserId: tenantContext.userId
      });
    }
    await emitFleetAudit(client, tenantContext, {
      action: 'FLEET_ASSIGNMENT_COMPLETED',
      entityType: 'fleet_assignment',
      auditEntityType: 'ASSIGNMENT',
      entityId: updated.id,
      documentNumber: updated.assignment_number,
      summary: `Completed vehicle assignment ${updated.assignment_number} at odometer ${nextOdo} km.`,
      context
    });
    return updated;
  });
}

async function listTrips({ pool, tenantContext, tenantCache = null }) {
  await authorizeFleet({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.FLEET_FLEET_VIEW
  });
  const canViewSensitive = await hasFleetPermission({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.FLEET_DRIVER_SENSITIVE_VIEW
  });
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const rows = await repo.listTrips(client, tenantContext.organizationId);
    return rows.map((t) => domain.redactTripRow(t, canViewSensitive));
  });
}

async function createTrip({
  pool,
  tenantContext,
  tenantCache = null,
  payload,
  idempotencyKey = null,
  context = {}
}) {
  await authorizeFleet({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.FLEET_TRIP_MANAGE
  });
  const canViewSensitive = await hasFleetPermission({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.FLEET_DRIVER_SENSITIVE_VIEW
  });
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const { replayed, data } = await runWithFleetIdempotency(client, tenantContext, {
      operationScope: 'FLEET_TRIP_CREATE',
      idempotencyKey,
      requestPayload: payload,
      responseStatus: 201,
      execute: async () => {
        const orgId = tenantContext.organizationId;
        const companyId = await resolveCompanyId(client, tenantContext);
        const vehicle = await repo.findVehicleById(client, orgId, payload.vehicleId, true);
        if (!vehicle) throw new NotFoundError('Fleet vehicle was not found.');
        const driver = payload.driverId
          ? await repo.findDriverById(client, orgId, payload.driverId)
          : null;
        if (payload.driverId && !driver) throw new NotFoundError('Fleet driver was not found.');

        const startOdo = domain.assertOdometerMonotonic(
          vehicle,
          payload.startOdometerKm ?? vehicle.current_odometer_km,
          'trip start'
        );

        let initialStatus = 'PLANNED';
        let startedAt = null;

        if (payload.dispatchNow) {
          const rules = await repo.listComplianceRules(client, orgId);
          const docs = await repo.listVehicleDocuments(client, orgId, vehicle.id);
          const compliance = domain.evaluateVehicleCompliance({ vehicle, rules, documents: docs });
          domain.assertTripDispatchAllowed({
            vehicle,
            complianceEvaluation: compliance,
            startOdometerKm: startOdo,
            driver
          });
          initialStatus = 'IN_PROGRESS';
          startedAt = new Date().toISOString();
        }

        const tripNumber = await repo.generateDocumentNumber(client, orgId, 'TRIP', 'TRP');
        const created = await repo.insertTrip(client, {
          organizationId: orgId,
          companyId,
          branchId: tenantContext.branchId || null,
          tripNumber,
          vehicleId: vehicle.id,
          driverId: payload.driverId || null,
          routeId: payload.routeId || null,
          shipmentId: payload.shipmentId || null,
          tripDate: payload.tripDate || domain.getTodayIsoDate(),
          originLabel: payload.originLabel,
          destinationLabel: payload.destinationLabel,
          startGpsCoords: payload.startGpsCoords,
          liveLocationNote: payload.liveLocationNote,
          startOdometerKm: startOdo,
          status: initialStatus,
          startedAt,
          notes: payload.notes,
          actorUserId: tenantContext.userId
        });

        await emitFleetAudit(client, tenantContext, {
          action: payload.dispatchNow ? 'FLEET_TRIP_DISPATCHED' : 'FLEET_TRIP_PLANNED',
          entityType: 'fleet_trip',
          auditEntityType: 'TRIP',
          entityId: created.id,
          documentNumber: created.trip_number,
          summary: `${payload.dispatchNow ? 'Dispatched' : 'Planned'} trip ${created.trip_number} (${vehicle.plate_number}: ${payload.originLabel} -> ${payload.destinationLabel}).`,
          outboxEventType: payload.dispatchNow ? 'fleet.trip.dispatched' : null,
          outboxPayload: {
            tripId: created.id,
            vehicleId: vehicle.id,
            shipmentId: payload.shipmentId || null
          },
          context
        });

        const full = await repo.findTripById(client, orgId, created.id);
        return domain.redactTripRow(full, canViewSensitive);
      }
    });
    return replayed ? { ...data, replayed: true } : data;
  });
}

async function startTrip({
  pool,
  tenantContext,
  tenantCache = null,
  tripId,
  payload = {},
  context = {}
}) {
  await authorizeFleet({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.FLEET_TRIP_MANAGE
  });
  const canViewSensitive = await hasFleetPermission({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.FLEET_DRIVER_SENSITIVE_VIEW
  });
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const trip = await repo.findTripById(client, orgId, tripId, true);
    if (!trip) throw new NotFoundError('Fleet trip was not found.');
    assertVersion(trip.version, payload.expectedVersion, 'fleet trip');
    if (trip.status !== 'PLANNED') {
      throw new BusinessRuleError(
        `Trip ${trip.trip_number} in status ${trip.status} cannot start.`
      );
    }
    const vehicle = await repo.findVehicleById(client, orgId, trip.vehicle_id, true);
    const driver = trip.driver_id ? await repo.findDriverById(client, orgId, trip.driver_id) : null;
    const rules = await repo.listComplianceRules(client, orgId);
    const docs = await repo.listVehicleDocuments(client, orgId, vehicle.id);
    const compliance = domain.evaluateVehicleCompliance({ vehicle, rules, documents: docs });
    domain.assertTripDispatchAllowed({
      vehicle,
      complianceEvaluation: compliance,
      startOdometerKm: trip.start_odometer_km,
      driver
    });

    await repo.updateTripStatus(client, orgId, tripId, {
      status: 'IN_PROGRESS',
      startedAt: new Date().toISOString(),
      actorUserId: tenantContext.userId
    });
    await emitFleetAudit(client, tenantContext, {
      action: 'FLEET_TRIP_STARTED',
      entityType: 'fleet_trip',
      auditEntityType: 'TRIP',
      entityId: trip.id,
      documentNumber: trip.trip_number,
      summary: `Started trip ${trip.trip_number} (${vehicle.plate_number}).`,
      outboxEventType: 'fleet.trip.dispatched',
      outboxPayload: { tripId: trip.id, vehicleId: vehicle.id },
      context
    });
    const full = await repo.findTripById(client, orgId, tripId);
    return domain.redactTripRow(full, canViewSensitive);
  });
}

async function completeTrip({
  pool,
  tenantContext,
  tenantCache = null,
  tripId,
  payload,
  context = {}
}) {
  await authorizeFleet({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.FLEET_TRIP_MANAGE
  });
  const canViewSensitive = await hasFleetPermission({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.FLEET_DRIVER_SENSITIVE_VIEW
  });
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const trip = await repo.findTripById(client, orgId, tripId, true);
    if (!trip) throw new NotFoundError('Fleet trip was not found.');
    assertVersion(trip.version, payload.expectedVersion, 'fleet trip');
    const vehicle = await repo.findVehicleById(client, orgId, trip.vehicle_id, true);
    const { endOdometerKm, distanceKm } = domain.computeCompletedTripMetrics({
      trip,
      endOdometerKm: payload.endOdometerKm
    });

    await repo.updateTripStatus(client, orgId, tripId, {
      status: 'COMPLETED',
      completedAt: new Date().toISOString(),
      endOdometerKm,
      distanceKm,
      endGpsCoords: payload.endGpsCoords,
      liveLocationNote: payload.liveLocationNote,
      notes: payload.notes,
      actorUserId: tenantContext.userId
    });
    await repo.updateVehicle(client, orgId, vehicle.id, {
      currentOdometerKm: domain.assertOdometerMonotonic(vehicle, endOdometerKm, 'trip end'),
      actorUserId: tenantContext.userId
    });
    await emitFleetAudit(client, tenantContext, {
      action: 'FLEET_TRIP_COMPLETED',
      entityType: 'fleet_trip',
      auditEntityType: 'TRIP',
      entityId: trip.id,
      documentNumber: trip.trip_number,
      summary: `Completed trip ${trip.trip_number} (${distanceKm} km, odometer ${endOdometerKm} km).`,
      outboxEventType: 'fleet.trip.completed',
      outboxPayload: { tripId: trip.id, vehicleId: vehicle.id, distanceKm },
      context
    });
    const full = await repo.findTripById(client, orgId, tripId);
    return domain.redactTripRow(full, canViewSensitive);
  });
}

async function listInspectionsAndIncidents({ pool, tenantContext, tenantCache = null }) {
  await authorizeFleet({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.FLEET_FLEET_VIEW
  });
  const canViewSensitive = await hasFleetPermission({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.FLEET_DRIVER_SENSITIVE_VIEW
  });
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const rows = await repo.listInspectionsAndIncidents(client, tenantContext.organizationId);
    return rows.map((r) => domain.redactInspectionIncidentRow(r, canViewSensitive));
  });
}

async function createInspectionOrIncident({
  pool,
  tenantContext,
  tenantCache = null,
  payload,
  context = {}
}) {
  await authorizeFleet({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.FLEET_TRIP_MANAGE
  });
  const canViewSensitive = await hasFleetPermission({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.FLEET_DRIVER_SENSITIVE_VIEW
  });
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const vehicle = await repo.findVehicleById(client, orgId, payload.vehicleId, true);
    if (!vehicle) throw new NotFoundError('Fleet vehicle was not found.');

    const odo = domain.assertOdometerMonotonic(
      vehicle,
      payload.odometerKm ?? vehicle.current_odometer_km,
      payload.recordKind.toLowerCase()
    );
    const seqKey = payload.recordKind === 'INSPECTION' ? 'INSPECTION' : 'INCIDENT';
    const prefix = payload.recordKind === 'INSPECTION' ? 'FINS' : 'FINC';
    const recordNumber = await repo.generateDocumentNumber(client, orgId, seqKey, prefix);
    const initialStatus =
      payload.recordKind === 'INSPECTION'
        ? payload.passedFlag === false
          ? 'ACTION_REQUIRED'
          : 'PASSED'
        : 'OPEN';

    const created = await repo.insertInspectionIncident(client, {
      organizationId: orgId,
      recordNumber,
      ...payload,
      occurredOn: payload.occurredOn || domain.getTodayIsoDate(),
      odometerKm: odo,
      status: initialStatus,
      actorUserId: tenantContext.userId
    });
    if (toDecimal(odo).gt(vehicle.current_odometer_km || 0)) {
      await repo.updateVehicle(client, orgId, vehicle.id, {
        currentOdometerKm: odo,
        actorUserId: tenantContext.userId
      });
    }
    await emitFleetAudit(client, tenantContext, {
      action:
        payload.recordKind === 'INSPECTION'
          ? 'FLEET_INSPECTION_RECORDED'
          : 'FLEET_INCIDENT_REPORTED',
      entityType: 'fleet_inspection_incident',
      auditEntityType: 'INSPECTION_INCIDENT',
      entityId: created.id,
      documentNumber: created.record_number,
      summary: `Logged ${payload.recordKind} ${created.record_number} for ${vehicle.plate_number}: ${payload.summary}`,
      outboxEventType: payload.recordKind === 'INCIDENT' ? 'fleet.incident.reported' : null,
      outboxPayload: { recordId: created.id, vehicleId: vehicle.id, status: initialStatus },
      context
    });
    return domain.redactInspectionIncidentRow(
      { ...created, plate_number: vehicle.plate_number },
      canViewSensitive
    );
  });
}

async function resolveInspectionOrIncident({
  pool,
  tenantContext,
  tenantCache = null,
  recordId,
  payload,
  context = {}
}) {
  await authorizeFleet({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.FLEET_VEHICLE_MANAGE
  });
  const canViewSensitive = await hasFleetPermission({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.FLEET_DRIVER_SENSITIVE_VIEW
  });
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const existing = await repo.findInspectionIncidentById(client, orgId, recordId, true);
    if (!existing) throw new NotFoundError('Inspection/incident record was not found.');
    assertVersion(existing.version, payload.expectedVersion, 'fleet inspection/incident');
    const updated = await repo.resolveInspectionIncident(client, orgId, recordId, {
      ...payload,
      actorUserId: tenantContext.userId
    });
    await emitFleetAudit(client, tenantContext, {
      action: 'FLEET_INSPECTION_INCIDENT_RESOLVED',
      entityType: 'fleet_inspection_incident',
      auditEntityType: 'INSPECTION_INCIDENT',
      entityId: updated.id,
      documentNumber: existing.record_number,
      summary: `Updated ${existing.record_number} to ${payload.status}.`,
      context
    });
    return domain.redactInspectionIncidentRow(
      { ...updated, plate_number: existing.plate_number, driver_name: existing.driver_name },
      canViewSensitive
    );
  });
}

async function listFuelAndExpenses({ pool, tenantContext, tenantCache = null }) {
  await authorizeFleet({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.FLEET_FLEET_VIEW
  });
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const rows = await repo.listFuelAndExpenses(client, tenantContext.organizationId);
    return rows.map(formatFuelExpenseRow);
  });
}

async function createFuelOrExpense({
  pool,
  tenantContext,
  tenantCache = null,
  payload,
  context = {}
}) {
  await authorizeFleet({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.FLEET_FUEL_EXPENSE_CREATE
  });
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const vehicle = await repo.findVehicleById(client, orgId, payload.vehicleId, true);
    if (!vehicle) throw new NotFoundError('Fleet vehicle was not found.');
    const odo = domain.assertOdometerMonotonic(
      vehicle,
      payload.odometerKm ?? vehicle.current_odometer_km,
      'fuel/expense'
    );
    const seqKey = payload.entryKind === 'FUEL' ? 'FUEL' : 'EXPENSE';
    const prefix = payload.entryKind === 'FUEL' ? 'FUEL' : 'FEXP';
    const entryNumber = await repo.generateDocumentNumber(client, orgId, seqKey, prefix);
    const created = await repo.insertFuelExpense(client, {
      organizationId: orgId,
      entryNumber,
      ...payload,
      entryDate: payload.entryDate || domain.getTodayIsoDate(),
      odometerKm: odo,
      actorUserId: tenantContext.userId
    });
    if (toDecimal(odo).gt(vehicle.current_odometer_km || 0)) {
      await repo.updateVehicle(client, orgId, vehicle.id, {
        currentOdometerKm: odo,
        actorUserId: tenantContext.userId
      });
    }
    await emitFleetAudit(client, tenantContext, {
      action: 'FLEET_FUEL_EXPENSE_SUBMITTED',
      entityType: 'fleet_fuel_expense',
      auditEntityType: 'FUEL_EXPENSE',
      entityId: created.id,
      documentNumber: created.entry_number,
      summary: `Submitted ${created.entry_kind} ${created.entry_number} for ${vehicle.plate_number} (${formatMoney(created.total_amount_pkr)} PKR).`,
      context
    });
    return formatFuelExpenseRow({ ...created, plate_number: vehicle.plate_number });
  });
}

async function decideFuelOrExpense({
  pool,
  tenantContext,
  tenantCache = null,
  entryId,
  payload,
  idempotencyKey = null,
  context = {}
}) {
  await authorizeFleet({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.FLEET_FUEL_EXPENSE_APPROVE
  });
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const { replayed, data } = await runWithFleetIdempotency(client, tenantContext, {
      operationScope: 'FLEET_EXPENSE_DECIDE',
      idempotencyKey,
      requestPayload: { entryId, ...payload },
      responseStatus: 200,
      execute: async () => {
        const orgId = tenantContext.organizationId;
        const entry = await repo.findFuelExpenseById(client, orgId, entryId, true);
        if (!entry) throw new NotFoundError('Fleet fuel/expense entry was not found.');
        assertVersion(entry.version, payload.expectedVersion, 'fleet expense');
        domain.assertFuelExpenseDecisionAllowed({
          entry,
          actorUserId: tenantContext.userId,
          decision: payload.decision,
          reason: payload.reason
        });
        const nextStatus = payload.decision === 'APPROVE' ? 'APPROVED' : 'REJECTED';
        const updated = await repo.updateFuelExpenseDecision(client, orgId, entryId, {
          status: nextStatus,
          reason: payload.reason,
          actorUserId: tenantContext.userId
        });
        await emitFleetAudit(client, tenantContext, {
          action: `FLEET_FUEL_EXPENSE_${nextStatus}`,
          entityType: 'fleet_fuel_expense',
          auditEntityType: 'FUEL_EXPENSE',
          entityId: updated.id,
          documentNumber: entry.entry_number,
          summary: `${nextStatus} ${entry.entry_kind} ${entry.entry_number} (${formatMoney(entry.total_amount_pkr)} PKR).`,
          outboxEventType: `fleet.expense.${nextStatus.toLowerCase()}`,
          outboxPayload: {
            entryId: updated.id,
            vehicleId: entry.vehicle_id,
            totalAmountPkr: formatMoney(entry.total_amount_pkr)
          },
          context
        });
        return formatFuelExpenseRow({
          ...updated,
          plate_number: entry.plate_number,
          driver_name: entry.driver_name
        });
      }
    });
    return replayed ? { ...data, replayed: true } : data;
  });
}

async function listMaintenanceSchedules({ pool, tenantContext, tenantCache = null }) {
  await authorizeFleet({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.FLEET_FLEET_VIEW
  });
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const rows = await repo.listMaintenanceSchedules(client, tenantContext.organizationId);
    return rows.map(formatMaintenanceRow);
  });
}

async function createMaintenanceSchedule({
  pool,
  tenantContext,
  tenantCache = null,
  payload,
  context = {}
}) {
  await authorizeFleet({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.FLEET_VEHICLE_MANAGE
  });
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const vehicle = await repo.findVehicleById(client, orgId, payload.vehicleId, true);
    if (!vehicle) throw new NotFoundError('Fleet vehicle was not found.');

    const baseDate = payload.lastServiceDate || domain.getTodayIsoDate();
    const nextDueDate =
      payload.nextDueDate ||
      (payload.intervalDays ? domain.addDaysIso(baseDate, payload.intervalDays) : null);
    const nextDueOdometerKm =
      payload.nextDueOdometerKm ||
      (payload.intervalKm
        ? toDecimal(payload.lastServiceOdometerKm || vehicle.current_odometer_km || 0)
            .plus(payload.intervalKm)
            .toFixed(2)
        : null);

    const scheduleNumber = await repo.generateDocumentNumber(client, orgId, 'MAINT', 'FMNT');
    const created = await repo.insertMaintenanceSchedule(client, {
      organizationId: orgId,
      scheduleNumber,
      ...payload,
      nextDueDate,
      nextDueOdometerKm,
      status: 'SCHEDULED',
      actorUserId: tenantContext.userId
    });
    await emitFleetAudit(client, tenantContext, {
      action: 'FLEET_MAINTENANCE_SCHEDULED',
      entityType: 'fleet_maintenance_schedule',
      auditEntityType: 'MAINTENANCE_SCHEDULE',
      entityId: created.id,
      documentNumber: created.schedule_number,
      summary: `Scheduled ${created.maintenance_type} maintenance ${created.schedule_number} (${created.service_name}) for ${vehicle.plate_number}.`,
      context
    });
    return formatMaintenanceRow({
      ...created,
      plate_number: vehicle.plate_number,
      current_odometer_km: vehicle.current_odometer_km
    });
  });
}

async function completeMaintenanceSchedule({
  pool,
  tenantContext,
  tenantCache = null,
  scheduleId,
  payload,
  context = {}
}) {
  await authorizeFleet({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.FLEET_VEHICLE_MANAGE
  });
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const existing = await repo.findMaintenanceScheduleById(client, orgId, scheduleId, true);
    if (!existing) throw new NotFoundError('Fleet maintenance schedule was not found.');
    assertVersion(existing.version, payload.expectedVersion, 'fleet maintenance schedule');
    if (existing.status === 'COMPLETED' || existing.status === 'CANCELLED') {
      throw new BusinessRuleError(
        `Maintenance schedule ${existing.schedule_number} is already ${existing.status}.`
      );
    }
    const vehicle = await repo.findVehicleById(client, orgId, existing.vehicle_id, true);
    const serviceOdo = domain.assertOdometerMonotonic(
      vehicle,
      payload.serviceOdometerKm ?? vehicle.current_odometer_km,
      'maintenance completion'
    );
    const updated = await repo.completeMaintenanceSchedule(client, orgId, scheduleId, {
      completedDate: payload.completedDate || domain.getTodayIsoDate(),
      serviceOdometerKm: serviceOdo,
      actualCostPkr: payload.actualCostPkr ?? existing.estimated_cost_pkr,
      maintenanceWorkOrderId: payload.maintenanceWorkOrderId,
      notes: payload.notes,
      actorUserId: tenantContext.userId
    });
    if (toDecimal(serviceOdo).gt(vehicle.current_odometer_km || 0)) {
      await repo.updateVehicle(client, orgId, vehicle.id, {
        currentOdometerKm: serviceOdo,
        actorUserId: tenantContext.userId
      });
    }
    await emitFleetAudit(client, tenantContext, {
      action: 'FLEET_MAINTENANCE_COMPLETED',
      entityType: 'fleet_maintenance_schedule',
      auditEntityType: 'MAINTENANCE_SCHEDULE',
      entityId: updated.id,
      documentNumber: existing.schedule_number,
      summary: `Completed ${existing.schedule_number} for ${vehicle.plate_number} (${formatMoney(updated.actual_cost_pkr)} PKR).`,
      context
    });
    return formatMaintenanceRow({
      ...updated,
      plate_number: vehicle.plate_number,
      current_odometer_km: serviceOdo
    });
  });
}

async function getUtilizationAndCostReport({ pool, tenantContext, tenantCache = null }) {
  await authorizeFleet({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.FLEET_FLEET_VIEW
  });
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const vehicles = await repo.listVehicles(client, orgId);
    const trips = await repo.listTrips(client, orgId);
    const expenses = await repo.listFuelAndExpenses(client, orgId);
    const docs = await repo.listVehicleDocuments(client, orgId);
    const maintenance = await repo.listMaintenanceSchedules(client, orgId);
    return vehicles.map((v) =>
      domain.computeVehicleUtilizationAndCosts({
        vehicle: v,
        trips,
        fuelExpenses: expenses,
        documents: docs,
        maintenanceSchedules: maintenance
      })
    );
  });
}

function escapeCsvCell(val) {
  const s = val === null || val === undefined ? '' : String(val);
  if (s.includes(',') || s.includes('"') || s.includes('\n')) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

async function exportUtilizationCostsCsv({ pool, tenantContext, tenantCache = null }) {
  const rows = await getUtilizationAndCostReport({ pool, tenantContext, tenantCache });
  const header = [
    'vehicleCode',
    'plateNumber',
    'vehicleType',
    'status',
    'currentOdometerKm',
    'completedTripsCount',
    'totalDistanceKm',
    'totalFuelLiters',
    'fuelCostPkr',
    'operatingCostPkr',
    'maintenanceCostPkr',
    'totalTcoPkr',
    'fuelEfficiencyKmPerL',
    'costPerKmPkr'
  ];
  const lines = [header.join(',')];
  for (const r of rows) {
    lines.push(header.map((col) => escapeCsvCell(r[col])).join(','));
  }
  return lines.join('\n');
}

async function listAuditEvents({ pool, tenantContext, tenantCache = null, filters = {} }) {
  await authorizeFleet({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.FLEET_FLEET_VIEW
  });
  return withTenantTransaction(pool, tenantContext, (client) =>
    repo.listAuditEvents(client, tenantContext.organizationId, filters)
  );
}

module.exports = {
  getOverview,
  listComplianceRules,
  createComplianceRule,
  listVehicles,
  getVehicleById,
  createVehicle,
  updateVehicle,
  addVehicleDocument,
  listDrivers,
  createDriver,
  listAssignments,
  createAssignment,
  completeAssignment,
  listTrips,
  createTrip,
  startTrip,
  completeTrip,
  listInspectionsAndIncidents,
  createInspectionOrIncident,
  resolveInspectionOrIncident,
  listFuelAndExpenses,
  createFuelOrExpense,
  decideFuelOrExpense,
  listMaintenanceSchedules,
  createMaintenanceSchedule,
  completeMaintenanceSchedule,
  getUtilizationAndCostReport,
  exportUtilizationCostsCsv,
  listAuditEvents
};
