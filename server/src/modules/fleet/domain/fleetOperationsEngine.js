'use strict';

const { formatMoney, toDecimal } = require('@platform/shared');
const { BusinessRuleError, ConflictError, ForbiddenError } = require('../../../utils/errors');

function formatDateColumn(val) {
  if (!val) return null;
  if (val instanceof Date) {
    const y = val.getFullYear();
    const m = String(val.getMonth() + 1).padStart(2, '0');
    const d = String(val.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }
  return String(val).slice(0, 10);
}

function getTodayIsoDate() {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function addDaysIso(isoDate, deltaDays) {
  const [y, m, d] = formatDateColumn(isoDate)
    .split('-')
    .map((n) => Number.parseInt(n, 10));
  const dt = new Date(Date.UTC(y, m - 1, d + (Number(deltaDays) || 0)));
  return dt.toISOString().slice(0, 10);
}

function addMonthsIso(isoDate, months) {
  const [y, m, d] = formatDateColumn(isoDate)
    .split('-')
    .map((n) => Number.parseInt(n, 10));
  const dt = new Date(Date.UTC(y, m - 1 + (Number(months) || 0), d));
  return dt.toISOString().slice(0, 10);
}

function assertVersionMatch(currentVersion, expectedVersion, label = 'fleet record') {
  if (expectedVersion === undefined || expectedVersion === null) return;
  if (Number(currentVersion) !== Number(expectedVersion)) {
    throw new ConflictError(
      `Stale ${label} version (${expectedVersion}); current version is ${currentVersion}.`
    );
  }
}

function evaluateDocumentCompliance(docRow, warningDays = 30, referenceDate = getTodayIsoDate()) {
  const expiry = formatDateColumn(docRow.expiry_date);
  if (!expiry) return 'VALID';
  if (expiry < referenceDate) return 'EXPIRED';
  const warnLimit = addDaysIso(referenceDate, warningDays);
  if (expiry <= warnLimit) return 'EXPIRING_SOON';
  return 'VALID';
}

function evaluateVehicleCompliance({
  vehicle,
  rules = [],
  documents = [],
  referenceDate = getTodayIsoDate()
}) {
  const jurisdiction = vehicle.jurisdiction_code || 'PK-FED';
  const applicableRules = rules.filter(
    (r) =>
      r.status === 'ACTIVE' &&
      (r.jurisdiction_code === jurisdiction || r.jurisdiction_code === 'ALL')
  );
  const activeDocs = documents.filter((d) => d.status === 'ACTIVE');

  const ruleFindings = [];
  const blockingReasons = [];
  let hasExpiringSoon = false;
  let hasExpiredOrMissing = false;

  for (const rule of applicableRules) {
    const matchingDocs = activeDocs
      .filter((d) => d.document_type === rule.document_type)
      .sort((a, b) =>
        formatDateColumn(b.expiry_date).localeCompare(formatDateColumn(a.expiry_date))
      );
    const latestDoc = matchingDocs[0] || null;
    const warnDays = Number(rule.warning_days_before_expiry ?? 30);

    if (!latestDoc) {
      hasExpiredOrMissing = true;
      const issue = `Missing mandatory ${rule.document_type} for ${jurisdiction}`;
      ruleFindings.push({
        ruleCode: rule.rule_code,
        jurisdictionCode: rule.jurisdiction_code,
        documentType: rule.document_type,
        status: 'MISSING',
        blocking: Boolean(rule.is_mandatory && rule.block_dispatch_on_expiry),
        message: issue
      });
      if (rule.is_mandatory && rule.block_dispatch_on_expiry) {
        blockingReasons.push(issue);
      }
      continue;
    }

    const docStatus = evaluateDocumentCompliance(latestDoc, warnDays, referenceDate);
    if (docStatus === 'EXPIRED') {
      hasExpiredOrMissing = true;
      const issue = `Expired ${rule.document_type} (${latestDoc.document_number}, expired ${formatDateColumn(latestDoc.expiry_date)}) for ${jurisdiction}`;
      ruleFindings.push({
        ruleCode: rule.rule_code,
        jurisdictionCode: rule.jurisdiction_code,
        documentType: rule.document_type,
        documentNumber: latestDoc.document_number,
        expiryDate: formatDateColumn(latestDoc.expiry_date),
        status: 'EXPIRED',
        blocking: Boolean(rule.is_mandatory && rule.block_dispatch_on_expiry),
        message: issue
      });
      if (rule.is_mandatory && rule.block_dispatch_on_expiry) {
        blockingReasons.push(issue);
      }
    } else if (docStatus === 'EXPIRING_SOON') {
      hasExpiringSoon = true;
      ruleFindings.push({
        ruleCode: rule.rule_code,
        jurisdictionCode: rule.jurisdiction_code,
        documentType: rule.document_type,
        documentNumber: latestDoc.document_number,
        expiryDate: formatDateColumn(latestDoc.expiry_date),
        status: 'EXPIRING_SOON',
        blocking: false,
        message: `${rule.document_type} expiring on ${formatDateColumn(latestDoc.expiry_date)}`
      });
    } else {
      ruleFindings.push({
        ruleCode: rule.rule_code,
        jurisdictionCode: rule.jurisdiction_code,
        documentType: rule.document_type,
        documentNumber: latestDoc.document_number,
        expiryDate: formatDateColumn(latestDoc.expiry_date),
        status: 'VALID',
        blocking: false,
        message: 'Valid'
      });
    }
  }

  for (const doc of activeDocs) {
    const covered = ruleFindings.some((f) => f.documentType === doc.document_type);
    if (!covered) {
      const st = evaluateDocumentCompliance(doc, 30, referenceDate);
      if (st === 'EXPIRED') hasExpiredOrMissing = true;
      if (st === 'EXPIRING_SOON') hasExpiringSoon = true;
    }
  }

  let complianceStatus = 'COMPLIANT';
  if (hasExpiredOrMissing) complianceStatus = 'NON_COMPLIANT';
  else if (hasExpiringSoon) complianceStatus = 'EXPIRING_SOON';

  return {
    complianceStatus,
    dispatchBlocked: blockingReasons.length > 0,
    blockingReasons,
    ruleFindings
  };
}

function assertTripDispatchAllowed({
  vehicle,
  complianceEvaluation,
  startOdometerKm,
  driver = null,
  referenceDate = getTodayIsoDate()
}) {
  if (!vehicle) {
    throw new BusinessRuleError('Vehicle not found.');
  }
  if (vehicle.status !== 'ACTIVE') {
    throw new BusinessRuleError(
      `Vehicle ${vehicle.plate_number} is in status ${vehicle.status} and cannot dispatch trips.`
    );
  }
  if (complianceEvaluation?.dispatchBlocked) {
    throw new BusinessRuleError(
      `Dispatch blocked by jurisdiction compliance (${vehicle.jurisdiction_code}): ${complianceEvaluation.blockingReasons.join('; ')}`
    );
  }
  if (driver) {
    if (driver.status !== 'ACTIVE') {
      throw new BusinessRuleError(
        `Driver ${driver.full_name} is ${driver.status} and cannot be dispatched.`
      );
    }
    const licExpiry = formatDateColumn(driver.license_expiry_date);
    if (licExpiry && licExpiry < referenceDate) {
      throw new BusinessRuleError(
        `Driver ${driver.full_name} license expired on ${licExpiry} and cannot be dispatched.`
      );
    }
  }
  const currentOdo = toDecimal(vehicle.current_odometer_km || 0);
  const nextOdo = toDecimal(startOdometerKm ?? vehicle.current_odometer_km ?? 0);
  if (nextOdo.lt(currentOdo)) {
    throw new BusinessRuleError(
      `Trip start odometer (${nextOdo.toFixed(2)} km) cannot be less than vehicle current odometer (${currentOdo.toFixed(2)} km).`
    );
  }
}

function computeCompletedTripMetrics({ trip, endOdometerKm }) {
  if (!['PLANNED', 'IN_PROGRESS'].includes(trip.status)) {
    throw new BusinessRuleError(
      `Trip ${trip.trip_number} in status ${trip.status} cannot complete.`
    );
  }
  const startOdo = toDecimal(trip.start_odometer_km || 0);
  const endOdo = toDecimal(endOdometerKm);
  if (endOdo.lt(startOdo)) {
    throw new BusinessRuleError(
      `Trip end odometer (${endOdo.toFixed(2)} km) cannot be lower than start odometer (${startOdo.toFixed(2)} km).`
    );
  }
  return {
    endOdometerKm: endOdo.toFixed(2),
    distanceKm: endOdo.minus(startOdo).toFixed(2)
  };
}

function assertOdometerMonotonic(vehicle, nextOdometerKm, label = 'reading') {
  if (nextOdometerKm === undefined || nextOdometerKm === null) {
    return toDecimal(vehicle.current_odometer_km || 0).toFixed(2);
  }
  const current = toDecimal(vehicle.current_odometer_km || 0);
  const next = toDecimal(nextOdometerKm);
  if (next.lt(current)) {
    throw new BusinessRuleError(
      `Vehicle ${label} odometer (${next.toFixed(2)} km) cannot regress below current reading (${current.toFixed(2)} km).`
    );
  }
  return next.toFixed(2);
}

function evaluateMaintenanceDueStatus(
  schedule,
  currentOdometerKm = 0,
  referenceDate = getTodayIsoDate()
) {
  if (['COMPLETED', 'CANCELLED', 'IN_PROGRESS'].includes(schedule.status)) {
    return schedule.status;
  }
  const odo = toDecimal(currentOdometerKm || 0);
  const dueOdo =
    schedule.next_due_odometer_km !== null && schedule.next_due_odometer_km !== undefined
      ? toDecimal(schedule.next_due_odometer_km)
      : null;
  const dueDate = formatDateColumn(schedule.next_due_date);

  if (dueOdo && odo.gte(dueOdo)) return 'OVERDUE';
  if (dueDate && dueDate < referenceDate) return 'OVERDUE';

  if (dueOdo && odo.plus(500).gte(dueOdo)) return 'DUE_SOON';
  if (dueDate && dueDate <= addDaysIso(referenceDate, 14)) return 'DUE_SOON';
  return 'SCHEDULED';
}

function assertFuelExpenseDecisionAllowed({ entry, actorUserId, decision, reason }) {
  if (!['DRAFT', 'SUBMITTED'].includes(entry.status)) {
    throw new BusinessRuleError(
      `Expense entry ${entry.entry_number} is already ${entry.status} and cannot be decided.`
    );
  }
  if (decision === 'APPROVE') {
    if (actorUserId && (entry.submitted_by === actorUserId || entry.created_by === actorUserId)) {
      throw new ForbiddenError(
        `Maker-Checker SoD violation (SOD_FLEET_EXPENSE_APPROVAL): creator/submitter cannot self-approve ${entry.entry_number}.`
      );
    }
  } else if (decision === 'REJECT' && (!reason || !String(reason).trim())) {
    throw new BusinessRuleError('Rejection reason is required when rejecting a fleet expense.');
  }
}

function computeVehicleUtilizationAndCosts({
  vehicle,
  trips = [],
  fuelExpenses = [],
  documents = [],
  maintenanceSchedules = []
}) {
  const vehicleTrips = trips.filter((t) => t.vehicle_id === vehicle.id);
  const completedTrips = vehicleTrips.filter((t) => t.status === 'COMPLETED');
  const activeTripsCount = vehicleTrips.filter((t) => t.status === 'IN_PROGRESS').length;

  let totalDistance = toDecimal(0);
  for (const t of completedTrips) {
    totalDistance = totalDistance.plus(t.distance_km || 0);
  }

  let fuelLiters = toDecimal(0);
  let fuelCost = toDecimal(0);
  let operatingCost = toDecimal(0);

  for (const fe of fuelExpenses) {
    if (fe.vehicle_id !== vehicle.id || fe.status !== 'APPROVED') continue;
    if (fe.entry_kind === 'FUEL') {
      fuelCost = fuelCost.plus(fe.total_amount_pkr || 0);
      if (fe.fuel_liters) fuelLiters = fuelLiters.plus(fe.fuel_liters);
    } else {
      operatingCost = operatingCost.plus(fe.total_amount_pkr || 0);
    }
  }

  let docRenewalCost = toDecimal(0);
  for (const d of documents) {
    if (d.vehicle_id === vehicle.id) {
      docRenewalCost = docRenewalCost.plus(d.renewal_cost_pkr || 0);
    }
  }

  let maintenanceCost = toDecimal(0);
  for (const ms of maintenanceSchedules) {
    if (ms.vehicle_id === vehicle.id && ms.status === 'COMPLETED') {
      maintenanceCost = maintenanceCost.plus(ms.actual_cost_pkr || 0);
    }
  }

  const totalTco = fuelCost.plus(operatingCost).plus(docRenewalCost).plus(maintenanceCost);
  const fuelEfficiencyKmPerL = fuelLiters.gt(0) ? totalDistance.div(fuelLiters).toFixed(2) : null;
  const costPerKmPkr = totalDistance.gt(0) ? totalTco.div(totalDistance).toFixed(4) : null;

  return {
    vehicleId: vehicle.id,
    vehicleCode: vehicle.vehicle_code,
    plateNumber: vehicle.plate_number,
    vehicleType: vehicle.vehicle_type,
    status: vehicle.status,
    currentOdometerKm: toDecimal(vehicle.current_odometer_km || 0).toFixed(2),
    completedTripsCount: completedTrips.length,
    activeTripsCount,
    totalDistanceKm: totalDistance.toFixed(2),
    totalFuelLiters: fuelLiters.toFixed(3),
    fuelCostPkr: formatMoney(fuelCost),
    operatingCostPkr: formatMoney(operatingCost),
    documentRenewalCostPkr: formatMoney(docRenewalCost),
    maintenanceCostPkr: formatMoney(maintenanceCost),
    totalTcoPkr: formatMoney(totalTco),
    fuelEfficiencyKmPerL,
    costPerKmPkr
  };
}

function maskSuffix(val) {
  if (!val) return null;
  const str = String(val);
  if (str.length <= 4) return '****';
  return `***${str.slice(-4)}`;
}

function redactDriverRow(row, canViewSensitive = false) {
  if (!row) return null;
  const base = {
    id: row.id,
    organizationId: row.organization_id,
    employeeId: row.employee_id || null,
    employeeName: row.employee_name || null,
    driverCode: row.driver_code,
    fullName: row.full_name,
    licenseClass: row.license_class,
    licenseExpiryDate: formatDateColumn(row.license_expiry_date),
    status: row.status,
    notes: row.notes || null,
    version: row.version,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    sensitiveDataMasked: !canViewSensitive
  };

  if (canViewSensitive) {
    return {
      ...base,
      licenseNumber: row.license_number,
      nationalId: row.national_id || null,
      personalPhone: row.personal_phone || null,
      homeAddress: row.home_address || null
    };
  }

  return {
    ...base,
    licenseNumber: maskSuffix(row.license_number),
    nationalId: null,
    personalPhone: null,
    homeAddress: null
  };
}

function redactTripRow(row, canViewSensitive = false) {
  if (!row) return null;
  return {
    id: row.id,
    organizationId: row.organization_id,
    companyId: row.company_id,
    branchId: row.branch_id || null,
    tripNumber: row.trip_number,
    vehicleId: row.vehicle_id,
    plateNumber: row.plate_number || null,
    driverId: row.driver_id || null,
    driverName: row.driver_name || null,
    routeId: row.route_id || null,
    routeCode: row.route_code || null,
    shipmentId: row.shipment_id || null,
    shipmentNumber: row.shipment_number || null,
    tripDate: formatDateColumn(row.trip_date),
    originLabel: row.origin_label,
    destinationLabel: row.destination_label,
    startGpsCoords: canViewSensitive ? row.start_gps_coords || null : null,
    endGpsCoords: canViewSensitive ? row.end_gps_coords || null : null,
    liveLocationNote: canViewSensitive ? row.live_location_note || null : null,
    locationMasked: !canViewSensitive,
    startOdometerKm: toDecimal(row.start_odometer_km || 0).toFixed(2),
    endOdometerKm:
      row.end_odometer_km !== null && row.end_odometer_km !== undefined
        ? toDecimal(row.end_odometer_km).toFixed(2)
        : null,
    distanceKm: toDecimal(row.distance_km || 0).toFixed(2),
    status: row.status,
    startedAt: row.started_at || null,
    completedAt: row.completed_at || null,
    notes: row.notes || null,
    version: row.version,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

function redactInspectionIncidentRow(row, canViewSensitive = false) {
  if (!row) return null;
  return {
    id: row.id,
    organizationId: row.organization_id,
    recordNumber: row.record_number,
    recordKind: row.record_kind,
    vehicleId: row.vehicle_id,
    plateNumber: row.plate_number || null,
    driverId: row.driver_id || null,
    driverName: row.driver_name || null,
    tripId: row.trip_id || null,
    categoryOrSeverity: row.category_or_severity,
    occurredOn: formatDateColumn(row.occurred_on),
    odometerKm: toDecimal(row.odometer_km || 0).toFixed(2),
    passedFlag: row.passed_flag,
    summary: row.summary,
    locationDetail: canViewSensitive ? row.location_detail || null : null,
    locationMasked: !canViewSensitive,
    repairEstimatePkr: formatMoney(row.repair_estimate_pkr || 0),
    currencyCode: row.currency_code || 'PKR',
    status: row.status,
    resolutionNotes: row.resolution_notes || null,
    resolvedAt: row.resolved_at || null,
    version: row.version,
    createdAt: row.created_at
  };
}

module.exports = {
  formatDateColumn,
  getTodayIsoDate,
  addDaysIso,
  addMonthsIso,
  assertVersionMatch,
  evaluateDocumentCompliance,
  evaluateVehicleCompliance,
  assertTripDispatchAllowed,
  computeCompletedTripMetrics,
  assertOdometerMonotonic,
  evaluateMaintenanceDueStatus,
  assertFuelExpenseDecisionAllowed,
  computeVehicleUtilizationAndCosts,
  redactDriverRow,
  redactTripRow,
  redactInspectionIncidentRow
};
