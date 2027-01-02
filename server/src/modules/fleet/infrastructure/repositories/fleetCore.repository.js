'use strict';

async function listComplianceRules(client, organizationId) {
  const res = await client.query(
    `SELECT * FROM fleet_compliance_rules
     WHERE organization_id = $1 AND status <> 'ARCHIVED'
     ORDER BY jurisdiction_code ASC, document_type ASC`,
    [organizationId]
  );
  return res.rows;
}

async function insertComplianceRule(client, p) {
  const res = await client.query(
    `INSERT INTO fleet_compliance_rules (
       organization_id, rule_code, jurisdiction_code, jurisdiction_name, document_type,
       renewal_period_months, warning_days_before_expiry, is_mandatory,
       block_dispatch_on_expiry, notes, created_by, updated_by
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$11)
     RETURNING *`,
    [
      p.organizationId,
      p.ruleCode,
      p.jurisdictionCode,
      p.jurisdictionName,
      p.documentType,
      p.renewalPeriodMonths,
      p.warningDaysBeforeExpiry,
      p.isMandatory,
      p.blockDispatchOnExpiry,
      p.notes || null,
      p.actorUserId
    ]
  );
  return res.rows[0];
}

async function listVehicles(client, organizationId, filters = {}) {
  const conds = ['v.organization_id = $1'];
  const vals = [organizationId];
  if (filters.status) {
    vals.push(filters.status);
    conds.push(`v.status = $${vals.length}`);
  }
  const res = await client.query(
    `SELECT v.*, l.name AS home_location_name
     FROM fleet_vehicles v
     LEFT JOIN locations l ON l.organization_id = v.organization_id AND l.id = v.home_location_id
     WHERE ${conds.join(' AND ')}
     ORDER BY v.created_at DESC`,
    vals
  );
  return res.rows;
}

async function findVehicleById(client, organizationId, vehicleId, lock = false) {
  const suffix = lock ? ' FOR UPDATE OF v' : '';
  const res = await client.query(
    `SELECT v.*, l.name AS home_location_name
     FROM fleet_vehicles v
     LEFT JOIN locations l ON l.organization_id = v.organization_id AND l.id = v.home_location_id
     WHERE v.organization_id = $1 AND v.id = $2${suffix}`,
    [organizationId, vehicleId]
  );
  return res.rows[0] || null;
}

async function insertVehicle(client, p) {
  const res = await client.query(
    `INSERT INTO fleet_vehicles (
       organization_id, company_id, branch_id, home_location_id, asset_id,
       vehicle_code, plate_number, vin_or_chassis, make, model, model_year,
       vehicle_type, fuel_type, ownership_type, jurisdiction_code,
       payload_capacity_kg, current_odometer_km, acquisition_cost_pkr, notes,
       created_by, updated_by
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$20)
     RETURNING *`,
    [
      p.organizationId,
      p.companyId,
      p.branchId || null,
      p.homeLocationId,
      p.assetId || null,
      p.vehicleCode,
      p.plateNumber,
      p.vinOrChassis || null,
      p.make,
      p.model,
      p.modelYear,
      p.vehicleType,
      p.fuelType,
      p.ownershipType,
      p.jurisdictionCode,
      p.payloadCapacityKg,
      p.currentOdometerKm,
      p.acquisitionCostPkr,
      p.notes || null,
      p.actorUserId
    ]
  );
  return res.rows[0];
}

async function updateVehicle(client, organizationId, vehicleId, p) {
  const res = await client.query(
    `UPDATE fleet_vehicles
     SET status = COALESCE($3, status),
         home_location_id = COALESCE($4, home_location_id),
         jurisdiction_code = COALESCE($5, jurisdiction_code),
         current_odometer_km = COALESCE($6, current_odometer_km),
         notes = COALESCE($7, notes),
         updated_by = $8,
         version = version + 1
     WHERE organization_id = $1 AND id = $2
     RETURNING *`,
    [
      organizationId,
      vehicleId,
      p.status || null,
      p.homeLocationId || null,
      p.jurisdictionCode || null,
      p.currentOdometerKm !== undefined ? p.currentOdometerKm : null,
      p.notes !== undefined ? p.notes : null,
      p.actorUserId
    ]
  );
  return res.rows[0] || null;
}

async function listVehicleDocuments(client, organizationId, vehicleId = null) {
  const conds = ['organization_id = $1'];
  const vals = [organizationId];
  if (vehicleId) {
    vals.push(vehicleId);
    conds.push(`vehicle_id = $${vals.length}`);
  }
  const res = await client.query(
    `SELECT * FROM fleet_vehicle_documents
     WHERE ${conds.join(' AND ')}
     ORDER BY expiry_date ASC`,
    vals
  );
  return res.rows;
}

async function supersedeVehicleDocsByType(
  client,
  organizationId,
  vehicleId,
  documentType,
  actorUserId
) {
  await client.query(
    `UPDATE fleet_vehicle_documents
     SET status = 'SUPERSEDED', updated_by = $4, version = version + 1
     WHERE organization_id = $1 AND vehicle_id = $2 AND document_type = $3 AND status = 'ACTIVE'`,
    [organizationId, vehicleId, documentType, actorUserId]
  );
}

async function insertVehicleDocument(client, p) {
  const res = await client.query(
    `INSERT INTO fleet_vehicle_documents (
       organization_id, vehicle_id, document_type, jurisdiction_code, document_number,
       issuer_name, issue_date, expiry_date, renewal_cost_pkr, notes, created_by, updated_by
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$11)
     RETURNING *`,
    [
      p.organizationId,
      p.vehicleId,
      p.documentType,
      p.jurisdictionCode,
      p.documentNumber,
      p.issuerName || null,
      p.issueDate,
      p.expiryDate,
      p.renewalCostPkr,
      p.notes || null,
      p.actorUserId
    ]
  );
  return res.rows[0];
}

async function listDrivers(client, organizationId) {
  const res = await client.query(
    `SELECT d.*, e.full_name AS employee_name
     FROM fleet_drivers d
     LEFT JOIN employees e ON e.organization_id = d.organization_id AND e.id = d.employee_id
     WHERE d.organization_id = $1
     ORDER BY d.created_at DESC`,
    [organizationId]
  );
  return res.rows;
}

async function findDriverById(client, organizationId, driverId, lock = false) {
  const suffix = lock ? ' FOR UPDATE OF d' : '';
  const res = await client.query(
    `SELECT d.*, e.full_name AS employee_name
     FROM fleet_drivers d
     LEFT JOIN employees e ON e.organization_id = d.organization_id AND e.id = d.employee_id
     WHERE d.organization_id = $1 AND d.id = $2${suffix}`,
    [organizationId, driverId]
  );
  return res.rows[0] || null;
}

async function insertDriver(client, p) {
  const res = await client.query(
    `INSERT INTO fleet_drivers (
       organization_id, employee_id, driver_code, full_name, license_class,
       license_expiry_date, license_number, national_id, personal_phone,
       home_address, notes, created_by, updated_by
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$12)
     RETURNING *`,
    [
      p.organizationId,
      p.employeeId || null,
      p.driverCode,
      p.fullName,
      p.licenseClass,
      p.licenseExpiryDate,
      p.licenseNumber,
      p.nationalId || null,
      p.personalPhone || null,
      p.homeAddress || null,
      p.notes || null,
      p.actorUserId
    ]
  );
  return res.rows[0];
}

async function listAssignments(client, organizationId) {
  const res = await client.query(
    `SELECT a.*, v.plate_number, v.vehicle_code, d.full_name AS driver_name, d.driver_code
     FROM fleet_assignments a
     INNER JOIN fleet_vehicles v ON v.organization_id = a.organization_id AND v.id = a.vehicle_id
     INNER JOIN fleet_drivers d ON d.organization_id = a.organization_id AND d.id = a.driver_id
     WHERE a.organization_id = $1
     ORDER BY a.created_at DESC`,
    [organizationId]
  );
  return res.rows;
}

async function findActiveAssignmentForVehicle(client, organizationId, vehicleId) {
  const res = await client.query(
    `SELECT * FROM fleet_assignments
     WHERE organization_id = $1 AND vehicle_id = $2 AND status = 'ACTIVE'`,
    [organizationId, vehicleId]
  );
  return res.rows[0] || null;
}

async function findAssignmentById(client, organizationId, assignmentId, lock = false) {
  const suffix = lock ? ' FOR UPDATE' : '';
  const res = await client.query(
    `SELECT * FROM fleet_assignments WHERE organization_id = $1 AND id = $2${suffix}`,
    [organizationId, assignmentId]
  );
  return res.rows[0] || null;
}

async function insertAssignment(client, p) {
  const res = await client.query(
    `INSERT INTO fleet_assignments (
       organization_id, assignment_number, vehicle_id, driver_id, start_date,
       start_odometer_km, notes, created_by, updated_by
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$8)
     RETURNING *`,
    [
      p.organizationId,
      p.assignmentNumber,
      p.vehicleId,
      p.driverId,
      p.startDate,
      p.startOdometerKm,
      p.notes || null,
      p.actorUserId
    ]
  );
  return res.rows[0];
}

async function completeAssignment(client, organizationId, assignmentId, p) {
  const res = await client.query(
    `UPDATE fleet_assignments
     SET status = 'COMPLETED', end_date = $3, end_odometer_km = $4,
         notes = COALESCE($5, notes), updated_by = $6, version = version + 1
     WHERE organization_id = $1 AND id = $2
     RETURNING *`,
    [organizationId, assignmentId, p.endDate, p.endOdometerKm, p.notes || null, p.actorUserId]
  );
  return res.rows[0];
}

async function listTrips(client, organizationId) {
  const res = await client.query(
    `SELECT t.*, v.plate_number, d.full_name AS driver_name,
            r.route_code, s.shipment_number
     FROM fleet_trips t
     INNER JOIN fleet_vehicles v ON v.organization_id = t.organization_id AND v.id = t.vehicle_id
     LEFT JOIN fleet_drivers d ON d.organization_id = t.organization_id AND d.id = t.driver_id
     LEFT JOIN log_routes r ON r.organization_id = t.organization_id AND r.id = t.route_id
     LEFT JOIN log_shipments s ON s.organization_id = t.organization_id AND s.id = t.shipment_id
     WHERE t.organization_id = $1
     ORDER BY t.created_at DESC`,
    [organizationId]
  );
  return res.rows;
}

async function findTripById(client, organizationId, tripId, lock = false) {
  const suffix = lock ? ' FOR UPDATE OF t' : '';
  const res = await client.query(
    `SELECT t.*, v.plate_number, d.full_name AS driver_name,
            r.route_code, s.shipment_number
     FROM fleet_trips t
     INNER JOIN fleet_vehicles v ON v.organization_id = t.organization_id AND v.id = t.vehicle_id
     LEFT JOIN fleet_drivers d ON d.organization_id = t.organization_id AND d.id = t.driver_id
     LEFT JOIN log_routes r ON r.organization_id = t.organization_id AND r.id = t.route_id
     LEFT JOIN log_shipments s ON s.organization_id = t.organization_id AND s.id = t.shipment_id
     WHERE t.organization_id = $1 AND t.id = $2${suffix}`,
    [organizationId, tripId]
  );
  return res.rows[0] || null;
}

async function insertTrip(client, p) {
  const res = await client.query(
    `INSERT INTO fleet_trips (
       organization_id, company_id, branch_id, trip_number, vehicle_id, driver_id,
       route_id, shipment_id, trip_date, origin_label, destination_label,
       start_gps_coords, live_location_note, start_odometer_km, status,
       started_at, notes, created_by, updated_by
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$18)
     RETURNING *`,
    [
      p.organizationId,
      p.companyId,
      p.branchId || null,
      p.tripNumber,
      p.vehicleId,
      p.driverId || null,
      p.routeId || null,
      p.shipmentId || null,
      p.tripDate,
      p.originLabel,
      p.destinationLabel,
      p.startGpsCoords || null,
      p.liveLocationNote || null,
      p.startOdometerKm,
      p.status,
      p.startedAt || null,
      p.notes || null,
      p.actorUserId
    ]
  );
  return res.rows[0];
}

async function updateTripStatus(client, organizationId, tripId, p) {
  const res = await client.query(
    `UPDATE fleet_trips
     SET status = $3,
         started_at = COALESCE($4, started_at),
         completed_at = COALESCE($5, completed_at),
         end_odometer_km = COALESCE($6, end_odometer_km),
         distance_km = COALESCE($7, distance_km),
         end_gps_coords = COALESCE($8, end_gps_coords),
         live_location_note = COALESCE($9, live_location_note),
         notes = COALESCE($10, notes),
         updated_by = $11,
         version = version + 1
     WHERE organization_id = $1 AND id = $2
     RETURNING *`,
    [
      organizationId,
      tripId,
      p.status,
      p.startedAt || null,
      p.completedAt || null,
      p.endOdometerKm !== undefined ? p.endOdometerKm : null,
      p.distanceKm !== undefined ? p.distanceKm : null,
      p.endGpsCoords || null,
      p.liveLocationNote || null,
      p.notes || null,
      p.actorUserId
    ]
  );
  return res.rows[0];
}

async function listInspectionsAndIncidents(client, organizationId) {
  const res = await client.query(
    `SELECT r.*, v.plate_number, d.full_name AS driver_name
     FROM fleet_inspections_and_incidents r
     INNER JOIN fleet_vehicles v ON v.organization_id = r.organization_id AND v.id = r.vehicle_id
     LEFT JOIN fleet_drivers d ON d.organization_id = r.organization_id AND d.id = r.driver_id
     WHERE r.organization_id = $1
     ORDER BY r.created_at DESC`,
    [organizationId]
  );
  return res.rows;
}

async function findInspectionIncidentById(client, organizationId, recordId, lock = false) {
  const suffix = lock ? ' FOR UPDATE OF r' : '';
  const res = await client.query(
    `SELECT r.*, v.plate_number, d.full_name AS driver_name
     FROM fleet_inspections_and_incidents r
     INNER JOIN fleet_vehicles v ON v.organization_id = r.organization_id AND v.id = r.vehicle_id
     LEFT JOIN fleet_drivers d ON d.organization_id = r.organization_id AND d.id = r.driver_id
     WHERE r.organization_id = $1 AND r.id = $2${suffix}`,
    [organizationId, recordId]
  );
  return res.rows[0] || null;
}

async function insertInspectionIncident(client, p) {
  const res = await client.query(
    `INSERT INTO fleet_inspections_and_incidents (
       organization_id, record_number, record_kind, vehicle_id, driver_id, trip_id,
       category_or_severity, occurred_on, odometer_km, passed_flag, summary,
       location_detail, repair_estimate_pkr, status, recorded_by
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)
     RETURNING *`,
    [
      p.organizationId,
      p.recordNumber,
      p.recordKind,
      p.vehicleId,
      p.driverId || null,
      p.tripId || null,
      p.categoryOrSeverity,
      p.occurredOn,
      p.odometerKm,
      p.passedFlag !== undefined ? p.passedFlag : null,
      p.summary,
      p.locationDetail || null,
      p.repairEstimatePkr,
      p.status,
      p.actorUserId
    ]
  );
  return res.rows[0];
}

async function resolveInspectionIncident(client, organizationId, recordId, p) {
  const res = await client.query(
    `UPDATE fleet_inspections_and_incidents
     SET status = $3, resolution_notes = $4, resolved_by = $5,
         resolved_at = NOW(), version = version + 1
     WHERE organization_id = $1 AND id = $2
     RETURNING *`,
    [organizationId, recordId, p.status, p.resolutionNotes, p.actorUserId]
  );
  return res.rows[0];
}

async function listFuelAndExpenses(client, organizationId) {
  const res = await client.query(
    `SELECT f.*, v.plate_number, d.full_name AS driver_name
     FROM fleet_fuel_and_expenses f
     INNER JOIN fleet_vehicles v ON v.organization_id = f.organization_id AND v.id = f.vehicle_id
     LEFT JOIN fleet_drivers d ON d.organization_id = f.organization_id AND d.id = f.driver_id
     WHERE f.organization_id = $1
     ORDER BY f.created_at DESC`,
    [organizationId]
  );
  return res.rows;
}

async function findFuelExpenseById(client, organizationId, entryId, lock = false) {
  const suffix = lock ? ' FOR UPDATE OF f' : '';
  const res = await client.query(
    `SELECT f.*, v.plate_number, d.full_name AS driver_name
     FROM fleet_fuel_and_expenses f
     INNER JOIN fleet_vehicles v ON v.organization_id = f.organization_id AND v.id = f.vehicle_id
     LEFT JOIN fleet_drivers d ON d.organization_id = f.organization_id AND d.id = f.driver_id
     WHERE f.organization_id = $1 AND f.id = $2${suffix}`,
    [organizationId, entryId]
  );
  return res.rows[0] || null;
}

async function insertFuelExpense(client, p) {
  const res = await client.query(
    `INSERT INTO fleet_fuel_and_expenses (
       organization_id, entry_number, entry_kind, vehicle_id, driver_id, trip_id,
       entry_date, odometer_km, fuel_liters, unit_price_pkr, total_amount_pkr,
       vendor_name, invoice_ref, status, notes, created_by, submitted_by
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,'SUBMITTED',$14,$15,$15)
     RETURNING *`,
    [
      p.organizationId,
      p.entryNumber,
      p.entryKind,
      p.vehicleId,
      p.driverId || null,
      p.tripId || null,
      p.entryDate,
      p.odometerKm,
      p.fuelLiters || null,
      p.unitPricePkr || null,
      p.totalAmountPkr,
      p.vendorName || null,
      p.invoiceRef || null,
      p.notes || null,
      p.actorUserId
    ]
  );
  return res.rows[0];
}

async function updateFuelExpenseDecision(client, organizationId, entryId, p) {
  const res = await client.query(
    `UPDATE fleet_fuel_and_expenses
     SET status = $3,
         decision_reason = $4,
         approved_by = $5,
         approved_at = NOW(),
         version = version + 1
     WHERE organization_id = $1 AND id = $2
     RETURNING *`,
    [organizationId, entryId, p.status, p.reason || null, p.actorUserId]
  );
  return res.rows[0];
}

async function listMaintenanceSchedules(client, organizationId) {
  const res = await client.query(
    `SELECT m.*, v.plate_number, v.current_odometer_km
     FROM fleet_maintenance_schedules m
     INNER JOIN fleet_vehicles v ON v.organization_id = m.organization_id AND v.id = m.vehicle_id
     WHERE m.organization_id = $1
     ORDER BY m.created_at DESC`,
    [organizationId]
  );
  return res.rows;
}

async function findMaintenanceScheduleById(client, organizationId, scheduleId, lock = false) {
  const suffix = lock ? ' FOR UPDATE OF m' : '';
  const res = await client.query(
    `SELECT m.*, v.plate_number, v.current_odometer_km
     FROM fleet_maintenance_schedules m
     INNER JOIN fleet_vehicles v ON v.organization_id = m.organization_id AND v.id = m.vehicle_id
     WHERE m.organization_id = $1 AND m.id = $2${suffix}`,
    [organizationId, scheduleId]
  );
  return res.rows[0] || null;
}

async function insertMaintenanceSchedule(client, p) {
  const res = await client.query(
    `INSERT INTO fleet_maintenance_schedules (
       organization_id, schedule_number, vehicle_id, service_name, maintenance_type,
       interval_km, interval_days, last_service_date, last_service_odometer_km,
       next_due_date, next_due_odometer_km, estimated_cost_pkr,
       maintenance_work_order_id, status, notes, created_by, updated_by
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$16)
     RETURNING *`,
    [
      p.organizationId,
      p.scheduleNumber,
      p.vehicleId,
      p.serviceName,
      p.maintenanceType,
      p.intervalKm || null,
      p.intervalDays || null,
      p.lastServiceDate || null,
      p.lastServiceOdometerKm,
      p.nextDueDate || null,
      p.nextDueOdometerKm || null,
      p.estimatedCostPkr,
      p.maintenanceWorkOrderId || null,
      p.status,
      p.notes || null,
      p.actorUserId
    ]
  );
  return res.rows[0];
}

async function completeMaintenanceSchedule(client, organizationId, scheduleId, p) {
  const res = await client.query(
    `UPDATE fleet_maintenance_schedules
     SET status = 'COMPLETED',
         last_service_date = $3,
         last_service_odometer_km = $4,
         actual_cost_pkr = $5,
         maintenance_work_order_id = COALESCE($6, maintenance_work_order_id),
         notes = COALESCE($7, notes),
         completed_at = NOW(),
         updated_by = $8,
         version = version + 1
     WHERE organization_id = $1 AND id = $2
     RETURNING *`,
    [
      organizationId,
      scheduleId,
      p.completedDate,
      p.serviceOdometerKm,
      p.actualCostPkr,
      p.maintenanceWorkOrderId || null,
      p.notes || null,
      p.actorUserId
    ]
  );
  return res.rows[0];
}

module.exports = {
  listComplianceRules,
  insertComplianceRule,
  listVehicles,
  findVehicleById,
  insertVehicle,
  updateVehicle,
  listVehicleDocuments,
  supersedeVehicleDocsByType,
  insertVehicleDocument,
  listDrivers,
  findDriverById,
  insertDriver,
  listAssignments,
  findActiveAssignmentForVehicle,
  findAssignmentById,
  insertAssignment,
  completeAssignment,
  listTrips,
  findTripById,
  insertTrip,
  updateTripStatus,
  listInspectionsAndIncidents,
  findInspectionIncidentById,
  insertInspectionIncident,
  resolveInspectionIncident,
  listFuelAndExpenses,
  findFuelExpenseById,
  insertFuelExpense,
  updateFuelExpenseDecision,
  listMaintenanceSchedules,
  findMaintenanceScheduleById,
  insertMaintenanceSchedule,
  completeMaintenanceSchedule
};
