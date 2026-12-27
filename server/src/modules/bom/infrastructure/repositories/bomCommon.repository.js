'use strict';

async function allocateBomSequence(client, organizationId, sequenceKey, prefix) {
  const { rows } = await client.query(
    `INSERT INTO bom_sequence_counters (organization_id, sequence_key, last_value)
     VALUES ($1, $2, 1)
     ON CONFLICT (organization_id, sequence_key)
     DO UPDATE SET last_value = bom_sequence_counters.last_value + 1, updated_at = NOW()
     RETURNING last_value`,
    [organizationId, sequenceKey]
  );
  return `${prefix}-${String(rows[0].last_value).padStart(6, '0')}`;
}

async function findIdempotencyRecord(client, organizationId, operationScope, idempotencyKey) {
  const { rows } = await client.query(
    `SELECT operation_scope, idempotency_key, request_hash, response_status, response_body
     FROM bom_idempotency_records
     WHERE organization_id = $1 AND operation_scope = $2 AND idempotency_key = $3
     LIMIT 1`,
    [organizationId, operationScope, idempotencyKey]
  );
  return rows[0] || null;
}

async function insertIdempotencyRecord(
  client,
  { organizationId, operationScope, idempotencyKey, requestHash, responseStatus, responseBody }
) {
  await client.query(
    `INSERT INTO bom_idempotency_records (
       organization_id, operation_scope, idempotency_key, request_hash, response_status, response_body
     )
     VALUES ($1, $2, $3, $4, $5, $6::jsonb)`,
    [
      organizationId,
      operationScope,
      idempotencyKey,
      requestHash,
      responseStatus,
      JSON.stringify(responseBody)
    ]
  );
}

async function findProductById(client, organizationId, productId) {
  const { rows } = await client.query(
    `SELECT id, organization_id, sku, name, product_type, default_uom_id, standard_cost, currency_code, status
     FROM products
     WHERE organization_id = $1 AND id = $2
     LIMIT 1`,
    [organizationId, productId]
  );
  return rows[0] || null;
}

async function findProductsByIds(client, organizationId, productIds) {
  if (!productIds || productIds.length === 0) return new Map();
  const { rows } = await client.query(
    `SELECT id, sku, name, product_type, default_uom_id, standard_cost, currency_code, status
     FROM products
     WHERE organization_id = $1 AND id = ANY($2::uuid[])`,
    [organizationId, productIds]
  );
  const map = new Map();
  for (const r of rows) {
    map.set(r.id, {
      id: r.id,
      sku: r.sku,
      name: r.name,
      productType: r.product_type,
      defaultUomId: r.default_uom_id,
      standardCost: r.standard_cost,
      currencyCode: r.currency_code,
      status: r.status
    });
  }
  return map;
}

async function findUomById(client, organizationId, uomId) {
  const { rows } = await client.query(
    `SELECT id, organization_id, code, name, uom_category, status
     FROM units_of_measure
     WHERE organization_id = $1 AND id = $2
     LIMIT 1`,
    [organizationId, uomId]
  );
  return rows[0] || null;
}

async function listUomConversions(client, organizationId) {
  const { rows } = await client.query(
    `SELECT id, from_uom_id, to_uom_id, conversion_factor, status
     FROM uom_conversions
     WHERE organization_id = $1`,
    [organizationId]
  );
  return rows;
}

async function findRoutingById(client, organizationId, routingId) {
  const { rows } = await client.query(
    `SELECT id, routing_code, name, product_id, status
     FROM mfg_routings
     WHERE organization_id = $1 AND id = $2
     LIMIT 1`,
    [organizationId, routingId]
  );
  return rows[0] || null;
}

async function findBalancesByProductIds(
  client,
  organizationId,
  productIds,
  { locationId = null } = {}
) {
  if (!productIds || productIds.length === 0) return new Map();
  const params = [organizationId, productIds];
  let locFilter = '';
  if (locationId) {
    params.push(locationId);
    locFilter = ` AND location_id = $${params.length}`;
  }
  const { rows } = await client.query(
    `SELECT product_id,
            COALESCE(SUM(on_hand_qty), 0)::numeric(20, 4) AS on_hand_qty,
            COALESCE(SUM(reserved_qty), 0)::numeric(20, 4) AS reserved_qty,
            COALESCE(MAX(valuation_cost), 0)::numeric(20, 4) AS valuation_cost
     FROM inventory_stock_balances
     WHERE organization_id = $1 AND product_id = ANY($2::uuid[])${locFilter}
     GROUP BY product_id`,
    params
  );
  const map = new Map();
  for (const r of rows) {
    map.set(r.product_id, {
      onHandQty: r.on_hand_qty,
      reservedQty: r.reserved_qty,
      valuationCost: r.valuation_cost
    });
  }
  return map;
}

async function insertAuditEvent(
  client,
  {
    organizationId,
    entityType,
    entityId,
    documentNumber = null,
    eventType,
    actorUserId = null,
    summary,
    metadata = {}
  }
) {
  const { rows } = await client.query(
    `INSERT INTO bom_audit_events (
       organization_id, entity_type, entity_id, document_number, event_type, actor_user_id, summary, metadata
     )
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb)
     RETURNING id, sequence_no, entity_type, entity_id, document_number, event_type, actor_user_id, summary, metadata, occurred_at`,
    [
      organizationId,
      entityType,
      entityId,
      documentNumber,
      eventType,
      actorUserId,
      summary,
      JSON.stringify(metadata || {})
    ]
  );
  return rows[0];
}

async function listAuditEvents(
  client,
  organizationId,
  { entityType = null, entityId = null } = {}
) {
  const params = [organizationId];
  let where = 'WHERE organization_id = $1';
  if (entityType) {
    params.push(entityType);
    where += ` AND entity_type = $${params.length}`;
  }
  if (entityId) {
    params.push(entityId);
    where += ` AND entity_id = $${params.length}`;
  }
  const { rows } = await client.query(
    `SELECT id, sequence_no, entity_type, entity_id, document_number, event_type, actor_user_id, summary, metadata, occurred_at
     FROM bom_audit_events
     ${where}
     ORDER BY sequence_no DESC
     LIMIT 200`,
    params
  );
  return rows.map((r) => ({
    id: r.id,
    sequenceNo: Number(r.sequence_no),
    entityType: r.entity_type,
    entityId: r.entity_id,
    documentNumber: r.document_number,
    eventType: r.event_type,
    actorUserId: r.actor_user_id,
    summary: r.summary,
    metadata: r.metadata,
    occurredAt: r.occurred_at
  }));
}

module.exports = {
  allocateBomSequence,
  findIdempotencyRecord,
  insertIdempotencyRecord,
  findProductById,
  findProductsByIds,
  findUomById,
  listUomConversions,
  findRoutingById,
  findBalancesByProductIds,
  insertAuditEvent,
  listAuditEvents
};
