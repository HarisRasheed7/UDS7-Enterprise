'use strict';

const {
  AUDIT_OUTCOMES,
  PERMISSIONS,
  toDecimal,
  formatMoney,
  formatQuantity
} = require('@platform/shared');
const { withTenantTransaction, executeWithDeadlockRetry } = require('../../../database');
const { assertAuthorized } = require('../../../authorization');
const { recordAuditEvent } = require('../../../audit');
const { TenantOutboxRunner } = require('../../../tenancy');
const { parsePaginationQuery } = require('../../../utils/query');
const {
  BusinessRuleError,
  ConflictError,
  ForbiddenError,
  NotFoundError
} = require('../../../utils/errors');
const domain = require('../domain/engine');
const repo = require('../infrastructure/repositories/inventory.repository');

function buildPaginationMeta(pagination, totalItems) {
  return {
    page: pagination.page,
    pageSize: pagination.pageSize,
    totalItems,
    totalPages: Math.max(1, Math.ceil(totalItems / pagination.pageSize))
  };
}

async function emitInventoryAuditAndOutbox(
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
    module: 'inventory',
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
      payload: outboxPayload
    });
  }
}

async function assertInventoryPermission({
  pool,
  tenantContext,
  tenantCache = null,
  permissionCode,
  companyId = null,
  branchId = null,
  locationId = null
}) {
  await assertAuthorized({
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
}

async function assertLocationActive(client, organizationId, locationId, label = 'Location') {
  const location = await repo.findLocationById(client, organizationId, locationId);
  if (!location) {
    throw new NotFoundError(`${label} was not found.`);
  }
  if (location.status !== 'ACTIVE') {
    throw new BusinessRuleError(
      `${label} "${location.code}" is ${location.status} and cannot transact stock.`
    );
  }
  return location;
}

async function loadPolicyAndCalendarContext(client, organizationId, location) {
  const conversions = await repo.listUomConversionsForOrg(client, organizationId);
  const scopedPolicies = await repo.listPolicies(client, organizationId);
  const configAllowNegative = await repo.getConfigAllowNegativeStock(
    client,
    organizationId,
    location?.company_id || null,
    location?.branch_id || null
  );
  const periodLocks = await repo.listPeriodLocks(client, organizationId);
  const fiscalYears = await repo.listFiscalYears(client, organizationId);

  const effectivePolicy = domain.resolveEffectiveInventoryPolicy({
    scopedPolicies,
    configAllowNegativeStock: configAllowNegative,
    companyId: location?.company_id || null,
    branchId: location?.branch_id || null,
    locationId: location?.id || null
  });

  return {
    conversions,
    scopedPolicies,
    configAllowNegative,
    periodLocks,
    fiscalYears,
    effectivePolicy
  };
}

async function runWithIdempotency(
  client,
  organizationId,
  operationType,
  idempotencyKey,
  payloadForHash,
  executor
) {
  const normalizedKey =
    typeof idempotencyKey === 'string' && idempotencyKey.trim() ? idempotencyKey.trim() : null;
  const reqHash = domain.hashRequestPayload(operationType, payloadForHash);

  if (normalizedKey) {
    const existing = await repo.findIdempotencyRecord(
      client,
      organizationId,
      operationType,
      normalizedKey
    );
    if (existing) {
      if (existing.request_hash !== reqHash) {
        throw new ConflictError(
          `Idempotency-Key "${normalizedKey}" was already used for "${operationType}" with a different payload.`
        );
      }
      return {
        replayed: true,
        status: existing.response_status,
        body: existing.response_body
      };
    }
  }

  const {
    status = 201,
    body,
    transactionId = null,
    reservationId = null
  } = await executor(normalizedKey, reqHash);

  if (normalizedKey) {
    await repo.insertIdempotencyRecord(client, {
      organizationId,
      operationType,
      idempotencyKey: normalizedKey,
      requestHash: reqHash,
      responseStatus: status,
      responseBody: body,
      transactionId,
      reservationId
    });
  }

  return { replayed: false, status, body };
}

async function resolveTransactionLines(
  client,
  organizationId,
  rawLines,
  conversions,
  policy,
  { defaultUnitCostMode = 'STANDARD' } = {}
) {
  const resolved = [];
  for (let i = 0; i < rawLines.length; i++) {
    const input = rawLines[i];
    const product = await repo.findProductById(client, organizationId, input.productId);
    domain.assertProductStockEligible(product, input, policy);

    let variant = null;
    if (input.variantId) {
      variant = await repo.findVariantById(client, organizationId, input.variantId, product.id);
      if (!variant) {
        throw new NotFoundError('Referenced product variant was not found for product.');
      }
      if (variant.status !== 'ACTIVE') {
        throw new BusinessRuleError(
          `Product variant "${variant.variant_sku}" is ${variant.status}.`
        );
      }
    }

    const enteredUomId = input.uomId || product.default_uom_id;
    const uom = await repo.findUomById(client, organizationId, enteredUomId);
    if (!uom) {
      throw new NotFoundError('Entered unit of measure was not found.');
    }
    if (uom.status !== 'ACTIVE') {
      throw new BusinessRuleError(`Unit of measure "${uom.code}" is ${uom.status}.`);
    }

    const conversion = domain.resolveUomConversion({
      enteredQuantity: input.quantity,
      enteredUomId,
      productBaseUomId: product.default_uom_id,
      conversions
    });

    const serials = Array.isArray(input.serialNumbers)
      ? input.serialNumbers.map((s) => String(s).trim()).filter(Boolean)
      : [];
    const trackingType = product.tracking_type || 'NONE';

    if (trackingType === 'SERIAL' || trackingType === 'BOTH') {
      const baseDec = toDecimal(conversion.baseQuantity);
      if (!baseDec.isInteger() || serials.length !== Number(baseDec.toNumber())) {
        throw new BusinessRuleError(
          `Serial-tracked product "${product.sku}" requires exact serialNumbers (${baseDec.toNumber()}) matching converted base quantity.`
        );
      }
    }

    const baseUnitCost =
      input.unitCost !== undefined && input.unitCost !== null
        ? formatMoney(input.unitCost)
        : defaultUnitCostMode === 'ZERO'
          ? '0.0000'
          : formatMoney(variant?.cost_override ?? product.standard_cost ?? '0');

    const totalCost = formatMoney(
      toDecimal(conversion.baseQuantity).times(toDecimal(baseUnitCost))
    );

    resolved.push({
      lineNumber: i + 1,
      input,
      product,
      variant,
      conversion,
      serials,
      batchNumber: input.batchNumber ? String(input.batchNumber).trim() : null,
      expiryDate: input.expiryDate || null,
      unitCost: baseUnitCost,
      totalCost
    });
  }
  return resolved;
}

function buildBalanceKeyListFromSpecs(specs) {
  return domain.sortBalanceKeys(
    specs.map((spec) => ({
      locationId: spec.locationId,
      productId: spec.productId,
      variantId: spec.variantId || null,
      trackingKey: spec.trackingKey || 'STANDARD',
      batchNumber: spec.batchNumber || null,
      serialNumber: spec.serialNumber || null,
      expiryDate: spec.expiryDate || null,
      baseUomId: spec.baseUomId
    }))
  );
}

function expandLineMovementSlots(lineSpec, locationId, directionSign, movementType) {
  const { serials, conversion, product, batchNumber, expiryDate } = lineSpec;
  const trackingType = product.tracking_type || 'NONE';
  if ((trackingType === 'SERIAL' || trackingType === 'BOTH') && serials.length > 0) {
    const unitQty = '1.0000';
    return serials.map((serialNumber) => ({
      lineSpec,
      locationId,
      productId: product.id,
      variantId: lineSpec.variant?.id || null,
      trackingKey: domain.resolveTrackingKey({ batchNumber, serialNumber }),
      batchNumber,
      serialNumber,
      expiryDate,
      enteredQuantity: unitQty,
      enteredUomId: conversion.baseUomId,
      conversionFactor: '1.000000',
      baseUomId: conversion.baseUomId,
      baseQuantity: unitQty,
      directionSign,
      movementType,
      unitCost: lineSpec.unitCost
    }));
  }

  return [
    {
      lineSpec,
      locationId,
      productId: product.id,
      variantId: lineSpec.variant?.id || null,
      trackingKey: domain.resolveTrackingKey({ batchNumber, serialNumber: null }),
      batchNumber,
      serialNumber: null,
      expiryDate,
      enteredQuantity: conversion.enteredQuantity,
      enteredUomId: conversion.enteredUomId,
      conversionFactor: conversion.conversionFactor,
      baseUomId: conversion.baseUomId,
      baseQuantity: conversion.baseQuantity,
      directionSign,
      movementType,
      unitCost: lineSpec.unitCost
    }
  ];
}

async function applyBalanceAndMovementSlot(
  client,
  {
    organizationId,
    transactionId,
    transactionLineId,
    companyId = null,
    branchId = null,
    slot,
    lockedBalancesMap,
    allowNegativeStock,
    effectiveAt,
    releasingReservedQty = '0.0000',
    reversedMovementId = null,
    createdBy = null,
    overrideUnitCost = null
  }
) {
  const compositeKey = `${slot.locationId}|${slot.productId}|${slot.variantId || domain.ZERO_UUID}|${slot.trackingKey}`;
  const lockedBalance = lockedBalancesMap.get(compositeKey);
  if (!lockedBalance) {
    throw new BusinessRuleError('Internal balance lock missing for inventory posting.');
  }

  const beforeOnHand = formatQuantity(lockedBalance.on_hand_qty);
  const currentReserved = formatQuantity(lockedBalance.reserved_qty);
  const currentCost = formatMoney(lockedBalance.valuation_cost);
  const deltaSignedDec = toDecimal(slot.baseQuantity).times(slot.directionSign);
  const deltaSignedStr = formatQuantity(deltaSignedDec);
  const effectiveUnitCost = formatMoney(
    overrideUnitCost !== null && overrideUnitCost !== undefined ? overrideUnitCost : slot.unitCost
  );

  let nextOnHand;
  let nextReserved = currentReserved;
  let nextValuationCost = currentCost;

  if (slot.directionSign < 0) {
    const checked = domain.assertAvailabilityForDeduction({
      currentOnHandQty: beforeOnHand,
      currentReservedQty: currentReserved,
      deductBaseQty: slot.baseQuantity,
      releasingReservedQty,
      allowNegativeStock,
      contextLabel: `${slot.lineSpec?.product?.sku || slot.productId}`
    });
    nextOnHand = checked.nextOnHandQty;
    nextReserved = checked.nextReservedQty;
  } else {
    nextOnHand = formatQuantity(toDecimal(beforeOnHand).plus(toDecimal(slot.baseQuantity)));
    if (toDecimal(effectiveUnitCost).gt(0) || slot.movementType === 'RECEIPT') {
      nextValuationCost = domain.computeWeightedAverageCost({
        currentOnHandQty: beforeOnHand,
        currentValuationCost: currentCost,
        incomingBaseQty: slot.baseQuantity,
        incomingUnitCost: effectiveUnitCost
      });
    }
  }

  const totalCostDelta = formatMoney(deltaSignedDec.times(toDecimal(effectiveUnitCost)));

  const movement = await repo.insertStockMovement(client, {
    organizationId,
    transactionId,
    transactionLineId,
    movementType: slot.movementType,
    companyId,
    branchId,
    locationId: slot.locationId,
    productId: slot.productId,
    variantId: slot.variantId,
    trackingKey: slot.trackingKey,
    batchNumber: slot.batchNumber,
    serialNumber: slot.serialNumber,
    expiryDate: slot.expiryDate,
    enteredQuantity: slot.enteredQuantity,
    enteredUomId: slot.enteredUomId,
    conversionFactor: slot.conversionFactor,
    baseUomId: slot.baseUomId,
    quantityDelta: deltaSignedStr,
    balanceBefore: beforeOnHand,
    balanceAfter: nextOnHand,
    unitCost: effectiveUnitCost,
    totalCostDelta,
    effectiveAt,
    reversedMovementId,
    createdBy
  });

  const updatedBalance = await repo.updateLockedBalance(client, {
    organizationId,
    balanceId: lockedBalance.id,
    onHandQty: nextOnHand,
    reservedQty: nextReserved,
    valuationCost: nextValuationCost,
    lastMovementId: movement.id,
    lastMovementAt: effectiveAt
  });
  lockedBalancesMap.set(compositeKey, updatedBalance);

  return { movement, updatedBalance, usedUnitCost: effectiveUnitCost };
}

async function lockAllBalancesInOrder(client, organizationId, slots) {
  const orderedKeys = buildBalanceKeyListFromSpecs(slots);
  const map = new Map();
  for (const key of orderedKeys) {
    const locked = await repo.ensureAndLockBalance(client, {
      organizationId,
      ...key
    });
    map.set(key.composite, locked);
  }
  return map;
}

async function hydrateTransactionDetail(client, organizationId, txRow) {
  if (!txRow) return null;
  const lines = await repo.listTransactionLines(client, organizationId, txRow.id);
  const movements = await repo.listMovementsByTransaction(client, organizationId, txRow.id);
  return domain.serializeTransaction(txRow, lines, movements);
}

async function postReceiptInTx(
  client,
  tenantContext,
  { payload, idempotencyKey = null, context = {} }
) {
  const orgId = tenantContext.organizationId;
  const effectiveKey = payload.idempotencyKey || idempotencyKey || null;

  return runWithIdempotency(
    client,
    orgId,
    'RECEIPT',
    effectiveKey,
    payload,
    async (key, reqHash) => {
      const destLocation = await assertLocationActive(
        client,
        orgId,
        payload.destinationLocationId,
        'Destination location'
      );
      const ctx = await loadPolicyAndCalendarContext(client, orgId, destLocation);
      const effectiveAt = domain.assertPostingDatePermitted({
        effectiveAt: payload.effectiveAt,
        policy: ctx.effectivePolicy,
        periodLocks: ctx.periodLocks,
        fiscalYears: ctx.fiscalYears,
        scopeContext: {
          companyId: destLocation.company_id,
          branchId: destLocation.branch_id,
          locationId: destLocation.id
        }
      });

      const resolvedLines = await resolveTransactionLines(
        client,
        orgId,
        payload.lines,
        ctx.conversions,
        ctx.effectivePolicy
      );

      const slots = [];
      for (const line of resolvedLines) {
        const lineSlots = expandLineMovementSlots(line, destLocation.id, 1, 'RECEIPT');
        slots.push(...lineSlots);
      }

      const lockedBalancesMap = await lockAllBalancesInOrder(client, orgId, slots);
      const txNumber = await repo.allocateSequenceNumber(client, orgId, 'RECEIPT', 'RCP');

      const txRow = await repo.insertTransaction(client, {
        organizationId: orgId,
        transactionNumber: txNumber,
        transactionType: 'RECEIPT',
        status: 'POSTED',
        companyId: destLocation.company_id,
        branchId: destLocation.branch_id,
        destinationLocationId: destLocation.id,
        effectiveAt,
        postedAt: new Date().toISOString(),
        referenceType: payload.referenceType || null,
        referenceId: payload.referenceId || null,
        referenceCode: payload.referenceCode || null,
        reasonCode: payload.reasonCode || 'STOCK_RECEIPT',
        notes: payload.notes || null,
        idempotencyKey: key,
        requestHash: reqHash,
        createdBy: tenantContext.userId || null,
        postedBy: tenantContext.userId || null
      });

      const insertedLinesByNo = new Map();
      for (const line of resolvedLines) {
        const txLine = await repo.insertTransactionLine(client, {
          organizationId: orgId,
          transactionId: txRow.id,
          lineNumber: line.lineNumber,
          productId: line.product.id,
          variantId: line.variant?.id || null,
          destinationLocationId: destLocation.id,
          enteredQuantity: line.conversion.enteredQuantity,
          enteredUomId: line.conversion.enteredUomId,
          conversionFactor: line.conversion.conversionFactor,
          baseQuantity: line.conversion.baseQuantity,
          baseUomId: line.conversion.baseUomId,
          directionSign: 1,
          unitCost: line.unitCost,
          totalCost: line.totalCost,
          batchNumber: line.batchNumber,
          serialNumbers: line.serials,
          expiryDate: line.expiryDate,
          notes: line.input.notes || null
        });
        insertedLinesByNo.set(line.lineNumber, txLine);
      }

      for (const slot of slots) {
        const txLine = insertedLinesByNo.get(slot.lineSpec.lineNumber);
        await applyBalanceAndMovementSlot(client, {
          organizationId: orgId,
          transactionId: txRow.id,
          transactionLineId: txLine.id,
          companyId: destLocation.company_id,
          branchId: destLocation.branch_id,
          slot,
          lockedBalancesMap,
          allowNegativeStock: ctx.effectivePolicy.allowNegativeStock,
          effectiveAt,
          createdBy: tenantContext.userId || null
        });
      }

      await repo.disableEngineBalanceWrite(client);

      const freshTx = await repo.findTransactionById(client, orgId, txRow.id);
      const detail = await hydrateTransactionDetail(client, orgId, freshTx);

      await emitInventoryAuditAndOutbox(client, tenantContext, {
        action: 'INVENTORY_RECEIPT_POSTED',
        entityType: 'INVENTORY_TRANSACTION',
        entityId: txRow.id,
        summary: `Posted inventory receipt ${txNumber} into location "${destLocation.code}"`,
        newState: { transactionNumber: txNumber, lineCount: resolvedLines.length },
        outboxEventType: 'inventory.receipt.posted',
        outboxPayload: {
          transactionId: txRow.id,
          transactionNumber: txNumber,
          locationId: destLocation.id
        },
        context
      });

      return { status: 201, body: detail, transactionId: txRow.id };
    }
  );
}

async function postReceipt({
  pool,
  tenantContext,
  tenantCache = null,
  payload,
  idempotencyKey = null,
  context = {}
}) {
  return executeWithDeadlockRetry(async () => {
    const locMeta = await withTenantTransaction(pool, tenantContext, (c) =>
      repo.findLocationById(c, tenantContext.organizationId, payload.destinationLocationId)
    );
    if (!locMeta) throw new NotFoundError('Destination location was not found.');

    await assertInventoryPermission({
      pool,
      tenantContext,
      tenantCache,
      permissionCode: PERMISSIONS.INVENTORY_TRANSACTIONS_RECEIVE,
      companyId: locMeta.company_id,
      branchId: locMeta.branch_id,
      locationId: locMeta.id
    });

    return withTenantTransaction(pool, tenantContext, (client) =>
      postReceiptInTx(client, tenantContext, { payload, idempotencyKey, context })
    );
  });
}

async function assertNoActiveQualityHoldInTx(
  client,
  organizationId,
  {
    locationId,
    productId,
    batchNumber = null,
    requestedQty = '0.0000',
    lockedBalancesMap = null,
    compositeKey = null,
    availableQty = null
  }
) {
  const { rows: activeHolds } = await client.query(
    `SELECT hold_number, hold_type, batch_number, held_qty, reason
     FROM qm_quality_holds
     WHERE organization_id = $1
       AND status = 'ACTIVE'
       AND product_id = $2
       AND location_id = $3
       AND ($4::varchar IS NULL OR batch_number IS NULL OR batch_number = $4::varchar)
     ORDER BY placed_at ASC`,
    [organizationId, productId, locationId, batchNumber || null]
  );

  if (activeHolds.length === 0) return;

  const exactOrWildcard = activeHolds.find(
    (h) => !h.batch_number || (batchNumber && h.batch_number === batchNumber)
  );
  if (exactOrWildcard) {
    throw new BusinessRuleError(
      `Stock consumption blocked by active quality hold ${exactOrWildcard.hold_number} (${exactOrWildcard.hold_type}): ${exactOrWildcard.reason}`
    );
  }

  // Batch-less issue: verify unheld available stock covers the requested quantity
  let currentAvailable = availableQty ? toDecimal(availableQty) : null;
  if (!currentAvailable && lockedBalancesMap && compositeKey) {
    const bal = lockedBalancesMap.get(compositeKey);
    if (bal) {
      currentAvailable = toDecimal(bal.on_hand_qty).minus(toDecimal(bal.reserved_qty));
    }
  }
  const heldTotal = activeHolds.reduce((acc, h) => acc.plus(toDecimal(h.held_qty)), toDecimal('0'));
  if (!currentAvailable || currentAvailable.minus(heldTotal).lt(toDecimal(requestedQty))) {
    const blocker = activeHolds[0];
    throw new BusinessRuleError(
      `Unheld stock insufficient due to active quality hold ${blocker.hold_number} (${blocker.held_qty} held): ${blocker.reason}`
    );
  }
}

async function postIssueInTx(
  client,
  tenantContext,
  { payload, idempotencyKey = null, context = {} }
) {
  const orgId = tenantContext.organizationId;
  const effectiveKey = payload.idempotencyKey || idempotencyKey || null;

  return runWithIdempotency(client, orgId, 'ISSUE', effectiveKey, payload, async (key, reqHash) => {
    const srcLocation = await assertLocationActive(
      client,
      orgId,
      payload.sourceLocationId,
      'Source location'
    );
    const ctx = await loadPolicyAndCalendarContext(client, orgId, srcLocation);
    const effectiveAt = domain.assertPostingDatePermitted({
      effectiveAt: payload.effectiveAt,
      policy: ctx.effectivePolicy,
      periodLocks: ctx.periodLocks,
      fiscalYears: ctx.fiscalYears,
      scopeContext: {
        companyId: srcLocation.company_id,
        branchId: srcLocation.branch_id,
        locationId: srcLocation.id
      }
    });

    const resolvedLines = await resolveTransactionLines(
      client,
      orgId,
      payload.lines,
      ctx.conversions,
      ctx.effectivePolicy
    );

    const slots = [];
    for (const line of resolvedLines) {
      const lineSlots = expandLineMovementSlots(line, srcLocation.id, -1, 'ISSUE');
      slots.push(...lineSlots);
    }

    const lockedReservations = new Map();
    for (const line of resolvedLines) {
      if (line.input.reservationId) {
        const resRow = await repo.findReservationById(client, orgId, line.input.reservationId, {
          forUpdate: true
        });
        if (!resRow) throw new NotFoundError('Referenced stock reservation was not found.');
        if (!['ACTIVE', 'PARTIALLY_FULFILLED'].includes(resRow.status)) {
          throw new BusinessRuleError(
            `Reservation "${resRow.reservation_number}" is ${resRow.status} and cannot be fulfilled.`
          );
        }
        if (resRow.location_id !== srcLocation.id || resRow.product_id !== line.product.id) {
          throw new BusinessRuleError('Reservation location and product must match issue line.');
        }
        const remaining = toDecimal(resRow.reserved_base_qty)
          .minus(toDecimal(resRow.fulfilled_base_qty || '0'))
          .minus(toDecimal(resRow.released_base_qty || '0'));
        if (toDecimal(line.conversion.baseQuantity).gt(remaining)) {
          throw new BusinessRuleError(
            `Issue quantity (${line.conversion.baseQuantity}) exceeds remaining reservation quantity (${formatQuantity(remaining)}).`
          );
        }
        lockedReservations.set(line.lineNumber, { resRow, remaining });
      }
    }

    const lockedBalancesMap = await lockAllBalancesInOrder(client, orgId, slots);
    if (!payload.allowQualityHoldOverride) {
      for (const slot of slots) {
        await assertNoActiveQualityHoldInTx(client, orgId, {
          locationId: slot.locationId,
          productId: slot.productId,
          batchNumber: slot.batchNumber || null,
          requestedQty: slot.baseQuantity,
          lockedBalancesMap,
          compositeKey: `${slot.locationId}|${slot.productId}|${slot.variantId || domain.ZERO_UUID}|${slot.trackingKey}`
        });
      }
    }
    const txNumber = await repo.allocateSequenceNumber(client, orgId, 'ISSUE', 'ISS');

    const txRow = await repo.insertTransaction(client, {
      organizationId: orgId,
      transactionNumber: txNumber,
      transactionType: 'ISSUE',
      status: 'POSTED',
      companyId: srcLocation.company_id,
      branchId: srcLocation.branch_id,
      sourceLocationId: srcLocation.id,
      effectiveAt,
      postedAt: new Date().toISOString(),
      referenceType: payload.referenceType || null,
      referenceId: payload.referenceId || null,
      referenceCode: payload.referenceCode || null,
      reasonCode: payload.reasonCode || 'STOCK_ISSUE',
      notes: payload.notes || null,
      idempotencyKey: key,
      requestHash: reqHash,
      createdBy: tenantContext.userId || null,
      postedBy: tenantContext.userId || null
    });

    const insertedLinesByNo = new Map();
    for (const line of resolvedLines) {
      const txLine = await repo.insertTransactionLine(client, {
        organizationId: orgId,
        transactionId: txRow.id,
        lineNumber: line.lineNumber,
        productId: line.product.id,
        variantId: line.variant?.id || null,
        sourceLocationId: srcLocation.id,
        enteredQuantity: line.conversion.enteredQuantity,
        enteredUomId: line.conversion.enteredUomId,
        conversionFactor: line.conversion.conversionFactor,
        baseQuantity: line.conversion.baseQuantity,
        baseUomId: line.conversion.baseUomId,
        directionSign: -1,
        unitCost: line.unitCost,
        totalCost: line.totalCost,
        batchNumber: line.batchNumber,
        serialNumbers: line.serials,
        expiryDate: line.expiryDate,
        reservationId: line.input.reservationId || null,
        notes: line.input.notes || null
      });
      insertedLinesByNo.set(line.lineNumber, txLine);
    }

    for (const slot of slots) {
      const txLine = insertedLinesByNo.get(slot.lineSpec.lineNumber);
      const composite = `${slot.locationId}|${slot.productId}|${slot.variantId || domain.ZERO_UUID}|${slot.trackingKey}`;
      const curBal = lockedBalancesMap.get(composite);
      const costFromBalance =
        curBal && toDecimal(curBal.valuation_cost).gt(0) ? curBal.valuation_cost : slot.unitCost;
      const releaseForSlot = lockedReservations.has(slot.lineSpec.lineNumber)
        ? slot.baseQuantity
        : '0.0000';

      await applyBalanceAndMovementSlot(client, {
        organizationId: orgId,
        transactionId: txRow.id,
        transactionLineId: txLine.id,
        companyId: srcLocation.company_id,
        branchId: srcLocation.branch_id,
        slot,
        lockedBalancesMap,
        allowNegativeStock: ctx.effectivePolicy.allowNegativeStock,
        effectiveAt,
        releasingReservedQty: releaseForSlot,
        overrideUnitCost: costFromBalance,
        createdBy: tenantContext.userId || null
      });
    }

    for (const [lineNo, { resRow }] of lockedReservations.entries()) {
      const line = resolvedLines.find((l) => l.lineNumber === lineNo);
      const nextFulfilled = formatQuantity(
        toDecimal(resRow.fulfilled_base_qty || '0').plus(toDecimal(line.conversion.baseQuantity))
      );
      const nextRemaining = toDecimal(resRow.reserved_base_qty)
        .minus(toDecimal(nextFulfilled))
        .minus(toDecimal(resRow.released_base_qty || '0'));
      const nextStatus = nextRemaining.eq(0) ? 'FULFILLED' : 'PARTIALLY_FULFILLED';
      await repo.updateReservationProgress(client, {
        organizationId: orgId,
        reservationId: resRow.id,
        fulfilledBaseQty: nextFulfilled,
        releasedBaseQty: resRow.released_base_qty || '0.0000',
        status: nextStatus,
        updatedBy: tenantContext.userId || null
      });
    }

    await repo.disableEngineBalanceWrite(client);

    const freshTx = await repo.findTransactionById(client, orgId, txRow.id);
    const detail = await hydrateTransactionDetail(client, orgId, freshTx);

    await emitInventoryAuditAndOutbox(client, tenantContext, {
      action: 'INVENTORY_ISSUE_POSTED',
      entityType: 'INVENTORY_TRANSACTION',
      entityId: txRow.id,
      summary: `Posted inventory issue ${txNumber} from location "${srcLocation.code}"`,
      newState: { transactionNumber: txNumber, lineCount: resolvedLines.length },
      outboxEventType: 'inventory.issue.posted',
      outboxPayload: {
        transactionId: txRow.id,
        transactionNumber: txNumber,
        locationId: srcLocation.id
      },
      context
    });

    return { status: 201, body: detail, transactionId: txRow.id };
  });
}

async function postIssue({
  pool,
  tenantContext,
  tenantCache = null,
  payload,
  idempotencyKey = null,
  context = {}
}) {
  return executeWithDeadlockRetry(async () => {
    const locMeta = await withTenantTransaction(pool, tenantContext, (c) =>
      repo.findLocationById(c, tenantContext.organizationId, payload.sourceLocationId)
    );
    if (!locMeta) throw new NotFoundError('Source location was not found.');

    await assertInventoryPermission({
      pool,
      tenantContext,
      tenantCache,
      permissionCode: PERMISSIONS.INVENTORY_TRANSACTIONS_ISSUE,
      companyId: locMeta.company_id,
      branchId: locMeta.branch_id,
      locationId: locMeta.id
    });

    return withTenantTransaction(pool, tenantContext, (client) =>
      postIssueInTx(client, tenantContext, { payload, idempotencyKey, context })
    );
  });
}

async function postTransferInTx(
  client,
  tenantContext,
  { payload, idempotencyKey = null, context = {} }
) {
  const orgId = tenantContext.organizationId;
  const effectiveKey = payload.idempotencyKey || idempotencyKey || null;

  return runWithIdempotency(
    client,
    orgId,
    'TRANSFER',
    effectiveKey,
    payload,
    async (key, reqHash) => {
      const srcLocation = await assertLocationActive(
        client,
        orgId,
        payload.sourceLocationId,
        'Source location'
      );
      const destLocation = await assertLocationActive(
        client,
        orgId,
        payload.destinationLocationId,
        'Destination location'
      );

      const srcCtx = await loadPolicyAndCalendarContext(client, orgId, srcLocation);
      const destCtx = await loadPolicyAndCalendarContext(client, orgId, destLocation);

      const effectiveAt = domain.assertPostingDatePermitted({
        effectiveAt: payload.effectiveAt,
        policy: srcCtx.effectivePolicy,
        periodLocks: srcCtx.periodLocks,
        fiscalYears: srcCtx.fiscalYears,
        scopeContext: {
          companyId: srcLocation.company_id,
          branchId: srcLocation.branch_id,
          locationId: srcLocation.id
        }
      });
      domain.assertPostingDatePermitted({
        effectiveAt,
        policy: destCtx.effectivePolicy,
        periodLocks: destCtx.periodLocks,
        fiscalYears: destCtx.fiscalYears,
        scopeContext: {
          companyId: destLocation.company_id,
          branchId: destLocation.branch_id,
          locationId: destLocation.id
        }
      });

      const resolvedLines = await resolveTransactionLines(
        client,
        orgId,
        payload.lines,
        srcCtx.conversions,
        srcCtx.effectivePolicy
      );

      const outboundSlots = [];
      const inboundSlots = [];
      for (const line of resolvedLines) {
        outboundSlots.push(...expandLineMovementSlots(line, srcLocation.id, -1, 'TRANSFER_OUT'));
        inboundSlots.push(...expandLineMovementSlots(line, destLocation.id, 1, 'TRANSFER_IN'));
      }

      // Canonical deadlock-free lock order across ALL source + destination balances!
      const lockedBalancesMap = await lockAllBalancesInOrder(client, orgId, [
        ...outboundSlots,
        ...inboundSlots
      ]);

      const txNumber = await repo.allocateSequenceNumber(client, orgId, 'TRANSFER', 'TRF');
      const txRow = await repo.insertTransaction(client, {
        organizationId: orgId,
        transactionNumber: txNumber,
        transactionType: 'TRANSFER',
        status: 'POSTED',
        companyId: srcLocation.company_id,
        branchId: srcLocation.branch_id,
        sourceLocationId: srcLocation.id,
        destinationLocationId: destLocation.id,
        effectiveAt,
        postedAt: new Date().toISOString(),
        referenceType: payload.referenceType || null,
        referenceId: payload.referenceId || null,
        referenceCode: payload.referenceCode || null,
        reasonCode: payload.reasonCode || 'INTER_LOCATION_TRANSFER',
        notes: payload.notes || null,
        idempotencyKey: key,
        requestHash: reqHash,
        createdBy: tenantContext.userId || null,
        postedBy: tenantContext.userId || null
      });

      const insertedLinesByNo = new Map();
      for (const line of resolvedLines) {
        const txLine = await repo.insertTransactionLine(client, {
          organizationId: orgId,
          transactionId: txRow.id,
          lineNumber: line.lineNumber,
          productId: line.product.id,
          variantId: line.variant?.id || null,
          sourceLocationId: srcLocation.id,
          destinationLocationId: destLocation.id,
          enteredQuantity: line.conversion.enteredQuantity,
          enteredUomId: line.conversion.enteredUomId,
          conversionFactor: line.conversion.conversionFactor,
          baseQuantity: line.conversion.baseQuantity,
          baseUomId: line.conversion.baseUomId,
          directionSign: 0,
          unitCost: line.unitCost,
          totalCost: line.totalCost,
          batchNumber: line.batchNumber,
          serialNumbers: line.serials,
          expiryDate: line.expiryDate,
          notes: line.input.notes || null
        });
        insertedLinesByNo.set(line.lineNumber, txLine);
      }

      for (let i = 0; i < outboundSlots.length; i++) {
        const outSlot = outboundSlots[i];
        const inSlot = inboundSlots[i];
        const txLine = insertedLinesByNo.get(outSlot.lineSpec.lineNumber);
        const srcComposite = `${outSlot.locationId}|${outSlot.productId}|${outSlot.variantId || domain.ZERO_UUID}|${outSlot.trackingKey}`;
        const srcBal = lockedBalancesMap.get(srcComposite);
        const carriedCost =
          srcBal && toDecimal(srcBal.valuation_cost).gt(0)
            ? srcBal.valuation_cost
            : outSlot.unitCost;

        await applyBalanceAndMovementSlot(client, {
          organizationId: orgId,
          transactionId: txRow.id,
          transactionLineId: txLine.id,
          companyId: srcLocation.company_id,
          branchId: srcLocation.branch_id,
          slot: outSlot,
          lockedBalancesMap,
          allowNegativeStock: srcCtx.effectivePolicy.allowNegativeStock,
          effectiveAt,
          overrideUnitCost: carriedCost,
          createdBy: tenantContext.userId || null
        });

        await applyBalanceAndMovementSlot(client, {
          organizationId: orgId,
          transactionId: txRow.id,
          transactionLineId: txLine.id,
          companyId: destLocation.company_id,
          branchId: destLocation.branch_id,
          slot: inSlot,
          lockedBalancesMap,
          allowNegativeStock: destCtx.effectivePolicy.allowNegativeStock,
          effectiveAt,
          overrideUnitCost: carriedCost,
          createdBy: tenantContext.userId || null
        });
      }

      await repo.disableEngineBalanceWrite(client);

      const freshTx = await repo.findTransactionById(client, orgId, txRow.id);
      const detail = await hydrateTransactionDetail(client, orgId, freshTx);

      await emitInventoryAuditAndOutbox(client, tenantContext, {
        action: 'INVENTORY_TRANSFER_POSTED',
        entityType: 'INVENTORY_TRANSACTION',
        entityId: txRow.id,
        summary: `Posted inventory transfer ${txNumber} from "${srcLocation.code}" to "${destLocation.code}"`,
        newState: { transactionNumber: txNumber, lineCount: resolvedLines.length },
        outboxEventType: 'inventory.transfer.posted',
        outboxPayload: {
          transactionId: txRow.id,
          transactionNumber: txNumber,
          sourceLocationId: srcLocation.id,
          destinationLocationId: destLocation.id
        },
        context
      });

      return { status: 201, body: detail, transactionId: txRow.id };
    }
  );
}

async function postTransfer({
  pool,
  tenantContext,
  tenantCache = null,
  payload,
  idempotencyKey = null,
  context = {}
}) {
  return executeWithDeadlockRetry(async () => {
    const locationsMeta = await withTenantTransaction(pool, tenantContext, async (c) => {
      const src = await repo.findLocationById(
        c,
        tenantContext.organizationId,
        payload.sourceLocationId
      );
      const dest = await repo.findLocationById(
        c,
        tenantContext.organizationId,
        payload.destinationLocationId
      );
      return { src, dest };
    });
    if (!locationsMeta.src) throw new NotFoundError('Source location was not found.');
    if (!locationsMeta.dest) throw new NotFoundError('Destination location was not found.');

    await assertInventoryPermission({
      pool,
      tenantContext,
      tenantCache,
      permissionCode: PERMISSIONS.INVENTORY_TRANSACTIONS_TRANSFER,
      companyId: locationsMeta.src.company_id,
      branchId: locationsMeta.src.branch_id,
      locationId: locationsMeta.src.id
    });
    if (
      locationsMeta.dest.branch_id !== locationsMeta.src.branch_id ||
      locationsMeta.dest.id !== locationsMeta.src.id
    ) {
      await assertInventoryPermission({
        pool,
        tenantContext,
        tenantCache,
        permissionCode: PERMISSIONS.INVENTORY_TRANSACTIONS_TRANSFER,
        companyId: locationsMeta.dest.company_id,
        branchId: locationsMeta.dest.branch_id,
        locationId: locationsMeta.dest.id
      });
    }

    return withTenantTransaction(pool, tenantContext, (client) =>
      postTransferInTx(client, tenantContext, { payload, idempotencyKey, context })
    );
  });
}

async function createAdjustment({
  pool,
  tenantContext,
  tenantCache = null,
  payload,
  idempotencyKey = null,
  context = {}
}) {
  return executeWithDeadlockRetry(async () => {
    const locMeta = await withTenantTransaction(pool, tenantContext, (c) =>
      repo.findLocationById(c, tenantContext.organizationId, payload.locationId)
    );
    if (!locMeta) throw new NotFoundError('Adjustment location was not found.');

    await assertInventoryPermission({
      pool,
      tenantContext,
      tenantCache,
      permissionCode: PERMISSIONS.INVENTORY_STOCK_ADJUST,
      companyId: locMeta.company_id,
      branchId: locMeta.branch_id,
      locationId: locMeta.id
    });

    return withTenantTransaction(pool, tenantContext, async (client) => {
      const orgId = tenantContext.organizationId;
      const effectiveKey = payload.idempotencyKey || idempotencyKey || null;

      return runWithIdempotency(
        client,
        orgId,
        'ADJUSTMENT',
        effectiveKey,
        payload,
        async (key, reqHash) => {
          const location = await assertLocationActive(
            client,
            orgId,
            payload.locationId,
            'Adjustment location'
          );
          const ctx = await loadPolicyAndCalendarContext(client, orgId, location);
          const effectiveAt = domain.assertPostingDatePermitted({
            effectiveAt: payload.effectiveAt,
            policy: ctx.effectivePolicy,
            periodLocks: ctx.periodLocks,
            fiscalYears: ctx.fiscalYears,
            scopeContext: {
              companyId: location.company_id,
              branchId: location.branch_id,
              locationId: location.id
            }
          });

          const resolvedLines = await resolveTransactionLines(
            client,
            orgId,
            payload.lines,
            ctx.conversions,
            ctx.effectivePolicy
          );

          const needsApproval =
            ctx.effectivePolicy.requireAdjustmentApproval || !payload.submitImmediately;
          const initialStatus = !payload.submitImmediately
            ? 'DRAFT'
            : needsApproval
              ? 'PENDING_APPROVAL'
              : 'POSTED';

          const txNumber = await repo.allocateSequenceNumber(client, orgId, 'ADJUSTMENT', 'ADJ');
          const txRow = await repo.insertTransaction(client, {
            organizationId: orgId,
            transactionNumber: txNumber,
            transactionType: 'ADJUSTMENT',
            status: initialStatus,
            companyId: location.company_id,
            branchId: location.branch_id,
            sourceLocationId: location.id,
            destinationLocationId: location.id,
            effectiveAt,
            postedAt: initialStatus === 'POSTED' ? new Date().toISOString() : null,
            reasonCode: payload.reasonCode,
            notes: payload.notes || null,
            idempotencyKey: key,
            requestHash: reqHash,
            createdBy: tenantContext.userId || null,
            submittedBy: payload.submitImmediately ? tenantContext.userId || null : null,
            approvedBy: initialStatus === 'POSTED' ? tenantContext.userId || null : null,
            approvedAt: initialStatus === 'POSTED' ? new Date().toISOString() : null,
            postedBy: initialStatus === 'POSTED' ? tenantContext.userId || null : null
          });

          const insertedLinesByNo = new Map();
          const slots = [];
          for (const line of resolvedLines) {
            const sign = line.input.direction === 'INCREASE' ? 1 : -1;
            const txLine = await repo.insertTransactionLine(client, {
              organizationId: orgId,
              transactionId: txRow.id,
              lineNumber: line.lineNumber,
              productId: line.product.id,
              variantId: line.variant?.id || null,
              sourceLocationId: sign < 0 ? location.id : null,
              destinationLocationId: sign > 0 ? location.id : null,
              enteredQuantity: line.conversion.enteredQuantity,
              enteredUomId: line.conversion.enteredUomId,
              conversionFactor: line.conversion.conversionFactor,
              baseQuantity: line.conversion.baseQuantity,
              baseUomId: line.conversion.baseUomId,
              directionSign: sign,
              unitCost: line.unitCost,
              totalCost: line.totalCost,
              batchNumber: line.batchNumber,
              serialNumbers: line.serials,
              expiryDate: line.expiryDate,
              notes: line.input.notes || null
            });
            insertedLinesByNo.set(line.lineNumber, txLine);

            if (initialStatus === 'POSTED') {
              const moveType = sign > 0 ? 'ADJUSTMENT_IN' : 'ADJUSTMENT_OUT';
              slots.push(...expandLineMovementSlots(line, location.id, sign, moveType));
            }
          }

          if (initialStatus === 'POSTED') {
            const lockedBalancesMap = await lockAllBalancesInOrder(client, orgId, slots);
            for (const slot of slots) {
              const txLine = insertedLinesByNo.get(slot.lineSpec.lineNumber);
              await applyBalanceAndMovementSlot(client, {
                organizationId: orgId,
                transactionId: txRow.id,
                transactionLineId: txLine.id,
                companyId: location.company_id,
                branchId: location.branch_id,
                slot,
                lockedBalancesMap,
                allowNegativeStock: ctx.effectivePolicy.allowNegativeStock,
                effectiveAt,
                createdBy: tenantContext.userId || null
              });
            }
            await repo.disableEngineBalanceWrite(client);
          }

          const freshTx = await repo.findTransactionById(client, orgId, txRow.id);
          const detail = await hydrateTransactionDetail(client, orgId, freshTx);

          await emitInventoryAuditAndOutbox(client, tenantContext, {
            action:
              initialStatus === 'POSTED'
                ? 'INVENTORY_ADJUSTMENT_POSTED'
                : 'INVENTORY_ADJUSTMENT_SUBMITTED',
            entityType: 'INVENTORY_TRANSACTION',
            entityId: txRow.id,
            summary: `${initialStatus === 'POSTED' ? 'Posted' : 'Submitted'} inventory adjustment ${txNumber} (${payload.reasonCode})`,
            newState: { transactionNumber: txNumber, status: initialStatus },
            outboxEventType:
              initialStatus === 'POSTED'
                ? 'inventory.adjustment.posted'
                : 'inventory.adjustment.pending',
            outboxPayload: {
              transactionId: txRow.id,
              transactionNumber: txNumber,
              status: initialStatus
            },
            context
          });

          return { status: 201, body: detail, transactionId: txRow.id };
        }
      );
    });
  });
}

async function decideAdjustment({
  pool,
  tenantContext,
  tenantCache = null,
  transactionId,
  payload,
  context = {}
}) {
  return executeWithDeadlockRetry(async () => {
    const txMeta = await withTenantTransaction(pool, tenantContext, (c) =>
      repo.findTransactionById(c, tenantContext.organizationId, transactionId)
    );
    if (!txMeta) throw new NotFoundError('Inventory adjustment transaction was not found.');

    await assertInventoryPermission({
      pool,
      tenantContext,
      tenantCache,
      permissionCode: PERMISSIONS.INVENTORY_ADJUSTMENT_APPROVE,
      companyId: txMeta.company_id,
      branchId: txMeta.branch_id,
      locationId: txMeta.source_location_id || txMeta.destination_location_id
    });

    return withTenantTransaction(pool, tenantContext, async (client) => {
      const orgId = tenantContext.organizationId;
      const txRow = await repo.findTransactionById(client, orgId, transactionId, {
        forUpdate: true
      });
      if (!txRow) throw new NotFoundError('Inventory adjustment transaction was not found.');
      if (txRow.transaction_type !== 'ADJUSTMENT') {
        throw new BusinessRuleError('Only ADJUSTMENT transactions support approval decisions.');
      }
      if (!['PENDING_APPROVAL', 'DRAFT'].includes(txRow.status)) {
        throw new ConflictError(
          `Adjustment "${txRow.transaction_number}" is already ${txRow.status}.`
        );
      }

      if (
        payload.action === 'APPROVE' &&
        tenantContext.userId &&
        (txRow.created_by === tenantContext.userId || txRow.submitted_by === tenantContext.userId)
      ) {
        await recordAuditEvent(client, tenantContext, {
          action: 'INVENTORY_ADJUSTMENT_SOD_BLOCKED',
          entityType: 'INVENTORY_TRANSACTION',
          entityId: txRow.id,
          outcome: AUDIT_OUTCOMES.DENIED,
          module: 'inventory',
          summary: `Blocked self-approval on adjustment ${txRow.transaction_number} (SOD_INVENTORY_ADJUST_APPROVAL)`,
          metadata: { actorUserId: tenantContext.userId },
          ipAddress: context.ip || null
        });
        throw new ForbiddenError(
          'Separation of Duties violation (SOD_INVENTORY_ADJUST_APPROVAL): creator cannot self-approve inventory adjustment.'
        );
      }

      if (payload.action === 'REJECT') {
        await repo.updateAdjustmentApprovalState(client, {
          organizationId: orgId,
          transactionId: txRow.id,
          status: 'REJECTED',
          rejectedBy: tenantContext.userId || null,
          rejectionReason: payload.reason || 'Adjustment rejected by approver'
        });

        await emitInventoryAuditAndOutbox(client, tenantContext, {
          action: 'INVENTORY_ADJUSTMENT_REJECTED',
          entityType: 'INVENTORY_TRANSACTION',
          entityId: txRow.id,
          summary: `Rejected inventory adjustment ${txRow.transaction_number}`,
          metadata: { reason: payload.reason || null },
          context
        });

        const fresh = await repo.findTransactionById(client, orgId, txRow.id);
        return hydrateTransactionDetail(client, orgId, fresh);
      }

      const locationId = txRow.source_location_id || txRow.destination_location_id;
      const location = await assertLocationActive(client, orgId, locationId, 'Adjustment location');
      const ctx = await loadPolicyAndCalendarContext(client, orgId, location);
      const effectiveAt = domain.assertPostingDatePermitted({
        effectiveAt: txRow.effective_at,
        policy: ctx.effectivePolicy,
        periodLocks: ctx.periodLocks,
        fiscalYears: ctx.fiscalYears,
        scopeContext: {
          companyId: location.company_id,
          branchId: location.branch_id,
          locationId: location.id
        }
      });

      const txLines = await repo.listTransactionLines(client, orgId, txRow.id);
      const slots = [];
      for (const tl of txLines) {
        const product = await repo.findProductById(client, orgId, tl.product_id);
        const variant = tl.variant_id
          ? await repo.findVariantById(client, orgId, tl.variant_id, product.id)
          : null;
        const moveType = tl.direction_sign > 0 ? 'ADJUSTMENT_IN' : 'ADJUSTMENT_OUT';
        const lineSpec = {
          lineNumber: tl.line_number,
          txLineId: tl.id,
          product,
          variant,
          conversion: {
            enteredQuantity: tl.entered_quantity,
            enteredUomId: tl.entered_uom_id,
            conversionFactor: tl.conversion_factor,
            baseQuantity: tl.base_quantity,
            baseUomId: tl.base_uom_id
          },
          serials: Array.isArray(tl.serial_numbers) ? tl.serial_numbers : [],
          batchNumber: tl.batch_number || null,
          expiryDate: tl.expiry_date || null,
          unitCost: tl.unit_cost
        };
        slots.push(
          ...expandLineMovementSlots(lineSpec, location.id, Number(tl.direction_sign), moveType)
        );
      }

      const lockedBalancesMap = await lockAllBalancesInOrder(client, orgId, slots);
      for (const slot of slots) {
        await applyBalanceAndMovementSlot(client, {
          organizationId: orgId,
          transactionId: txRow.id,
          transactionLineId: slot.lineSpec.txLineId,
          companyId: location.company_id,
          branchId: location.branch_id,
          slot,
          lockedBalancesMap,
          allowNegativeStock: ctx.effectivePolicy.allowNegativeStock,
          effectiveAt,
          createdBy: tenantContext.userId || null
        });
      }

      await repo.disableEngineBalanceWrite(client);
      await repo.updateAdjustmentApprovalState(client, {
        organizationId: orgId,
        transactionId: txRow.id,
        status: 'POSTED',
        approvedBy: tenantContext.userId || null
      });

      await emitInventoryAuditAndOutbox(client, tenantContext, {
        action: 'INVENTORY_ADJUSTMENT_APPROVED_POSTED',
        entityType: 'INVENTORY_TRANSACTION',
        entityId: txRow.id,
        summary: `Approved and posted inventory adjustment ${txRow.transaction_number}`,
        outboxEventType: 'inventory.adjustment.posted',
        outboxPayload: { transactionId: txRow.id, transactionNumber: txRow.transaction_number },
        context
      });

      const fresh = await repo.findTransactionById(client, orgId, txRow.id);
      return hydrateTransactionDetail(client, orgId, fresh);
    });
  });
}

async function reverseTransaction({
  pool,
  tenantContext,
  tenantCache = null,
  transactionId,
  payload,
  idempotencyKey = null,
  context = {}
}) {
  return executeWithDeadlockRetry(async () => {
    const txMeta = await withTenantTransaction(pool, tenantContext, (c) =>
      repo.findTransactionById(c, tenantContext.organizationId, transactionId)
    );
    if (!txMeta) throw new NotFoundError('Transaction to reverse was not found.');

    await assertInventoryPermission({
      pool,
      tenantContext,
      tenantCache,
      permissionCode: PERMISSIONS.INVENTORY_TRANSACTIONS_REVERSE,
      companyId: txMeta.company_id,
      branchId: txMeta.branch_id,
      locationId: txMeta.source_location_id || txMeta.destination_location_id
    });

    return withTenantTransaction(pool, tenantContext, async (client) => {
      const orgId = tenantContext.organizationId;
      const effectiveKey = payload.idempotencyKey || idempotencyKey || null;

      return runWithIdempotency(
        client,
        orgId,
        `REVERSAL:${transactionId}`,
        effectiveKey,
        payload,
        async (key, reqHash) => {
          const origTx = await repo.findTransactionById(client, orgId, transactionId, {
            forUpdate: true
          });
          if (!origTx) throw new NotFoundError('Transaction to reverse was not found.');
          if (origTx.transaction_type === 'REVERSAL') {
            throw new BusinessRuleError('Reversal transactions cannot be reversed again.');
          }
          if (origTx.status === 'REVERSED') {
            throw new ConflictError(
              `Transaction "${origTx.transaction_number}" has already been reversed.`
            );
          }
          if (origTx.status !== 'POSTED') {
            throw new BusinessRuleError(
              `Only POSTED transactions can be reversed (current status: ${origTx.status}).`
            );
          }

          const origMovements = await repo.listMovementsByTransaction(client, orgId, origTx.id);
          if (origMovements.length === 0) {
            throw new BusinessRuleError('Original transaction has no ledger movements to reverse.');
          }

          const primaryLocId = origTx.source_location_id || origTx.destination_location_id;
          const primaryLocation = primaryLocId
            ? await assertLocationActive(client, orgId, primaryLocId, 'Location')
            : null;
          const ctx = await loadPolicyAndCalendarContext(client, orgId, primaryLocation);
          const effectiveAt = domain.assertPostingDatePermitted({
            effectiveAt: payload.effectiveAt,
            policy: ctx.effectivePolicy,
            periodLocks: ctx.periodLocks,
            fiscalYears: ctx.fiscalYears,
            isReversal: true,
            scopeContext: {
              companyId: origTx.company_id,
              branchId: origTx.branch_id,
              locationId: primaryLocId
            }
          });

          const contraSlots = origMovements.map((m) => {
            const origDelta = toDecimal(m.quantity_delta);
            const contraSign = origDelta.gt(0) ? -1 : 1;
            return {
              origMovement: m,
              lineSpec: { product: { id: m.product_id, sku: m.sku } },
              locationId: m.location_id,
              productId: m.product_id,
              variantId: m.variant_id || null,
              trackingKey: m.tracking_key,
              batchNumber: m.batch_number || null,
              serialNumber: m.serial_number || null,
              expiryDate: m.expiry_date || null,
              enteredQuantity: formatQuantity(origDelta.abs()),
              enteredUomId: m.base_uom_id,
              conversionFactor: '1.000000',
              baseUomId: m.base_uom_id,
              baseQuantity: formatQuantity(origDelta.abs()),
              directionSign: contraSign,
              movementType: 'REVERSAL',
              unitCost: m.unit_cost
            };
          });

          const lockedBalancesMap = await lockAllBalancesInOrder(client, orgId, contraSlots);
          const revNumber = await repo.allocateSequenceNumber(client, orgId, 'REVERSAL', 'REV');

          const revTx = await repo.insertTransaction(client, {
            organizationId: orgId,
            transactionNumber: revNumber,
            transactionType: 'REVERSAL',
            status: 'POSTED',
            companyId: origTx.company_id,
            branchId: origTx.branch_id,
            sourceLocationId: origTx.destination_location_id,
            destinationLocationId: origTx.source_location_id,
            effectiveAt,
            postedAt: new Date().toISOString(),
            referenceType: 'INVENTORY_TRANSACTION',
            referenceId: origTx.id,
            referenceCode: origTx.transaction_number,
            reasonCode: 'REVERSAL',
            reversalReason: payload.reason,
            notes: payload.reason,
            idempotencyKey: key,
            requestHash: reqHash,
            reversedTransactionId: origTx.id,
            createdBy: tenantContext.userId || null,
            postedBy: tenantContext.userId || null
          });

          for (let idx = 0; idx < contraSlots.length; idx++) {
            const slot = contraSlots[idx];
            const txLine = await repo.insertTransactionLine(client, {
              organizationId: orgId,
              transactionId: revTx.id,
              lineNumber: idx + 1,
              productId: slot.productId,
              variantId: slot.variantId,
              sourceLocationId: slot.directionSign < 0 ? slot.locationId : null,
              destinationLocationId: slot.directionSign > 0 ? slot.locationId : null,
              enteredQuantity: slot.enteredQuantity,
              enteredUomId: slot.enteredUomId,
              conversionFactor: slot.conversionFactor,
              baseQuantity: slot.baseQuantity,
              baseUomId: slot.baseUomId,
              directionSign: slot.directionSign,
              unitCost: slot.unitCost,
              totalCost: formatMoney(toDecimal(slot.baseQuantity).times(toDecimal(slot.unitCost))),
              batchNumber: slot.batchNumber,
              expiryDate: slot.expiryDate
            });

            await applyBalanceAndMovementSlot(client, {
              organizationId: orgId,
              transactionId: revTx.id,
              transactionLineId: txLine.id,
              companyId: slot.origMovement.company_id,
              branchId: slot.origMovement.branch_id,
              slot,
              lockedBalancesMap,
              allowNegativeStock: ctx.effectivePolicy.allowNegativeStock,
              effectiveAt,
              overrideUnitCost: slot.unitCost,
              reversedMovementId: slot.origMovement.id,
              createdBy: tenantContext.userId || null
            });
          }

          await repo.disableEngineBalanceWrite(client);
          await repo.markMovementsReversed(client, orgId, origTx.id);
          await repo.markTransactionReversed(client, orgId, origTx.id, revTx.id);

          const freshRev = await repo.findTransactionById(client, orgId, revTx.id);
          const detail = await hydrateTransactionDetail(client, orgId, freshRev);

          await emitInventoryAuditAndOutbox(client, tenantContext, {
            action: 'INVENTORY_TRANSACTION_REVERSED',
            entityType: 'INVENTORY_TRANSACTION',
            entityId: origTx.id,
            summary: `Reversed transaction ${origTx.transaction_number} via contra ${revNumber}`,
            previousState: { status: 'POSTED' },
            newState: { status: 'REVERSED', reversedByTransactionId: revTx.id },
            metadata: { reason: payload.reason },
            outboxEventType: 'inventory.transaction.reversed',
            outboxPayload: {
              originalTransactionId: origTx.id,
              reversalTransactionId: revTx.id,
              reversalNumber: revNumber
            },
            context
          });

          return { status: 201, body: detail, transactionId: revTx.id };
        }
      );
    });
  });
}

async function createReservationInTx(
  client,
  tenantContext,
  { payload, idempotencyKey = null, context = {} }
) {
  const orgId = tenantContext.organizationId;
  const effectiveKey = payload.idempotencyKey || idempotencyKey || null;

  return runWithIdempotency(
    client,
    orgId,
    'RESERVATION',
    effectiveKey,
    payload,
    async (key, reqHash) => {
      const location = await assertLocationActive(
        client,
        orgId,
        payload.locationId,
        'Reservation location'
      );
      const ctx = await loadPolicyAndCalendarContext(client, orgId, location);
      const product = await repo.findProductById(client, orgId, payload.productId);
      domain.assertProductStockEligible(product, payload, ctx.effectivePolicy);

      let variant = null;
      if (payload.variantId) {
        variant = await repo.findVariantById(client, orgId, payload.variantId, product.id);
        if (!variant) throw new NotFoundError('Variant not found for product.');
      }

      const enteredUomId = payload.uomId || product.default_uom_id;
      const conversion = domain.resolveUomConversion({
        enteredQuantity: payload.quantity,
        enteredUomId,
        productBaseUomId: product.default_uom_id,
        conversions: ctx.conversions
      });

      const trackingKey = domain.resolveTrackingKey({
        batchNumber: payload.batchNumber || null
      });
      const lockedBalance = await repo.ensureAndLockBalance(client, {
        organizationId: orgId,
        locationId: location.id,
        productId: product.id,
        variantId: variant?.id || null,
        trackingKey,
        batchNumber: payload.batchNumber || null,
        baseUomId: product.default_uom_id
      });

      const availDec = toDecimal(lockedBalance.on_hand_qty).minus(
        toDecimal(lockedBalance.reserved_qty)
      );
      const reqDec = toDecimal(conversion.baseQuantity);
      if (availDec.lt(reqDec)) {
        await repo.disableEngineBalanceWrite(client);
        throw new BusinessRuleError(
          `Insufficient available stock to reserve "${product.sku}": requested ${conversion.baseQuantity}, available ${formatQuantity(availDec)}.`
        );
      }

      if (!payload.allowQualityHoldOverride) {
        try {
          await assertNoActiveQualityHoldInTx(client, orgId, {
            locationId: location.id,
            productId: product.id,
            batchNumber: payload.batchNumber || null,
            requestedQty: conversion.baseQuantity,
            availableQty: formatQuantity(availDec)
          });
        } catch (err) {
          await repo.disableEngineBalanceWrite(client);
          throw err;
        }
      }

      const nextReserved = formatQuantity(toDecimal(lockedBalance.reserved_qty).plus(reqDec));
      await repo.updateLockedBalance(client, {
        organizationId: orgId,
        balanceId: lockedBalance.id,
        onHandQty: lockedBalance.on_hand_qty,
        reservedQty: nextReserved,
        valuationCost: lockedBalance.valuation_cost
      });
      await repo.disableEngineBalanceWrite(client);

      const resNumber = await repo.allocateSequenceNumber(client, orgId, 'RESERVATION', 'RES');
      const createdRes = await repo.insertReservation(client, {
        organizationId: orgId,
        reservationNumber: resNumber,
        locationId: location.id,
        productId: product.id,
        variantId: variant?.id || null,
        trackingKey,
        enteredQuantity: conversion.enteredQuantity,
        enteredUomId: conversion.enteredUomId,
        conversionFactor: conversion.conversionFactor,
        baseUomId: conversion.baseUomId,
        reservedBaseQty: conversion.baseQuantity,
        referenceType: payload.referenceType || null,
        referenceId: payload.referenceId || null,
        referenceCode: payload.referenceCode || null,
        expiresAt: payload.expiresAt || null,
        notes: payload.notes || null,
        idempotencyKey: key,
        requestHash: reqHash,
        createdBy: tenantContext.userId || null
      });

      const hydrated = await repo.findReservationById(client, orgId, createdRes.id);
      const body = domain.serializeReservation(hydrated);

      await emitInventoryAuditAndOutbox(client, tenantContext, {
        action: 'INVENTORY_RESERVATION_CREATED',
        entityType: 'INVENTORY_RESERVATION',
        entityId: createdRes.id,
        summary: `Reserved ${conversion.baseQuantity} base units of "${product.sku}" at "${location.code}"`,
        newState: body,
        outboxEventType: 'inventory.reservation.created',
        outboxPayload: { reservationId: createdRes.id, reservationNumber: resNumber },
        context
      });

      return { status: 201, body, reservationId: createdRes.id };
    }
  );
}

async function createReservation({
  pool,
  tenantContext,
  tenantCache = null,
  payload,
  idempotencyKey = null,
  context = {}
}) {
  return executeWithDeadlockRetry(async () => {
    const locMeta = await withTenantTransaction(pool, tenantContext, (c) =>
      repo.findLocationById(c, tenantContext.organizationId, payload.locationId)
    );
    if (!locMeta) throw new NotFoundError('Reservation location was not found.');

    await assertInventoryPermission({
      pool,
      tenantContext,
      tenantCache,
      permissionCode: PERMISSIONS.INVENTORY_RESERVATIONS_MANAGE,
      companyId: locMeta.company_id,
      branchId: locMeta.branch_id,
      locationId: locMeta.id
    });

    return withTenantTransaction(pool, tenantContext, (client) =>
      createReservationInTx(client, tenantContext, { payload, idempotencyKey, context })
    );
  });
}

async function releaseReservationInTx(
  client,
  tenantContext,
  { reservationId, payload = {}, context = {} }
) {
  const orgId = tenantContext.organizationId;
  const resRow = await repo.findReservationById(client, orgId, reservationId, {
    forUpdate: true
  });
  if (!resRow) throw new NotFoundError('Stock reservation was not found.');
  if (!['ACTIVE', 'PARTIALLY_FULFILLED'].includes(resRow.status)) {
    throw new ConflictError(
      `Reservation "${resRow.reservation_number}" is already ${resRow.status}.`
    );
  }

  const remainingDec = toDecimal(resRow.reserved_base_qty)
    .minus(toDecimal(resRow.fulfilled_base_qty || '0'))
    .minus(toDecimal(resRow.released_base_qty || '0'));

  let releaseDec = remainingDec;
  if (payload.quantity) {
    const conversions = await repo.listUomConversionsForOrg(client, orgId);
    const conv = domain.resolveUomConversion({
      enteredQuantity: payload.quantity,
      enteredUomId: payload.uomId || resRow.base_uom_id,
      productBaseUomId: resRow.base_uom_id,
      conversions
    });
    releaseDec = toDecimal(conv.baseQuantity);
  }

  if (releaseDec.lte(0) || releaseDec.gt(remainingDec)) {
    throw new BusinessRuleError(
      `Release quantity must be between 0.0001 and remaining (${formatQuantity(remainingDec)}).`
    );
  }

  const lockedBalance = await repo.ensureAndLockBalance(client, {
    organizationId: orgId,
    locationId: resRow.location_id,
    productId: resRow.product_id,
    variantId: resRow.variant_id || null,
    trackingKey: resRow.tracking_key,
    baseUomId: resRow.base_uom_id
  });

  const nextReservedOnBal = formatQuantity(toDecimal(lockedBalance.reserved_qty).minus(releaseDec));
  if (toDecimal(nextReservedOnBal).lt(0)) {
    await repo.disableEngineBalanceWrite(client);
    throw new BusinessRuleError('Reserved balance invariant cannot drop below zero.');
  }

  await repo.updateLockedBalance(client, {
    organizationId: orgId,
    balanceId: lockedBalance.id,
    onHandQty: lockedBalance.on_hand_qty,
    reservedQty: nextReservedOnBal,
    valuationCost: lockedBalance.valuation_cost
  });
  await repo.disableEngineBalanceWrite(client);

  const nextReleased = formatQuantity(toDecimal(resRow.released_base_qty || '0').plus(releaseDec));
  const nextRemaining = remainingDec.minus(releaseDec);
  const nextStatus = nextRemaining.eq(0)
    ? toDecimal(resRow.fulfilled_base_qty || '0').gt(0)
      ? 'PARTIALLY_FULFILLED'
      : 'RELEASED'
    : resRow.status;

  // Mark RELEASED cleanly once zero remaining commitment exists unless already fulfilled
  const finalStatus = nextRemaining.eq(0) ? 'RELEASED' : nextStatus;
  await repo.updateReservationProgress(client, {
    organizationId: orgId,
    reservationId: resRow.id,
    fulfilledBaseQty: resRow.fulfilled_base_qty || '0.0000',
    releasedBaseQty: nextReleased,
    status: finalStatus,
    updatedBy: tenantContext.userId || null
  });

  const fresh = await repo.findReservationById(client, orgId, resRow.id);
  const body = domain.serializeReservation(fresh);

  await emitInventoryAuditAndOutbox(client, tenantContext, {
    action: 'INVENTORY_RESERVATION_RELEASED',
    entityType: 'INVENTORY_RESERVATION',
    entityId: resRow.id,
    summary: `Released ${formatQuantity(releaseDec)} units from reservation ${resRow.reservation_number}`,
    newState: body,
    metadata: { reason: payload.reason || null },
    context
  });

  return body;
}

async function releaseReservation({
  pool,
  tenantContext,
  tenantCache = null,
  reservationId,
  payload = {},
  context = {}
}) {
  return executeWithDeadlockRetry(async () => {
    const resMeta = await withTenantTransaction(pool, tenantContext, (c) =>
      repo.findReservationById(c, tenantContext.organizationId, reservationId)
    );
    if (!resMeta) throw new NotFoundError('Stock reservation was not found.');

    const locMeta = await withTenantTransaction(pool, tenantContext, (c) =>
      repo.findLocationById(c, tenantContext.organizationId, resMeta.location_id)
    );
    await assertInventoryPermission({
      pool,
      tenantContext,
      tenantCache,
      permissionCode: PERMISSIONS.INVENTORY_RESERVATIONS_MANAGE,
      companyId: locMeta?.company_id,
      branchId: locMeta?.branch_id,
      locationId: resMeta.location_id
    });

    return withTenantTransaction(pool, tenantContext, (client) =>
      releaseReservationInTx(client, tenantContext, { reservationId, payload, context })
    );
  });
}

async function fulfillReservation({
  pool,
  tenantContext,
  tenantCache = null,
  reservationId,
  payload = {},
  idempotencyKey = null,
  context = {}
}) {
  const resMeta = await withTenantTransaction(pool, tenantContext, (c) =>
    repo.findReservationById(c, tenantContext.organizationId, reservationId)
  );
  if (!resMeta) throw new NotFoundError('Stock reservation was not found.');

  const remaining = formatQuantity(
    toDecimal(resMeta.reserved_base_qty)
      .minus(toDecimal(resMeta.fulfilled_base_qty || '0'))
      .minus(toDecimal(resMeta.released_base_qty || '0'))
  );
  if (toDecimal(remaining).lte(0) || !['ACTIVE', 'PARTIALLY_FULFILLED'].includes(resMeta.status)) {
    throw new ConflictError(
      `Reservation "${resMeta.reservation_number}" has no remaining open quantity.`
    );
  }

  const issuePayload = {
    sourceLocationId: resMeta.location_id,
    effectiveAt: payload.effectiveAt,
    referenceType: resMeta.reference_type || 'INVENTORY_RESERVATION',
    referenceId: resMeta.reference_id || resMeta.id,
    referenceCode: resMeta.reference_code || resMeta.reservation_number,
    reasonCode: 'RESERVATION_FULFILLMENT',
    notes: payload.notes || `Fulfillment for reservation ${resMeta.reservation_number}`,
    idempotencyKey: payload.idempotencyKey || idempotencyKey || null,
    lines: [
      {
        productId: resMeta.product_id,
        variantId: resMeta.variant_id || null,
        uomId: payload.quantity ? payload.uomId || resMeta.base_uom_id : resMeta.base_uom_id,
        quantity: payload.quantity || remaining,
        reservationId: resMeta.id
      }
    ]
  };

  return postIssue({
    pool,
    tenantContext,
    tenantCache,
    payload: issuePayload,
    idempotencyKey: issuePayload.idempotencyKey,
    context
  });
}

async function listBalances({ pool, tenantContext, tenantCache = null, query = {} }) {
  await assertInventoryPermission({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.INVENTORY_STOCK_VIEW
  });
  const pagination = parsePaginationQuery(query);
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const { rows, totalItems } = await repo.listBalances(client, tenantContext.organizationId, {
      ...query,
      page: pagination.page,
      pageSize: pagination.pageSize
    });
    return {
      items: rows.map(domain.serializeBalance),
      meta: buildPaginationMeta(pagination, totalItems)
    };
  });
}

async function listMovements({ pool, tenantContext, tenantCache = null, query = {} }) {
  await assertInventoryPermission({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.INVENTORY_STOCK_VIEW
  });
  const pagination = parsePaginationQuery(query);
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const { rows, totalItems } = await repo.listMovements(client, tenantContext.organizationId, {
      ...query,
      page: pagination.page,
      pageSize: pagination.pageSize
    });
    return {
      items: rows.map(domain.serializeMovement),
      meta: buildPaginationMeta(pagination, totalItems)
    };
  });
}

async function listTransactions({ pool, tenantContext, tenantCache = null, query = {} }) {
  await assertInventoryPermission({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.INVENTORY_STOCK_VIEW
  });
  const pagination = parsePaginationQuery(query);
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const { rows, totalItems } = await repo.listTransactions(client, tenantContext.organizationId, {
      ...query,
      page: pagination.page,
      pageSize: pagination.pageSize
    });
    return {
      items: rows.map((row) => domain.serializeTransaction(row)),
      meta: buildPaginationMeta(pagination, totalItems)
    };
  });
}

async function getTransactionById({ pool, tenantContext, tenantCache = null, transactionId }) {
  await assertInventoryPermission({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.INVENTORY_STOCK_VIEW
  });
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const row = await repo.findTransactionById(client, tenantContext.organizationId, transactionId);
    if (!row) throw new NotFoundError('Inventory transaction was not found.');
    return hydrateTransactionDetail(client, tenantContext.organizationId, row);
  });
}

async function listReservations({ pool, tenantContext, tenantCache = null, query = {} }) {
  await assertInventoryPermission({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.INVENTORY_STOCK_VIEW
  });
  const pagination = parsePaginationQuery(query);
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const { rows, totalItems } = await repo.listReservations(client, tenantContext.organizationId, {
      ...query,
      page: pagination.page,
      pageSize: pagination.pageSize
    });
    return {
      items: rows.map(domain.serializeReservation),
      meta: buildPaginationMeta(pagination, totalItems)
    };
  });
}

async function inspectPolicies({ pool, tenantContext, tenantCache = null, query = {} }) {
  await assertInventoryPermission({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.INVENTORY_STOCK_VIEW
  });
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const location = query.locationId
      ? await repo.findLocationById(client, orgId, query.locationId)
      : null;
    const scopedPolicies = await repo.listPolicies(client, orgId);
    const configAllowNegative = await repo.getConfigAllowNegativeStock(
      client,
      orgId,
      location?.company_id || tenantContext.companyId || null,
      location?.branch_id || tenantContext.branchId || null
    );
    const effective = domain.resolveEffectiveInventoryPolicy({
      scopedPolicies,
      configAllowNegativeStock: configAllowNegative,
      companyId: location?.company_id || tenantContext.companyId || null,
      branchId: location?.branch_id || tenantContext.branchId || null,
      locationId: location?.id || null
    });
    const periodLocks = await repo.listPeriodLocks(client, orgId);

    return {
      effectivePolicy: effective,
      policies: scopedPolicies.map(domain.serializePolicy),
      periodLocks: periodLocks.map(domain.serializePeriodLock)
    };
  });
}

async function upsertPolicy({ pool, tenantContext, tenantCache = null, payload, context = {} }) {
  await assertInventoryPermission({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.INVENTORY_POLICIES_MANAGE,
    companyId: payload.scopeType === 'COMPANY' ? payload.scopeId : null,
    branchId: payload.scopeType === 'BRANCH' ? payload.scopeId : null,
    locationId: payload.scopeType === 'LOCATION' ? payload.scopeId : null
  });

  return withTenantTransaction(pool, tenantContext, async (client) => {
    const row = await repo.upsertPolicy(client, {
      organizationId: tenantContext.organizationId,
      scopeType: payload.scopeType,
      scopeId: payload.scopeId || null,
      allowNegativeStock: payload.allowNegativeStock,
      allowBackdating: payload.allowBackdating,
      maxBackdateDays: payload.maxBackdateDays ?? null,
      allowFuturePosting: payload.allowFuturePosting,
      requireAdjustmentApproval: payload.requireAdjustmentApproval,
      strictPeriodLock: payload.strictPeriodLock,
      defaultAllowFractional: payload.defaultAllowFractional,
      updatedBy: tenantContext.userId || null
    });
    const body = domain.serializePolicy(row);

    await emitInventoryAuditAndOutbox(client, tenantContext, {
      action: 'INVENTORY_POLICY_UPSERTED',
      entityType: 'INVENTORY_POLICY',
      entityId: row.id,
      summary: `Updated inventory policy (${payload.scopeType})`,
      newState: body,
      context
    });

    return body;
  });
}

async function createPeriodLock({
  pool,
  tenantContext,
  tenantCache = null,
  payload,
  context = {}
}) {
  await assertInventoryPermission({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.INVENTORY_POLICIES_MANAGE,
    companyId: payload.scopeType === 'COMPANY' ? payload.scopeId : null,
    branchId: payload.scopeType === 'BRANCH' ? payload.scopeId : null,
    locationId: payload.scopeType === 'LOCATION' ? payload.scopeId : null
  });

  return withTenantTransaction(pool, tenantContext, async (client) => {
    const row = await repo.createPeriodLock(client, {
      organizationId: tenantContext.organizationId,
      scopeType: payload.scopeType,
      scopeId: payload.scopeId || null,
      periodName: payload.periodName,
      startDate: payload.startDate,
      endDate: payload.endDate,
      lockStatus: payload.lockStatus,
      allowReversalIntoLocked: payload.allowReversalIntoLocked,
      reason: payload.reason || null,
      lockedBy: tenantContext.userId || null
    });
    const body = domain.serializePeriodLock(row);

    await emitInventoryAuditAndOutbox(client, tenantContext, {
      action: 'INVENTORY_PERIOD_LOCK_CREATED',
      entityType: 'INVENTORY_PERIOD_LOCK',
      entityId: row.id,
      summary: `Created inventory period lock "${payload.periodName}" (${payload.startDate}..${payload.endDate}: ${payload.lockStatus})`,
      newState: body,
      context
    });

    return body;
  });
}

async function updatePeriodLockStatus({
  pool,
  tenantContext,
  tenantCache = null,
  lockId,
  payload,
  context = {}
}) {
  await assertInventoryPermission({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.INVENTORY_POLICIES_MANAGE
  });

  return withTenantTransaction(pool, tenantContext, async (client) => {
    const existing = await repo.findPeriodLockById(client, tenantContext.organizationId, lockId);
    if (!existing) throw new NotFoundError('Inventory period lock was not found.');

    const updated = await repo.updatePeriodLockStatus(client, {
      organizationId: tenantContext.organizationId,
      lockId,
      lockStatus: payload.lockStatus,
      allowReversalIntoLocked: payload.allowReversalIntoLocked,
      reason: payload.reason
    });
    const body = domain.serializePeriodLock(updated);

    await emitInventoryAuditAndOutbox(client, tenantContext, {
      action: 'INVENTORY_PERIOD_LOCK_UPDATED',
      entityType: 'INVENTORY_PERIOD_LOCK',
      entityId: lockId,
      summary: `Changed inventory period lock "${existing.period_name}" -> ${payload.lockStatus}`,
      previousState: domain.serializePeriodLock(existing),
      newState: body,
      context
    });

    return body;
  });
}

async function reconcileInventoryInTx(
  client,
  tenantContext,
  { repairBalances = false, context = {} } = {}
) {
  const orgId = tenantContext.organizationId;
  const { balances, movementAggs, reservationAggs } = await repo.computeReconciliationSnapshot(
    client,
    orgId
  );

  const moveMap = new Map();
  for (const m of movementAggs) {
    moveMap.set(
      `${m.location_id}|${m.product_id}|${m.variant_key}|${m.tracking_key}`,
      formatQuantity(m.expected_on_hand)
    );
  }

  const resMap = new Map();
  for (const r of reservationAggs) {
    resMap.set(
      `${r.location_id}|${r.product_id}|${r.variant_key}|${r.tracking_key}`,
      formatQuantity(r.expected_reserved)
    );
  }

  const discrepancies = [];
  for (const b of balances) {
    const k = `${b.location_id}|${b.product_id}|${b.variant_id || domain.ZERO_UUID}|${b.tracking_key}`;
    const expectedOnHand = moveMap.get(k) || '0.0000';
    const expectedReserved = resMap.get(k) || '0.0000';
    const actualOnHand = formatQuantity(b.on_hand_qty);
    const actualReserved = formatQuantity(b.reserved_qty);

    if (actualOnHand !== expectedOnHand || actualReserved !== expectedReserved) {
      discrepancies.push({
        balanceId: b.id,
        locationId: b.location_id,
        locationCode: b.location_code,
        productId: b.product_id,
        sku: b.sku,
        trackingKey: b.tracking_key,
        actualOnHand,
        expectedOnHand,
        actualReserved,
        expectedReserved
      });

      if (repairBalances) {
        await repo.updateLockedBalance(client, {
          organizationId: orgId,
          balanceId: b.id,
          onHandQty: expectedOnHand,
          reservedQty: expectedReserved,
          valuationCost: b.valuation_cost
        });
      }
    }
  }

  if (repairBalances) {
    await repo.disableEngineBalanceWrite(client);
  }

  const runStatus =
    discrepancies.length === 0 ? 'MATCHED' : repairBalances ? 'REPAIRED' : 'DISCREPANCY_FOUND';
  const runRow = await repo.insertReconciliationRun(client, {
    organizationId: orgId,
    status: runStatus,
    totalBalancesChecked: balances.length,
    discrepancyCount: discrepancies.length,
    discrepanciesJson: discrepancies,
    repaired: Boolean(repairBalances && discrepancies.length > 0),
    executedBy: tenantContext.userId || null
  });

  const body = domain.serializeReconciliationRun(runRow);
  await emitInventoryAuditAndOutbox(client, tenantContext, {
    action: 'INVENTORY_RECONCILIATION_EXECUTED',
    entityType: 'INVENTORY_RECONCILIATION',
    entityId: runRow.id,
    summary: `Inventory reconciliation (${runStatus}): checked ${balances.length} balance(s), ${discrepancies.length} discrepancy(ies)`,
    newState: body,
    context
  });

  return body;
}

async function reconcileInventory({
  pool,
  tenantContext,
  tenantCache = null,
  payload = {},
  context = {}
}) {
  await assertInventoryPermission({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.INVENTORY_RECONCILE_EXECUTE
  });

  return withTenantTransaction(pool, tenantContext, (client) =>
    reconcileInventoryInTx(client, tenantContext, {
      repairBalances: Boolean(payload.repairBalances),
      context
    })
  );
}

async function listReconciliationRuns({ pool, tenantContext, tenantCache = null }) {
  await assertInventoryPermission({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.INVENTORY_STOCK_VIEW
  });
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const rows = await repo.listReconciliationRuns(client, tenantContext.organizationId);
    return { items: rows.map(domain.serializeReconciliationRun) };
  });
}

module.exports = {
  postReceipt,
  postReceiptInTx,
  postIssue,
  postIssueInTx,
  postTransfer,
  postTransferInTx,
  createAdjustment,
  decideAdjustment,
  reverseTransaction,
  createReservation,
  createReservationInTx,
  releaseReservation,
  releaseReservationInTx,
  fulfillReservation,
  listBalances,
  listMovements,
  listTransactions,
  getTransactionById,
  listReservations,
  inspectPolicies,
  upsertPolicy,
  createPeriodLock,
  updatePeriodLockStatus,
  reconcileInventory,
  reconcileInventoryInTx,
  listReconciliationRuns
};
