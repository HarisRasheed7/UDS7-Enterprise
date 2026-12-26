'use strict';

const crypto = require('crypto');
const {
  AUDIT_OUTCOMES,
  ERROR_CODES,
  PERMISSIONS,
  toDecimal,
  formatMoney,
  formatQuantity,
  addMoney,
  subMoney
} = require('@platform/shared');
const { withTenantTransaction, executeWithDeadlockRetry } = require('../../../database');
const { assertAuthorized } = require('../../../authorization');
const { recordAuditEvent } = require('../../../audit');
const { TenantOutboxRunner } = require('../../../tenancy');
const { BusinessRuleError, ConflictError, NotFoundError } = require('../../../utils/errors');

function assertOptionalVersionLock(currentVersion, expectedVersion, resourceName = 'record') {
  if (expectedVersion !== undefined && expectedVersion !== null) {
    if (Number(expectedVersion) !== Number(currentVersion)) {
      throw new ConflictError(
        `The ${resourceName} was modified by another request. Refresh and retry.`,
        ERROR_CODES.STALE_VERSION,
        [{ expectedVersion: Number(expectedVersion), currentVersion: Number(currentVersion) }]
      );
    }
  }
}
const { inventoryService } = require('../../inventory');
const { warehouseService } = require('../../warehouse');
const { suppliersService } = require('../../suppliers');
const domain = require('../domain/engine');
const repo = require('../infrastructure/repositories/purchasing.repository');

function buildPaginationMeta(page, pageSize, totalItems) {
  return {
    page,
    pageSize,
    totalItems,
    totalPages: Math.max(1, Math.ceil(totalItems / pageSize))
  };
}

function stableStringify(value) {
  if (value === null || value === undefined) return JSON.stringify(value);
  if (Array.isArray(value)) {
    return `[${value.map((item) => stableStringify(item)).join(',')}]`;
  }
  if (typeof value === 'object') {
    const keys = Object.keys(value)
      .filter((k) => value[k] !== undefined)
      .sort();
    return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(value[k])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

function computeRequestHash(payload) {
  const sanitized = { ...(payload || {}) };
  delete sanitized.idempotencyKey;
  return crypto.createHash('sha256').update(stableStringify(sanitized)).digest('hex');
}

async function runWithPurchaseIdempotency(
  client,
  orgId,
  operationScope,
  idempotencyKey,
  payload,
  executor
) {
  const cleanKey = idempotencyKey ? String(idempotencyKey).trim() : null;
  if (!cleanKey) {
    return { replayed: false, ...(await executor(null, null)) };
  }

  const reqHash = computeRequestHash(payload);
  const existing = await repo.findIdempotencyRecord(client, orgId, operationScope, cleanKey);
  if (existing) {
    if (existing.request_hash !== reqHash) {
      throw new ConflictError(
        `Idempotency-Key "${cleanKey}" was already used with a different ${operationScope} payload.`,
        ERROR_CODES.IDEMPOTENCY_CONFLICT
      );
    }
    return {
      replayed: true,
      status: existing.response_status,
      body: { ...existing.response_body, idempotentReplay: true }
    };
  }

  const result = await executor(cleanKey, reqHash);
  await repo.insertIdempotencyRecord(client, {
    organizationId: orgId,
    operationScope,
    idempotencyKey: cleanKey,
    requestHash: reqHash,
    responseStatus: result.status || 201,
    responseBody: result.body
  });
  return { replayed: false, ...result };
}

async function emitPurchasingAuditAndOutbox(
  client,
  tenantContext,
  {
    action,
    entityType,
    entityId,
    summary,
    previousState = null,
    newState = null,
    metadata = {},
    outboxEventType = null,
    outboxPayload = {},
    context = {}
  }
) {
  await recordAuditEvent(client, tenantContext, {
    action,
    entityType,
    entityId,
    outcome: AUDIT_OUTCOMES.SUCCESS,
    module: 'purchasing',
    summary,
    previousState,
    newState,
    metadata,
    ipAddress: context.ip || null
  });

  if (outboxEventType) {
    await TenantOutboxRunner.enqueue(client, tenantContext, {
      eventType: outboxEventType,
      aggregateType: entityType,
      aggregateId: entityId,
      payload: {
        ...outboxPayload,
        correlationId: context.correlationId || null
      }
    });
  }
}

async function assertPurchasingPermission({
  pool,
  tenantContext,
  tenantCache = null,
  permissionCode,
  companyId = null,
  branchId = null,
  warehouseId = null,
  locationId = null
}) {
  await assertAuthorized({
    pool,
    tenantContext,
    permissionCode,
    scope: {
      companyId: companyId || tenantContext.companyId || undefined,
      branchId: branchId || tenantContext.branchId || undefined,
      warehouseId: warehouseId || undefined,
      locationId: locationId || undefined
    },
    tenantCache
  });
}

async function resolveDestinationWarehouseAndLocation(
  client,
  orgId,
  { destinationWarehouseId = null, destinationLocationId = null }
) {
  let warehouse = null;
  let location = null;

  if (destinationWarehouseId) {
    warehouse = await repo.findWarehouseById(client, orgId, destinationWarehouseId);
    if (!warehouse) throw new NotFoundError('Destination warehouse was not found.');
    if (warehouse.status !== 'ACTIVE') {
      throw new BusinessRuleError(
        `Destination warehouse "${warehouse.code}" is ${warehouse.status} and cannot receive stock.`
      );
    }
    if (destinationLocationId && destinationLocationId !== warehouse.location_id) {
      throw new BusinessRuleError(
        `Destination warehouse "${warehouse.code}" does not match the specified locationId.`
      );
    }
    location = await repo.findLocationById(client, orgId, warehouse.location_id);
  } else if (destinationLocationId) {
    location = await repo.findLocationById(client, orgId, destinationLocationId);
  }

  if (!location) {
    throw new NotFoundError('Destination location was not found.');
  }
  if (location.status !== 'ACTIVE') {
    throw new BusinessRuleError(
      `Destination location "${location.code}" is ${location.status} and cannot receive stock.`
    );
  }

  return { warehouse, location };
}

async function resolveActiveProductAndUom(client, orgId, lineInput) {
  const product = await repo.findProductById(client, orgId, lineInput.productId);
  if (!product) throw new NotFoundError('Product was not found.');
  if (product.status !== 'ACTIVE') {
    throw new BusinessRuleError(`Product "${product.sku}" is ${product.status}.`);
  }

  if (lineInput.variantId) {
    const variant = await repo.findVariantById(client, orgId, lineInput.variantId);
    if (!variant || variant.product_id !== product.id) {
      throw new NotFoundError('Referenced product variant was not found for product.');
    }
  }

  const uomId = lineInput.uomId || product.default_uom_id;
  const uom = await repo.findUomById(client, orgId, uomId);
  if (!uom) throw new NotFoundError('Referenced unit of measure was not found.');

  return { product, uom };
}

// ---------------------------------------------------------------------------
// 1. Purchase Requisitions
// ---------------------------------------------------------------------------

async function createRequisitionInTx(client, tenantContext, payload, context = {}) {
  const orgId = tenantContext.organizationId;

  let resolvedDestLocationId = payload.destinationLocationId || null;
  if (payload.destinationWarehouseId || payload.destinationLocationId) {
    const dest = await resolveDestinationWarehouseAndLocation(client, orgId, {
      destinationWarehouseId: payload.destinationWarehouseId || null,
      destinationLocationId: payload.destinationLocationId || null
    });
    resolvedDestLocationId = dest.location.id;
  }

  if (payload.preferredSupplierId) {
    const sup = await repo.findSupplierById(client, orgId, payload.preferredSupplierId);
    if (!sup) throw new NotFoundError('Preferred supplier was not found.');
    if (sup.status !== 'ACTIVE') {
      throw new BusinessRuleError(`Supplier "${sup.supplier_code}" is ${sup.status}.`);
    }
  }

  const preparedLines = [];
  for (let i = 0; i < payload.lines.length; i += 1) {
    const inputLine = payload.lines[i];
    const { product, uom } = await resolveActiveProductAndUom(client, orgId, inputLine);
    const estUnitPrice = formatMoney(inputLine.estimatedUnitPrice || '0');
    const estLineTotal = formatMoney(
      toDecimal(inputLine.requestedQty).times(toDecimal(estUnitPrice))
    );
    preparedLines.push({
      lineNumber: i + 1,
      productId: product.id,
      variantId: inputLine.variantId || null,
      uomId: uom.id,
      requestedQty: formatQuantity(inputLine.requestedQty),
      estimatedUnitPrice: estUnitPrice,
      estimatedLineTotal: estLineTotal,
      notes: inputLine.notes || null
    });
  }

  const { estimatedTotal } = domain.computeRequisitionTotals(
    preparedLines.map((l) => ({
      requestedQty: l.requestedQty,
      estimatedUnitPrice: l.estimatedUnitPrice
    }))
  );

  const reqNumber = await repo.allocateSequenceNumber(client, orgId, 'REQUISITION', 'PR');
  const initialStatus = payload.submitImmediately ? 'PENDING_APPROVAL' : 'DRAFT';
  const nowIso = new Date().toISOString();

  const prRow = await repo.insertRequisition(client, {
    organizationId: orgId,
    companyId: payload.companyId || tenantContext.companyId || null,
    branchId: payload.branchId || tenantContext.branchId || null,
    departmentId: payload.departmentId || null,
    destinationWarehouseId: payload.destinationWarehouseId || null,
    destinationLocationId: resolvedDestLocationId,
    preferredSupplierId: payload.preferredSupplierId || null,
    requisitionNumber: reqNumber,
    title: payload.title,
    priority: payload.priority || 'NORMAL',
    neededByDate: payload.neededByDate || null,
    currencyCode: payload.currencyCode || 'PKR',
    estimatedTotal,
    status: initialStatus,
    justification: payload.justification || null,
    requestedBy: tenantContext.userId || null,
    submittedAt: payload.submitImmediately ? nowIso : null,
    createdBy: tenantContext.userId || null,
    updatedBy: tenantContext.userId || null
  });

  for (const pl of preparedLines) {
    await repo.insertRequisitionLine(client, {
      organizationId: orgId,
      requisitionId: prRow.id,
      ...pl
    });
  }

  await repo.insertDocumentEvent(client, {
    organizationId: orgId,
    documentType: 'REQUISITION',
    documentId: prRow.id,
    documentNumber: prRow.requisition_number,
    eventType: payload.submitImmediately
      ? 'REQUISITION_CREATED_AND_SUBMITTED'
      : 'REQUISITION_CREATED',
    fromStatus: null,
    toStatus: initialStatus,
    actorUserId: tenantContext.userId || null,
    summary: `Created purchase requisition ${prRow.requisition_number} (${initialStatus}) with ${preparedLines.length} line(s).`,
    metadata: { estimatedTotal, priority: prRow.priority }
  });

  const freshPr = await repo.findRequisitionById(client, orgId, prRow.id);
  const lines = await repo.listRequisitionLines(client, orgId, prRow.id);
  const body = domain.serializeRequisition(freshPr, lines);

  await emitPurchasingAuditAndOutbox(client, tenantContext, {
    action: 'PURCHASE_REQUISITION_CREATED',
    entityType: 'PURCHASE_REQUISITION',
    entityId: prRow.id,
    summary: `Created purchase requisition ${prRow.requisition_number}`,
    newState: { status: initialStatus, estimatedTotal },
    outboxEventType: payload.submitImmediately ? 'purchasing.requisition.submitted' : null,
    outboxPayload: { requisitionId: prRow.id, requisitionNumber: prRow.requisition_number },
    context
  });

  return body;
}

async function createRequisition({
  pool,
  tenantContext,
  tenantCache = null,
  payload,
  context = {}
}) {
  await assertPurchasingPermission({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.PURCHASE_REQUISITION_CREATE,
    companyId: payload.companyId,
    branchId: payload.branchId
  });

  return withTenantTransaction(pool, tenantContext, (client) =>
    createRequisitionInTx(client, tenantContext, payload, context)
  );
}

async function listRequisitions({ pool, tenantContext, tenantCache = null, query = {} }) {
  await assertPurchasingPermission({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.PURCHASE_REQUISITION_VIEW
  });

  return withTenantTransaction(pool, tenantContext, async (client) => {
    const res = await repo.listRequisitions(client, tenantContext.organizationId, query);
    return {
      items: res.rows.map((r) => domain.serializeRequisition(r, [])),
      meta: buildPaginationMeta(res.page, res.pageSize, res.totalItems)
    };
  });
}

async function getRequisitionById({ pool, tenantContext, tenantCache = null, requisitionId }) {
  await assertPurchasingPermission({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.PURCHASE_REQUISITION_VIEW
  });

  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const pr = await repo.findRequisitionById(client, orgId, requisitionId);
    if (!pr) throw new NotFoundError('Purchase requisition was not found.');
    const lines = await repo.listRequisitionLines(client, orgId, pr.id);
    const events = await repo.listDocumentEvents(client, orgId, {
      documentType: 'REQUISITION',
      documentId: pr.id
    });
    return {
      ...domain.serializeRequisition(pr, lines),
      history: events.map(domain.serializeDocumentEvent)
    };
  });
}

async function submitRequisition({
  pool,
  tenantContext,
  tenantCache = null,
  requisitionId,
  context = {}
}) {
  await assertPurchasingPermission({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.PURCHASE_REQUISITION_CREATE
  });

  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const pr = await repo.findRequisitionById(client, orgId, requisitionId, { forUpdate: true });
    if (!pr) throw new NotFoundError('Purchase requisition was not found.');
    if (!['DRAFT', 'REJECTED'].includes(pr.status)) {
      throw new BusinessRuleError(
        `Purchase requisition "${pr.requisition_number}" in status ${pr.status} cannot be submitted.`
      );
    }

    const updated = await repo.updateRequisitionStatus(client, {
      organizationId: orgId,
      id: pr.id,
      status: 'PENDING_APPROVAL',
      submittedAt: new Date().toISOString(),
      updatedBy: tenantContext.userId || null
    });

    await repo.insertDocumentEvent(client, {
      organizationId: orgId,
      documentType: 'REQUISITION',
      documentId: pr.id,
      documentNumber: pr.requisition_number,
      eventType: 'REQUISITION_SUBMITTED',
      fromStatus: pr.status,
      toStatus: 'PENDING_APPROVAL',
      actorUserId: tenantContext.userId || null,
      summary: `Submitted purchase requisition ${pr.requisition_number} for approval.`
    });

    const lines = await repo.listRequisitionLines(client, orgId, pr.id);
    await emitPurchasingAuditAndOutbox(client, tenantContext, {
      action: 'PURCHASE_REQUISITION_SUBMITTED',
      entityType: 'PURCHASE_REQUISITION',
      entityId: pr.id,
      summary: `Submitted purchase requisition ${pr.requisition_number} for approval`,
      previousState: { status: pr.status },
      newState: { status: 'PENDING_APPROVAL' },
      outboxEventType: 'purchasing.requisition.submitted',
      outboxPayload: { requisitionId: pr.id, requisitionNumber: pr.requisition_number },
      context
    });

    return domain.serializeRequisition({ ...pr, ...updated }, lines);
  });
}

async function decideRequisition({
  pool,
  tenantContext,
  tenantCache = null,
  requisitionId,
  payload,
  context = {}
}) {
  await assertPurchasingPermission({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.PURCHASE_REQUISITION_APPROVE
  });

  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const pr = await repo.findRequisitionById(client, orgId, requisitionId, { forUpdate: true });
    if (!pr) throw new NotFoundError('Purchase requisition was not found.');

    assertOptionalVersionLock(pr.version, payload.expectedVersion, 'purchase requisition');
    if (pr.status !== 'PENDING_APPROVAL') {
      throw new BusinessRuleError(
        `Purchase requisition "${pr.requisition_number}" is ${pr.status} and not awaiting approval.`
      );
    }

    domain.assertMakerCheckerSoD({
      actionLabel: 'approve or reject',
      actorUserId: tenantContext.userId,
      creatorUserId: pr.created_by || pr.requested_by
    });

    const nextStatus = payload.decision === 'APPROVE' ? 'APPROVED' : 'REJECTED';
    const updated = await repo.updateRequisitionStatus(client, {
      organizationId: orgId,
      id: pr.id,
      status: nextStatus,
      decisionReason: payload.reason || null,
      approvedBy: payload.decision === 'APPROVE' ? tenantContext.userId || null : null,
      approvedAt: payload.decision === 'APPROVE' ? new Date().toISOString() : null,
      updatedBy: tenantContext.userId || null
    });

    await repo.insertDocumentEvent(client, {
      organizationId: orgId,
      documentType: 'REQUISITION',
      documentId: pr.id,
      documentNumber: pr.requisition_number,
      eventType: payload.decision === 'APPROVE' ? 'REQUISITION_APPROVED' : 'REQUISITION_REJECTED',
      fromStatus: pr.status,
      toStatus: nextStatus,
      actorUserId: tenantContext.userId || null,
      summary: `${nextStatus === 'APPROVED' ? 'Approved' : 'Rejected'} purchase requisition ${pr.requisition_number}.`,
      metadata: { reason: payload.reason || null }
    });

    const lines = await repo.listRequisitionLines(client, orgId, pr.id);
    await emitPurchasingAuditAndOutbox(client, tenantContext, {
      action:
        payload.decision === 'APPROVE'
          ? 'PURCHASE_REQUISITION_APPROVED'
          : 'PURCHASE_REQUISITION_REJECTED',
      entityType: 'PURCHASE_REQUISITION',
      entityId: pr.id,
      summary: `${nextStatus} purchase requisition ${pr.requisition_number}`,
      previousState: { status: pr.status },
      newState: { status: nextStatus },
      outboxEventType:
        payload.decision === 'APPROVE'
          ? 'purchasing.requisition.approved'
          : 'purchasing.requisition.rejected',
      outboxPayload: { requisitionId: pr.id, requisitionNumber: pr.requisition_number },
      context
    });

    return domain.serializeRequisition({ ...pr, ...updated }, lines);
  });
}

async function cancelRequisition({
  pool,
  tenantContext,
  tenantCache = null,
  requisitionId,
  payload,
  context = {}
}) {
  await assertPurchasingPermission({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.PURCHASE_REQUISITION_CREATE
  });

  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const pr = await repo.findRequisitionById(client, orgId, requisitionId, { forUpdate: true });
    if (!pr) throw new NotFoundError('Purchase requisition was not found.');

    assertOptionalVersionLock(pr.version, payload.expectedVersion, 'purchase requisition');
    if (['PARTIALLY_CONVERTED', 'CONVERTED', 'CANCELLED'].includes(pr.status)) {
      throw new BusinessRuleError(
        `Purchase requisition "${pr.requisition_number}" in status ${pr.status} cannot be cancelled.`
      );
    }

    const updated = await repo.updateRequisitionStatus(client, {
      organizationId: orgId,
      id: pr.id,
      status: 'CANCELLED',
      decisionReason: payload.reason,
      cancelledBy: tenantContext.userId || null,
      cancelledAt: new Date().toISOString(),
      updatedBy: tenantContext.userId || null
    });

    await repo.insertDocumentEvent(client, {
      organizationId: orgId,
      documentType: 'REQUISITION',
      documentId: pr.id,
      documentNumber: pr.requisition_number,
      eventType: 'REQUISITION_CANCELLED',
      fromStatus: pr.status,
      toStatus: 'CANCELLED',
      actorUserId: tenantContext.userId || null,
      summary: `Cancelled purchase requisition ${pr.requisition_number}: ${payload.reason}`
    });

    const lines = await repo.listRequisitionLines(client, orgId, pr.id);
    await emitPurchasingAuditAndOutbox(client, tenantContext, {
      action: 'PURCHASE_REQUISITION_CANCELLED',
      entityType: 'PURCHASE_REQUISITION',
      entityId: pr.id,
      summary: `Cancelled purchase requisition ${pr.requisition_number}`,
      previousState: { status: pr.status },
      newState: { status: 'CANCELLED' },
      context
    });

    return domain.serializeRequisition({ ...pr, ...updated }, lines);
  });
}

// ---------------------------------------------------------------------------
// 2. Purchase Orders & Requisition Conversion
// ---------------------------------------------------------------------------

async function createPurchaseOrderInTx(client, tenantContext, { payload, context = {} }) {
  const orgId = tenantContext.organizationId;

  const { supplier } = await suppliersService.assertSupplierUsableForProcurementInTx(
    client,
    orgId,
    payload.supplierId
  );

  const dest = await resolveDestinationWarehouseAndLocation(client, orgId, {
    destinationWarehouseId: payload.destinationWarehouseId || null,
    destinationLocationId: payload.destinationLocationId || null
  });

  const effectivePaymentTermId = payload.paymentTermId || supplier.payment_term_id || null;
  let paymentTerm = null;
  if (effectivePaymentTermId) {
    paymentTerm = await repo.findPaymentTermById(client, orgId, effectivePaymentTermId);
    if (!paymentTerm) throw new NotFoundError('Payment term was not found.');
  }

  let taxProfile = null;
  if (payload.taxProfileId) {
    taxProfile = await repo.findTaxProfileById(client, orgId, payload.taxProfileId);
    if (!taxProfile) throw new NotFoundError('Tax profile was not found.');
  }

  const orderDate = payload.orderDate || new Date().toISOString().slice(0, 10);
  const expectedDeliveryDate =
    payload.expectedDeliveryDate ||
    domain.addDaysToIsoDate(orderDate, supplier.lead_time_days || 0);
  const currencyCode = payload.currencyCode || supplier.currency_code || 'PKR';
  const termSnapshot = domain.buildPaymentTermSnapshot(supplier, paymentTerm);

  const computedLines = [];
  for (let i = 0; i < payload.lines.length; i += 1) {
    const inputLine = payload.lines[i];
    const { product, uom } = await resolveActiveProductAndUom(client, orgId, inputLine);
    const defaultTaxPct =
      inputLine.taxRatePct !== undefined
        ? inputLine.taxRatePct
        : taxProfile?.rate_percent || '0.0000';
    const totals = domain.computePurchaseLineTotals({
      orderedQty: inputLine.orderedQty,
      unitPrice: inputLine.unitPrice,
      taxRatePct: defaultTaxPct
    });

    computedLines.push({
      lineNumber: i + 1,
      requisitionLineId: inputLine.requisitionLineId || null,
      productId: product.id,
      variantId: inputLine.variantId || null,
      uomId: uom.id,
      orderedQty: formatQuantity(inputLine.orderedQty),
      unitPrice: formatMoney(inputLine.unitPrice),
      taxRatePct: String(defaultTaxPct),
      ...totals,
      notes: inputLine.notes || null
    });
  }

  const poTotals = domain.computePurchaseOrderTotals(computedLines);
  const poNumber = await repo.allocateSequenceNumber(client, orgId, 'PURCHASE_ORDER', 'PO');
  const initialStatus = payload.submitForApproval ? 'PENDING_APPROVAL' : 'DRAFT';
  const nowIso = new Date().toISOString();

  const poRow = await repo.insertPurchaseOrder(client, {
    organizationId: orgId,
    companyId:
      payload.companyId ||
      dest.warehouse?.company_id ||
      dest.location.company_id ||
      tenantContext.companyId ||
      null,
    branchId:
      payload.branchId ||
      dest.warehouse?.branch_id ||
      dest.location.branch_id ||
      tenantContext.branchId ||
      null,
    departmentId: payload.departmentId || null,
    requisitionId: payload.requisitionId || null,
    supplierId: supplier.id,
    destinationWarehouseId: dest.warehouse?.id || null,
    destinationLocationId: dest.location.id,
    poNumber,
    orderDate,
    expectedDeliveryDate,
    paymentTermId: effectivePaymentTermId,
    paymentTermSnapshot: termSnapshot,
    supplierTermsNotes: payload.supplierTermsNotes || null,
    currencyCode,
    exchangeRate: payload.exchangeRate || '1.000000',
    taxProfileId: taxProfile?.id || null,
    overDeliveryTolerancePct: payload.overDeliveryTolerancePct || '0.0000',
    ...poTotals,
    status: initialStatus,
    notes: payload.notes || null,
    submittedBy: payload.submitForApproval ? tenantContext.userId || null : null,
    submittedAt: payload.submitForApproval ? nowIso : null,
    createdBy: tenantContext.userId || null,
    updatedBy: tenantContext.userId || null
  });

  for (const line of computedLines) {
    await repo.insertPurchaseOrderLine(client, {
      organizationId: orgId,
      purchaseOrderId: poRow.id,
      ...line
    });
  }

  await repo.insertDocumentEvent(client, {
    organizationId: orgId,
    documentType: 'PURCHASE_ORDER',
    documentId: poRow.id,
    documentNumber: poRow.po_number,
    eventType: payload.submitForApproval ? 'PO_CREATED_AND_SUBMITTED' : 'PO_CREATED',
    fromStatus: null,
    toStatus: initialStatus,
    actorUserId: tenantContext.userId || null,
    summary: `Created purchase order ${poRow.po_number} for supplier "${supplier.name}" (${initialStatus}).`,
    metadata: {
      totalAmount: poTotals.totalAmount,
      currencyCode,
      requisitionId: payload.requisitionId || null
    }
  });

  const freshPo = await repo.findPurchaseOrderById(client, orgId, poRow.id);
  const lines = await repo.listPurchaseOrderLines(client, orgId, poRow.id);
  const serialized = domain.serializePurchaseOrder(freshPo, lines);

  await emitPurchasingAuditAndOutbox(client, tenantContext, {
    action: 'PURCHASE_ORDER_CREATED',
    entityType: 'PURCHASE_ORDER',
    entityId: poRow.id,
    summary: `Created purchase order ${poRow.po_number}`,
    newState: { status: initialStatus, totalAmount: poTotals.totalAmount },
    outboxEventType: payload.submitForApproval ? 'purchasing.po.submitted' : null,
    outboxPayload: { purchaseOrderId: poRow.id, poNumber: poRow.po_number },
    context
  });

  return serialized;
}

async function createPurchaseOrder({
  pool,
  tenantContext,
  tenantCache = null,
  payload,
  context = {}
}) {
  await assertPurchasingPermission({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.PURCHASE_ORDER_CREATE,
    companyId: payload.companyId,
    branchId: payload.branchId,
    warehouseId: payload.destinationWarehouseId,
    locationId: payload.destinationLocationId
  });

  return withTenantTransaction(pool, tenantContext, (client) =>
    createPurchaseOrderInTx(client, tenantContext, { payload, context })
  );
}

async function convertRequisitionToPurchaseOrder({
  pool,
  tenantContext,
  tenantCache = null,
  requisitionId,
  payload,
  context = {}
}) {
  await assertPurchasingPermission({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.PURCHASE_ORDER_CREATE,
    warehouseId: payload.destinationWarehouseId,
    locationId: payload.destinationLocationId
  });

  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const pr = await repo.findRequisitionById(client, orgId, requisitionId, { forUpdate: true });
    if (!pr) throw new NotFoundError('Purchase requisition was not found.');

    if (!['APPROVED', 'PARTIALLY_CONVERTED'].includes(pr.status)) {
      throw new BusinessRuleError(
        `Purchase requisition "${pr.requisition_number}" is ${pr.status}; only APPROVED requisitions can convert to a Purchase Order.`
      );
    }

    const prLines = await repo.listRequisitionLines(client, orgId, pr.id, { forUpdate: true });
    const lineById = new Map(prLines.map((l) => [l.id, l]));

    const conversionSpecs =
      Array.isArray(payload.lines) && payload.lines.length > 0
        ? payload.lines
        : prLines
            .filter((l) =>
              toDecimal(l.requested_qty)
                .minus(toDecimal(l.converted_qty || '0'))
                .gt(0)
            )
            .map((l) => ({
              requisitionLineId: l.id,
              quantity: formatQuantity(
                toDecimal(l.requested_qty).minus(toDecimal(l.converted_qty || '0'))
              ),
              unitPrice: l.estimated_unit_price
            }));

    if (conversionSpecs.length === 0) {
      throw new BusinessRuleError('Requisition has no remaining unconverted line quantities.');
    }

    const poLines = [];
    for (const spec of conversionSpecs) {
      const prLine = lineById.get(spec.requisitionLineId);
      if (!prLine) {
        throw new NotFoundError(`Requisition line ${spec.requisitionLineId} was not found.`);
      }
      const remaining = toDecimal(prLine.requested_qty).minus(
        toDecimal(prLine.converted_qty || '0')
      );
      const qtyToConvert = spec.quantity ? toDecimal(spec.quantity) : remaining;
      if (qtyToConvert.lte(0) || qtyToConvert.gt(remaining)) {
        throw new BusinessRuleError(
          `Conversion quantity (${formatQuantity(qtyToConvert)}) exceeds remaining quantity (${formatQuantity(remaining)}) on requisition line #${prLine.line_number}.`
        );
      }

      const nextConverted = formatQuantity(
        toDecimal(prLine.converted_qty || '0').plus(qtyToConvert)
      );
      await repo.updateRequisitionLineConvertedQty(client, {
        organizationId: orgId,
        lineId: prLine.id,
        convertedQty: nextConverted
      });
      prLine.converted_qty = nextConverted;

      poLines.push({
        requisitionLineId: prLine.id,
        productId: prLine.product_id,
        variantId: prLine.variant_id || null,
        uomId: prLine.uom_id,
        orderedQty: formatQuantity(qtyToConvert),
        unitPrice: spec.unitPrice !== undefined ? spec.unitPrice : prLine.estimated_unit_price,
        taxRatePct: spec.taxRatePct,
        notes: prLine.notes || null
      });
    }

    const allConverted = prLines.every((l) =>
      toDecimal(l.converted_qty || '0').gte(toDecimal(l.requested_qty))
    );
    const nextPrStatus = allConverted ? 'CONVERTED' : 'PARTIALLY_CONVERTED';
    await repo.updateRequisitionStatus(client, {
      organizationId: orgId,
      id: pr.id,
      status: nextPrStatus,
      updatedBy: tenantContext.userId || null
    });

    const createdPo = await createPurchaseOrderInTx(client, tenantContext, {
      payload: {
        companyId: pr.company_id,
        branchId: pr.branch_id,
        departmentId: pr.department_id,
        requisitionId: pr.id,
        supplierId: payload.supplierId,
        destinationWarehouseId: payload.destinationWarehouseId ?? pr.destination_warehouse_id,
        destinationLocationId: payload.destinationLocationId ?? pr.destination_location_id,
        paymentTermId: payload.paymentTermId || null,
        taxProfileId: payload.taxProfileId || null,
        currencyCode: payload.currencyCode || pr.currency_code,
        exchangeRate: payload.exchangeRate,
        expectedDeliveryDate: payload.expectedDeliveryDate || pr.needed_by_date,
        overDeliveryTolerancePct: payload.overDeliveryTolerancePct,
        supplierTermsNotes: payload.supplierTermsNotes,
        notes: payload.notes || `Converted from requisition ${pr.requisition_number}`,
        submitForApproval: payload.submitForApproval,
        lines: poLines
      },
      context
    });

    await repo.insertDocumentEvent(client, {
      organizationId: orgId,
      documentType: 'REQUISITION',
      documentId: pr.id,
      documentNumber: pr.requisition_number,
      eventType: 'REQUISITION_CONVERTED_TO_PO',
      fromStatus: pr.status,
      toStatus: nextPrStatus,
      actorUserId: tenantContext.userId || null,
      summary: `Converted requisition ${pr.requisition_number} into Purchase Order ${createdPo.poNumber}.`,
      metadata: { purchaseOrderId: createdPo.id, poNumber: createdPo.poNumber }
    });

    return createdPo;
  });
}

async function listPurchaseOrders({ pool, tenantContext, tenantCache = null, query = {} }) {
  await assertPurchasingPermission({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.PURCHASE_ORDER_VIEW
  });

  return withTenantTransaction(pool, tenantContext, async (client) => {
    const res = await repo.listPurchaseOrders(client, tenantContext.organizationId, query);
    return {
      items: res.rows.map((r) => domain.serializePurchaseOrder(r, [])),
      meta: buildPaginationMeta(res.page, res.pageSize, res.totalItems)
    };
  });
}

async function getPurchaseOrderById({ pool, tenantContext, tenantCache = null, purchaseOrderId }) {
  await assertPurchasingPermission({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.PURCHASE_ORDER_VIEW
  });

  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const po = await repo.findPurchaseOrderById(client, orgId, purchaseOrderId);
    if (!po) throw new NotFoundError('Purchase order was not found.');

    const lines = await repo.listPurchaseOrderLines(client, orgId, po.id);
    const commitment = await repo.findCommitmentByPoId(client, orgId, po.id);
    const receiptsRes = await repo.listGoodsReceipts(client, orgId, {
      purchaseOrderId: po.id,
      pageSize: 50
    });
    const returnsRes = await repo.listPurchaseReturns(client, orgId, {
      purchaseOrderId: po.id,
      pageSize: 50
    });
    const handoffsRes = await repo.listApHandoffs(client, orgId, {
      purchaseOrderId: po.id,
      pageSize: 50
    });
    const events = await repo.listDocumentEvents(client, orgId, {
      documentType: 'PURCHASE_ORDER',
      documentId: po.id
    });

    return {
      ...domain.serializePurchaseOrder(po, lines),
      commitment: commitment ? domain.serializeCommitment(commitment) : null,
      receipts: receiptsRes.rows.map((r) => domain.serializeGoodsReceipt(r, [])),
      returns: returnsRes.rows.map((r) => domain.serializePurchaseReturn(r, [])),
      apHandoffs: handoffsRes.rows.map(domain.serializeApHandoff),
      history: events.map(domain.serializeDocumentEvent)
    };
  });
}

async function updatePurchaseOrder({
  pool,
  tenantContext,
  tenantCache = null,
  purchaseOrderId,
  payload,
  expectedVersion = null,
  context = {}
}) {
  await assertPurchasingPermission({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.PURCHASE_ORDER_MANAGE
  });

  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const po = await repo.findPurchaseOrderById(client, orgId, purchaseOrderId, {
      forUpdate: true
    });
    if (!po) throw new NotFoundError('Purchase order was not found.');

    assertOptionalVersionLock(
      po.version,
      expectedVersion ?? payload.expectedVersion,
      'purchase order'
    );

    if (!['DRAFT', 'PENDING_APPROVAL', 'REJECTED', 'APPROVED'].includes(po.status)) {
      throw new BusinessRuleError(
        `Purchase order "${po.po_number}" in status ${po.status} can no longer be edited.`
      );
    }

    const existingLines = await repo.listPurchaseOrderLines(client, orgId, po.id, {
      forUpdate: true
    });
    if (existingLines.some((l) => toDecimal(l.received_qty || '0').gt(0))) {
      throw new BusinessRuleError(
        `Purchase order "${po.po_number}" already has posted receipts and cannot be amended.`
      );
    }

    const effectiveSupplierId = payload.supplierId || po.supplier_id;
    const { supplier } = await suppliersService.assertSupplierUsableForProcurementInTx(
      client,
      orgId,
      effectiveSupplierId
    );

    const effectiveWarehouseId =
      payload.destinationWarehouseId !== undefined
        ? payload.destinationWarehouseId
        : po.destination_warehouse_id;
    const effectiveLocationId =
      payload.destinationLocationId ||
      (payload.destinationWarehouseId ? null : po.destination_location_id);

    const dest = await resolveDestinationWarehouseAndLocation(client, orgId, {
      destinationWarehouseId: effectiveWarehouseId,
      destinationLocationId: effectiveLocationId
    });

    const effectivePaymentTermId =
      payload.paymentTermId !== undefined ? payload.paymentTermId : po.payment_term_id;
    let paymentTerm = null;
    if (effectivePaymentTermId) {
      paymentTerm = await repo.findPaymentTermById(client, orgId, effectivePaymentTermId);
      if (!paymentTerm) throw new NotFoundError('Payment term was not found.');
    }

    const effectiveTaxProfileId =
      payload.taxProfileId !== undefined ? payload.taxProfileId : po.tax_profile_id;
    let taxProfile = null;
    if (effectiveTaxProfileId) {
      taxProfile = await repo.findTaxProfileById(client, orgId, effectiveTaxProfileId);
      if (!taxProfile) throw new NotFoundError('Tax profile was not found.');
    }

    let totalsUpdate = {};
    if (Array.isArray(payload.lines)) {
      await repo.deletePurchaseOrderLines(client, orgId, po.id);
      const computedLines = [];
      for (let i = 0; i < payload.lines.length; i += 1) {
        const inputLine = payload.lines[i];
        const { product, uom } = await resolveActiveProductAndUom(client, orgId, inputLine);
        const taxPct =
          inputLine.taxRatePct !== undefined
            ? inputLine.taxRatePct
            : taxProfile?.rate_percent || '0.0000';
        const lt = domain.computePurchaseLineTotals({
          orderedQty: inputLine.orderedQty,
          unitPrice: inputLine.unitPrice,
          taxRatePct: taxPct
        });
        const lineSpec = {
          lineNumber: i + 1,
          requisitionLineId: inputLine.requisitionLineId || null,
          productId: product.id,
          variantId: inputLine.variantId || null,
          uomId: uom.id,
          orderedQty: formatQuantity(inputLine.orderedQty),
          unitPrice: formatMoney(inputLine.unitPrice),
          taxRatePct: String(taxPct),
          ...lt,
          notes: inputLine.notes || null
        };
        computedLines.push(lineSpec);
        await repo.insertPurchaseOrderLine(client, {
          organizationId: orgId,
          purchaseOrderId: po.id,
          ...lineSpec
        });
      }
      totalsUpdate = domain.computePurchaseOrderTotals(computedLines);
    }

    // Critical governance rule: editing an APPROVED PO invalidates its prior approval
    // and releases the previous commitment until re-approved by an independent checker.
    const approvalInvalidated = po.status === 'APPROVED';
    const nextStatus = approvalInvalidated ? 'DRAFT' : po.status;
    const nextApprovalRevision = approvalInvalidated
      ? Number(po.approval_revision || 1) + 1
      : po.approval_revision;

    if (approvalInvalidated) {
      const existingCommitment = await repo.findCommitmentByPoId(client, orgId, po.id, {
        forUpdate: true
      });
      if (existingCommitment) {
        await repo.upsertCommitmentForPo(client, {
          organizationId: orgId,
          companyId: po.company_id,
          branchId: po.branch_id,
          purchaseOrderId: po.id,
          supplierId: po.supplier_id,
          currencyCode: po.currency_code,
          exchangeRate: po.exchange_rate,
          committedAmount: existingCommitment.committed_amount,
          liquidatedAmount: existingCommitment.liquidated_amount,
          releasedAmount: existingCommitment.committed_amount,
          remainingAmount: '0.0000',
          status: 'RELEASED'
        });
      }
    }

    await repo.updatePurchaseOrder(client, {
      organizationId: orgId,
      id: po.id,
      fields: {
        supplierId: supplier.id,
        destinationWarehouseId: dest.warehouse?.id || null,
        destinationLocationId: dest.location.id,
        expectedDeliveryDate: payload.expectedDeliveryDate ?? po.expected_delivery_date,
        paymentTermId: effectivePaymentTermId,
        paymentTermSnapshot: domain.buildPaymentTermSnapshot(supplier, paymentTerm),
        supplierTermsNotes: payload.supplierTermsNotes ?? po.supplier_terms_notes,
        currencyCode: payload.currencyCode || po.currency_code,
        exchangeRate: payload.exchangeRate || po.exchange_rate,
        taxProfileId: effectiveTaxProfileId,
        overDeliveryTolerancePct:
          payload.overDeliveryTolerancePct ?? po.over_delivery_tolerance_pct,
        notes: payload.notes ?? po.notes,
        status: nextStatus,
        approvalRevision: nextApprovalRevision,
        approvedBy: approvalInvalidated ? null : undefined,
        approvedAt: approvalInvalidated ? null : undefined,
        updatedBy: tenantContext.userId || null,
        ...totalsUpdate
      }
    });

    await repo.insertDocumentEvent(client, {
      organizationId: orgId,
      documentType: 'PURCHASE_ORDER',
      documentId: po.id,
      documentNumber: po.po_number,
      eventType: approvalInvalidated ? 'PO_APPROVAL_INVALIDATED_BY_EDIT' : 'PO_UPDATED',
      fromStatus: po.status,
      toStatus: nextStatus,
      actorUserId: tenantContext.userId || null,
      summary: approvalInvalidated
        ? `Edited approved PO ${po.po_number}; prior approval revoked cleanly (revision ${nextApprovalRevision}) pending fresh approval.`
        : `Updated draft PO ${po.po_number}.`
    });

    const freshPo = await repo.findPurchaseOrderById(client, orgId, po.id);
    const lines = await repo.listPurchaseOrderLines(client, orgId, po.id);

    await emitPurchasingAuditAndOutbox(client, tenantContext, {
      action: approvalInvalidated ? 'PURCHASE_ORDER_APPROVAL_RESET' : 'PURCHASE_ORDER_UPDATED',
      entityType: 'PURCHASE_ORDER',
      entityId: po.id,
      summary: approvalInvalidated
        ? `PO ${po.po_number} modified post-approval; approval invalidated`
        : `Updated PO ${po.po_number}`,
      previousState: { status: po.status, totalAmount: po.total_amount },
      newState: { status: freshPo.status, totalAmount: freshPo.total_amount },
      context
    });

    return domain.serializePurchaseOrder(freshPo, lines);
  });
}

async function submitPurchaseOrder({
  pool,
  tenantContext,
  tenantCache = null,
  purchaseOrderId,
  context = {}
}) {
  await assertPurchasingPermission({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.PURCHASE_ORDER_MANAGE
  });

  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const po = await repo.findPurchaseOrderById(client, orgId, purchaseOrderId, {
      forUpdate: true
    });
    if (!po) throw new NotFoundError('Purchase order was not found.');

    if (!['DRAFT', 'REJECTED'].includes(po.status)) {
      throw new BusinessRuleError(
        `Purchase order "${po.po_number}" in status ${po.status} cannot be submitted for approval.`
      );
    }

    await repo.updatePurchaseOrder(client, {
      organizationId: orgId,
      id: po.id,
      fields: {
        status: 'PENDING_APPROVAL',
        submittedBy: tenantContext.userId || null,
        submittedAt: new Date().toISOString(),
        updatedBy: tenantContext.userId || null
      }
    });

    await repo.insertDocumentEvent(client, {
      organizationId: orgId,
      documentType: 'PURCHASE_ORDER',
      documentId: po.id,
      documentNumber: po.po_number,
      eventType: 'PO_SUBMITTED',
      fromStatus: po.status,
      toStatus: 'PENDING_APPROVAL',
      actorUserId: tenantContext.userId || null,
      summary: `Submitted purchase order ${po.po_number} for approval.`
    });

    const freshPo = await repo.findPurchaseOrderById(client, orgId, po.id);
    const lines = await repo.listPurchaseOrderLines(client, orgId, po.id);

    await emitPurchasingAuditAndOutbox(client, tenantContext, {
      action: 'PURCHASE_ORDER_SUBMITTED',
      entityType: 'PURCHASE_ORDER',
      entityId: po.id,
      summary: `Submitted PO ${po.po_number} for approval`,
      previousState: { status: po.status },
      newState: { status: 'PENDING_APPROVAL' },
      outboxEventType: 'purchasing.po.submitted',
      outboxPayload: { purchaseOrderId: po.id, poNumber: po.po_number },
      context
    });

    return domain.serializePurchaseOrder(freshPo, lines);
  });
}

async function decidePurchaseOrder({
  pool,
  tenantContext,
  tenantCache = null,
  purchaseOrderId,
  payload,
  context = {}
}) {
  await assertPurchasingPermission({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.PURCHASE_ORDER_APPROVE
  });

  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const po = await repo.findPurchaseOrderById(client, orgId, purchaseOrderId, {
      forUpdate: true
    });
    if (!po) throw new NotFoundError('Purchase order was not found.');

    assertOptionalVersionLock(po.version, payload.expectedVersion, 'purchase order');
    if (po.status !== 'PENDING_APPROVAL') {
      throw new BusinessRuleError(
        `Purchase order "${po.po_number}" is ${po.status} and not awaiting approval.`
      );
    }

    domain.assertMakerCheckerSoD({
      actionLabel: 'approve or reject',
      actorUserId: tenantContext.userId,
      creatorUserId: po.submitted_by || po.created_by
    });

    const nextStatus = payload.decision === 'APPROVE' ? 'APPROVED' : 'REJECTED';
    await repo.updatePurchaseOrder(client, {
      organizationId: orgId,
      id: po.id,
      fields: {
        status: nextStatus,
        decisionReason: payload.reason || null,
        approvedBy: payload.decision === 'APPROVE' ? tenantContext.userId || null : null,
        approvedAt: payload.decision === 'APPROVE' ? new Date().toISOString() : null,
        updatedBy: tenantContext.userId || null
      }
    });

    if (payload.decision === 'APPROVE') {
      await repo.upsertCommitmentForPo(client, {
        organizationId: orgId,
        companyId: po.company_id,
        branchId: po.branch_id,
        purchaseOrderId: po.id,
        supplierId: po.supplier_id,
        currencyCode: po.currency_code,
        exchangeRate: po.exchange_rate,
        committedAmount: po.total_amount,
        liquidatedAmount: '0.0000',
        releasedAmount: '0.0000',
        remainingAmount: po.total_amount,
        status: 'OPEN'
      });
    }

    await repo.insertDocumentEvent(client, {
      organizationId: orgId,
      documentType: 'PURCHASE_ORDER',
      documentId: po.id,
      documentNumber: po.po_number,
      eventType: payload.decision === 'APPROVE' ? 'PO_APPROVED' : 'PO_REJECTED',
      fromStatus: po.status,
      toStatus: nextStatus,
      actorUserId: tenantContext.userId || null,
      summary: `${nextStatus === 'APPROVED' ? 'Approved' : 'Rejected'} purchase order ${po.po_number}.`,
      metadata: { reason: payload.reason || null, totalAmount: po.total_amount }
    });

    const freshPo = await repo.findPurchaseOrderById(client, orgId, po.id);
    const lines = await repo.listPurchaseOrderLines(client, orgId, po.id);

    await emitPurchasingAuditAndOutbox(client, tenantContext, {
      action:
        payload.decision === 'APPROVE' ? 'PURCHASE_ORDER_APPROVED' : 'PURCHASE_ORDER_REJECTED',
      entityType: 'PURCHASE_ORDER',
      entityId: po.id,
      summary: `${nextStatus} purchase order ${po.po_number}`,
      previousState: { status: po.status },
      newState: { status: nextStatus },
      outboxEventType:
        payload.decision === 'APPROVE' ? 'purchasing.po.approved' : 'purchasing.po.rejected',
      outboxPayload: {
        purchaseOrderId: po.id,
        poNumber: po.po_number,
        totalAmount: po.total_amount
      },
      context
    });

    return domain.serializePurchaseOrder(freshPo, lines);
  });
}

async function cancelPurchaseOrder({
  pool,
  tenantContext,
  tenantCache = null,
  purchaseOrderId,
  payload,
  context = {}
}) {
  await assertPurchasingPermission({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.PURCHASE_ORDER_MANAGE
  });

  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const po = await repo.findPurchaseOrderById(client, orgId, purchaseOrderId, {
      forUpdate: true
    });
    if (!po) throw new NotFoundError('Purchase order was not found.');

    assertOptionalVersionLock(po.version, payload.expectedVersion, 'purchase order');
    if (['PARTIALLY_RECEIVED', 'RECEIVED', 'CLOSED', 'CANCELLED'].includes(po.status)) {
      throw new BusinessRuleError(
        `Purchase order "${po.po_number}" in status ${po.status} cannot be cancelled (use Close Short if partially received).`
      );
    }

    const lines = await repo.listPurchaseOrderLines(client, orgId, po.id, { forUpdate: true });
    if (lines.some((l) => toDecimal(l.received_qty || '0').gt(0))) {
      throw new BusinessRuleError(
        `Purchase order "${po.po_number}" has received quantities; close remaining lines instead of cancelling.`
      );
    }

    for (const line of lines) {
      await repo.updatePurchaseOrderLineProgress(client, {
        organizationId: orgId,
        id: line.id,
        cancelledQty: line.ordered_qty
      });
    }

    const commitment = await repo.findCommitmentByPoId(client, orgId, po.id, { forUpdate: true });
    if (commitment) {
      const nextComm = domain.computeCommitmentProgress({
        committedAmount: commitment.committed_amount,
        liquidatedAmount: commitment.liquidated_amount,
        releasedAmount: subMoney(commitment.committed_amount, commitment.liquidated_amount)
      });
      await repo.upsertCommitmentForPo(client, {
        organizationId: orgId,
        companyId: po.company_id,
        branchId: po.branch_id,
        purchaseOrderId: po.id,
        supplierId: po.supplier_id,
        currencyCode: po.currency_code,
        exchangeRate: po.exchange_rate,
        ...nextComm
      });
    }

    await repo.updatePurchaseOrder(client, {
      organizationId: orgId,
      id: po.id,
      fields: {
        status: 'CANCELLED',
        cancellationReason: payload.reason,
        cancelledBy: tenantContext.userId || null,
        cancelledAt: new Date().toISOString(),
        updatedBy: tenantContext.userId || null
      }
    });

    await repo.insertDocumentEvent(client, {
      organizationId: orgId,
      documentType: 'PURCHASE_ORDER',
      documentId: po.id,
      documentNumber: po.po_number,
      eventType: 'PO_CANCELLED',
      fromStatus: po.status,
      toStatus: 'CANCELLED',
      actorUserId: tenantContext.userId || null,
      summary: `Cancelled purchase order ${po.po_number}: ${payload.reason}`
    });

    const freshPo = await repo.findPurchaseOrderById(client, orgId, po.id);
    const freshLines = await repo.listPurchaseOrderLines(client, orgId, po.id);

    await emitPurchasingAuditAndOutbox(client, tenantContext, {
      action: 'PURCHASE_ORDER_CANCELLED',
      entityType: 'PURCHASE_ORDER',
      entityId: po.id,
      summary: `Cancelled PO ${po.po_number}`,
      previousState: { status: po.status },
      newState: { status: 'CANCELLED' },
      context
    });

    return domain.serializePurchaseOrder(freshPo, freshLines);
  });
}

async function closePurchaseOrder({
  pool,
  tenantContext,
  tenantCache = null,
  purchaseOrderId,
  payload,
  context = {}
}) {
  await assertPurchasingPermission({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.PURCHASE_ORDER_MANAGE
  });

  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const po = await repo.findPurchaseOrderById(client, orgId, purchaseOrderId, {
      forUpdate: true
    });
    if (!po) throw new NotFoundError('Purchase order was not found.');

    assertOptionalVersionLock(po.version, payload.expectedVersion, 'purchase order');
    if (!['APPROVED', 'PARTIALLY_RECEIVED', 'RECEIVED'].includes(po.status)) {
      throw new BusinessRuleError(
        `Purchase order "${po.po_number}" in status ${po.status} cannot be closed.`
      );
    }

    const lines = await repo.listPurchaseOrderLines(client, orgId, po.id, { forUpdate: true });
    for (const line of lines) {
      const rem = toDecimal(line.ordered_qty).minus(toDecimal(line.accepted_qty || '0'));
      if (rem.gt(0)) {
        await repo.updatePurchaseOrderLineProgress(client, {
          organizationId: orgId,
          id: line.id,
          cancelledQty: formatQuantity(rem)
        });
      }
    }

    const commitment = await repo.findCommitmentByPoId(client, orgId, po.id, { forUpdate: true });
    if (commitment) {
      const releasedTotal = addMoney(
        commitment.released_amount || '0',
        commitment.remaining_amount || '0'
      );
      const nextComm = domain.computeCommitmentProgress({
        committedAmount: commitment.committed_amount,
        liquidatedAmount: commitment.liquidated_amount,
        releasedAmount: releasedTotal
      });
      await repo.upsertCommitmentForPo(client, {
        organizationId: orgId,
        companyId: po.company_id,
        branchId: po.branch_id,
        purchaseOrderId: po.id,
        supplierId: po.supplier_id,
        currencyCode: po.currency_code,
        exchangeRate: po.exchange_rate,
        ...nextComm
      });
    }

    await repo.updatePurchaseOrder(client, {
      organizationId: orgId,
      id: po.id,
      fields: {
        status: 'CLOSED',
        cancellationReason: payload.reason,
        closedBy: tenantContext.userId || null,
        closedAt: new Date().toISOString(),
        updatedBy: tenantContext.userId || null
      }
    });

    await repo.insertDocumentEvent(client, {
      organizationId: orgId,
      documentType: 'PURCHASE_ORDER',
      documentId: po.id,
      documentNumber: po.po_number,
      eventType: 'PO_CLOSED_SHORT',
      fromStatus: po.status,
      toStatus: 'CLOSED',
      actorUserId: tenantContext.userId || null,
      summary: `Closed purchase order ${po.po_number}: ${payload.reason}`
    });

    const freshPo = await repo.findPurchaseOrderById(client, orgId, po.id);
    const freshLines = await repo.listPurchaseOrderLines(client, orgId, po.id);

    await emitPurchasingAuditAndOutbox(client, tenantContext, {
      action: 'PURCHASE_ORDER_CLOSED',
      entityType: 'PURCHASE_ORDER',
      entityId: po.id,
      summary: `Closed PO ${po.po_number}`,
      previousState: { status: po.status },
      newState: { status: 'CLOSED' },
      context
    });

    return domain.serializePurchaseOrder(freshPo, freshLines);
  });
}

// ---------------------------------------------------------------------------
// 3. Goods Receipts (Single Authoritative Stock Posting + Discrepancies + AP Handoff)
// ---------------------------------------------------------------------------

async function postGoodsReceipt({
  pool,
  tenantContext,
  tenantCache = null,
  purchaseOrderId,
  payload,
  idempotencyKey = null,
  context = {}
}) {
  return executeWithDeadlockRetry(async () => {
    const meta = await withTenantTransaction(pool, tenantContext, (c) =>
      repo.findPurchaseOrderById(c, tenantContext.organizationId, purchaseOrderId)
    );
    if (!meta) throw new NotFoundError('Purchase order was not found.');

    await assertPurchasingPermission({
      pool,
      tenantContext,
      tenantCache,
      permissionCode: PERMISSIONS.PURCHASE_RECEIPT_POST,
      companyId: meta.company_id,
      branchId: meta.branch_id,
      warehouseId: payload.warehouseId || meta.destination_warehouse_id,
      locationId: payload.locationId || meta.destination_location_id
    });

    return withTenantTransaction(pool, tenantContext, async (client) => {
      const orgId = tenantContext.organizationId;
      const effectiveKey = payload.idempotencyKey || idempotencyKey || null;

      return runWithPurchaseIdempotency(
        client,
        orgId,
        'GOODS_RECEIPT',
        effectiveKey,
        { purchaseOrderId, ...payload },
        async (cleanKey) => {
          const po = await repo.findPurchaseOrderById(client, orgId, purchaseOrderId, {
            forUpdate: true
          });
          if (!po) throw new NotFoundError('Purchase order was not found.');

          if (!['APPROVED', 'PARTIALLY_RECEIVED'].includes(po.status)) {
            throw new BusinessRuleError(
              `Purchase order "${po.po_number}" is ${po.status}; only APPROVED or PARTIALLY_RECEIVED orders can be received.`
            );
          }

          const dest = await resolveDestinationWarehouseAndLocation(client, orgId, {
            destinationWarehouseId: payload.warehouseId ?? po.destination_warehouse_id,
            destinationLocationId: payload.locationId || po.destination_location_id
          });

          const poLines = await repo.listPurchaseOrderLines(client, orgId, po.id, {
            forUpdate: true
          });
          const poLineById = new Map(poLines.map((l) => [l.id, l]));

          const evaluatedPlans = [];
          let totalAcceptedAmount = toDecimal('0');
          let totalTaxAmount = toDecimal('0');
          let hasAnyDiscrepancy = false;
          const seenPoLines = new Set();

          for (const inputLine of payload.lines) {
            if (seenPoLines.has(inputLine.purchaseOrderLineId)) {
              throw new BusinessRuleError(
                'Duplicate purchaseOrderLineId inside a single goods receipt is not allowed.'
              );
            }
            seenPoLines.add(inputLine.purchaseOrderLineId);

            const poLine = poLineById.get(inputLine.purchaseOrderLineId);
            if (!poLine) {
              throw new NotFoundError(
                `Purchase order line ${inputLine.purchaseOrderLineId} does not belong to PO "${po.po_number}".`
              );
            }

            const evalRes = domain.evaluateReceiptLineProgress({
              poLine,
              lineInput: inputLine,
              overDeliveryTolerancePct: po.over_delivery_tolerance_pct
            });

            if (evalRes.hasDiscrepancy) {
              hasAnyDiscrepancy = true;
            }
            totalAcceptedAmount = totalAcceptedAmount.plus(toDecimal(evalRes.lineAcceptedAmount));
            totalTaxAmount = totalTaxAmount.plus(toDecimal(evalRes.lineTaxAmount));

            evaluatedPlans.push({
              poLine,
              inputLine,
              evalRes
            });
          }

          const grnId = crypto.randomUUID();
          const receiptNumber = await repo.allocateSequenceNumber(
            client,
            orgId,
            'GOODS_RECEIPT',
            'GRN'
          );
          const receiptDate = payload.receiptDate || new Date().toISOString().slice(0, 10);

          // Authoritative inventory/warehouse posting strictly for accepted quantity
          const acceptedStockLines = evaluatedPlans
            .filter((p) => toDecimal(p.evalRes.acceptedQty).gt(0))
            .map((p) => ({
              productId: p.poLine.product_id,
              variantId: p.poLine.variant_id || null,
              uomId: p.poLine.uom_id,
              binId: p.inputLine.binId || null,
              quantity: p.evalRes.acceptedQty,
              unitCost: p.evalRes.unitCost,
              batchNumber: p.inputLine.batchNumber || null,
              manufactureDate: p.inputLine.manufactureDate || null,
              expiryDate: p.inputLine.expiryDate || null,
              serialNumbers: p.inputLine.serialNumbers || [],
              supplierId: po.supplier_id,
              notes: p.inputLine.notes || `GRN ${receiptNumber} against PO ${po.po_number}`
            }));

          let inventoryTxId = null;
          if (acceptedStockLines.length > 0) {
            if (dest.warehouse) {
              const whRes = await warehouseService.receiveIntoWarehouseInTx(client, {
                pool,
                tenantContext,
                tenantCache,
                warehouseId: dest.warehouse.id,
                permissionCode: PERMISSIONS.PURCHASE_RECEIPT_POST,
                payload: {
                  effectiveAt: payload.effectiveAt || undefined,
                  referenceType: 'GOODS_RECEIPT',
                  referenceId: grnId,
                  referenceCode: receiptNumber,
                  reasonCode: 'PURCHASE_RECEIPT',
                  notes: payload.notes || `Goods Receipt ${receiptNumber} for PO ${po.po_number}`,
                  lines: acceptedStockLines
                },
                context
              });
              inventoryTxId = whRes.transaction?.id || null;
            } else {
              const invRes = await inventoryService.postReceiptInTx(client, tenantContext, {
                payload: {
                  destinationLocationId: dest.location.id,
                  effectiveAt: payload.effectiveAt || undefined,
                  referenceType: 'GOODS_RECEIPT',
                  referenceId: grnId,
                  referenceCode: receiptNumber,
                  reasonCode: 'PURCHASE_RECEIPT',
                  notes: payload.notes || `Goods Receipt ${receiptNumber} for PO ${po.po_number}`,
                  lines: acceptedStockLines.map((l) => ({
                    productId: l.productId,
                    variantId: l.variantId,
                    uomId: l.uomId,
                    quantity: l.quantity,
                    unitCost: l.unitCost,
                    batchNumber: l.batchNumber,
                    serialNumbers: l.serialNumbers,
                    expiryDate: l.expiryDate,
                    notes: l.notes
                  }))
                },
                context
              });
              inventoryTxId = invRes.body?.id || invRes.transactionId || null;
            }
          }

          await repo.insertGoodsReceipt(client, {
            id: grnId,
            organizationId: orgId,
            companyId: po.company_id,
            branchId: po.branch_id,
            purchaseOrderId: po.id,
            supplierId: po.supplier_id,
            warehouseId: dest.warehouse?.id || null,
            locationId: dest.location.id,
            receiptNumber,
            receiptDate,
            supplierDeliveryNote: payload.supplierDeliveryNote || null,
            status: 'POSTED',
            inventoryTxId,
            idempotencyKey: cleanKey,
            totalAcceptedAmount: formatMoney(totalAcceptedAmount),
            totalTaxAmount: formatMoney(totalTaxAmount),
            hasDiscrepancy: hasAnyDiscrepancy,
            discrepancySummary: payload.discrepancySummary || null,
            notes: payload.notes || null,
            postedBy: tenantContext.userId || null
          });

          const threeWayLines = [];
          for (let i = 0; i < evaluatedPlans.length; i += 1) {
            const { poLine, inputLine, evalRes } = evaluatedPlans[i];
            const grnLine = await repo.insertGoodsReceiptLine(client, {
              organizationId: orgId,
              goodsReceiptId: grnId,
              purchaseOrderLineId: poLine.id,
              lineNumber: i + 1,
              productId: poLine.product_id,
              variantId: poLine.variant_id || null,
              uomId: poLine.uom_id,
              binId: inputLine.binId || null,
              orderedQty: evalRes.orderedQty,
              receivedQty: evalRes.receivedQty,
              acceptedQty: evalRes.acceptedQty,
              rejectedQty: evalRes.rejectedQty,
              unitCost: evalRes.unitCost,
              lineAcceptedAmount: evalRes.lineAcceptedAmount,
              discrepancyType: evalRes.discrepancyType,
              discrepancyQty: evalRes.discrepancyQty,
              discrepancyReason: inputLine.discrepancyReason || null,
              batchNumber: inputLine.batchNumber || null,
              expiryDate: inputLine.expiryDate || null,
              serialNumbers: inputLine.serialNumbers || [],
              notes: inputLine.notes || null
            });

            await repo.updatePurchaseOrderLineProgress(client, {
              organizationId: orgId,
              id: poLine.id,
              receivedQty: evalRes.nextPoReceivedQty,
              acceptedQty: evalRes.nextPoAcceptedQty,
              rejectedQty: evalRes.nextPoRejectedQty
            });

            poLine.received_qty = evalRes.nextPoReceivedQty;
            poLine.accepted_qty = evalRes.nextPoAcceptedQty;
            poLine.rejected_qty = evalRes.nextPoRejectedQty;

            threeWayLines.push({
              goodsReceiptLineId: grnLine.id,
              purchaseOrderLineId: poLine.id,
              productId: poLine.product_id,
              orderedQty: evalRes.orderedQty,
              receivedQty: evalRes.receivedQty,
              acceptedQty: evalRes.acceptedQty,
              rejectedQty: evalRes.rejectedQty,
              poUnitPrice: poLine.unit_price,
              receiptUnitCost: evalRes.unitCost,
              lineAcceptedAmount: evalRes.lineAcceptedAmount,
              discrepancyType: evalRes.discrepancyType,
              discrepancyQty: evalRes.discrepancyQty
            });
          }

          const nextPoStatus = domain.computePoFulfillmentStatus(poLines);
          if (nextPoStatus !== po.status) {
            await repo.updatePurchaseOrder(client, {
              organizationId: orgId,
              id: po.id,
              fields: {
                status: nextPoStatus,
                updatedBy: tenantContext.userId || null
              }
            });
          }

          // Liquidate PO commitment proportionally by accepted accrual value
          const grossAccrual = addMoney(
            formatMoney(totalAcceptedAmount),
            formatMoney(totalTaxAmount)
          );
          const commitment = await repo.findCommitmentByPoId(client, orgId, po.id, {
            forUpdate: true
          });
          if (commitment) {
            const candidateLiquidated = toDecimal(commitment.liquidated_amount || '0').plus(
              toDecimal(grossAccrual)
            );
            const maxLiquidatable = toDecimal(commitment.committed_amount).minus(
              toDecimal(commitment.released_amount || '0')
            );
            const effectiveLiquidated = candidateLiquidated.gt(maxLiquidatable)
              ? maxLiquidatable
              : candidateLiquidated;
            const nextComm = domain.computeCommitmentProgress({
              committedAmount: commitment.committed_amount,
              liquidatedAmount: formatMoney(effectiveLiquidated),
              releasedAmount: commitment.released_amount || '0.0000'
            });
            await repo.upsertCommitmentForPo(client, {
              organizationId: orgId,
              companyId: po.company_id,
              branchId: po.branch_id,
              purchaseOrderId: po.id,
              supplierId: po.supplier_id,
              currencyCode: po.currency_code,
              exchangeRate: po.exchange_rate,
              ...nextComm
            });
          }

          // Emit structured AP Handoff contract row when accepted value >= 0 (always emit for 3-way trace)
          const handoffNumber = await repo.allocateSequenceNumber(
            client,
            orgId,
            'AP_HANDOFF',
            'APH'
          );
          const apHandoff = await repo.insertApHandoff(client, {
            organizationId: orgId,
            companyId: po.company_id,
            branchId: po.branch_id,
            handoffNumber,
            handoffType: 'ACCRUAL_RECEIPT',
            purchaseOrderId: po.id,
            goodsReceiptId: grnId,
            supplierId: po.supplier_id,
            currencyCode: po.currency_code,
            exchangeRate: po.exchange_rate,
            netAmount: formatMoney(totalAcceptedAmount),
            taxAmount: formatMoney(totalTaxAmount),
            grossAmount: grossAccrual,
            paymentTermSnapshot: po.payment_term_snapshot || {},
            threeWayMatchPayload: {
              poNumber: po.po_number,
              receiptNumber,
              inventoryTxId,
              hasDiscrepancy: hasAnyDiscrepancy,
              lines: threeWayLines
            },
            status: 'PENDING_AP_MATCH'
          });

          await repo.insertDocumentEvent(client, {
            organizationId: orgId,
            documentType: 'GOODS_RECEIPT',
            documentId: grnId,
            documentNumber: receiptNumber,
            eventType: hasAnyDiscrepancy ? 'GRN_POSTED_WITH_DISCREPANCY' : 'GRN_POSTED',
            fromStatus: null,
            toStatus: 'POSTED',
            actorUserId: tenantContext.userId || null,
            summary: `Posted Goods Receipt ${receiptNumber} against PO ${po.po_number}${hasAnyDiscrepancy ? ' (with discrepancies)' : ''}.`,
            metadata: {
              purchaseOrderId: po.id,
              inventoryTxId,
              apHandoffId: apHandoff.id,
              totalAcceptedAmount: formatMoney(totalAcceptedAmount)
            }
          });

          await repo.insertDocumentEvent(client, {
            organizationId: orgId,
            documentType: 'PURCHASE_ORDER',
            documentId: po.id,
            documentNumber: po.po_number,
            eventType: nextPoStatus === 'RECEIVED' ? 'PO_RECEIVED' : 'PO_PARTIALLY_RECEIVED',
            fromStatus: po.status,
            toStatus: nextPoStatus,
            actorUserId: tenantContext.userId || null,
            summary: `Posted Goods Receipt ${receiptNumber}; PO status is now ${nextPoStatus}.`,
            metadata: { goodsReceiptId: grnId, receiptNumber, inventoryTxId }
          });

          const freshGrn = await repo.findGoodsReceiptById(client, orgId, grnId);
          const grnLines = await repo.listGoodsReceiptLines(client, orgId, grnId);
          const body = {
            ...domain.serializeGoodsReceipt(freshGrn, grnLines),
            poStatus: nextPoStatus,
            apHandoff: domain.serializeApHandoff(apHandoff)
          };

          await emitPurchasingAuditAndOutbox(client, tenantContext, {
            action: 'PURCHASE_RECEIPT_POSTED',
            entityType: 'GOODS_RECEIPT',
            entityId: grnId,
            summary: `Posted Goods Receipt ${receiptNumber} for PO ${po.po_number}`,
            newState: {
              receiptNumber,
              poStatus: nextPoStatus,
              inventoryTxId,
              grossAccrual,
              hasDiscrepancy: hasAnyDiscrepancy
            },
            outboxEventType: 'purchasing.ap_handoff.ready',
            outboxPayload: {
              handoffId: apHandoff.id,
              handoffNumber,
              handoffType: 'ACCRUAL_RECEIPT',
              purchaseOrderId: po.id,
              goodsReceiptId: grnId,
              grossAmount: grossAccrual
            },
            context
          });

          return { status: 201, body };
        }
      );
    });
  });
}

async function listGoodsReceipts({ pool, tenantContext, tenantCache = null, query = {} }) {
  await assertPurchasingPermission({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.PURCHASE_RECEIPT_VIEW
  });

  return withTenantTransaction(pool, tenantContext, async (client) => {
    const res = await repo.listGoodsReceipts(client, tenantContext.organizationId, query);
    return {
      items: res.rows.map((r) => domain.serializeGoodsReceipt(r, [])),
      meta: buildPaginationMeta(res.page, res.pageSize, res.totalItems)
    };
  });
}

async function getGoodsReceiptById({ pool, tenantContext, tenantCache = null, receiptId }) {
  await assertPurchasingPermission({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.PURCHASE_RECEIPT_VIEW
  });

  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const grn = await repo.findGoodsReceiptById(client, orgId, receiptId);
    if (!grn) throw new NotFoundError('Goods receipt was not found.');
    const lines = await repo.listGoodsReceiptLines(client, orgId, grn.id);
    const events = await repo.listDocumentEvents(client, orgId, {
      documentType: 'GOODS_RECEIPT',
      documentId: grn.id
    });
    return {
      ...domain.serializeGoodsReceipt(grn, lines),
      history: events.map(domain.serializeDocumentEvent)
    };
  });
}

// ---------------------------------------------------------------------------
// 4. Purchase Returns (Authoritative Issue + SoD + Debit Memo AP Handoff)
// ---------------------------------------------------------------------------

async function createPurchaseReturn({
  pool,
  tenantContext,
  tenantCache = null,
  payload,
  context = {}
}) {
  await assertPurchasingPermission({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.PURCHASE_RETURN_CREATE
  });

  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const po = await repo.findPurchaseOrderById(client, orgId, payload.purchaseOrderId, {
      forUpdate: true
    });
    if (!po) throw new NotFoundError('Purchase order was not found.');

    const poLines = await repo.listPurchaseOrderLines(client, orgId, po.id);
    const poLineById = new Map(poLines.map((l) => [l.id, l]));

    let grn = null;
    let grnLineById = new Map();
    if (payload.goodsReceiptId) {
      grn = await repo.findGoodsReceiptById(client, orgId, payload.goodsReceiptId);
      if (!grn || grn.purchase_order_id !== po.id) {
        throw new NotFoundError('Goods receipt was not found for the specified purchase order.');
      }
      const gLines = await repo.listGoodsReceiptLines(client, orgId, grn.id);
      grnLineById = new Map(gLines.map((l) => [l.id, l]));
    }

    const dest = await resolveDestinationWarehouseAndLocation(client, orgId, {
      destinationWarehouseId:
        payload.warehouseId !== undefined ? payload.warehouseId : po.destination_warehouse_id,
      destinationLocationId: payload.locationId || po.destination_location_id
    });

    const computedLines = [];
    let totalReturnAmount = toDecimal('0');

    for (let i = 0; i < payload.lines.length; i += 1) {
      const inputLine = payload.lines[i];
      const poLine = poLineById.get(inputLine.purchaseOrderLineId);
      if (!poLine) {
        throw new NotFoundError('Purchase order line was not found.');
      }

      let grnLine = null;
      if (inputLine.goodsReceiptLineId) {
        grnLine = grnLineById.get(inputLine.goodsReceiptLineId) || null;
        if (!grnLine && payload.goodsReceiptId) {
          throw new NotFoundError('Goods receipt line was not found on the referenced GRN.');
        }
      }

      const bounds = domain.computeReturnLineBounds({
        poLine,
        grnLine,
        returnQty: inputLine.returnQty
      });
      totalReturnAmount = totalReturnAmount.plus(toDecimal(bounds.lineTotal));

      computedLines.push({
        lineNumber: i + 1,
        purchaseOrderLineId: poLine.id,
        goodsReceiptLineId: grnLine?.id || inputLine.goodsReceiptLineId || null,
        productId: poLine.product_id,
        variantId: poLine.variant_id || null,
        uomId: poLine.uom_id,
        binId: inputLine.binId || grnLine?.bin_id || null,
        returnQty: bounds.returnQty,
        unitCost: bounds.unitCost,
        lineTotal: bounds.lineTotal,
        batchNumber: inputLine.batchNumber || grnLine?.batch_number || null,
        serialNumbers: inputLine.serialNumbers || [],
        reason: inputLine.reason || null
      });
    }

    const returnNumber = await repo.allocateSequenceNumber(client, orgId, 'PURCHASE_RETURN', 'PRT');
    const initialStatus = payload.submitForApproval ? 'PENDING_APPROVAL' : 'DRAFT';

    const prtRow = await repo.insertPurchaseReturn(client, {
      organizationId: orgId,
      companyId: po.company_id,
      branchId: po.branch_id,
      purchaseOrderId: po.id,
      goodsReceiptId: grn?.id || null,
      supplierId: po.supplier_id,
      warehouseId: dest.warehouse?.id || null,
      locationId: dest.location.id,
      returnNumber,
      returnDate: payload.returnDate || new Date().toISOString().slice(0, 10),
      returnReason: payload.returnReason,
      status: initialStatus,
      totalReturnAmount: formatMoney(totalReturnAmount),
      createdBy: tenantContext.userId || null
    });

    for (const line of computedLines) {
      await repo.insertPurchaseReturnLine(client, {
        organizationId: orgId,
        purchaseReturnId: prtRow.id,
        ...line
      });
    }

    await repo.insertDocumentEvent(client, {
      organizationId: orgId,
      documentType: 'PURCHASE_RETURN',
      documentId: prtRow.id,
      documentNumber: prtRow.return_number,
      eventType: payload.submitForApproval ? 'RETURN_CREATED_AND_SUBMITTED' : 'RETURN_CREATED',
      fromStatus: null,
      toStatus: initialStatus,
      actorUserId: tenantContext.userId || null,
      summary: `Created purchase return ${prtRow.return_number} against PO ${po.po_number}.`
    });

    const freshPrt = await repo.findPurchaseReturnById(client, orgId, prtRow.id);
    const lines = await repo.listPurchaseReturnLines(client, orgId, prtRow.id);

    await emitPurchasingAuditAndOutbox(client, tenantContext, {
      action: 'PURCHASE_RETURN_CREATED',
      entityType: 'PURCHASE_RETURN',
      entityId: prtRow.id,
      summary: `Created purchase return ${prtRow.return_number}`,
      newState: { status: initialStatus, totalReturnAmount: formatMoney(totalReturnAmount) },
      context
    });

    return domain.serializePurchaseReturn(freshPrt, lines);
  });
}

async function submitPurchaseReturn({
  pool,
  tenantContext,
  tenantCache = null,
  returnId,
  context = {}
}) {
  await assertPurchasingPermission({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.PURCHASE_RETURN_CREATE
  });

  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const prt = await repo.findPurchaseReturnById(client, orgId, returnId, { forUpdate: true });
    if (!prt) throw new NotFoundError('Purchase return was not found.');

    if (!['DRAFT', 'REJECTED'].includes(prt.status)) {
      throw new BusinessRuleError(
        `Purchase return "${prt.return_number}" in status ${prt.status} cannot be submitted.`
      );
    }

    await repo.updatePurchaseReturn(client, {
      organizationId: orgId,
      id: prt.id,
      fields: { status: 'PENDING_APPROVAL' }
    });

    await repo.insertDocumentEvent(client, {
      organizationId: orgId,
      documentType: 'PURCHASE_RETURN',
      documentId: prt.id,
      documentNumber: prt.return_number,
      eventType: 'RETURN_SUBMITTED',
      fromStatus: prt.status,
      toStatus: 'PENDING_APPROVAL',
      actorUserId: tenantContext.userId || null,
      summary: `Submitted purchase return ${prt.return_number} for approval.`
    });

    const freshPrt = await repo.findPurchaseReturnById(client, orgId, prt.id);
    const lines = await repo.listPurchaseReturnLines(client, orgId, prt.id);

    await emitPurchasingAuditAndOutbox(client, tenantContext, {
      action: 'PURCHASE_RETURN_SUBMITTED',
      entityType: 'PURCHASE_RETURN',
      entityId: prt.id,
      summary: `Submitted purchase return ${prt.return_number} for approval`,
      previousState: { status: prt.status },
      newState: { status: 'PENDING_APPROVAL' },
      context
    });

    return domain.serializePurchaseReturn(freshPrt, lines);
  });
}

async function decidePurchaseReturn({
  pool,
  tenantContext,
  tenantCache = null,
  returnId,
  payload,
  context = {}
}) {
  await assertPurchasingPermission({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.PURCHASE_RETURN_APPROVE
  });

  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const prt = await repo.findPurchaseReturnById(client, orgId, returnId, { forUpdate: true });
    if (!prt) throw new NotFoundError('Purchase return was not found.');

    assertOptionalVersionLock(prt.version, payload.expectedVersion, 'purchase return');
    if (prt.status !== 'PENDING_APPROVAL') {
      throw new BusinessRuleError(
        `Purchase return "${prt.return_number}" is ${prt.status} and not awaiting approval.`
      );
    }

    domain.assertMakerCheckerSoD({
      actionLabel: 'approve or reject',
      actorUserId: tenantContext.userId,
      creatorUserId: prt.created_by
    });

    const nextStatus = payload.decision === 'APPROVE' ? 'APPROVED' : 'REJECTED';
    await repo.updatePurchaseReturn(client, {
      organizationId: orgId,
      id: prt.id,
      fields: {
        status: nextStatus,
        decisionReason: payload.reason || null,
        approvedBy: payload.decision === 'APPROVE' ? tenantContext.userId || null : null,
        approvedAt: payload.decision === 'APPROVE' ? new Date().toISOString() : null
      }
    });

    await repo.insertDocumentEvent(client, {
      organizationId: orgId,
      documentType: 'PURCHASE_RETURN',
      documentId: prt.id,
      documentNumber: prt.return_number,
      eventType: payload.decision === 'APPROVE' ? 'RETURN_APPROVED' : 'RETURN_REJECTED',
      fromStatus: prt.status,
      toStatus: nextStatus,
      actorUserId: tenantContext.userId || null,
      summary: `${nextStatus} purchase return ${prt.return_number}.`,
      metadata: { reason: payload.reason || null }
    });

    const freshPrt = await repo.findPurchaseReturnById(client, orgId, prt.id);
    const lines = await repo.listPurchaseReturnLines(client, orgId, prt.id);

    await emitPurchasingAuditAndOutbox(client, tenantContext, {
      action:
        payload.decision === 'APPROVE' ? 'PURCHASE_RETURN_APPROVED' : 'PURCHASE_RETURN_REJECTED',
      entityType: 'PURCHASE_RETURN',
      entityId: prt.id,
      summary: `${nextStatus} purchase return ${prt.return_number}`,
      previousState: { status: prt.status },
      newState: { status: nextStatus },
      context
    });

    return domain.serializePurchaseReturn(freshPrt, lines);
  });
}

async function postPurchaseReturn({
  pool,
  tenantContext,
  tenantCache = null,
  returnId,
  payload = {},
  idempotencyKey = null,
  context = {}
}) {
  return executeWithDeadlockRetry(async () => {
    await assertPurchasingPermission({
      pool,
      tenantContext,
      tenantCache,
      permissionCode: PERMISSIONS.PURCHASE_RETURN_APPROVE
    });

    return withTenantTransaction(pool, tenantContext, async (client) => {
      const orgId = tenantContext.organizationId;
      const effectiveKey = payload.idempotencyKey || idempotencyKey || null;

      return runWithPurchaseIdempotency(
        client,
        orgId,
        'PURCHASE_RETURN',
        effectiveKey,
        { returnId, ...payload },
        async () => {
          const prt = await repo.findPurchaseReturnById(client, orgId, returnId, {
            forUpdate: true
          });
          if (!prt) throw new NotFoundError('Purchase return was not found.');

          if (prt.status !== 'APPROVED') {
            throw new BusinessRuleError(
              `Purchase return "${prt.return_number}" is ${prt.status}; only APPROVED returns can post stock issue.`
            );
          }

          const po = await repo.findPurchaseOrderById(client, orgId, prt.purchase_order_id, {
            forUpdate: true
          });
          const poLines = await repo.listPurchaseOrderLines(client, orgId, po.id, {
            forUpdate: true
          });
          const poLineById = new Map(poLines.map((l) => [l.id, l]));

          const prtLines = await repo.listPurchaseReturnLines(client, orgId, prt.id);
          const stockIssueLines = [];
          let netDebitAmount = toDecimal('0');
          let taxDebitAmount = toDecimal('0');

          for (const line of prtLines) {
            const poLine = poLineById.get(line.purchase_order_line_id);
            let grnLine = null;
            if (line.goods_receipt_line_id && prt.goods_receipt_id) {
              const gLines = await repo.listGoodsReceiptLines(client, orgId, prt.goods_receipt_id, {
                forUpdate: true
              });
              grnLine = gLines.find((g) => g.id === line.goods_receipt_line_id) || null;
            }

            const bounds = domain.computeReturnLineBounds({
              poLine,
              grnLine,
              returnQty: line.return_qty
            });

            netDebitAmount = netDebitAmount.plus(toDecimal(bounds.lineTotal));
            taxDebitAmount = taxDebitAmount.plus(toDecimal(bounds.lineTax));

            stockIssueLines.push({
              line,
              poLine,
              grnLine,
              bounds,
              invPayload: {
                productId: line.product_id,
                variantId: line.variant_id || null,
                uomId: line.uom_id,
                sourceBinId: line.bin_id || null,
                quantity: line.return_qty,
                batchNumber: line.batch_number || null,
                serialNumbers: Array.isArray(line.serial_numbers) ? line.serial_numbers : []
              }
            });
          }

          let inventoryTxId = null;
          if (prt.warehouse_id) {
            const whRes = await warehouseService.pickAndIssueFromWarehouseInTx(client, {
              pool,
              tenantContext,
              tenantCache,
              warehouseId: prt.warehouse_id,
              permissionCode: PERMISSIONS.PURCHASE_RETURN_APPROVE,
              payload: {
                effectiveAt: payload.effectiveAt || undefined,
                referenceType: 'PURCHASE_RETURN',
                referenceId: prt.id,
                referenceCode: prt.return_number,
                reasonCode: 'PURCHASE_RETURN',
                notes: payload.notes || `Purchase Return ${prt.return_number} to supplier`,
                lines: stockIssueLines.map((s) => s.invPayload)
              },
              context
            });
            inventoryTxId = whRes.transaction?.id || null;
          } else {
            const invRes = await inventoryService.postIssueInTx(client, tenantContext, {
              payload: {
                sourceLocationId: prt.location_id,
                effectiveAt: payload.effectiveAt || undefined,
                referenceType: 'PURCHASE_RETURN',
                referenceId: prt.id,
                referenceCode: prt.return_number,
                reasonCode: 'PURCHASE_RETURN',
                notes: payload.notes || `Purchase Return ${prt.return_number} to supplier`,
                lines: stockIssueLines.map((s) => ({
                  productId: s.invPayload.productId,
                  variantId: s.invPayload.variantId,
                  uomId: s.invPayload.uomId,
                  quantity: s.invPayload.quantity,
                  batchNumber: s.invPayload.batchNumber,
                  serialNumbers: s.invPayload.serialNumbers
                }))
              },
              context
            });
            inventoryTxId = invRes.body?.id || invRes.transactionId || null;
          }

          for (const item of stockIssueLines) {
            const nextPoReturned = formatQuantity(
              toDecimal(item.poLine.returned_qty || '0').plus(toDecimal(item.line.return_qty))
            );
            await repo.updatePurchaseOrderLineProgress(client, {
              organizationId: orgId,
              id: item.poLine.id,
              returnedQty: nextPoReturned
            });
            item.poLine.returned_qty = nextPoReturned;

            if (item.grnLine) {
              const nextGrnReturned = formatQuantity(
                toDecimal(item.grnLine.returned_qty || '0').plus(toDecimal(item.line.return_qty))
              );
              await repo.updateGoodsReceiptLineReturnedQty(client, {
                organizationId: orgId,
                id: item.grnLine.id,
                returnedQty: nextGrnReturned
              });
            }
          }

          if (prt.goods_receipt_id) {
            const updatedGrnLines = await repo.listGoodsReceiptLines(
              client,
              orgId,
              prt.goods_receipt_id
            );
            const allReturned = updatedGrnLines.every((g) =>
              toDecimal(g.returned_qty || '0').gte(toDecimal(g.accepted_qty || '0'))
            );
            await repo.updateGoodsReceiptStatus(client, {
              organizationId: orgId,
              id: prt.goods_receipt_id,
              status: allReturned ? 'RETURNED' : 'PARTIALLY_RETURNED'
            });
          }

          await repo.updatePurchaseReturn(client, {
            organizationId: orgId,
            id: prt.id,
            fields: {
              status: 'POSTED',
              inventoryTxId,
              postedBy: tenantContext.userId || null,
              postedAt: new Date().toISOString()
            }
          });

          const grossCredit = addMoney(formatMoney(netDebitAmount), formatMoney(taxDebitAmount));
          const handoffNumber = await repo.allocateSequenceNumber(
            client,
            orgId,
            'AP_HANDOFF',
            'APH'
          );
          const debitHandoff = await repo.insertApHandoff(client, {
            organizationId: orgId,
            companyId: prt.company_id,
            branchId: prt.branch_id,
            handoffNumber,
            handoffType: 'DEBIT_RETURN_MEMO',
            purchaseOrderId: po.id,
            goodsReceiptId: prt.goods_receipt_id || null,
            purchaseReturnId: prt.id,
            supplierId: prt.supplier_id,
            currencyCode: po.currency_code,
            exchangeRate: po.exchange_rate,
            netAmount: `-${formatMoney(netDebitAmount)}`,
            taxAmount: `-${formatMoney(taxDebitAmount)}`,
            grossAmount: `-${grossCredit}`,
            paymentTermSnapshot: po.payment_term_snapshot || {},
            threeWayMatchPayload: {
              poNumber: po.po_number,
              returnNumber: prt.return_number,
              inventoryTxId,
              returnReason: prt.return_reason
            },
            status: 'PENDING_AP_MATCH'
          });

          await repo.insertDocumentEvent(client, {
            organizationId: orgId,
            documentType: 'PURCHASE_RETURN',
            documentId: prt.id,
            documentNumber: prt.return_number,
            eventType: 'RETURN_POSTED',
            fromStatus: 'APPROVED',
            toStatus: 'POSTED',
            actorUserId: tenantContext.userId || null,
            summary: `Posted purchase return ${prt.return_number}; inventory issue ${inventoryTxId} & AP debit memo ${handoffNumber}.`,
            metadata: { inventoryTxId, apHandoffId: debitHandoff.id, grossCredit }
          });

          const freshPrt = await repo.findPurchaseReturnById(client, orgId, prt.id);
          const freshLines = await repo.listPurchaseReturnLines(client, orgId, prt.id);
          const body = {
            ...domain.serializePurchaseReturn(freshPrt, freshLines),
            apHandoff: domain.serializeApHandoff(debitHandoff)
          };

          await emitPurchasingAuditAndOutbox(client, tenantContext, {
            action: 'PURCHASE_RETURN_POSTED',
            entityType: 'PURCHASE_RETURN',
            entityId: prt.id,
            summary: `Posted purchase return ${prt.return_number}`,
            newState: { status: 'POSTED', inventoryTxId, handoffNumber },
            outboxEventType: 'purchasing.return.posted',
            outboxPayload: {
              purchaseReturnId: prt.id,
              returnNumber: prt.return_number,
              inventoryTxId,
              apHandoffId: debitHandoff.id
            },
            context
          });

          return { status: 201, body };
        }
      );
    });
  });
}

async function listPurchaseReturns({ pool, tenantContext, tenantCache = null, query = {} }) {
  await assertPurchasingPermission({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.PURCHASE_RETURN_VIEW
  });

  return withTenantTransaction(pool, tenantContext, async (client) => {
    const res = await repo.listPurchaseReturns(client, tenantContext.organizationId, query);
    return {
      items: res.rows.map((r) => domain.serializePurchaseReturn(r, [])),
      meta: buildPaginationMeta(res.page, res.pageSize, res.totalItems)
    };
  });
}

async function getPurchaseReturnById({ pool, tenantContext, tenantCache = null, returnId }) {
  await assertPurchasingPermission({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.PURCHASE_RETURN_VIEW
  });

  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const prt = await repo.findPurchaseReturnById(client, orgId, returnId);
    if (!prt) throw new NotFoundError('Purchase return was not found.');
    const lines = await repo.listPurchaseReturnLines(client, orgId, prt.id);
    const events = await repo.listDocumentEvents(client, orgId, {
      documentType: 'PURCHASE_RETURN',
      documentId: prt.id
    });
    return {
      ...domain.serializePurchaseReturn(prt, lines),
      history: events.map(domain.serializeDocumentEvent)
    };
  });
}

// ---------------------------------------------------------------------------
// 5. Commitments & AP Handoff Contracts
// ---------------------------------------------------------------------------

async function listCommitments({ pool, tenantContext, tenantCache = null, query = {} }) {
  await assertPurchasingPermission({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.PURCHASE_HANDOFF_VIEW
  });

  return withTenantTransaction(pool, tenantContext, async (client) => {
    const res = await repo.listCommitments(client, tenantContext.organizationId, query);
    return {
      items: res.rows.map(domain.serializeCommitment),
      meta: buildPaginationMeta(res.page, res.pageSize, res.totalItems)
    };
  });
}

async function listApHandoffs({ pool, tenantContext, tenantCache = null, query = {} }) {
  await assertPurchasingPermission({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.PURCHASE_HANDOFF_VIEW
  });

  return withTenantTransaction(pool, tenantContext, async (client) => {
    const res = await repo.listApHandoffs(client, tenantContext.organizationId, query);
    return {
      items: res.rows.map(domain.serializeApHandoff),
      meta: buildPaginationMeta(res.page, res.pageSize, res.totalItems)
    };
  });
}

async function updateApHandoffStatus({
  pool,
  tenantContext,
  tenantCache = null,
  handoffId,
  payload,
  context = {}
}) {
  await assertPurchasingPermission({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.PURCHASE_HANDOFF_VIEW
  });

  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const existing = await repo.findApHandoffById(client, orgId, handoffId);
    if (!existing) throw new NotFoundError('AP handoff contract was not found.');

    await repo.updateApHandoffStatus(client, {
      organizationId: orgId,
      id: existing.id,
      status: payload.status,
      apInvoiceReference: payload.apInvoiceReference || null
    });

    const fresh = await repo.findApHandoffById(client, orgId, existing.id);
    const body = domain.serializeApHandoff(fresh);

    await emitPurchasingAuditAndOutbox(client, tenantContext, {
      action: 'PURCHASE_AP_HANDOFF_UPDATED',
      entityType: 'PURCHASE_AP_HANDOFF',
      entityId: existing.id,
      summary: `Updated AP handoff ${existing.handoff_number} -> ${payload.status}`,
      previousState: { status: existing.status },
      newState: { status: body.status, apInvoiceReference: body.apInvoiceReference },
      context
    });

    return body;
  });
}

async function getApHandoffInTx(client, organizationId, handoffId) {
  const row = await repo.findApHandoffById(client, organizationId, handoffId);
  return row ? domain.serializeApHandoff(row) : null;
}

async function markApHandoffMatchedInTx(
  client,
  tenantContext,
  { handoffId, apInvoiceReference, status = 'BILLED' },
  context = {}
) {
  const orgId = tenantContext.organizationId;
  const existing = await repo.findApHandoffById(client, orgId, handoffId);
  if (!existing) throw new NotFoundError('AP handoff contract was not found.');
  if (existing.status === 'CANCELLED') {
    throw new BusinessRuleError('Cancelled AP handoffs cannot be billed.');
  }
  await repo.updateApHandoffStatus(client, {
    organizationId: orgId,
    id: existing.id,
    status,
    apInvoiceReference: apInvoiceReference || null
  });
  const fresh = await repo.findApHandoffById(client, orgId, existing.id);
  const body = domain.serializeApHandoff(fresh);
  await emitPurchasingAuditAndOutbox(client, tenantContext, {
    action: 'PURCHASE_AP_HANDOFF_BILLED',
    entityType: 'PURCHASE_AP_HANDOFF',
    entityId: existing.id,
    summary: `Marked AP handoff ${existing.handoff_number} -> ${status} (${apInvoiceReference || ''})`,
    previousState: { status: existing.status },
    newState: { status: body.status, apInvoiceReference: body.apInvoiceReference },
    context
  });
  return body;
}

async function getThreeWayMatchBasisInTx(
  client,
  organizationId,
  { purchaseOrderId = null, goodsReceiptId = null }
) {
  const po = purchaseOrderId
    ? await repo.findPurchaseOrderById(client, organizationId, purchaseOrderId)
    : null;
  const poLines = po ? await repo.listPurchaseOrderLines(client, organizationId, po.id) : [];
  const gr = goodsReceiptId
    ? await repo.findGoodsReceiptById(client, organizationId, goodsReceiptId)
    : null;
  const grLines = gr ? await repo.listGoodsReceiptLines(client, organizationId, gr.id) : [];
  return { po, poLines, gr, grLines };
}

module.exports = {
  createRequisition,
  createRequisitionInTx,
  listRequisitions,
  getRequisitionById,
  submitRequisition,
  decideRequisition,
  cancelRequisition,
  convertRequisitionToPurchaseOrder,
  createPurchaseOrder,
  listPurchaseOrders,
  getPurchaseOrderById,
  updatePurchaseOrder,
  submitPurchaseOrder,
  decidePurchaseOrder,
  cancelPurchaseOrder,
  closePurchaseOrder,
  postGoodsReceipt,
  listGoodsReceipts,
  getGoodsReceiptById,
  createPurchaseReturn,
  submitPurchaseReturn,
  decidePurchaseReturn,
  postPurchaseReturn,
  listPurchaseReturns,
  getPurchaseReturnById,
  listCommitments,
  listApHandoffs,
  getApHandoffInTx,
  updateApHandoffStatus,
  markApHandoffMatchedInTx,
  getThreeWayMatchBasisInTx
};
