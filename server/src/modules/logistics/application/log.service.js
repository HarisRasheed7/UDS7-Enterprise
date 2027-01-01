'use strict';

const { stringify } = require('csv-stringify/sync');
const { PERMISSIONS } = require('@platform/shared');
const { withTenantTransaction } = require('../../../database');
const { NotFoundError } = require('../../../utils/errors');
const { salesService } = require('../../sales');
const domain = require('../domain');
const repo = require('../infrastructure/repositories');
const {
  assertVersion,
  authorizeLogistics,
  emitLogisticsAudit,
  runWithLogisticsIdempotency
} = require('./logSupport');

async function getOverview({ pool, tenantContext, tenantCache = null }) {
  await authorizeLogistics({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.LOGISTICS_LOGISTICS_VIEW
  });
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const metrics = await repo.getLogisticsMetrics(client, orgId);
    const carriers = await repo.listCarriers(client, orgId, { limit: 50 });
    const routes = await repo.listRoutes(client, orgId, { limit: 50 });
    const recentShipments = await repo.listShipments(client, orgId, { limit: 15 });
    return {
      metrics,
      carriers,
      routes,
      recentShipments
    };
  });
}

async function listCarriers({ pool, tenantContext, tenantCache = null, filters = {} }) {
  await authorizeLogistics({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.LOGISTICS_LOGISTICS_VIEW
  });
  return withTenantTransaction(pool, tenantContext, (client) =>
    repo.listCarriers(client, tenantContext.organizationId, filters)
  );
}

async function createCarrier({ pool, tenantContext, tenantCache = null, payload, context = {} }) {
  await authorizeLogistics({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.LOGISTICS_CARRIER_MANAGE
  });
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const created = await repo.createCarrier(client, {
      ...payload,
      organizationId: tenantContext.organizationId,
      createdBy: tenantContext.userId || null
    });
    await emitLogisticsAudit(client, tenantContext, {
      action: 'LOGISTICS_CARRIER_CREATED',
      entityType: 'LOG_CARRIER',
      auditEntityType: 'CARRIER',
      entityId: created.id,
      documentNumber: created.carrier_code,
      summary: `Created carrier ${created.carrier_code} (${created.carrier_type})`,
      metadata: {
        carrierType: created.carrier_type,
        connectorKey: created.integration_connector_key || null
      },
      context
    });
    return created;
  });
}

async function listRoutes({ pool, tenantContext, tenantCache = null, filters = {} }) {
  await authorizeLogistics({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.LOGISTICS_LOGISTICS_VIEW
  });
  return withTenantTransaction(pool, tenantContext, (client) =>
    repo.listRoutes(client, tenantContext.organizationId, filters)
  );
}

async function createRoute({ pool, tenantContext, tenantCache = null, payload, context = {} }) {
  await authorizeLogistics({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.LOGISTICS_CARRIER_MANAGE
  });
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const loc = await repo.findLocationById(client, orgId, payload.originLocationId);
    if (!loc) throw new NotFoundError('Origin location was not found.');

    const created = await repo.createRoute(client, {
      ...payload,
      organizationId: orgId,
      createdBy: tenantContext.userId || null
    });
    const hydrated = await repo.findRouteById(client, orgId, created.id);
    await emitLogisticsAudit(client, tenantContext, {
      action: 'LOGISTICS_ROUTE_CREATED',
      entityType: 'LOG_ROUTE',
      auditEntityType: 'ROUTE',
      entityId: created.id,
      documentNumber: created.route_code,
      summary: `Created route ${created.route_code} -> ${created.destination_zone}`,
      metadata: { destinationZone: created.destination_zone },
      context
    });
    return hydrated;
  });
}

async function listShipments({ pool, tenantContext, tenantCache = null, filters = {} }) {
  await authorizeLogistics({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.LOGISTICS_LOGISTICS_VIEW
  });
  return withTenantTransaction(pool, tenantContext, (client) =>
    repo.listShipments(client, tenantContext.organizationId, filters)
  );
}

async function getShipmentById({ pool, tenantContext, tenantCache = null, shipmentId }) {
  await authorizeLogistics({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.LOGISTICS_LOGISTICS_VIEW
  });
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const sh = await repo.findShipmentById(client, tenantContext.organizationId, shipmentId);
    if (!sh) throw new NotFoundError('Shipment was not found.');
    return sh;
  });
}

async function createShipment({
  pool,
  tenantContext,
  tenantCache = null,
  payload,
  idempotencyKey = null,
  context = {}
}) {
  await authorizeLogistics({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.LOGISTICS_SHIPMENT_CREATE,
    companyId: payload.companyId,
    branchId: payload.branchId
  });
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const res = await runWithLogisticsIdempotency(client, tenantContext, {
      operationScope: 'SHIPMENT_CREATE',
      idempotencyKey,
      requestPayload: payload,
      responseStatus: 201,
      execute: async () => {
        const orgId = tenantContext.organizationId;
        const company = await repo.findCompanyById(client, orgId, payload.companyId);
        if (!company) throw new NotFoundError('Company was not found.');
        const originLoc = await repo.findLocationById(client, orgId, payload.originLocationId);
        if (!originLoc) throw new NotFoundError('Origin location was not found.');
        if (payload.warehouseId) {
          const wh = await repo.findWarehouseById(client, orgId, payload.warehouseId);
          if (!wh) throw new NotFoundError('Warehouse was not found.');
        }

        let salesOrder = null;
        if (payload.salesOrderId) {
          salesOrder = await repo.findSalesOrderSummary(client, orgId, payload.salesOrderId);
          if (!salesOrder) throw new NotFoundError('Linked sales order was not found.');
        }

        let carrier = null;
        if (payload.carrierId) {
          carrier = await repo.findCarrierById(client, orgId, payload.carrierId);
          if (!carrier) throw new NotFoundError('Carrier was not found.');
        }

        let route = null;
        if (payload.routeId) {
          route = await repo.findRouteById(client, orgId, payload.routeId);
          if (!route) throw new NotFoundError('Route was not found.');
        }

        const shippingChargePkr = domain.resolveShippingChargePkr({
          explicitChargePkr: payload.shippingChargePkr,
          carrier,
          route
        });

        const shipmentNumber = await repo.allocateLogSequence(client, orgId, 'LOG_SHP', 'SHP');
        const created = await repo.createShipment(client, {
          organizationId: orgId,
          companyId: payload.companyId,
          branchId: payload.branchId || null,
          shipmentNumber,
          salesOrderId: payload.salesOrderId || null,
          customerId: payload.customerId || salesOrder?.customer_id || null,
          carrierId: payload.carrierId || null,
          routeId: payload.routeId || null,
          originLocationId: payload.originLocationId,
          warehouseId: payload.warehouseId || salesOrder?.source_warehouse_id || null,
          serviceLevel: payload.serviceLevel,
          shippingChargePkr,
          scheduledDispatchDate: payload.scheduledDispatchDate,
          estimatedDeliveryDate: payload.estimatedDeliveryDate || null,
          destinationAddress: payload.destinationAddress || null,
          notes: payload.notes || null,
          createdBy: tenantContext.userId || null
        });

        await repo.insertShipmentLines(client, orgId, created.id, payload.lines);
        await repo.insertTrackingEvent(client, {
          organizationId: orgId,
          shipmentId: created.id,
          eventStatus: 'DRAFT',
          locationLabel: originLoc.name,
          eventNote: `Shipment ${shipmentNumber} created for dispatch (${payload.lines.length} line(s)).`,
          recordedBy: tenantContext.userId || null
        });

        const hydrated = await repo.findShipmentById(client, orgId, created.id);
        await emitLogisticsAudit(client, tenantContext, {
          action: 'LOGISTICS_SHIPMENT_CREATED',
          entityType: 'LOG_SHIPMENT',
          auditEntityType: 'SHIPMENT',
          entityId: created.id,
          documentNumber: shipmentNumber,
          summary: `Created shipment ${shipmentNumber}`,
          metadata: {
            salesOrderId: created.sales_order_id,
            carrierId: created.carrier_id,
            shippingChargePkr
          },
          context
        });
        return hydrated;
      }
    });
    return res.data;
  });
}

async function pickPackShipment({
  pool,
  tenantContext,
  tenantCache = null,
  shipmentId,
  payload,
  expectedVersion,
  context = {}
}) {
  await authorizeLogistics({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.LOGISTICS_SHIPMENT_PACK
  });
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const shipment = await repo.findShipmentById(client, orgId, shipmentId);
    if (!shipment) throw new NotFoundError('Shipment was not found.');
    assertVersion(shipment.version, expectedVersion, 'shipment');

    const updates = domain.planPickPackLines({
      shipment,
      stage: payload.stage,
      existingLines: shipment.lines,
      requestedLines: payload.lines
    });

    await repo.updatePickPack(client, orgId, shipmentId, {
      stage: payload.stage,
      updates,
      notes: payload.notes || null,
      actorUserId: tenantContext.userId || null
    });

    await repo.insertTrackingEvent(client, {
      organizationId: orgId,
      shipmentId,
      eventStatus: payload.stage,
      locationLabel: shipment.origin_location_code,
      eventNote:
        payload.notes || `Shipment ${shipment.shipment_number} stage updated to ${payload.stage}.`,
      recordedBy: tenantContext.userId || null
    });

    const hydrated = await repo.findShipmentById(client, orgId, shipmentId);
    await emitLogisticsAudit(client, tenantContext, {
      action: `LOGISTICS_SHIPMENT_${payload.stage}`,
      entityType: 'LOG_SHIPMENT',
      auditEntityType: 'SHIPMENT',
      entityId: shipmentId,
      documentNumber: shipment.shipment_number,
      summary: `Updated shipment ${shipment.shipment_number} to ${payload.stage}`,
      metadata: { stage: payload.stage },
      context
    });
    return hydrated;
  });
}

async function dispatchShipment({
  pool,
  tenantContext,
  tenantCache = null,
  shipmentId,
  payload = {},
  expectedVersion,
  idempotencyKey = null,
  context = {}
}) {
  await authorizeLogistics({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.LOGISTICS_SHIPMENT_DISPATCH
  });
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const res = await runWithLogisticsIdempotency(client, tenantContext, {
      operationScope: 'SHIPMENT_DISPATCH',
      idempotencyKey,
      requestPayload: { shipmentId, ...payload },
      responseStatus: 200,
      execute: async () => {
        const orgId = tenantContext.organizationId;
        const shipment = await repo.findShipmentById(client, orgId, shipmentId);
        if (!shipment) throw new NotFoundError('Shipment was not found.');
        assertVersion(shipment.version, expectedVersion, 'shipment');

        const effectiveCarrierId = payload.carrierId || shipment.carrier_id || null;
        const carrier = effectiveCarrierId
          ? await repo.findCarrierById(client, orgId, effectiveCarrierId)
          : null;
        if (effectiveCarrierId && !carrier) throw new NotFoundError('Carrier was not found.');

        const plan = domain.validateDispatchTransition({
          shipment,
          lines: shipment.lines,
          carrier,
          trackingNumber: payload.trackingNumber || null,
          simulateCarrierFailure: Boolean(payload.simulateCarrierFailure)
        });

        let salesDeliveryId = shipment.sales_delivery_id || null;
        const deliveryLinesByOrderLineId = new Map();

        if (shipment.sales_order_id && !salesDeliveryId) {
          const deliveryRes = await salesService.createDeliveryInTx(client, tenantContext, {
            pool,
            tenantCache,
            salesOrderId: shipment.sales_order_id,
            idempotencyKey: idempotencyKey ? `log_disp_${idempotencyKey}` : null,
            payload: {
              warehouseId: shipment.warehouse_id || null,
              locationId: shipment.origin_location_id,
              carrierName: carrier?.carrier_name || null,
              trackingReference: plan.resolvedTracking,
              notes:
                payload.notes || `Dispatched via Logistics Shipment ${shipment.shipment_number}`,
              lines: plan.shipLines.map((l) => ({
                salesOrderLineId: l.sales_order_line_id,
                deliveredQty: l.packed_qty,
                batchNumber: l.batch_number || null
              }))
            },
            context
          });
          salesDeliveryId = deliveryRes.body.id;
          const delLines = await repo.findSalesDeliveryLines(client, orgId, salesDeliveryId);
          for (const dl of delLines) {
            if (dl.sales_order_line_id) {
              deliveryLinesByOrderLineId.set(dl.sales_order_line_id, dl);
            }
          }
        }

        await repo.markShipmentDispatched(client, orgId, shipmentId, {
          carrierId: effectiveCarrierId,
          salesDeliveryId,
          trackingNumber: plan.resolvedTracking,
          trackingUrl: plan.trackingUrl,
          carrierSyncStatus: plan.carrierSyncStatus,
          carrierRetryCount: plan.carrierRetryCount,
          carrierLastError: plan.carrierLastError,
          shipLines: plan.shipLines,
          deliveryLinesByOrderLineId,
          actorUserId: tenantContext.userId || null
        });

        await repo.insertTrackingEvent(client, {
          organizationId: orgId,
          shipmentId,
          eventStatus: 'DISPATCHED',
          locationLabel: shipment.origin_location_code,
          eventNote:
            plan.carrierSyncStatus === 'FAILED'
              ? `Shipment dispatched (${plan.resolvedTracking}); carrier webhook queued for retry.`
              : `Shipment dispatched via ${carrier?.carrier_name || 'Internal Dispatch'} (${plan.resolvedTracking}).`,
          recordedBy: tenantContext.userId || null
        });

        const hydrated = await repo.findShipmentById(client, orgId, shipmentId);
        await emitLogisticsAudit(client, tenantContext, {
          action: 'LOGISTICS_SHIPMENT_DISPATCHED',
          entityType: 'LOG_SHIPMENT',
          auditEntityType: 'SHIPMENT',
          entityId: shipmentId,
          documentNumber: shipment.shipment_number,
          summary: `Dispatched shipment ${shipment.shipment_number} (${plan.resolvedTracking})`,
          metadata: {
            trackingNumber: plan.resolvedTracking,
            salesDeliveryId,
            carrierSyncStatus: plan.carrierSyncStatus
          },
          outboxEventType: carrier?.integration_connector_key
            ? 'LOGISTICS.CARRIER.DISPATCH_REQUESTED'
            : 'LOGISTICS.SHIPMENT.DISPATCHED',
          outboxPayload: {
            shipmentId,
            shipmentNumber: shipment.shipment_number,
            trackingNumber: plan.resolvedTracking,
            connectorKey: carrier?.integration_connector_key || null,
            salesDeliveryId
          },
          context
        });
        return hydrated;
      }
    });
    return res.data;
  });
}

async function retryCarrierDispatch({
  pool,
  tenantContext,
  tenantCache = null,
  shipmentId,
  payload = {},
  context = {}
}) {
  await authorizeLogistics({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.LOGISTICS_SHIPMENT_DISPATCH
  });
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const shipment = await repo.findShipmentById(client, orgId, shipmentId);
    if (!shipment) throw new NotFoundError('Shipment was not found.');

    const carrier = shipment.carrier_id
      ? await repo.findCarrierById(client, orgId, shipment.carrier_id)
      : null;

    const next = domain.validateCarrierRetry({
      shipment,
      carrier,
      trackingNumber: payload.trackingNumber || null,
      simulateCarrierFailure: Boolean(payload.simulateCarrierFailure)
    });

    await repo.updateCarrierSyncState(client, orgId, shipmentId, {
      ...next,
      actorUserId: tenantContext.userId || null
    });

    const hydrated = await repo.findShipmentById(client, orgId, shipmentId);
    await emitLogisticsAudit(client, tenantContext, {
      action: 'LOGISTICS_CARRIER_SYNC_RETRIED',
      entityType: 'LOG_SHIPMENT',
      auditEntityType: 'TRACKING',
      entityId: shipmentId,
      documentNumber: shipment.shipment_number,
      summary: `Retried carrier sync #${next.carrierRetryCount} for ${shipment.shipment_number} -> ${next.carrierSyncStatus}`,
      metadata: {
        retryCount: next.carrierRetryCount,
        carrierSyncStatus: next.carrierSyncStatus,
        connectorKey: carrier?.integration_connector_key || null
      },
      outboxEventType: 'LOGISTICS.CARRIER.DISPATCH_RETRIED',
      outboxPayload: {
        shipmentId,
        shipmentNumber: shipment.shipment_number,
        connectorKey: carrier?.integration_connector_key || null,
        retryCount: next.carrierRetryCount
      },
      context
    });
    return hydrated;
  });
}

async function addTrackingEvent({
  pool,
  tenantContext,
  tenantCache = null,
  shipmentId,
  payload,
  context = {}
}) {
  await authorizeLogistics({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.LOGISTICS_POD_RECORD
  });
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const shipment = await repo.findShipmentById(client, orgId, shipmentId);
    if (!shipment) throw new NotFoundError('Shipment was not found.');

    const nextStatus = domain.validateTrackingEventTransition({
      shipment,
      eventStatus: payload.eventStatus
    });

    await repo.insertTrackingEvent(client, {
      organizationId: orgId,
      shipmentId,
      eventStatus: nextStatus,
      locationLabel: payload.locationLabel || null,
      carrierEventCode: payload.carrierEventCode || null,
      eventNote: payload.eventNote,
      recordedBy: tenantContext.userId || null
    });
    await repo.updateShipmentStatus(client, orgId, shipmentId, {
      status: nextStatus,
      actorUserId: tenantContext.userId || null
    });

    const hydrated = await repo.findShipmentById(client, orgId, shipmentId);
    await emitLogisticsAudit(client, tenantContext, {
      action: 'LOGISTICS_TRACKING_EVENT_RECORDED',
      entityType: 'LOG_TRACKING',
      auditEntityType: 'TRACKING',
      entityId: shipmentId,
      documentNumber: shipment.shipment_number,
      summary: `Tracking ${nextStatus} at ${payload.locationLabel || 'Hub'}: ${payload.eventNote}`,
      metadata: { eventStatus: nextStatus },
      context
    });
    return hydrated;
  });
}

async function recordProofOfDelivery({
  pool,
  tenantContext,
  tenantCache = null,
  shipmentId,
  payload,
  expectedVersion,
  context = {}
}) {
  await authorizeLogistics({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.LOGISTICS_POD_RECORD
  });
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const shipment = await repo.findShipmentById(client, orgId, shipmentId);
    if (!shipment) throw new NotFoundError('Shipment was not found.');
    assertVersion(shipment.version, expectedVersion, 'shipment');

    const decision = domain.validatePodTransition({
      shipment,
      payload,
      actorUserId: tenantContext.userId || null
    });

    const podNumber = await repo.allocateLogSequence(client, orgId, 'LOG_POD', 'POD');
    await repo.insertPodAndFinalize(client, orgId, shipmentId, {
      podNumber,
      payload,
      isDelivered: decision.isDelivered,
      actorUserId: tenantContext.userId || null
    });

    if (decision.isDelivered && shipment.sales_delivery_id) {
      await salesService.markDeliveryDeliveredInTx(client, tenantContext, {
        deliveryId: shipment.sales_delivery_id
      });
    }

    await repo.insertTrackingEvent(client, {
      organizationId: orgId,
      shipmentId,
      eventStatus: decision.nextShipmentStatus,
      locationLabel: shipment.destination_address || 'Customer Site',
      eventNote: decision.isDelivered
        ? `POD ${podNumber} signed by ${payload.recipientName}`
        : `Delivery failed (${payload.deliveryOutcome}): ${payload.failureReason}`,
      recordedBy: tenantContext.userId || null
    });

    const hydrated = await repo.findShipmentById(client, orgId, shipmentId);
    await emitLogisticsAudit(client, tenantContext, {
      action: decision.isDelivered ? 'LOGISTICS_POD_CAPTURED' : 'LOGISTICS_DELIVERY_FAILED',
      entityType: 'LOG_POD',
      auditEntityType: 'POD',
      entityId: shipmentId,
      documentNumber: podNumber,
      summary: decision.isDelivered
        ? `Captured POD ${podNumber} for ${shipment.shipment_number}`
        : `Recorded failed delivery (${payload.deliveryOutcome}) on ${shipment.shipment_number}`,
      metadata: { outcome: payload.deliveryOutcome, podNumber },
      outboxEventType: decision.isDelivered
        ? 'LOGISTICS.SHIPMENT.DELIVERED'
        : 'LOGISTICS.SHIPMENT.FAILED_DELIVERY',
      outboxPayload: {
        shipmentId,
        shipmentNumber: shipment.shipment_number,
        podNumber,
        outcome: payload.deliveryOutcome
      },
      context
    });
    return hydrated;
  });
}

async function handoffFailedDeliveryToReturn({
  pool,
  tenantContext,
  tenantCache = null,
  shipmentId,
  payload,
  context = {}
}) {
  await authorizeLogistics({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.LOGISTICS_POD_RECORD
  });
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const shipment = await repo.findShipmentById(client, orgId, shipmentId);
    if (!shipment) throw new NotFoundError('Shipment was not found.');

    domain.validateReturnHandoff({ shipment });

    const returnLines = shipment.lines
      .filter((l) => Number(l.shipped_qty) > 0 && l.sales_order_line_id)
      .map((l) => ({
        salesOrderLineId: l.sales_order_line_id,
        deliveryLineId: l.sales_delivery_line_id || null,
        returnQty: l.shipped_qty,
        batchNumber: l.batch_number || null,
        reason: payload.reason
      }));

    const salesReturn = await salesService.createSalesReturnInTx(client, tenantContext, {
      payload: {
        salesOrderId: shipment.sales_order_id,
        deliveryId: shipment.sales_delivery_id,
        warehouseId: shipment.warehouse_id || null,
        locationId: shipment.origin_location_id,
        returnReason: payload.reason,
        restockInventory: payload.returnToStock !== false,
        lines: returnLines
      },
      context
    });

    await repo.linkPodSalesReturn(
      client,
      orgId,
      shipmentId,
      salesReturn.id,
      tenantContext.userId || null
    );
    await repo.insertTrackingEvent(client, {
      organizationId: orgId,
      shipmentId,
      eventStatus: 'RETURN_REQUESTED',
      locationLabel: shipment.origin_location_code,
      eventNote: `Failed delivery handed off to Sales Return ${salesReturn.returnNumber}.`,
      recordedBy: tenantContext.userId || null
    });

    const hydrated = await repo.findShipmentById(client, orgId, shipmentId);
    await emitLogisticsAudit(client, tenantContext, {
      action: 'LOGISTICS_RETURN_HANDOFF_CREATED',
      entityType: 'LOG_SHIPMENT',
      auditEntityType: 'RETURN_HANDOFF',
      entityId: shipmentId,
      documentNumber: salesReturn.returnNumber,
      summary: `Handed off failed shipment ${shipment.shipment_number} to Sales Return ${salesReturn.returnNumber}`,
      metadata: { salesReturnId: salesReturn.id, returnNumber: salesReturn.returnNumber },
      context
    });
    return {
      shipment: hydrated,
      salesReturn
    };
  });
}

async function cancelShipment({
  pool,
  tenantContext,
  tenantCache = null,
  shipmentId,
  payload,
  expectedVersion,
  context = {}
}) {
  await authorizeLogistics({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.LOGISTICS_SHIPMENT_CREATE
  });
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const shipment = await repo.findShipmentById(client, orgId, shipmentId);
    if (!shipment) throw new NotFoundError('Shipment was not found.');
    assertVersion(shipment.version, expectedVersion, 'shipment');

    domain.validateCancelShipment({ shipment });

    await repo.updateShipmentStatus(client, orgId, shipmentId, {
      status: 'CANCELLED',
      cancellationReason: payload.reason,
      actorUserId: tenantContext.userId || null
    });

    const hydrated = await repo.findShipmentById(client, orgId, shipmentId);
    await emitLogisticsAudit(client, tenantContext, {
      action: 'LOGISTICS_SHIPMENT_CANCELLED',
      entityType: 'LOG_SHIPMENT',
      auditEntityType: 'SHIPMENT',
      entityId: shipmentId,
      documentNumber: shipment.shipment_number,
      summary: `Cancelled shipment ${shipment.shipment_number}: ${payload.reason}`,
      metadata: { reason: payload.reason },
      context
    });
    return hydrated;
  });
}

async function exportShipmentsCsv({
  pool,
  tenantContext,
  tenantCache = null,
  filters = {},
  context = {}
}) {
  await authorizeLogistics({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.LOGISTICS_LOGISTICS_VIEW
  });
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const rows = await repo.listShipments(client, orgId, filters);
    const csv = stringify(
      rows.map((r) => ({
        shipmentNumber: r.shipment_number,
        salesOrderNumber: r.sales_order_number || '',
        salesDeliveryNumber: r.sales_delivery_number || '',
        customerName: r.customer_name || '',
        carrierName: r.carrier_name || '',
        trackingNumber: r.tracking_number || '',
        status: r.status,
        carrierSyncStatus: r.carrier_sync_status,
        shippingChargePkr: r.shipping_charge_pkr,
        scheduledDispatchDate: r.scheduled_dispatch_date
      })),
      {
        header: true,
        columns: [
          'shipmentNumber',
          'salesOrderNumber',
          'salesDeliveryNumber',
          'customerName',
          'carrierName',
          'trackingNumber',
          'status',
          'carrierSyncStatus',
          'shippingChargePkr',
          'scheduledDispatchDate'
        ]
      }
    );

    await emitLogisticsAudit(client, tenantContext, {
      action: 'LOGISTICS_SHIPMENTS_EXPORTED',
      entityType: 'LOG_EXPORT',
      auditEntityType: 'EXPORT',
      entityId: orgId,
      documentNumber: 'LOGISTICS-CSV',
      summary: `Exported ${rows.length} logistics shipment(s) to CSV`,
      metadata: { rowCount: rows.length },
      context
    });
    return csv;
  });
}

async function listAuditEvents({ pool, tenantContext, tenantCache = null, filters = {} }) {
  await authorizeLogistics({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.LOGISTICS_LOGISTICS_VIEW
  });
  return withTenantTransaction(pool, tenantContext, (client) =>
    repo.listAuditEvents(client, tenantContext.organizationId, filters)
  );
}

module.exports = {
  getOverview,
  listCarriers,
  createCarrier,
  listRoutes,
  createRoute,
  listShipments,
  getShipmentById,
  createShipment,
  pickPackShipment,
  dispatchShipment,
  retryCarrierDispatch,
  addTrackingEvent,
  recordProofOfDelivery,
  handoffFailedDeliveryToReturn,
  cancelShipment,
  exportShipmentsCsv,
  listAuditEvents
};
