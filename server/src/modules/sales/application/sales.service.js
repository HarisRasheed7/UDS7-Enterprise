'use strict';

const crypto = require('crypto');
const {
  AUDIT_OUTCOMES,
  ERROR_CODES,
  PERMISSIONS,
  toDecimal,
  formatQuantity
} = require('@platform/shared');
const { withTenantTransaction, executeWithDeadlockRetry } = require('../../../database');
const { assertAuthorized, evaluateAuthorization } = require('../../../authorization');
const { recordAuditEvent } = require('../../../audit');
const { TenantOutboxRunner } = require('../../../tenancy');
const { BusinessRuleError, ConflictError, NotFoundError } = require('../../../utils/errors');
const { inventoryService } = require('../../inventory');
const { warehouseService } = require('../../warehouse');
const domain = require('../domain/engine');
const repo = require('../infrastructure/repositories/sales.repository');

const NON_STOCK_PRODUCT_TYPES = new Set(['SERVICE', 'NON_STOCK_ITEM', 'DIGITAL']);

function isStockTrackedProductType(productType) {
  return !NON_STOCK_PRODUCT_TYPES.has(productType);
}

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

async function runWithSalesIdempotency(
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

async function emitSalesAuditAndOutbox(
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
    module: 'sales',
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

async function assertSalesPermission({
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

async function hasSalesPermission({
  pool,
  tenantContext,
  tenantCache = null,
  permissionCode,
  companyId = null,
  branchId = null,
  locationId = null
}) {
  const decision = await evaluateAuthorization({
    pool,
    tenantContext,
    permissionCode,
    scope: {
      companyId: companyId || tenantContext.companyId || undefined,
      branchId: branchId || tenantContext.branchId || undefined,
      locationId: locationId || undefined
    },
    tenantCache
  });
  return Boolean(decision?.allowed);
}

async function resolveSourceWarehouseAndLocation(
  client,
  orgId,
  { sourceWarehouseId = null, sourceLocationId = null }
) {
  let warehouse = null;
  let location = null;

  if (sourceWarehouseId) {
    warehouse = await repo.findWarehouseById(client, orgId, sourceWarehouseId);
    if (!warehouse) throw new NotFoundError('Source warehouse was not found.');
    if (warehouse.status !== 'ACTIVE') {
      throw new BusinessRuleError(`Source warehouse "${warehouse.code}" is ${warehouse.status}.`);
    }
    location = await repo.findLocationById(client, orgId, warehouse.location_id);
  }

  if (sourceLocationId) {
    const explicitLoc = await repo.findLocationById(client, orgId, sourceLocationId);
    if (!explicitLoc) throw new NotFoundError('Source location was not found.');
    if (explicitLoc.status !== 'ACTIVE') {
      throw new BusinessRuleError(
        `Source location "${explicitLoc.code}" is ${explicitLoc.status}.`
      );
    }
    if (warehouse && warehouse.location_id !== explicitLoc.id) {
      throw new BusinessRuleError(
        `Source warehouse "${warehouse.code}" does not match source location "${explicitLoc.code}".`
      );
    }
    location = explicitLoc;
  }

  if (!location) {
    throw new BusinessRuleError('An active source location or warehouse must be specified.');
  }

  return { warehouse, location };
}

async function resolveAndPriceLines(
  client,
  orgId,
  lines,
  { hasPriceOverridePermission, hasDiscountApplyPermission }
) {
  const computedLines = [];

  for (let i = 0; i < lines.length; i += 1) {
    const raw = lines[i];
    const product = await repo.findProductWithTaxById(client, orgId, raw.productId);
    if (!product) {
      throw new NotFoundError(`Product on line ${i + 1} was not found.`);
    }
    if (product.status !== 'ACTIVE') {
      throw new BusinessRuleError(
        `Product "${product.sku}" is ${product.status}; only ACTIVE products can be sold.`
      );
    }

    let variant = null;
    if (raw.variantId) {
      variant = await repo.findVariantById(client, orgId, raw.variantId, product.id);
      if (!variant) {
        throw new NotFoundError(`Variant on line ${i + 1} was not found for "${product.sku}".`);
      }
      if (variant.status !== 'ACTIVE') {
        throw new BusinessRuleError(`Product variant on line ${i + 1} is ${variant.status}.`);
      }
    }

    const uom = await repo.findUomById(client, orgId, raw.uomId || product.default_uom_id);
    if (!uom) {
      throw new NotFoundError(`Unit of measure on line ${i + 1} was not found.`);
    }

    const catalogListPrice =
      variant && variant.selling_price_override !== null
        ? variant.selling_price_override
        : product.selling_price;

    const defaultTaxPct = product.default_tax_rate_percent || '0.0000';
    const effectiveTaxPct =
      raw.taxRatePct !== undefined && raw.taxRatePct !== null ? raw.taxRatePct : defaultTaxPct;

    const pricing = domain.computeSalesLinePricing({
      quantity: raw.quantity,
      listUnitPrice: catalogListPrice,
      unitPrice: raw.unitPrice !== undefined ? raw.unitPrice : null,
      discountPct: raw.discountPct || '0',
      taxRatePct: effectiveTaxPct
    });

    computedLines.push({
      lineNumber: i + 1,
      productId: product.id,
      productType: product.product_type,
      variantId: variant?.id || null,
      uomId: uom.id,
      ...pricing,
      notes: raw.notes || null
    });
  }

  domain.assertPriceAndDiscountPermissions({
    computedLines,
    hasPriceOverridePermission,
    hasDiscountApplyPermission
  });

  const totals = domain.computeSalesDocumentTotals(computedLines);
  return { computedLines, totals };
}

// ---------------------------------------------------------------------------
// 1. Sales Quotations Lifecycle
// ---------------------------------------------------------------------------

async function createQuotation({ pool, tenantContext, tenantCache = null, payload, context = {} }) {
  const orgId = tenantContext.organizationId;
  const meta = await withTenantTransaction(pool, tenantContext, async (c) => ({
    src: await resolveSourceWarehouseAndLocation(c, orgId, {
      sourceWarehouseId: payload.sourceWarehouseId,
      sourceLocationId: payload.sourceLocationId
    }),
    customer: await repo.findCustomerById(c, orgId, payload.customerId)
  }));

  if (!meta.customer) throw new NotFoundError('Customer was not found.');
  if (meta.customer.status !== 'ACTIVE') {
    throw new BusinessRuleError(`Customer "${meta.customer.name}" is ${meta.customer.status}.`);
  }

  await assertSalesPermission({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.SALES_QUOTATION_MANAGE,
    companyId: payload.companyId || meta.src.location.company_id,
    branchId: payload.branchId || meta.src.location.branch_id,
    locationId: meta.src.location.id
  });

  const scope = {
    pool,
    tenantContext,
    tenantCache,
    companyId: payload.companyId || meta.src.location.company_id,
    branchId: payload.branchId || meta.src.location.branch_id,
    locationId: meta.src.location.id
  };
  const hasPriceOverridePermission = await hasSalesPermission({
    ...scope,
    permissionCode: PERMISSIONS.SALES_PRICE_OVERRIDE
  });
  const hasDiscountApplyPermission = await hasSalesPermission({
    ...scope,
    permissionCode: PERMISSIONS.SALES_DISCOUNT_APPLY
  });

  return withTenantTransaction(pool, tenantContext, async (client) => {
    const { computedLines, totals } = await resolveAndPriceLines(client, orgId, payload.lines, {
      hasPriceOverridePermission,
      hasDiscountApplyPermission
    });

    const quotationNumber = await repo.allocateSequenceNumber(client, orgId, 'QUOTATION', 'QT');
    const created = await repo.insertQuotation(client, {
      organizationId: orgId,
      companyId: payload.companyId || meta.src.location.company_id || null,
      branchId: payload.branchId || meta.src.location.branch_id || null,
      customerId: meta.customer.id,
      sourceWarehouseId: meta.src.warehouse?.id || null,
      sourceLocationId: meta.src.location.id,
      quotationNumber,
      quoteDate: payload.quoteDate || new Date().toISOString().slice(0, 10),
      validUntil: payload.validUntil || null,
      paymentTermId: payload.paymentTermId || meta.customer.payment_term_id || null,
      currencyCode: payload.currencyCode || meta.customer.currency_code || 'PKR',
      exchangeRate: payload.exchangeRate || 1,
      subtotalAmount: totals.subtotalAmount,
      discountAmount: totals.discountAmount,
      taxAmount: totals.taxAmount,
      totalAmount: totals.totalAmount,
      status: 'DRAFT',
      notes: payload.notes || null,
      createdBy: tenantContext.userId || null
    });

    for (const line of computedLines) {
      await repo.insertQuotationLine(client, {
        organizationId: orgId,
        quotationId: created.id,
        lineNumber: line.lineNumber,
        productId: line.productId,
        variantId: line.variantId,
        uomId: line.uomId,
        quantity: line.quantity,
        listUnitPrice: line.listUnitPrice,
        unitPrice: line.unitPrice,
        discountPct: line.discountPct,
        taxRatePct: line.taxRatePct,
        lineSubtotal: line.lineSubtotal,
        lineDiscountAmount: line.lineDiscountAmount,
        lineTaxAmount: line.lineTaxAmount,
        lineTotal: line.lineTotal,
        notes: line.notes
      });
    }

    await repo.insertDocumentEvent(client, {
      organizationId: orgId,
      documentType: 'QUOTATION',
      documentId: created.id,
      documentNumber: quotationNumber,
      eventType: 'QUOTATION_CREATED',
      toStatus: 'DRAFT',
      actorUserId: tenantContext.userId || null,
      summary: `Created quotation ${quotationNumber} for ${meta.customer.name}`
    });

    const fresh = await repo.findQuotationById(client, orgId, created.id);
    const freshLines = await repo.listQuotationLines(client, orgId, created.id);
    const serialized = domain.serializeQuotation(fresh, freshLines);

    await emitSalesAuditAndOutbox(client, tenantContext, {
      action: 'SALES_QUOTATION_CREATED',
      entityType: 'SALES_QUOTATION',
      entityId: created.id,
      summary: `Created sales quotation ${quotationNumber} totaling ${totals.totalAmount}`,
      newState: serialized,
      outboxEventType: 'sales.quotation.created',
      outboxPayload: { quotationId: created.id, quotationNumber },
      context
    });

    return serialized;
  });
}

async function listQuotations({ pool, tenantContext, tenantCache = null, query = {} }) {
  await assertSalesPermission({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.SALES_QUOTATION_VIEW
  });
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const res = await repo.listQuotations(client, tenantContext.organizationId, query);
    return {
      ...res,
      items: res.items.map((row) => domain.serializeQuotation(row, []))
    };
  });
}

async function getQuotationById({ pool, tenantContext, tenantCache = null, quotationId }) {
  const orgId = tenantContext.organizationId;
  const { q, lines, events } = await withTenantTransaction(pool, tenantContext, async (client) => {
    const row = await repo.findQuotationById(client, orgId, quotationId);
    if (!row) return { q: null, lines: [], events: [] };
    const qLines = await repo.listQuotationLines(client, orgId, quotationId);
    const qEvents = await repo.listDocumentEvents(client, orgId, 'QUOTATION', quotationId);
    return { q: row, lines: qLines, events: qEvents };
  });
  if (!q) throw new NotFoundError('Sales quotation was not found.');

  await assertSalesPermission({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.SALES_QUOTATION_VIEW,
    companyId: q.company_id,
    branchId: q.branch_id,
    locationId: q.source_location_id
  });

  return {
    ...domain.serializeQuotation(q, lines),
    history: events.map(domain.serializeDocumentEvent)
  };
}

async function updateQuotationStatus({
  pool,
  tenantContext,
  tenantCache = null,
  quotationId,
  payload,
  context = {}
}) {
  const orgId = tenantContext.organizationId;
  const meta = await withTenantTransaction(pool, tenantContext, (c) =>
    repo.findQuotationById(c, orgId, quotationId)
  );
  if (!meta) throw new NotFoundError('Sales quotation was not found.');

  await assertSalesPermission({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.SALES_QUOTATION_MANAGE,
    companyId: meta.company_id,
    branchId: meta.branch_id,
    locationId: meta.source_location_id
  });

  return withTenantTransaction(pool, tenantContext, async (client) => {
    const q = await repo.findQuotationById(client, orgId, quotationId, { forUpdate: true });
    assertOptionalVersionLock(q.version, payload.expectedVersion, 'sales quotation');
    domain.assertQuotationTransition(q.status, payload.status);

    await repo.updateQuotationStatus(client, {
      organizationId: orgId,
      quotationId: q.id,
      status: payload.status,
      notes: payload.notes,
      updatedBy: tenantContext.userId || null
    });

    await repo.insertDocumentEvent(client, {
      organizationId: orgId,
      documentType: 'QUOTATION',
      documentId: q.id,
      documentNumber: q.quotation_number,
      eventType: `QUOTATION_${payload.status}`,
      fromStatus: q.status,
      toStatus: payload.status,
      actorUserId: tenantContext.userId || null,
      summary: `Transitioned quotation ${q.quotation_number} from ${q.status} to ${payload.status}`
    });

    const fresh = await repo.findQuotationById(client, orgId, q.id);
    const freshLines = await repo.listQuotationLines(client, orgId, q.id);
    const serialized = domain.serializeQuotation(fresh, freshLines);

    await emitSalesAuditAndOutbox(client, tenantContext, {
      action: `SALES_QUOTATION_${payload.status}`,
      entityType: 'SALES_QUOTATION',
      entityId: q.id,
      summary: `Quotation ${q.quotation_number} moved to ${payload.status}`,
      newState: serialized,
      context
    });

    return serialized;
  });
}

// ---------------------------------------------------------------------------
// 2. Sales Orders CRUD, Conversion & Discount Threshold Approvals
// ---------------------------------------------------------------------------

async function createSalesOrderInTx(
  client,
  tenantContext,
  { customer, src, payload, computedLines, totals, quotationId = null, context = {} }
) {
  const orgId = tenantContext.organizationId;
  const orderNumber = await repo.allocateSequenceNumber(client, orgId, 'SALES_ORDER', 'SO');
  const initialStatus = totals.requiresDiscountApproval ? 'PENDING_APPROVAL' : 'DRAFT';

  const order = await repo.insertSalesOrder(client, {
    organizationId: orgId,
    companyId: payload.companyId || src.location.company_id || null,
    branchId: payload.branchId || src.location.branch_id || null,
    quotationId,
    customerId: customer.id,
    sourceWarehouseId: src.warehouse?.id || null,
    sourceLocationId: src.location.id,
    orderNumber,
    orderDate: payload.orderDate || new Date().toISOString().slice(0, 10),
    requestedDeliveryDate: payload.requestedDeliveryDate || null,
    paymentTermId: payload.paymentTermId || customer.payment_term_id || null,
    currencyCode: payload.currencyCode || customer.currency_code || 'PKR',
    exchangeRate: payload.exchangeRate || 1,
    subtotalAmount: totals.subtotalAmount,
    discountAmount: totals.discountAmount,
    taxAmount: totals.taxAmount,
    totalAmount: totals.totalAmount,
    maxLineDiscountPct: totals.maxLineDiscountPct,
    requiresDiscountApproval: totals.requiresDiscountApproval,
    status: initialStatus,
    notes: payload.notes || null,
    createdBy: tenantContext.userId || null
  });

  for (const line of computedLines) {
    await repo.insertSalesOrderLine(client, {
      organizationId: orgId,
      salesOrderId: order.id,
      lineNumber: line.lineNumber,
      productId: line.productId,
      variantId: line.variantId,
      uomId: line.uomId,
      orderedQty: line.quantity,
      listUnitPrice: line.listUnitPrice,
      unitPrice: line.unitPrice,
      priceOverridden: line.priceOverridden,
      discountPct: line.discountPct,
      taxRatePct: line.taxRatePct,
      lineSubtotal: line.lineSubtotal,
      lineDiscountAmount: line.lineDiscountAmount,
      lineTaxAmount: line.lineTaxAmount,
      lineTotal: line.lineTotal,
      notes: line.notes
    });
  }

  await repo.insertDocumentEvent(client, {
    organizationId: orgId,
    documentType: 'SALES_ORDER',
    documentId: order.id,
    documentNumber: orderNumber,
    eventType: 'ORDER_CREATED',
    toStatus: initialStatus,
    actorUserId: tenantContext.userId || null,
    summary: `Created sales order ${orderNumber} (${initialStatus}) for ${customer.name}`,
    metadata: {
      requiresDiscountApproval: totals.requiresDiscountApproval,
      quotationId
    }
  });

  const fresh = await repo.findSalesOrderById(client, orgId, order.id);
  const freshLines = await repo.listSalesOrderLines(client, orgId, order.id);
  const serialized = domain.serializeSalesOrder(fresh, freshLines, []);

  await emitSalesAuditAndOutbox(client, tenantContext, {
    action: 'SALES_ORDER_CREATED',
    entityType: 'SALES_ORDER',
    entityId: order.id,
    summary: `Created sales order ${orderNumber} totaling ${totals.totalAmount}`,
    newState: serialized,
    outboxEventType: 'sales.order.created',
    outboxPayload: { salesOrderId: order.id, orderNumber, status: initialStatus },
    context
  });

  return serialized;
}

async function createSalesOrder({
  pool,
  tenantContext,
  tenantCache = null,
  payload,
  context = {}
}) {
  const orgId = tenantContext.organizationId;
  const meta = await withTenantTransaction(pool, tenantContext, async (c) => ({
    src: await resolveSourceWarehouseAndLocation(c, orgId, {
      sourceWarehouseId: payload.sourceWarehouseId,
      sourceLocationId: payload.sourceLocationId
    }),
    customer: await repo.findCustomerById(c, orgId, payload.customerId)
  }));

  if (!meta.customer) throw new NotFoundError('Customer was not found.');
  if (meta.customer.status !== 'ACTIVE') {
    throw new BusinessRuleError(`Customer "${meta.customer.name}" is ${meta.customer.status}.`);
  }

  const scope = {
    pool,
    tenantContext,
    tenantCache,
    companyId: payload.companyId || meta.src.location.company_id,
    branchId: payload.branchId || meta.src.location.branch_id,
    locationId: meta.src.location.id
  };
  await assertSalesPermission({ ...scope, permissionCode: PERMISSIONS.SALES_ORDER_CREATE });

  const hasPriceOverridePermission = await hasSalesPermission({
    ...scope,
    permissionCode: PERMISSIONS.SALES_PRICE_OVERRIDE
  });
  const hasDiscountApplyPermission = await hasSalesPermission({
    ...scope,
    permissionCode: PERMISSIONS.SALES_DISCOUNT_APPLY
  });

  return withTenantTransaction(pool, tenantContext, async (client) => {
    const { computedLines, totals } = await resolveAndPriceLines(client, orgId, payload.lines, {
      hasPriceOverridePermission,
      hasDiscountApplyPermission
    });

    return createSalesOrderInTx(client, tenantContext, {
      customer: meta.customer,
      src: meta.src,
      payload,
      computedLines,
      totals,
      quotationId: payload.quotationId || null,
      context
    });
  });
}

async function convertQuotationToOrder({
  pool,
  tenantContext,
  tenantCache = null,
  quotationId,
  payload = {},
  context = {}
}) {
  const orgId = tenantContext.organizationId;
  const meta = await withTenantTransaction(pool, tenantContext, (c) =>
    repo.findQuotationById(c, orgId, quotationId)
  );
  if (!meta) throw new NotFoundError('Sales quotation was not found.');

  await assertSalesPermission({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.SALES_QUOTATION_CONVERT,
    companyId: meta.company_id,
    branchId: meta.branch_id,
    locationId: meta.source_location_id
  });

  const scope = {
    pool,
    tenantContext,
    tenantCache,
    companyId: meta.company_id,
    branchId: meta.branch_id,
    locationId: meta.source_location_id
  };
  const hasPriceOverridePermission = await hasSalesPermission({
    ...scope,
    permissionCode: PERMISSIONS.SALES_PRICE_OVERRIDE
  });
  const hasDiscountApplyPermission = await hasSalesPermission({
    ...scope,
    permissionCode: PERMISSIONS.SALES_DISCOUNT_APPLY
  });
  const canAutoConfirm = payload.autoConfirm
    ? await hasSalesPermission({
        ...scope,
        permissionCode: PERMISSIONS.SALES_ORDER_CONFIRM
      })
    : false;

  return withTenantTransaction(pool, tenantContext, async (client) => {
    const q = await repo.findQuotationById(client, orgId, quotationId, { forUpdate: true });
    assertOptionalVersionLock(q.version, payload.expectedVersion, 'sales quotation');

    if (!['SENT', 'ACCEPTED'].includes(q.status)) {
      throw new BusinessRuleError(
        `Quotation "${q.quotation_number}" must be SENT or ACCEPTED to convert (currently ${q.status}).`
      );
    }
    const orderDate = payload.orderDate || new Date().toISOString().slice(0, 10);
    if (q.valid_until && String(q.valid_until).slice(0, 10) < orderDate) {
      throw new BusinessRuleError(
        `Quotation "${q.quotation_number}" expired on ${String(q.valid_until).slice(0, 10)}.`
      );
    }

    const qLines = await repo.listQuotationLines(client, orgId, q.id);
    if (qLines.length === 0) {
      throw new BusinessRuleError('Cannot convert an empty quotation.');
    }

    const customer = await repo.findCustomerById(client, orgId, q.customer_id);
    if (!customer || customer.status !== 'ACTIVE') {
      throw new BusinessRuleError('Customer must be ACTIVE to convert quotation.');
    }
    const src = await resolveSourceWarehouseAndLocation(client, orgId, {
      sourceWarehouseId: q.source_warehouse_id,
      sourceLocationId: q.source_location_id
    });

    const lineInputs = qLines.map((l) => ({
      productId: l.product_id,
      variantId: l.variant_id,
      uomId: l.uom_id,
      quantity: l.quantity,
      unitPrice: l.unit_price,
      discountPct: l.discount_pct,
      taxRatePct: l.tax_rate_pct,
      notes: l.notes
    }));
    const { computedLines, totals } = await resolveAndPriceLines(client, orgId, lineInputs, {
      hasPriceOverridePermission,
      hasDiscountApplyPermission
    });

    const createdOrder = await createSalesOrderInTx(client, tenantContext, {
      customer,
      src,
      payload: {
        companyId: q.company_id,
        branchId: q.branch_id,
        orderDate,
        requestedDeliveryDate: payload.requestedDeliveryDate || null,
        paymentTermId: q.payment_term_id,
        currencyCode: q.currency_code,
        exchangeRate: q.exchange_rate,
        notes: payload.notes || q.notes
      },
      computedLines,
      totals,
      quotationId: q.id,
      context
    });

    await repo.updateQuotationStatus(client, {
      organizationId: orgId,
      quotationId: q.id,
      status: 'CONVERTED',
      convertedOrderId: createdOrder.id,
      updatedBy: tenantContext.userId || null
    });

    await repo.insertDocumentEvent(client, {
      organizationId: orgId,
      documentType: 'QUOTATION',
      documentId: q.id,
      documentNumber: q.quotation_number,
      eventType: 'QUOTATION_CONVERTED',
      fromStatus: q.status,
      toStatus: 'CONVERTED',
      actorUserId: tenantContext.userId || null,
      summary: `Converted quotation ${q.quotation_number} to order ${createdOrder.orderNumber}`,
      metadata: { salesOrderId: createdOrder.id }
    });

    if (canAutoConfirm && createdOrder.status === 'DRAFT') {
      return confirmSalesOrderInTx(client, tenantContext, {
        salesOrderId: createdOrder.id,
        payload: { notes: payload.notes || null },
        context
      });
    }

    return createdOrder;
  });
}

async function updateSalesOrder({
  pool,
  tenantContext,
  tenantCache = null,
  salesOrderId,
  payload,
  context = {}
}) {
  const orgId = tenantContext.organizationId;
  const existingMeta = await withTenantTransaction(pool, tenantContext, (c) =>
    repo.findSalesOrderById(c, orgId, salesOrderId)
  );
  if (!existingMeta) throw new NotFoundError('Sales order was not found.');

  const scope = {
    pool,
    tenantContext,
    tenantCache,
    companyId: existingMeta.company_id,
    branchId: existingMeta.branch_id,
    locationId: existingMeta.source_location_id
  };
  await assertSalesPermission({ ...scope, permissionCode: PERMISSIONS.SALES_ORDER_MANAGE });

  const hasPriceOverridePermission = await hasSalesPermission({
    ...scope,
    permissionCode: PERMISSIONS.SALES_PRICE_OVERRIDE
  });
  const hasDiscountApplyPermission = await hasSalesPermission({
    ...scope,
    permissionCode: PERMISSIONS.SALES_DISCOUNT_APPLY
  });

  return withTenantTransaction(pool, tenantContext, async (client) => {
    const order = await repo.findSalesOrderById(client, orgId, salesOrderId, { forUpdate: true });
    assertOptionalVersionLock(order.version, payload.expectedVersion, 'sales order');

    if (!['DRAFT', 'PENDING_APPROVAL'].includes(order.status)) {
      throw new BusinessRuleError(
        `Only DRAFT or PENDING_APPROVAL sales orders can be edited (currently ${order.status}).`
      );
    }

    const nextSrc = await resolveSourceWarehouseAndLocation(client, orgId, {
      sourceWarehouseId:
        payload.sourceWarehouseId !== undefined
          ? payload.sourceWarehouseId
          : order.source_warehouse_id,
      sourceLocationId:
        payload.sourceLocationId !== undefined ? payload.sourceLocationId : order.source_location_id
    });

    let computedLines = null;
    let totals = null;
    if (Array.isArray(payload.lines) && payload.lines.length > 0) {
      const priced = await resolveAndPriceLines(client, orgId, payload.lines, {
        hasPriceOverridePermission,
        hasDiscountApplyPermission
      });
      computedLines = priced.computedLines;
      totals = priced.totals;
      await repo.deleteSalesOrderLines(client, orgId, order.id);
      for (const line of computedLines) {
        await repo.insertSalesOrderLine(client, {
          organizationId: orgId,
          salesOrderId: order.id,
          lineNumber: line.lineNumber,
          productId: line.productId,
          variantId: line.variantId,
          uomId: line.uomId,
          orderedQty: line.quantity,
          listUnitPrice: line.listUnitPrice,
          unitPrice: line.unitPrice,
          priceOverridden: line.priceOverridden,
          discountPct: line.discountPct,
          taxRatePct: line.taxRatePct,
          lineSubtotal: line.lineSubtotal,
          lineDiscountAmount: line.lineDiscountAmount,
          lineTaxAmount: line.lineTaxAmount,
          lineTotal: line.lineTotal,
          notes: line.notes
        });
      }
    }

    await repo.updateSalesOrderDraftHeader(client, {
      organizationId: orgId,
      salesOrderId: order.id,
      sourceWarehouseId: nextSrc.warehouse?.id || null,
      sourceLocationId: nextSrc.location.id,
      requestedDeliveryDate:
        payload.requestedDeliveryDate !== undefined
          ? payload.requestedDeliveryDate
          : order.requested_delivery_date,
      paymentTermId:
        payload.paymentTermId !== undefined ? payload.paymentTermId : order.payment_term_id,
      subtotalAmount: totals ? totals.subtotalAmount : order.subtotal_amount,
      discountAmount: totals ? totals.discountAmount : order.discount_amount,
      taxAmount: totals ? totals.taxAmount : order.tax_amount,
      totalAmount: totals ? totals.totalAmount : order.total_amount,
      maxLineDiscountPct: totals ? totals.maxLineDiscountPct : order.max_line_discount_pct,
      requiresDiscountApproval: totals
        ? totals.requiresDiscountApproval
        : order.requires_discount_approval,
      notes: payload.notes !== undefined ? payload.notes : order.notes,
      updatedBy: tenantContext.userId || null
    });

    if (totals) {
      const nextStatus = totals.requiresDiscountApproval ? 'PENDING_APPROVAL' : 'DRAFT';
      if (nextStatus !== order.status) {
        await repo.updateSalesOrderStatus(client, {
          organizationId: orgId,
          salesOrderId: order.id,
          status: nextStatus,
          updatedBy: tenantContext.userId || null
        });
      }
    }

    const fresh = await repo.findSalesOrderById(client, orgId, order.id);
    const freshLines = await repo.listSalesOrderLines(client, orgId, order.id);
    const serialized = domain.serializeSalesOrder(fresh, freshLines, []);

    await emitSalesAuditAndOutbox(client, tenantContext, {
      action: 'SALES_ORDER_UPDATED',
      entityType: 'SALES_ORDER',
      entityId: order.id,
      summary: `Updated sales order ${order.order_number}`,
      newState: serialized,
      context
    });

    return serialized;
  });
}

async function decideSalesOrderApproval({
  pool,
  tenantContext,
  tenantCache = null,
  salesOrderId,
  payload,
  context = {}
}) {
  const orgId = tenantContext.organizationId;
  const meta = await withTenantTransaction(pool, tenantContext, (c) =>
    repo.findSalesOrderById(c, orgId, salesOrderId)
  );
  if (!meta) throw new NotFoundError('Sales order was not found.');

  await assertSalesPermission({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.SALES_DISCOUNT_APPROVE,
    companyId: meta.company_id,
    branchId: meta.branch_id,
    locationId: meta.source_location_id
  });

  return withTenantTransaction(pool, tenantContext, async (client) => {
    const order = await repo.findSalesOrderById(client, orgId, salesOrderId, { forUpdate: true });
    assertOptionalVersionLock(order.version, payload.expectedVersion, 'sales order');

    if (order.status !== 'PENDING_APPROVAL') {
      throw new BusinessRuleError(
        `Only PENDING_APPROVAL sales orders can be decided (currently ${order.status}).`
      );
    }

    domain.assertMakerCheckerSoD({
      actionLabel: 'approve or reject high discounts on',
      actorUserId: tenantContext.userId,
      creatorUserId: order.created_by
    });

    const isApprove = payload.decision === 'APPROVE';
    const nextStatus = isApprove ? 'DRAFT' : 'REJECTED';

    await repo.updateSalesOrderStatus(client, {
      organizationId: orgId,
      salesOrderId: order.id,
      status: nextStatus,
      decisionReason:
        payload.reason ||
        (isApprove ? 'High discount approved by authorized reviewer' : 'Discount rejected'),
      approvedBy: isApprove ? tenantContext.userId || null : null,
      updatedBy: tenantContext.userId || null
    });

    await repo.insertDocumentEvent(client, {
      organizationId: orgId,
      documentType: 'SALES_ORDER',
      documentId: order.id,
      documentNumber: order.order_number,
      eventType: isApprove ? 'DISCOUNT_APPROVED' : 'DISCOUNT_REJECTED',
      fromStatus: order.status,
      toStatus: nextStatus,
      actorUserId: tenantContext.userId || null,
      summary: `${isApprove ? 'Approved' : 'Rejected'} discount override on order ${order.order_number}`
    });

    const fresh = await repo.findSalesOrderById(client, orgId, order.id);
    const freshLines = await repo.listSalesOrderLines(client, orgId, order.id);
    const serialized = domain.serializeSalesOrder(fresh, freshLines, []);

    await emitSalesAuditAndOutbox(client, tenantContext, {
      action: isApprove ? 'SALES_ORDER_DISCOUNT_APPROVED' : 'SALES_ORDER_REJECTED',
      entityType: 'SALES_ORDER',
      entityId: order.id,
      summary: `Order ${order.order_number} discount ${isApprove ? 'approved' : 'rejected'}`,
      newState: serialized,
      context
    });

    return serialized;
  });
}

async function confirmSalesOrderInTx(
  client,
  tenantContext,
  { salesOrderId, payload = {}, context = {} }
) {
  const orgId = tenantContext.organizationId;
  const order = await repo.findSalesOrderById(client, orgId, salesOrderId, { forUpdate: true });
  if (!order) throw new NotFoundError('Sales order was not found.');

  assertOptionalVersionLock(order.version, payload.expectedVersion, 'sales order');

  if (order.status === 'PENDING_APPROVAL') {
    throw new BusinessRuleError(
      `Sales order "${order.order_number}" has high discounts awaiting approval before confirmation.`
    );
  }
  if (order.status !== 'DRAFT') {
    throw new BusinessRuleError(
      `Only DRAFT sales orders can be confirmed (currently ${order.status}).`
    );
  }
  if (order.requires_discount_approval && !order.approved_by) {
    throw new BusinessRuleError(
      `Sales order "${order.order_number}" requires discount approval prior to confirmation.`
    );
  }

  const customer = await repo.findCustomerById(client, orgId, order.customer_id, {
    forUpdate: true
  });
  const openOrderExposureAmount = await repo.computeCustomerOpenOrderExposure(
    client,
    orgId,
    order.customer_id,
    order.id
  );
  const creditCheck = domain.assertCustomerCreditCapacity({
    customer,
    openOrderExposureAmount,
    candidateOrderAmount: order.total_amount
  });

  const orderLines = await repo.listSalesOrderLines(client, orgId, order.id, { forUpdate: true });
  if (orderLines.length === 0) {
    throw new BusinessRuleError('Cannot confirm a sales order with zero lines.');
  }

  const reservationIds = [];
  for (const line of orderLines) {
    if (!isStockTrackedProductType(line.product_type)) {
      continue;
    }
    const resOut = await inventoryService.createReservationInTx(client, tenantContext, {
      payload: {
        locationId: order.source_location_id,
        productId: line.product_id,
        variantId: line.variant_id || undefined,
        uomId: line.uom_id,
        quantity: line.ordered_qty,
        referenceType: 'SALES_ORDER',
        referenceId: order.id,
        referenceCode: order.order_number,
        notes:
          payload.notes || `Reserved for Sales Order ${order.order_number} line ${line.line_number}`
      },
      context
    });

    const reservationId = resOut.reservationId || resOut.body?.id || null;
    await repo.updateSalesOrderLineReservation(client, {
      organizationId: orgId,
      lineId: line.id,
      reservedQty: line.ordered_qty,
      inventoryReservationId: reservationId
    });
    reservationIds.push(reservationId);
  }

  await repo.updateSalesOrderStatus(client, {
    organizationId: orgId,
    salesOrderId: order.id,
    status: 'CONFIRMED',
    confirmedBy: tenantContext.userId || null,
    updatedBy: tenantContext.userId || null
  });

  await repo.insertDocumentEvent(client, {
    organizationId: orgId,
    documentType: 'SALES_ORDER',
    documentId: order.id,
    documentNumber: order.order_number,
    eventType: 'ORDER_CONFIRMED',
    fromStatus: order.status,
    toStatus: 'CONFIRMED',
    actorUserId: tenantContext.userId || null,
    summary: `Confirmed order ${order.order_number} with ${reservationIds.length} stock reservation(s)`,
    metadata: { reservationIds, creditCheck }
  });

  const fresh = await repo.findSalesOrderById(client, orgId, order.id);
  const freshLines = await repo.listSalesOrderLines(client, orgId, order.id);
  const serialized = domain.serializeSalesOrder(fresh, freshLines, []);

  await emitSalesAuditAndOutbox(client, tenantContext, {
    action: 'SALES_ORDER_CONFIRMED',
    entityType: 'SALES_ORDER',
    entityId: order.id,
    summary: `Confirmed sales order ${order.order_number} (${reservationIds.length} reservations)`,
    newState: serialized,
    metadata: { reservationIds, creditCheck },
    outboxEventType: 'sales.order.confirmed',
    outboxPayload: { salesOrderId: order.id, orderNumber: order.order_number, reservationIds },
    context
  });

  return serialized;
}

async function confirmSalesOrder({
  pool,
  tenantContext,
  tenantCache = null,
  salesOrderId,
  payload = {},
  context = {}
}) {
  return executeWithDeadlockRetry(async () => {
    const orgId = tenantContext.organizationId;
    const meta = await withTenantTransaction(pool, tenantContext, (c) =>
      repo.findSalesOrderById(c, orgId, salesOrderId)
    );
    if (!meta) throw new NotFoundError('Sales order was not found.');

    await assertSalesPermission({
      pool,
      tenantContext,
      tenantCache,
      permissionCode: PERMISSIONS.SALES_ORDER_CONFIRM,
      companyId: meta.company_id,
      branchId: meta.branch_id,
      locationId: meta.source_location_id
    });

    return withTenantTransaction(pool, tenantContext, (client) =>
      confirmSalesOrderInTx(client, tenantContext, { salesOrderId, payload, context })
    );
  });
}

async function cancelSalesOrder({
  pool,
  tenantContext,
  tenantCache = null,
  salesOrderId,
  payload,
  context = {}
}) {
  return executeWithDeadlockRetry(async () => {
    const orgId = tenantContext.organizationId;
    const meta = await withTenantTransaction(pool, tenantContext, (c) =>
      repo.findSalesOrderById(c, orgId, salesOrderId)
    );
    if (!meta) throw new NotFoundError('Sales order was not found.');

    await assertSalesPermission({
      pool,
      tenantContext,
      tenantCache,
      permissionCode: PERMISSIONS.SALES_ORDER_CANCEL,
      companyId: meta.company_id,
      branchId: meta.branch_id,
      locationId: meta.source_location_id
    });

    return withTenantTransaction(pool, tenantContext, async (client) => {
      const order = await repo.findSalesOrderById(client, orgId, salesOrderId, { forUpdate: true });
      assertOptionalVersionLock(order.version, payload.expectedVersion, 'sales order');

      if (
        !['DRAFT', 'PENDING_APPROVAL', 'CONFIRMED', 'PARTIALLY_FULFILLED'].includes(order.status)
      ) {
        throw new BusinessRuleError(
          `Sales order "${order.order_number}" cannot be cancelled from ${order.status}.`
        );
      }

      const orderLines = await repo.listSalesOrderLines(client, orgId, order.id, {
        forUpdate: true
      });
      const releasedReservationIds = [];

      for (const line of orderLines) {
        const remainingToCancel = toDecimal(line.ordered_qty)
          .minus(toDecimal(line.delivered_qty || '0'))
          .minus(toDecimal(line.cancelled_qty || '0'));

        if (line.inventory_reservation_id && toDecimal(line.reserved_qty || '0').gt(0)) {
          await inventoryService.releaseReservationInTx(client, tenantContext, {
            reservationId: line.inventory_reservation_id,
            payload: { reason: `Sales order ${order.order_number} cancelled: ${payload.reason}` },
            context
          });
          releasedReservationIds.push(line.inventory_reservation_id);
        }

        if (remainingToCancel.gt(0) || toDecimal(line.reserved_qty || '0').gt(0)) {
          await repo.updateSalesOrderLineFulfillment(client, {
            organizationId: orgId,
            lineId: line.id,
            reservedQty: '0.0000',
            cancelledQty: formatQuantity(
              toDecimal(line.ordered_qty).minus(toDecimal(line.delivered_qty || '0'))
            )
          });
        }
      }

      await repo.updateSalesOrderStatus(client, {
        organizationId: orgId,
        salesOrderId: order.id,
        status: 'CANCELLED',
        cancellationReason: payload.reason,
        cancelledBy: tenantContext.userId || null,
        updatedBy: tenantContext.userId || null
      });

      await repo.insertDocumentEvent(client, {
        organizationId: orgId,
        documentType: 'SALES_ORDER',
        documentId: order.id,
        documentNumber: order.order_number,
        eventType: 'ORDER_CANCELLED',
        fromStatus: order.status,
        toStatus: 'CANCELLED',
        actorUserId: tenantContext.userId || null,
        summary: `Cancelled order ${order.order_number}: ${payload.reason}`,
        metadata: { releasedReservationIds }
      });

      const fresh = await repo.findSalesOrderById(client, orgId, order.id);
      const freshLines = await repo.listSalesOrderLines(client, orgId, order.id);
      const deliveries = await repo.listDeliveriesByOrder(client, orgId, order.id);
      const serialized = domain.serializeSalesOrder(fresh, freshLines, deliveries);

      await emitSalesAuditAndOutbox(client, tenantContext, {
        action: 'SALES_ORDER_CANCELLED',
        entityType: 'SALES_ORDER',
        entityId: order.id,
        summary: `Cancelled sales order ${order.order_number} (released ${releasedReservationIds.length} reservations)`,
        newState: serialized,
        metadata: { releasedReservationIds, reason: payload.reason },
        outboxEventType: 'sales.order.cancelled',
        outboxPayload: { salesOrderId: order.id, releasedReservationIds },
        context
      });

      return serialized;
    });
  });
}

async function listSalesOrders({ pool, tenantContext, tenantCache = null, query = {} }) {
  await assertSalesPermission({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.SALES_ORDER_VIEW
  });
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const res = await repo.listSalesOrders(client, tenantContext.organizationId, query);
    return {
      ...res,
      items: res.items.map((row) => domain.serializeSalesOrder(row, [], []))
    };
  });
}

async function getSalesOrderById({ pool, tenantContext, tenantCache = null, salesOrderId }) {
  const orgId = tenantContext.organizationId;
  const data = await withTenantTransaction(pool, tenantContext, async (client) => {
    const order = await repo.findSalesOrderById(client, orgId, salesOrderId);
    if (!order) return null;
    const lines = await repo.listSalesOrderLines(client, orgId, order.id);
    const deliveries = await repo.listDeliveriesByOrder(client, orgId, order.id);
    const events = await repo.listDocumentEvents(client, orgId, 'SALES_ORDER', order.id);
    return { order, lines, deliveries, events };
  });
  if (!data) throw new NotFoundError('Sales order was not found.');

  await assertSalesPermission({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.SALES_ORDER_VIEW,
    companyId: data.order.company_id,
    branchId: data.order.branch_id,
    locationId: data.order.source_location_id
  });

  return {
    ...domain.serializeSalesOrder(data.order, data.lines, data.deliveries),
    history: data.events.map(domain.serializeDocumentEvent)
  };
}

// ---------------------------------------------------------------------------
// 3. Partial / Full Deliveries & AR Invoicing Handoff
// ---------------------------------------------------------------------------

async function createDeliveryInTx(
  client,
  tenantContext,
  { pool = null, tenantCache = null, salesOrderId, payload, idempotencyKey = null, context = {} }
) {
  const orgId = tenantContext.organizationId;
  const effectiveKey = payload.idempotencyKey || idempotencyKey || null;

  return runWithSalesIdempotency(
    client,
    orgId,
    'SALES_DELIVERY',
    effectiveKey,
    { salesOrderId, ...payload },
    async (key) => {
      const order = await repo.findSalesOrderById(client, orgId, salesOrderId, {
        forUpdate: true
      });
      if (!order) throw new NotFoundError('Sales order was not found.');

      assertOptionalVersionLock(order.version, payload.expectedOrderVersion, 'sales order');

      if (!['CONFIRMED', 'PARTIALLY_FULFILLED'].includes(order.status)) {
        throw new BusinessRuleError(
          `Only CONFIRMED or PARTIALLY_FULFILLED sales orders can be delivered (currently ${order.status}).`
        );
      }

      const src = await resolveSourceWarehouseAndLocation(client, orgId, {
        sourceWarehouseId:
          payload.warehouseId !== undefined ? payload.warehouseId : order.source_warehouse_id,
        sourceLocationId:
          payload.locationId !== undefined ? payload.locationId : order.source_location_id
      });
      if (src.location.id !== order.source_location_id) {
        throw new BusinessRuleError(
          'Delivery location must match the sales order source location.'
        );
      }

      const orderLines = await repo.listSalesOrderLines(client, orgId, order.id, {
        forUpdate: true
      });
      const orderLineMap = new Map(orderLines.map((l) => [l.id, l]));
      const plan = domain.planOrderDeliveryAllocations({
        orderLines,
        requestedLines: payload.lines
      });

      const deliveryNumber = await repo.allocateSequenceNumber(
        client,
        orgId,
        'SALES_DELIVERY',
        'DN'
      );
      const delivery = await repo.insertDelivery(client, {
        organizationId: orgId,
        companyId: order.company_id,
        branchId: order.branch_id,
        salesOrderId: order.id,
        customerId: order.customer_id,
        warehouseId: src.warehouse?.id || null,
        locationId: src.location.id,
        deliveryNumber,
        deliveryDate: payload.deliveryDate || new Date().toISOString().slice(0, 10),
        carrierName: payload.carrierName || null,
        trackingReference: payload.trackingReference || null,
        status: 'DISPATCHED',
        inventoryTxId: null,
        idempotencyKey: key,
        totalDeliveredAmount: plan.totalNetAmount,
        totalTaxAmount: plan.totalTaxAmount,
        notes: payload.notes || null,
        dispatchedBy: tenantContext.userId || null
      });

      for (const line of plan.lines) {
        await repo.insertDeliveryLine(client, {
          organizationId: orgId,
          deliveryId: delivery.id,
          salesOrderLineId: line.salesOrderLineId,
          lineNumber: line.lineNumber,
          productId: line.productId,
          variantId: line.variantId,
          uomId: line.uomId,
          binId: line.binId,
          deliveredQty: line.deliveredQty,
          unitPrice: line.effectiveUnitPrice,
          lineTotal: line.lineTotal,
          batchNumber: line.batchNumber,
          serialNumbers: line.serialNumbers
        });
      }

      const stockIssueLines = plan.lines
        .filter((l) => isStockTrackedProductType(orderLineMap.get(l.salesOrderLineId).product_type))
        .map((l) => ({
          productId: l.productId,
          variantId: l.variantId || undefined,
          uomId: l.uomId,
          quantity: l.deliveredQty,
          binId: l.binId || undefined,
          reservationId: l.inventoryReservationId || undefined,
          batchNumber: l.batchNumber || undefined,
          serialNumbers: l.serialNumbers
        }));

      let inventoryTxId = null;
      if (stockIssueLines.length > 0) {
        if (src.warehouse) {
          const whRes = await warehouseService.pickAndIssueFromWarehouseInTx(client, {
            pool,
            tenantContext,
            tenantCache,
            warehouseId: src.warehouse.id,
            permissionCode: PERMISSIONS.SALES_FULFILLMENT_EXECUTE,
            payload: {
              referenceType: 'SALES_DELIVERY',
              referenceId: delivery.id,
              referenceCode: deliveryNumber,
              reasonCode: 'SALES_FULFILLMENT',
              notes:
                payload.notes || `Sales Delivery ${deliveryNumber} for Order ${order.order_number}`,
              lines: stockIssueLines
            },
            context
          });
          inventoryTxId = whRes.transaction?.id || null;
        } else {
          const invRes = await inventoryService.postIssueInTx(client, tenantContext, {
            payload: {
              sourceLocationId: src.location.id,
              referenceType: 'SALES_DELIVERY',
              referenceId: delivery.id,
              referenceCode: deliveryNumber,
              reasonCode: 'SALES_FULFILLMENT',
              notes:
                payload.notes || `Sales Delivery ${deliveryNumber} for Order ${order.order_number}`,
              lines: stockIssueLines.map((s) => ({
                productId: s.productId,
                variantId: s.variantId,
                uomId: s.uomId,
                quantity: s.quantity,
                reservationId: s.reservationId,
                batchNumber: s.batchNumber,
                serialNumbers: s.serialNumbers
              }))
            },
            context
          });
          inventoryTxId = invRes.body?.id || invRes.transactionId || null;
        }

        if (inventoryTxId) {
          await repo.updateDeliveryInventoryTx(client, {
            organizationId: orgId,
            deliveryId: delivery.id,
            inventoryTxId
          });
        }
      }

      const deliveredSumByLine = new Map();
      for (const line of plan.lines) {
        const prev = deliveredSumByLine.get(line.salesOrderLineId) || toDecimal('0');
        deliveredSumByLine.set(line.salesOrderLineId, prev.plus(toDecimal(line.deliveredQty)));
      }

      for (const [soLineId, addQty] of deliveredSumByLine.entries()) {
        const orderLine = orderLineMap.get(soLineId);
        const nextDelivered = formatQuantity(
          toDecimal(orderLine.delivered_qty || '0').plus(addQty)
        );
        let nextReserved = orderLine.reserved_qty || '0.0000';
        if (isStockTrackedProductType(orderLine.product_type)) {
          const rawReserved = toDecimal(orderLine.reserved_qty || '0').minus(addQty);
          nextReserved = formatQuantity(rawReserved.lt(0) ? toDecimal('0') : rawReserved);
        }
        await repo.updateSalesOrderLineFulfillment(client, {
          organizationId: orgId,
          lineId: soLineId,
          reservedQty: nextReserved,
          deliveredQty: nextDelivered
        });
      }

      const refreshedLines = await repo.listSalesOrderLines(client, orgId, order.id);
      const nextOrderStatus = domain.resolveOrderStatusAfterDelivery(refreshedLines);
      if (nextOrderStatus !== order.status) {
        await repo.updateSalesOrderStatus(client, {
          organizationId: orgId,
          salesOrderId: order.id,
          status: nextOrderStatus,
          updatedBy: tenantContext.userId || null
        });
      }

      const freshDelivery = await repo.findDeliveryById(client, orgId, delivery.id);
      const freshDeliveryLines = await repo.listDeliveryLines(client, orgId, delivery.id);

      const handoffNumber = await repo.allocateSequenceNumber(client, orgId, 'AR_HANDOFF', 'ARH');
      const handoff = await repo.insertInvoicingHandoff(client, {
        organizationId: orgId,
        companyId: order.company_id,
        branchId: order.branch_id,
        handoffNumber,
        handoffType: 'INVOICE_SALE',
        salesOrderId: order.id,
        deliveryId: delivery.id,
        customerId: order.customer_id,
        currencyCode: order.currency_code,
        exchangeRate: order.exchange_rate,
        netAmount: plan.totalNetAmount,
        taxAmount: plan.totalTaxAmount,
        grossAmount: plan.totalGrossAmount,
        invoicingPayload: domain.buildSaleInvoicePayload({
          order,
          delivery: freshDelivery,
          plan
        }),
        status: 'READY_TO_INVOICE'
      });

      await repo.insertDocumentEvent(client, {
        organizationId: orgId,
        documentType: 'DELIVERY',
        documentId: delivery.id,
        documentNumber: deliveryNumber,
        eventType: 'DELIVERY_POSTED',
        toStatus: 'DISPATCHED',
        actorUserId: tenantContext.userId || null,
        summary: `Dispatched delivery ${deliveryNumber} for order ${order.order_number}`,
        metadata: { inventoryTxId, handoffId: handoff.id, orderStatus: nextOrderStatus }
      });

      await repo.insertDocumentEvent(client, {
        organizationId: orgId,
        documentType: 'SALES_ORDER',
        documentId: order.id,
        documentNumber: order.order_number,
        eventType: 'ORDER_DELIVERY_POSTED',
        fromStatus: order.status,
        toStatus: nextOrderStatus,
        actorUserId: tenantContext.userId || null,
        summary: `Posted delivery ${deliveryNumber}; order is now ${nextOrderStatus}`,
        metadata: { deliveryId: delivery.id, deliveryNumber }
      });

      const serialized = {
        ...domain.serializeDelivery(freshDelivery, freshDeliveryLines),
        orderStatus: nextOrderStatus,
        invoicingHandoff: domain.serializeInvoicingHandoff(handoff)
      };

      await emitSalesAuditAndOutbox(client, tenantContext, {
        action: 'SALES_DELIVERY_POSTED',
        entityType: 'SALES_DELIVERY',
        entityId: delivery.id,
        summary: `Posted delivery ${deliveryNumber} (${plan.totalGrossAmount} ${order.currency_code})`,
        newState: serialized,
        outboxEventType: 'sales.delivery.posted',
        outboxPayload: {
          deliveryId: delivery.id,
          salesOrderId: order.id,
          handoffId: handoff.id
        },
        context
      });

      return { status: 201, body: serialized };
    }
  );
}

async function markDeliveryDeliveredInTx(client, tenantContext, { deliveryId }) {
  const orgId = tenantContext.organizationId;
  const del = await repo.findDeliveryById(client, orgId, deliveryId);
  if (!del) return null;
  if (del.status === 'DISPATCHED') {
    await repo.updateDeliveryStatus(client, {
      organizationId: orgId,
      deliveryId,
      status: 'DELIVERED'
    });
  }
  return repo.findDeliveryById(client, orgId, deliveryId);
}

async function createDelivery({
  pool,
  tenantContext,
  tenantCache = null,
  salesOrderId,
  payload,
  idempotencyKey = null,
  context = {}
}) {
  return executeWithDeadlockRetry(async () => {
    const orgId = tenantContext.organizationId;
    const meta = await withTenantTransaction(pool, tenantContext, (c) =>
      repo.findSalesOrderById(c, orgId, salesOrderId)
    );
    if (!meta) throw new NotFoundError('Sales order was not found.');

    await assertSalesPermission({
      pool,
      tenantContext,
      tenantCache,
      permissionCode: PERMISSIONS.SALES_FULFILLMENT_EXECUTE,
      companyId: meta.company_id,
      branchId: meta.branch_id,
      warehouseId: payload.warehouseId || meta.source_warehouse_id,
      locationId: payload.locationId || meta.source_location_id
    });

    return withTenantTransaction(pool, tenantContext, (client) =>
      createDeliveryInTx(client, tenantContext, {
        pool,
        tenantCache,
        salesOrderId,
        payload,
        idempotencyKey,
        context
      })
    );
  });
}

async function listDeliveries({ pool, tenantContext, tenantCache = null, query = {} }) {
  await assertSalesPermission({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.SALES_FULFILLMENT_VIEW
  });
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const res = await repo.listDeliveries(client, tenantContext.organizationId, query);
    return {
      ...res,
      items: res.items.map((row) => domain.serializeDelivery(row, []))
    };
  });
}

async function getDeliveryById({ pool, tenantContext, tenantCache = null, deliveryId }) {
  const orgId = tenantContext.organizationId;
  const data = await withTenantTransaction(pool, tenantContext, async (client) => {
    const d = await repo.findDeliveryById(client, orgId, deliveryId);
    if (!d) return null;
    const lines = await repo.listDeliveryLines(client, orgId, d.id);
    const events = await repo.listDocumentEvents(client, orgId, 'DELIVERY', d.id);
    return { d, lines, events };
  });
  if (!data) throw new NotFoundError('Sales delivery was not found.');

  await assertSalesPermission({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.SALES_FULFILLMENT_VIEW,
    companyId: data.d.company_id,
    branchId: data.d.branch_id,
    warehouseId: data.d.warehouse_id,
    locationId: data.d.location_id
  });

  return {
    ...domain.serializeDelivery(data.d, data.lines),
    history: data.events.map(domain.serializeDocumentEvent)
  };
}

// ---------------------------------------------------------------------------
// 4. Sales Returns, SoD Approval & Restock Receipt + Credit Note Handoff
// ---------------------------------------------------------------------------

async function createSalesReturnInTx(client, tenantContext, { payload, context = {} }) {
  const orgId = tenantContext.organizationId;
  const order = await repo.findSalesOrderById(client, orgId, payload.salesOrderId, {
    forUpdate: true
  });
  if (!['PARTIALLY_FULFILLED', 'FULFILLED'].includes(order.status)) {
    throw new BusinessRuleError(
      `Returns require a PARTIALLY_FULFILLED or FULFILLED sales order (currently ${order.status}).`
    );
  }

  if (payload.deliveryId) {
    const del = await repo.findDeliveryById(client, orgId, payload.deliveryId);
    if (!del || del.sales_order_id !== order.id) {
      throw new BusinessRuleError('Delivery does not belong to this sales order.');
    }
  }

  const src = await resolveSourceWarehouseAndLocation(client, orgId, {
    sourceWarehouseId:
      payload.warehouseId !== undefined ? payload.warehouseId : order.source_warehouse_id,
    sourceLocationId:
      payload.locationId !== undefined ? payload.locationId : order.source_location_id
  });

  const orderLines = await repo.listSalesOrderLines(client, orgId, order.id, { forUpdate: true });
  const deliveryLines = await repo.listDeliveryLinesForOrder(client, orgId, order.id, {
    forUpdate: true
  });
  const deliveryLinesById = new Map(deliveryLines.map((dl) => [dl.id, dl]));

  const plan = domain.planSalesReturnLines({
    orderLines,
    deliveryLinesById,
    requestedLines: payload.lines
  });

  const returnNumber = await repo.allocateSequenceNumber(client, orgId, 'SALES_RETURN', 'SR');
  const createdReturn = await repo.insertSalesReturn(client, {
    organizationId: orgId,
    companyId: order.company_id,
    branchId: order.branch_id,
    salesOrderId: order.id,
    deliveryId: payload.deliveryId || null,
    customerId: order.customer_id,
    warehouseId: src.warehouse?.id || null,
    locationId: src.location.id,
    returnNumber,
    returnDate: payload.returnDate || new Date().toISOString().slice(0, 10),
    returnReason: payload.returnReason,
    restockInventory: payload.restockInventory !== false,
    status: 'PENDING_APPROVAL',
    totalRefundAmount: plan.totalGrossRefund,
    createdBy: tenantContext.userId || null
  });

  for (const line of plan.lines) {
    await repo.insertSalesReturnLine(client, {
      organizationId: orgId,
      salesReturnId: createdReturn.id,
      salesOrderLineId: line.salesOrderLineId,
      deliveryLineId: line.deliveryLineId,
      lineNumber: line.lineNumber,
      productId: line.productId,
      variantId: line.variantId,
      uomId: line.uomId,
      binId: line.binId,
      returnQty: line.returnQty,
      unitPrice: line.unitPrice,
      lineTotal: line.lineTotal,
      batchNumber: line.batchNumber,
      serialNumbers: line.serialNumbers,
      reason: line.reason
    });
  }

  await repo.insertDocumentEvent(client, {
    organizationId: orgId,
    documentType: 'SALES_RETURN',
    documentId: createdReturn.id,
    documentNumber: returnNumber,
    eventType: 'RETURN_CREATED',
    toStatus: 'PENDING_APPROVAL',
    actorUserId: tenantContext.userId || null,
    summary: `Created sales return ${returnNumber} awaiting SoD approval`
  });

  const fresh = await repo.findSalesReturnById(client, orgId, createdReturn.id);
  const freshLines = await repo.listSalesReturnLines(client, orgId, createdReturn.id);
  const serialized = domain.serializeSalesReturn(fresh, freshLines);

  await emitSalesAuditAndOutbox(client, tenantContext, {
    action: 'SALES_RETURN_CREATED',
    entityType: 'SALES_RETURN',
    entityId: createdReturn.id,
    summary: `Created sales return ${returnNumber} (${plan.totalGrossRefund} ${order.currency_code})`,
    newState: serialized,
    outboxEventType: 'sales.return.created',
    outboxPayload: { salesReturnId: createdReturn.id, salesOrderId: order.id },
    context
  });

  return serialized;
}

async function createSalesReturn({
  pool,
  tenantContext,
  tenantCache = null,
  payload,
  context = {}
}) {
  const orgId = tenantContext.organizationId;
  const meta = await withTenantTransaction(pool, tenantContext, (c) =>
    repo.findSalesOrderById(c, orgId, payload.salesOrderId)
  );
  if (!meta) throw new NotFoundError('Sales order was not found.');

  await assertSalesPermission({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.SALES_RETURN_CREATE,
    companyId: meta.company_id,
    branchId: meta.branch_id,
    warehouseId: payload.warehouseId || meta.source_warehouse_id,
    locationId: payload.locationId || meta.source_location_id
  });

  return withTenantTransaction(pool, tenantContext, (client) =>
    createSalesReturnInTx(client, tenantContext, { payload, context })
  );
}

async function decideSalesReturn({
  pool,
  tenantContext,
  tenantCache = null,
  salesReturnId,
  payload,
  context = {}
}) {
  return executeWithDeadlockRetry(async () => {
    const orgId = tenantContext.organizationId;
    const meta = await withTenantTransaction(pool, tenantContext, (c) =>
      repo.findSalesReturnById(c, orgId, salesReturnId)
    );
    if (!meta) throw new NotFoundError('Sales return was not found.');

    await assertSalesPermission({
      pool,
      tenantContext,
      tenantCache,
      permissionCode: PERMISSIONS.SALES_RETURN_APPROVE,
      companyId: meta.company_id,
      branchId: meta.branch_id,
      warehouseId: meta.warehouse_id,
      locationId: meta.location_id
    });

    return withTenantTransaction(pool, tenantContext, async (client) => {
      const sr = await repo.findSalesReturnById(client, orgId, salesReturnId, { forUpdate: true });
      assertOptionalVersionLock(sr.version, payload.expectedVersion, 'sales return');

      if (sr.status !== 'PENDING_APPROVAL') {
        throw new BusinessRuleError(
          `Only PENDING_APPROVAL sales returns can be decided (currently ${sr.status}).`
        );
      }

      domain.assertMakerCheckerSoD({
        actionLabel: 'approve or reject',
        actorUserId: tenantContext.userId,
        creatorUserId: sr.created_by
      });

      if (payload.decision === 'REJECT') {
        await repo.updateSalesReturnPosted(client, {
          organizationId: orgId,
          salesReturnId: sr.id,
          status: 'REJECTED',
          decisionReason: payload.reason || 'Rejected by approver',
          actorUserId: tenantContext.userId || null
        });

        await repo.insertDocumentEvent(client, {
          organizationId: orgId,
          documentType: 'SALES_RETURN',
          documentId: sr.id,
          documentNumber: sr.return_number,
          eventType: 'RETURN_REJECTED',
          fromStatus: sr.status,
          toStatus: 'REJECTED',
          actorUserId: tenantContext.userId || null,
          summary: `Rejected sales return ${sr.return_number}`
        });

        const rejected = await repo.findSalesReturnById(client, orgId, sr.id);
        const rLines = await repo.listSalesReturnLines(client, orgId, sr.id);
        const serialized = domain.serializeSalesReturn(rejected, rLines);

        await emitSalesAuditAndOutbox(client, tenantContext, {
          action: 'SALES_RETURN_REJECTED',
          entityType: 'SALES_RETURN',
          entityId: sr.id,
          summary: `Rejected sales return ${sr.return_number}`,
          newState: serialized,
          context
        });
        return serialized;
      }

      const order = await repo.findSalesOrderById(client, orgId, sr.sales_order_id, {
        forUpdate: true
      });
      const orderLines = await repo.listSalesOrderLines(client, orgId, order.id, {
        forUpdate: true
      });
      const orderLineMap = new Map(orderLines.map((l) => [l.id, l]));
      const deliveryLines = await repo.listDeliveryLinesForOrder(client, orgId, order.id, {
        forUpdate: true
      });
      const deliveryLinesById = new Map(deliveryLines.map((dl) => [dl.id, dl]));
      const srLines = await repo.listSalesReturnLines(client, orgId, sr.id);

      const plan = domain.planSalesReturnLines({
        orderLines,
        deliveryLinesById,
        requestedLines: srLines.map((l) => ({
          salesOrderLineId: l.sales_order_line_id,
          deliveryLineId: l.delivery_line_id || null,
          returnQty: l.return_qty,
          binId: l.bin_id || null,
          batchNumber: l.batch_number || null,
          serialNumbers: Array.isArray(l.serial_numbers) ? l.serial_numbers : [],
          reason: l.reason || null
        }))
      });

      const returnedByOrderLine = new Map();
      const returnedByDelLine = new Map();
      for (const l of srLines) {
        returnedByOrderLine.set(
          l.sales_order_line_id,
          (returnedByOrderLine.get(l.sales_order_line_id) || toDecimal('0')).plus(
            toDecimal(l.return_qty)
          )
        );
        if (l.delivery_line_id) {
          returnedByDelLine.set(
            l.delivery_line_id,
            (returnedByDelLine.get(l.delivery_line_id) || toDecimal('0')).plus(
              toDecimal(l.return_qty)
            )
          );
        }
      }

      for (const [soLineId, addQty] of returnedByOrderLine.entries()) {
        const orderLine = orderLineMap.get(soLineId);
        await repo.updateSalesOrderLineFulfillment(client, {
          organizationId: orgId,
          lineId: soLineId,
          returnedQty: formatQuantity(toDecimal(orderLine.returned_qty || '0').plus(addQty))
        });
      }

      const touchedDeliveryIds = new Set();
      for (const [dLineId, addQty] of returnedByDelLine.entries()) {
        const dLine = deliveryLinesById.get(dLineId);
        await repo.updateDeliveryLineReturnedQty(client, {
          organizationId: orgId,
          deliveryLineId: dLineId,
          returnedQty: formatQuantity(toDecimal(dLine.returned_qty || '0').plus(addQty))
        });
        touchedDeliveryIds.add(dLine.delivery_id);
      }

      for (const delId of touchedDeliveryIds) {
        const delLinesNow = await repo.listDeliveryLines(client, orgId, delId);
        const fullyReturned = delLinesNow.every((dl) =>
          toDecimal(dl.returned_qty || '0').gte(toDecimal(dl.delivered_qty || '0'))
        );
        await repo.updateDeliveryStatus(client, {
          organizationId: orgId,
          deliveryId: delId,
          status: fullyReturned ? 'RETURNED' : 'PARTIALLY_RETURNED'
        });
      }

      let inventoryTxId = null;
      if (sr.restock_inventory) {
        const stockRestockLines = [];
        for (const l of srLines) {
          const orderLine = orderLineMap.get(l.sales_order_line_id);
          if (!isStockTrackedProductType(orderLine.product_type)) continue;
          const prod = await repo.findProductWithTaxById(client, orgId, l.product_id);
          stockRestockLines.push({
            productId: l.product_id,
            variantId: l.variant_id || undefined,
            uomId: l.uom_id,
            quantity: l.return_qty,
            unitCost: prod?.standard_cost || '0.0000',
            binId: l.bin_id || undefined,
            batchNumber: l.batch_number || undefined,
            serialNumbers: Array.isArray(l.serial_numbers) ? l.serial_numbers : []
          });
        }

        if (stockRestockLines.length > 0) {
          if (sr.warehouse_id) {
            const whRes = await warehouseService.receiveIntoWarehouseInTx(client, {
              pool,
              tenantContext,
              tenantCache,
              warehouseId: sr.warehouse_id,
              permissionCode: PERMISSIONS.SALES_RETURN_APPROVE,
              payload: {
                referenceType: 'SALES_RETURN',
                referenceId: sr.id,
                referenceCode: sr.return_number,
                reasonCode: 'SALES_RETURN',
                notes: payload.reason || `Sales return restock ${sr.return_number}`,
                lines: stockRestockLines
              },
              context
            });
            inventoryTxId = whRes.transaction?.id || null;
          } else {
            const invRes = await inventoryService.postReceiptInTx(client, tenantContext, {
              payload: {
                destinationLocationId: sr.location_id,
                referenceType: 'SALES_RETURN',
                referenceId: sr.id,
                referenceCode: sr.return_number,
                reasonCode: 'SALES_RETURN',
                notes: payload.reason || `Sales return restock ${sr.return_number}`,
                lines: stockRestockLines.map((s) => ({
                  productId: s.productId,
                  variantId: s.variantId,
                  uomId: s.uomId,
                  quantity: s.quantity,
                  unitCost: s.unitCost,
                  batchNumber: s.batchNumber,
                  serialNumbers: s.serialNumbers
                }))
              },
              context
            });
            inventoryTxId = invRes.body?.id || invRes.transactionId || null;
          }
        }
      }

      await repo.updateSalesReturnPosted(client, {
        organizationId: orgId,
        salesReturnId: sr.id,
        status: 'POSTED',
        decisionReason: payload.reason || 'Approved and posted',
        inventoryTxId,
        actorUserId: tenantContext.userId || null
      });

      const postedReturn = await repo.findSalesReturnById(client, orgId, sr.id);
      const postedLines = await repo.listSalesReturnLines(client, orgId, sr.id);

      const handoffNumber = await repo.allocateSequenceNumber(client, orgId, 'AR_HANDOFF', 'ARH');
      const creditHandoff = await repo.insertInvoicingHandoff(client, {
        organizationId: orgId,
        companyId: order.company_id,
        branchId: order.branch_id,
        handoffNumber,
        handoffType: 'CREDIT_NOTE',
        salesOrderId: order.id,
        deliveryId: sr.delivery_id || null,
        salesReturnId: sr.id,
        customerId: order.customer_id,
        currencyCode: order.currency_code,
        exchangeRate: order.exchange_rate,
        netAmount: toDecimal(plan.totalNetRefund).eq(0) ? '0.0000' : `-${plan.totalNetRefund}`,
        taxAmount: toDecimal(plan.totalTaxRefund).eq(0) ? '0.0000' : `-${plan.totalTaxRefund}`,
        grossAmount: toDecimal(plan.totalGrossRefund).eq(0)
          ? '0.0000'
          : `-${plan.totalGrossRefund}`,
        invoicingPayload: domain.buildCreditNotePayload({
          order,
          salesReturn: postedReturn,
          plan
        }),
        status: 'READY_TO_INVOICE'
      });

      await repo.insertDocumentEvent(client, {
        organizationId: orgId,
        documentType: 'SALES_RETURN',
        documentId: sr.id,
        documentNumber: sr.return_number,
        eventType: 'RETURN_POSTED',
        fromStatus: sr.status,
        toStatus: 'POSTED',
        actorUserId: tenantContext.userId || null,
        summary: `Approved and posted sales return ${sr.return_number}`,
        metadata: { inventoryTxId, handoffId: creditHandoff.id }
      });

      await repo.insertDocumentEvent(client, {
        organizationId: orgId,
        documentType: 'SALES_ORDER',
        documentId: order.id,
        documentNumber: order.order_number,
        eventType: 'ORDER_RETURN_POSTED',
        actorUserId: tenantContext.userId || null,
        summary: `Posted sales return ${sr.return_number} against order ${order.order_number}`,
        metadata: { salesReturnId: sr.id, inventoryTxId }
      });

      const serialized = {
        ...domain.serializeSalesReturn(postedReturn, postedLines),
        creditHandoff: domain.serializeInvoicingHandoff(creditHandoff)
      };

      await emitSalesAuditAndOutbox(client, tenantContext, {
        action: 'SALES_RETURN_POSTED',
        entityType: 'SALES_RETURN',
        entityId: sr.id,
        summary: `Posted sales return ${sr.return_number} (credit ${plan.totalGrossRefund})`,
        newState: serialized,
        outboxEventType: 'sales.return.posted',
        outboxPayload: {
          salesReturnId: sr.id,
          salesOrderId: order.id,
          handoffId: creditHandoff.id
        },
        context
      });

      return serialized;
    });
  });
}

async function listSalesReturns({ pool, tenantContext, tenantCache = null, query = {} }) {
  await assertSalesPermission({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.SALES_RETURN_VIEW
  });
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const res = await repo.listSalesReturns(client, tenantContext.organizationId, query);
    return {
      ...res,
      items: res.items.map((row) => domain.serializeSalesReturn(row, []))
    };
  });
}

async function getSalesReturnById({ pool, tenantContext, tenantCache = null, salesReturnId }) {
  const orgId = tenantContext.organizationId;
  const data = await withTenantTransaction(pool, tenantContext, async (client) => {
    const sr = await repo.findSalesReturnById(client, orgId, salesReturnId);
    if (!sr) return null;
    const lines = await repo.listSalesReturnLines(client, orgId, sr.id);
    const events = await repo.listDocumentEvents(client, orgId, 'SALES_RETURN', sr.id);
    return { sr, lines, events };
  });
  if (!data) throw new NotFoundError('Sales return was not found.');

  await assertSalesPermission({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.SALES_RETURN_VIEW,
    companyId: data.sr.company_id,
    branchId: data.sr.branch_id,
    warehouseId: data.sr.warehouse_id,
    locationId: data.sr.location_id
  });

  return {
    ...domain.serializeSalesReturn(data.sr, data.lines),
    history: data.events.map(domain.serializeDocumentEvent)
  };
}

// ---------------------------------------------------------------------------
// 5. AR Invoicing Handoffs & Customer Sales History
// ---------------------------------------------------------------------------

async function listInvoicingHandoffs({ pool, tenantContext, tenantCache = null, query = {} }) {
  await assertSalesPermission({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.SALES_HANDOFF_VIEW
  });
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const res = await repo.listInvoicingHandoffs(client, tenantContext.organizationId, query);
    return {
      ...res,
      items: res.items.map(domain.serializeInvoicingHandoff)
    };
  });
}

async function getInvoicingHandoffById({ pool, tenantContext, tenantCache = null, handoffId }) {
  const orgId = tenantContext.organizationId;
  const h = await withTenantTransaction(pool, tenantContext, (c) =>
    repo.findInvoicingHandoffById(c, orgId, handoffId)
  );
  if (!h) throw new NotFoundError('Sales invoicing handoff was not found.');

  await assertSalesPermission({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.SALES_HANDOFF_VIEW,
    companyId: h.company_id,
    branchId: h.branch_id
  });

  return domain.serializeInvoicingHandoff(h);
}

async function updateInvoicingHandoffStatus({
  pool,
  tenantContext,
  tenantCache = null,
  handoffId,
  payload,
  context = {}
}) {
  const orgId = tenantContext.organizationId;
  const meta = await withTenantTransaction(pool, tenantContext, (c) =>
    repo.findInvoicingHandoffById(c, orgId, handoffId)
  );
  if (!meta) throw new NotFoundError('Sales invoicing handoff was not found.');

  await assertSalesPermission({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.SALES_HANDOFF_MANAGE,
    companyId: meta.company_id,
    branchId: meta.branch_id
  });

  return withTenantTransaction(pool, tenantContext, async (client) => {
    const h = await repo.findInvoicingHandoffById(client, orgId, handoffId, { forUpdate: true });
    if (h.status === 'CANCELLED' && payload.status !== 'CANCELLED') {
      throw new BusinessRuleError('Cancelled invoicing handoffs cannot be reopened.');
    }

    await repo.updateInvoicingHandoffStatus(client, {
      organizationId: orgId,
      handoffId: h.id,
      status: payload.status,
      arInvoiceReference: payload.arInvoiceReference || null
    });

    const fresh = await repo.findInvoicingHandoffById(client, orgId, h.id);
    const serialized = domain.serializeInvoicingHandoff(fresh);

    await emitSalesAuditAndOutbox(client, tenantContext, {
      action: 'SALES_HANDOFF_UPDATED',
      entityType: 'SALES_INVOICING_HANDOFF',
      entityId: h.id,
      summary: `Updated AR handoff ${h.handoff_number} status to ${payload.status}`,
      newState: serialized,
      outboxEventType: 'sales.handoff.updated',
      outboxPayload: { handoffId: h.id, status: payload.status },
      context
    });

    return serialized;
  });
}

async function getInvoicingHandoffInTx(
  client,
  organizationId,
  handoffId,
  { forUpdate = false } = {}
) {
  const h = await repo.findInvoicingHandoffById(client, organizationId, handoffId, { forUpdate });
  return h ? domain.serializeInvoicingHandoff(h) : null;
}

async function markInvoicingHandoffPostedInTx(
  client,
  tenantContext,
  { handoffId, arInvoiceReference, status = 'POSTED_TO_AR' },
  context = {}
) {
  const orgId = tenantContext.organizationId;
  const h = await repo.findInvoicingHandoffById(client, orgId, handoffId, { forUpdate: true });
  if (!h) {
    throw new NotFoundError('Sales invoicing handoff was not found.');
  }
  if (h.status === 'CANCELLED') {
    throw new BusinessRuleError('Cancelled invoicing handoffs cannot be posted to AR.');
  }
  await repo.updateInvoicingHandoffStatus(client, {
    organizationId: orgId,
    handoffId: h.id,
    status,
    arInvoiceReference: arInvoiceReference || null
  });
  const fresh = await repo.findInvoicingHandoffById(client, orgId, h.id);
  const serialized = domain.serializeInvoicingHandoff(fresh);
  await emitSalesAuditAndOutbox(client, tenantContext, {
    action: 'SALES_HANDOFF_POSTED_TO_AR',
    entityType: 'SALES_INVOICING_HANDOFF',
    entityId: h.id,
    summary: `Posted AR handoff ${h.handoff_number} (${arInvoiceReference || status})`,
    newState: serialized,
    outboxEventType: 'sales.handoff.posted_to_ar',
    outboxPayload: { handoffId: h.id, status, arInvoiceReference: arInvoiceReference || null },
    context
  });
  return serialized;
}

async function getCustomerSalesHistory({ pool, tenantContext, tenantCache = null, customerId }) {
  await assertSalesPermission({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.SALES_ORDER_VIEW
  });

  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const customer = await repo.findCustomerById(client, orgId, customerId);
    if (!customer) throw new NotFoundError('Customer was not found.');

    const summary = await repo.getCustomerSalesSummary(client, orgId, customerId);
    const recentQuotations = await repo.listQuotations(client, orgId, {
      customerId,
      limit: 25,
      offset: 0
    });
    const recentOrders = await repo.listSalesOrders(client, orgId, {
      customerId,
      limit: 25,
      offset: 0
    });
    const recentReturns = await repo.listSalesReturns(client, orgId, {
      customerId,
      limit: 25,
      offset: 0
    });

    return {
      customer: {
        id: customer.id,
        customerCode: customer.customer_code,
        name: customer.name,
        status: customer.status,
        currencyCode: customer.currency_code,
        creditLimit: customer.credit_limit
      },
      summary,
      quotations: recentQuotations.items.map((row) => domain.serializeQuotation(row, [])),
      orders: recentOrders.items.map((row) => domain.serializeSalesOrder(row, [], [])),
      returns: recentReturns.items.map((row) => domain.serializeSalesReturn(row, []))
    };
  });
}

module.exports = {
  isStockTrackedProductType,
  assertOptionalVersionLock,
  runWithSalesIdempotency,
  emitSalesAuditAndOutbox,
  assertSalesPermission,
  hasSalesPermission,
  resolveSourceWarehouseAndLocation,
  resolveAndPriceLines,
  createQuotation,
  listQuotations,
  getQuotationById,
  updateQuotationStatus,
  convertQuotationToOrder,
  createSalesOrder,
  updateSalesOrder,
  decideSalesOrderApproval,
  confirmSalesOrder,
  confirmSalesOrderInTx,
  cancelSalesOrder,
  listSalesOrders,
  getSalesOrderById,
  createDelivery,
  createDeliveryInTx,
  markDeliveryDeliveredInTx,
  listDeliveries,
  getDeliveryById,
  createSalesReturn,
  createSalesReturnInTx,
  decideSalesReturn,
  listSalesReturns,
  getSalesReturnById,
  listInvoicingHandoffs,
  getInvoicingHandoffById,
  getInvoicingHandoffInTx,
  updateInvoicingHandoffStatus,
  markInvoicingHandoffPostedInTx,
  getCustomerSalesHistory
};
