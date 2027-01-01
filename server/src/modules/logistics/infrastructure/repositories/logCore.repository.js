'use strict';

const { formatDateColumn } = require('./logCommon.repository');

function normalizeShipmentRow(row) {
  if (!row) return null;
  return {
    ...row,
    scheduled_dispatch_date: formatDateColumn(row.scheduled_dispatch_date),
    estimated_delivery_date: formatDateColumn(row.estimated_delivery_date)
  };
}

async function createCarrier(client, data) {
  const { rows } = await client.query(
    `INSERT INTO log_carriers (
       organization_id, carrier_code, carrier_name, carrier_type,
       integration_connector_key, tracking_url_template, default_charge_pkr,
       service_levels, notes, created_by, updated_by
     )
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9,$10,$10)
     RETURNING *`,
    [
      data.organizationId,
      data.carrierCode,
      data.carrierName,
      data.carrierType || 'COURIER',
      data.integrationConnectorKey || null,
      data.trackingUrlTemplate || null,
      data.defaultChargePkr || '0.0000',
      JSON.stringify(data.serviceLevels || ['STANDARD', 'EXPRESS']),
      data.notes || null,
      data.createdBy || null
    ]
  );
  return rows[0];
}

async function findCarrierById(client, organizationId, carrierId) {
  const { rows } = await client.query(
    `SELECT * FROM log_carriers WHERE organization_id = $1 AND id = $2 LIMIT 1`,
    [organizationId, carrierId]
  );
  return rows[0] || null;
}

async function listCarriers(client, organizationId, { status = null, limit = 100 } = {}) {
  const safeLimit = Math.min(Math.max(Number(limit) || 100, 1), 250);
  const { rows } = await client.query(
    `SELECT * FROM log_carriers
     WHERE organization_id = $1 AND ($2::varchar IS NULL OR status = $2::varchar)
     ORDER BY carrier_name ASC
     LIMIT $3`,
    [organizationId, status, safeLimit]
  );
  return rows;
}

async function createRoute(client, data) {
  const { rows } = await client.query(
    `INSERT INTO log_routes (
       organization_id, route_code, route_name, origin_location_id, destination_zone,
       distance_km, estimated_transit_hours, base_rate_pkr, notes, created_by, updated_by
     )
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$10)
     RETURNING *`,
    [
      data.organizationId,
      data.routeCode,
      data.routeName,
      data.originLocationId,
      data.destinationZone,
      data.distanceKm || '0.00',
      data.estimatedTransitHours || 24,
      data.baseRatePkr || '0.0000',
      data.notes || null,
      data.createdBy || null
    ]
  );
  return rows[0];
}

async function findRouteById(client, organizationId, routeId) {
  const { rows } = await client.query(
    `SELECT r.*, l.code AS origin_location_code, l.name AS origin_location_name
     FROM log_routes r
     INNER JOIN locations l ON l.organization_id = r.organization_id AND l.id = r.origin_location_id
     WHERE r.organization_id = $1 AND r.id = $2
     LIMIT 1`,
    [organizationId, routeId]
  );
  return rows[0] || null;
}

async function listRoutes(client, organizationId, { status = null, limit = 100 } = {}) {
  const safeLimit = Math.min(Math.max(Number(limit) || 100, 1), 250);
  const { rows } = await client.query(
    `SELECT r.*, l.code AS origin_location_code, l.name AS origin_location_name
     FROM log_routes r
     INNER JOIN locations l ON l.organization_id = r.organization_id AND l.id = r.origin_location_id
     WHERE r.organization_id = $1 AND ($2::varchar IS NULL OR r.status = $2::varchar)
     ORDER BY r.route_name ASC
     LIMIT $3`,
    [organizationId, status, safeLimit]
  );
  return rows;
}

async function createShipment(client, data) {
  const { rows } = await client.query(
    `INSERT INTO log_shipments (
       organization_id, company_id, branch_id, shipment_number, sales_order_id, customer_id,
       carrier_id, route_id, origin_location_id, warehouse_id, service_level,
       shipping_charge_pkr, currency_code, scheduled_dispatch_date, estimated_delivery_date,
       destination_address, notes, status, created_by, updated_by
     )
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,'PKR',$13::date,$14::date,$15,$16,'DRAFT',$17,$17)
     RETURNING *`,
    [
      data.organizationId,
      data.companyId,
      data.branchId || null,
      data.shipmentNumber,
      data.salesOrderId || null,
      data.customerId || null,
      data.carrierId || null,
      data.routeId || null,
      data.originLocationId,
      data.warehouseId || null,
      data.serviceLevel || 'STANDARD',
      data.shippingChargePkr || '0.0000',
      data.scheduledDispatchDate,
      data.estimatedDeliveryDate || null,
      data.destinationAddress || null,
      data.notes || null,
      data.createdBy || null
    ]
  );
  return normalizeShipmentRow(rows[0]);
}

async function insertShipmentLines(client, organizationId, shipmentId, lines) {
  const inserted = [];
  for (let i = 0; i < lines.length; i += 1) {
    const l = lines[i];
    const { rows } = await client.query(
      `INSERT INTO log_shipment_lines (
         organization_id, shipment_id, line_number, sales_order_line_id,
         product_id, uom_id, planned_qty, batch_number, package_label, notes
       )
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
       RETURNING *`,
      [
        organizationId,
        shipmentId,
        i + 1,
        l.salesOrderLineId || null,
        l.productId,
        l.uomId,
        l.plannedQty,
        l.batchNumber || null,
        l.packageLabel || null,
        l.notes || null
      ]
    );
    inserted.push(rows[0]);
  }
  return inserted;
}

async function findShipmentById(client, organizationId, shipmentId) {
  const { rows } = await client.query(
    `SELECT sh.*,
            c.carrier_code,
            c.carrier_name,
            c.carrier_type,
            c.integration_connector_key,
            rt.route_code,
            rt.route_name,
            so.order_number AS sales_order_number,
            sd.delivery_number AS sales_delivery_number,
            sd.status AS sales_delivery_status,
            cust.customer_code,
            cust.name AS customer_name,
            l.code AS origin_location_code
     FROM log_shipments sh
     LEFT JOIN log_carriers c ON c.organization_id = sh.organization_id AND c.id = sh.carrier_id
     LEFT JOIN log_routes rt ON rt.organization_id = sh.organization_id AND rt.id = sh.route_id
     LEFT JOIN sales_orders so ON so.organization_id = sh.organization_id AND so.id = sh.sales_order_id
     LEFT JOIN sales_deliveries sd ON sd.organization_id = sh.organization_id AND sd.id = sh.sales_delivery_id
     LEFT JOIN customers cust ON cust.organization_id = sh.organization_id AND cust.id = sh.customer_id
     INNER JOIN locations l ON l.organization_id = sh.organization_id AND l.id = sh.origin_location_id
     WHERE sh.organization_id = $1 AND sh.id = $2
     LIMIT 1`,
    [organizationId, shipmentId]
  );
  if (!rows[0]) return null;

  const { rows: lines } = await client.query(
    `SELECT ln.*, p.sku AS product_sku, p.name AS product_name, u.code AS uom_code
     FROM log_shipment_lines ln
     INNER JOIN products p ON p.organization_id = ln.organization_id AND p.id = ln.product_id
     INNER JOIN units_of_measure u ON u.organization_id = ln.organization_id AND u.id = ln.uom_id
     WHERE ln.organization_id = $1 AND ln.shipment_id = $2
     ORDER BY ln.line_number ASC`,
    [organizationId, shipmentId]
  );

  const { rows: events } = await client.query(
    `SELECT * FROM log_tracking_events
     WHERE organization_id = $1 AND shipment_id = $2
     ORDER BY occurred_at DESC, created_at DESC`,
    [organizationId, shipmentId]
  );

  const { rows: pods } = await client.query(
    `SELECT * FROM log_proof_of_delivery
     WHERE organization_id = $1 AND shipment_id = $2
     LIMIT 1`,
    [organizationId, shipmentId]
  );

  return {
    ...normalizeShipmentRow(rows[0]),
    lines,
    trackingEvents: events,
    pod: pods[0] || null
  };
}

async function listShipments(
  client,
  organizationId,
  { status = null, carrierId = null, salesOrderId = null, limit = 100 } = {}
) {
  const safeLimit = Math.min(Math.max(Number(limit) || 100, 1), 250);
  const { rows } = await client.query(
    `SELECT sh.*,
            c.carrier_code,
            c.carrier_name,
            rt.route_code,
            so.order_number AS sales_order_number,
            sd.delivery_number AS sales_delivery_number,
            cust.name AS customer_name
     FROM log_shipments sh
     LEFT JOIN log_carriers c ON c.organization_id = sh.organization_id AND c.id = sh.carrier_id
     LEFT JOIN log_routes rt ON rt.organization_id = sh.organization_id AND rt.id = sh.route_id
     LEFT JOIN sales_orders so ON so.organization_id = sh.organization_id AND so.id = sh.sales_order_id
     LEFT JOIN sales_deliveries sd ON sd.organization_id = sh.organization_id AND sd.id = sh.sales_delivery_id
     LEFT JOIN customers cust ON cust.organization_id = sh.organization_id AND cust.id = sh.customer_id
     WHERE sh.organization_id = $1
       AND ($2::varchar IS NULL OR sh.status = $2::varchar)
       AND ($3::uuid IS NULL OR sh.carrier_id = $3::uuid)
       AND ($4::uuid IS NULL OR sh.sales_order_id = $4::uuid)
     ORDER BY sh.created_at DESC
     LIMIT $5`,
    [organizationId, status, carrierId, salesOrderId, safeLimit]
  );
  return rows.map(normalizeShipmentRow);
}

async function updatePickPack(
  client,
  organizationId,
  shipmentId,
  { stage, updates, notes = null, actorUserId }
) {
  for (const u of updates) {
    await client.query(
      `UPDATE log_shipment_lines
       SET picked_qty = $3::numeric,
           packed_qty = $4::numeric,
           package_label = COALESCE($5::varchar, package_label)
       WHERE organization_id = $1 AND id = $2`,
      [organizationId, u.lineId, u.pickedQty, u.packedQty, u.packageLabel]
    );
  }

  const { rows } = await client.query(
    `UPDATE log_shipments
     SET status = $3::varchar,
         packed_by = CASE WHEN $3::varchar = 'PACKED' THEN $4::uuid ELSE packed_by END,
         notes = COALESCE($5::text, notes),
         updated_by = $4::uuid,
         version = version + 1
     WHERE organization_id = $1 AND id = $2
     RETURNING *`,
    [organizationId, shipmentId, stage, actorUserId, notes]
  );
  return normalizeShipmentRow(rows[0]);
}

async function markShipmentDispatched(
  client,
  organizationId,
  shipmentId,
  {
    carrierId = null,
    salesDeliveryId = null,
    trackingNumber,
    trackingUrl = null,
    carrierSyncStatus,
    carrierRetryCount,
    carrierLastError = null,
    shipLines,
    deliveryLinesByOrderLineId = new Map(),
    actorUserId
  }
) {
  for (const ln of shipLines) {
    const dl = ln.sales_order_line_id
      ? deliveryLinesByOrderLineId.get(ln.sales_order_line_id)
      : null;
    await client.query(
      `UPDATE log_shipment_lines
       SET shipped_qty = $3::numeric,
           sales_delivery_line_id = COALESCE($4::uuid, sales_delivery_line_id)
       WHERE organization_id = $1 AND id = $2`,
      [organizationId, ln.id, ln.packed_qty, dl?.id || null]
    );
  }

  const { rows } = await client.query(
    `UPDATE log_shipments
     SET status = 'DISPATCHED',
         carrier_id = COALESCE($3::uuid, carrier_id),
         sales_delivery_id = COALESCE($4::uuid, sales_delivery_id),
         tracking_number = $5::varchar,
         tracking_url = $6::varchar,
         carrier_sync_status = $7::varchar,
         carrier_retry_count = $8::int,
         carrier_last_error = $9::text,
         dispatched_by = $10::uuid,
         dispatched_at = NOW(),
         updated_by = $10::uuid,
         version = version + 1
     WHERE organization_id = $1 AND id = $2
     RETURNING *`,
    [
      organizationId,
      shipmentId,
      carrierId,
      salesDeliveryId,
      trackingNumber,
      trackingUrl,
      carrierSyncStatus,
      carrierRetryCount,
      carrierLastError,
      actorUserId
    ]
  );
  return normalizeShipmentRow(rows[0]);
}

async function updateCarrierSyncState(
  client,
  organizationId,
  shipmentId,
  {
    carrierSyncStatus,
    carrierRetryCount,
    carrierLastError = null,
    trackingNumber = null,
    trackingUrl = null,
    actorUserId
  }
) {
  const { rows } = await client.query(
    `UPDATE log_shipments
     SET carrier_sync_status = $3::varchar,
         carrier_retry_count = $4::int,
         carrier_last_error = $5::text,
         tracking_number = COALESCE($6::varchar, tracking_number),
         tracking_url = COALESCE($7::varchar, tracking_url),
         updated_by = $8::uuid,
         version = version + 1
     WHERE organization_id = $1 AND id = $2
     RETURNING *`,
    [
      organizationId,
      shipmentId,
      carrierSyncStatus,
      carrierRetryCount,
      carrierLastError,
      trackingNumber,
      trackingUrl,
      actorUserId
    ]
  );
  return normalizeShipmentRow(rows[0]);
}

async function insertTrackingEvent(
  client,
  {
    organizationId,
    shipmentId,
    eventStatus,
    locationLabel = null,
    carrierEventCode = null,
    eventNote,
    recordedBy = null
  }
) {
  const { rows } = await client.query(
    `INSERT INTO log_tracking_events (
       organization_id, shipment_id, event_status, location_label, carrier_event_code, event_note, recorded_by
     )
     VALUES ($1,$2,$3,$4,$5,$6,$7)
     RETURNING *`,
    [
      organizationId,
      shipmentId,
      eventStatus,
      locationLabel,
      carrierEventCode,
      eventNote,
      recordedBy
    ]
  );
  return rows[0];
}

async function updateShipmentStatus(
  client,
  organizationId,
  shipmentId,
  { status, cancellationReason = null, actorUserId }
) {
  const { rows } = await client.query(
    `UPDATE log_shipments
     SET status = $3::varchar,
         delivered_at = CASE WHEN $3::varchar = 'DELIVERED' THEN NOW() ELSE delivered_at END,
         cancellation_reason = COALESCE($4::text, cancellation_reason),
         updated_by = $5::uuid,
         version = version + 1
     WHERE organization_id = $1 AND id = $2
     RETURNING *`,
    [organizationId, shipmentId, status, cancellationReason, actorUserId]
  );
  return normalizeShipmentRow(rows[0]);
}

async function insertPodAndFinalize(
  client,
  organizationId,
  shipmentId,
  { podNumber, payload, isDelivered, actorUserId }
) {
  const { rows: podRows } = await client.query(
    `INSERT INTO log_proof_of_delivery (
       organization_id, shipment_id, pod_number, delivery_outcome,
       recipient_name, recipient_contact, signature_ref, photo_ref,
       failure_reason, notes, captured_by
     )
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
     RETURNING *`,
    [
      organizationId,
      shipmentId,
      podNumber,
      payload.deliveryOutcome,
      payload.recipientName || null,
      payload.recipientContact || null,
      payload.signatureRef || null,
      payload.photoRef || null,
      payload.failureReason || null,
      payload.notes || null,
      actorUserId
    ]
  );

  if (isDelivered) {
    await client.query(
      `UPDATE log_shipment_lines
       SET delivered_qty = shipped_qty
       WHERE organization_id = $1 AND shipment_id = $2`,
      [organizationId, shipmentId]
    );
  }

  await updateShipmentStatus(client, organizationId, shipmentId, {
    status: isDelivered ? 'DELIVERED' : 'FAILED_DELIVERY',
    actorUserId
  });

  return podRows[0];
}

async function linkPodSalesReturn(client, organizationId, shipmentId, salesReturnId, actorUserId) {
  await client.query(
    `UPDATE log_proof_of_delivery
     SET sales_return_id = $3::uuid
     WHERE organization_id = $1 AND shipment_id = $2`,
    [organizationId, shipmentId, salesReturnId]
  );
  await client.query(
    `UPDATE log_shipment_lines
     SET returned_qty = shipped_qty
     WHERE organization_id = $1 AND shipment_id = $2`,
    [organizationId, shipmentId]
  );
  return updateShipmentStatus(client, organizationId, shipmentId, {
    status: 'RETURN_REQUESTED',
    actorUserId
  });
}

async function getLogisticsMetrics(client, organizationId) {
  const { rows } = await client.query(
    `SELECT
       (SELECT COUNT(*)::int FROM log_carriers WHERE organization_id = $1 AND status = 'ACTIVE') AS active_carriers_count,
       (SELECT COUNT(*)::int FROM log_routes WHERE organization_id = $1 AND status = 'ACTIVE') AS active_routes_count,
       (SELECT COUNT(*)::int FROM log_shipments WHERE organization_id = $1) AS total_shipments_count,
       (SELECT COUNT(*)::int FROM log_shipments WHERE organization_id = $1 AND status IN ('DISPATCHED', 'IN_TRANSIT', 'OUT_FOR_DELIVERY')) AS in_transit_count,
       (SELECT COUNT(*)::int FROM log_shipments WHERE organization_id = $1 AND status = 'DELIVERED') AS delivered_count,
       (SELECT COUNT(*)::int FROM log_shipments WHERE organization_id = $1 AND status = 'FAILED_DELIVERY') AS failed_delivery_count,
       (SELECT COALESCE(SUM(shipping_charge_pkr), 0)::text FROM log_shipments WHERE organization_id = $1 AND status <> 'CANCELLED') AS total_freight_pkr`,
    [organizationId]
  );
  return rows[0];
}

module.exports = {
  createCarrier,
  findCarrierById,
  listCarriers,
  createRoute,
  findRouteById,
  listRoutes,
  createShipment,
  insertShipmentLines,
  findShipmentById,
  listShipments,
  updatePickPack,
  markShipmentDispatched,
  updateCarrierSyncState,
  insertTrackingEvent,
  updateShipmentStatus,
  insertPodAndFinalize,
  linkPodSalesReturn,
  getLogisticsMetrics
};
