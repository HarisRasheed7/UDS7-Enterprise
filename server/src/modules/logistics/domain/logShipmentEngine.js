'use strict';

const Decimal = require('decimal.js');
const { AppError } = require('../../../utils/errors');
const { ERROR_CODES, HTTP_STATUS } = require('@platform/shared');

function toDec(val, fallback = '0') {
  if (val === null || val === undefined || val === '') return new Decimal(fallback);
  return new Decimal(String(val));
}

function fmt4(val) {
  return new Decimal(val).toDecimalPlaces(4, Decimal.ROUND_HALF_UP).toFixed(4);
}

function assertVersionMatch(currentVersion, expectedVersion, entityName = 'shipment record') {
  if (expectedVersion === undefined || expectedVersion === null) return;
  if (Number(currentVersion) !== Number(expectedVersion)) {
    throw new AppError({
      statusCode: HTTP_STATUS.CONFLICT,
      code: ERROR_CODES.CONFLICT,
      message: `Stale version on ${entityName}: expected v${expectedVersion}, found v${currentVersion}.`
    });
  }
}

function resolveShippingChargePkr({ explicitChargePkr, carrier = null, route = null }) {
  if (explicitChargePkr !== undefined && explicitChargePkr !== null) {
    return fmt4(explicitChargePkr);
  }
  const carrierCharge = toDec(carrier?.default_charge_pkr || 0);
  const routeCharge = toDec(route?.base_rate_pkr || 0);
  return fmt4(carrierCharge.plus(routeCharge));
}

function buildTrackingUrl(template, trackingNumber) {
  if (!template || !trackingNumber) return null;
  if (template.includes('{trackingNumber}')) {
    return template.replace('{trackingNumber}', encodeURIComponent(trackingNumber));
  }
  return `${template}${encodeURIComponent(trackingNumber)}`;
}

function planPickPackLines({ shipment, stage, existingLines, requestedLines }) {
  if (stage === 'PICKING' && !['DRAFT', 'PICKING'].includes(shipment.status)) {
    throw new AppError({
      statusCode: HTTP_STATUS.CONFLICT,
      code: ERROR_CODES.INVALID_STATE_TRANSITION,
      message: `Cannot move shipment ${shipment.shipment_number} to PICKING from '${shipment.status}'.`
    });
  }
  if (stage === 'PACKED' && !['DRAFT', 'PICKING', 'PACKED'].includes(shipment.status)) {
    throw new AppError({
      statusCode: HTTP_STATUS.CONFLICT,
      code: ERROR_CODES.INVALID_STATE_TRANSITION,
      message: `Cannot move shipment ${shipment.shipment_number} to PACKED from '${shipment.status}'.`
    });
  }

  const lineById = new Map(existingLines.map((l) => [l.id, l]));
  const updates = [];

  for (const req of requestedLines) {
    const line = lineById.get(req.lineId);
    if (!line) {
      throw new AppError({
        statusCode: HTTP_STATUS.NOT_FOUND,
        code: ERROR_CODES.NOT_FOUND,
        message: `Shipment line '${req.lineId}' was not found on ${shipment.shipment_number}.`
      });
    }

    const planned = toDec(line.planned_qty);
    const nextPacked =
      req.packedQty !== undefined ? toDec(req.packedQty) : toDec(line.packed_qty || 0);
    const nextPicked =
      req.pickedQty !== undefined
        ? toDec(req.pickedQty)
        : stage === 'PACKED'
          ? Decimal.max(toDec(line.picked_qty || 0), nextPacked)
          : toDec(line.picked_qty || 0);

    if (nextPicked.gt(planned)) {
      throw new AppError({
        statusCode: HTTP_STATUS.UNPROCESSABLE_ENTITY,
        code: ERROR_CODES.VALIDATION_ERROR,
        message: `Picked quantity (${fmt4(nextPicked)}) exceeds planned quantity (${fmt4(planned)}).`
      });
    }
    if (nextPacked.gt(nextPicked)) {
      throw new AppError({
        statusCode: HTTP_STATUS.UNPROCESSABLE_ENTITY,
        code: ERROR_CODES.VALIDATION_ERROR,
        message: `Packed quantity (${fmt4(nextPacked)}) cannot exceed picked quantity (${fmt4(nextPicked)}).`
      });
    }
    if (stage === 'PACKED' && nextPacked.lte(0)) {
      throw new AppError({
        statusCode: HTTP_STATUS.UNPROCESSABLE_ENTITY,
        code: ERROR_CODES.VALIDATION_ERROR,
        message: `Packing confirmation requires packedQty > 0 for line ${line.line_number}.`
      });
    }

    updates.push({
      lineId: line.id,
      pickedQty: fmt4(nextPicked),
      packedQty: fmt4(nextPacked),
      packageLabel: req.packageLabel !== undefined ? req.packageLabel : line.package_label
    });
  }

  return updates;
}

function validateDispatchTransition({
  shipment,
  lines,
  carrier = null,
  trackingNumber = null,
  simulateCarrierFailure = false
}) {
  if (shipment.status !== 'PACKED') {
    throw new AppError({
      statusCode: HTTP_STATUS.CONFLICT,
      code: ERROR_CODES.INVALID_STATE_TRANSITION,
      message: `Shipment ${shipment.shipment_number} must be PACKED before dispatch (currently '${shipment.status}').`
    });
  }

  const shipLines = lines.filter((l) => toDec(l.packed_qty || 0).gt(0));
  if (shipLines.length === 0) {
    throw new AppError({
      statusCode: HTTP_STATUS.UNPROCESSABLE_ENTITY,
      code: ERROR_CODES.VALIDATION_ERROR,
      message: `Shipment ${shipment.shipment_number} has zero packed quantities ready for dispatch.`
    });
  }

  let carrierSyncStatus = 'NOT_REQUIRED';
  let carrierLastError = null;
  let nextRetryCount = Number(shipment.carrier_retry_count || 0);

  if (simulateCarrierFailure) {
    carrierSyncStatus = 'FAILED';
    carrierLastError = 'External carrier dispatch gateway timed out; queued for retry.';
    nextRetryCount += 1;
  } else if (carrier?.integration_connector_key) {
    carrierSyncStatus = 'SYNCED';
  }

  const resolvedTracking =
    trackingNumber || shipment.tracking_number || `TRK-${shipment.shipment_number}`;
  const trackingUrl = buildTrackingUrl(carrier?.tracking_url_template, resolvedTracking);

  return {
    shipLines,
    resolvedTracking,
    trackingUrl,
    carrierSyncStatus,
    carrierLastError,
    carrierRetryCount: nextRetryCount
  };
}

function validateCarrierRetry({
  shipment,
  carrier = null,
  trackingNumber = null,
  simulateCarrierFailure = false
}) {
  if (!['DISPATCHED', 'IN_TRANSIT', 'OUT_FOR_DELIVERY'].includes(shipment.status)) {
    throw new AppError({
      statusCode: HTTP_STATUS.CONFLICT,
      code: ERROR_CODES.INVALID_STATE_TRANSITION,
      message: `Carrier retry is only valid on dispatched shipments (currently '${shipment.status}').`
    });
  }
  const nextRetry = Number(shipment.carrier_retry_count || 0) + 1;
  const resolvedTracking = trackingNumber || shipment.tracking_number;
  if (simulateCarrierFailure) {
    return {
      carrierSyncStatus: 'FAILED',
      carrierRetryCount: nextRetry,
      carrierLastError: 'External carrier gateway still unreachable; retry counter incremented.',
      trackingNumber: resolvedTracking,
      trackingUrl: buildTrackingUrl(carrier?.tracking_url_template, resolvedTracking)
    };
  }
  return {
    carrierSyncStatus: 'SYNCED',
    carrierRetryCount: nextRetry,
    carrierLastError: null,
    trackingNumber: resolvedTracking,
    trackingUrl: buildTrackingUrl(carrier?.tracking_url_template, resolvedTracking)
  };
}

function validateTrackingEventTransition({ shipment, eventStatus }) {
  if (
    !['DISPATCHED', 'IN_TRANSIT', 'OUT_FOR_DELIVERY', 'FAILED_DELIVERY'].includes(shipment.status)
  ) {
    throw new AppError({
      statusCode: HTTP_STATUS.CONFLICT,
      code: ERROR_CODES.INVALID_STATE_TRANSITION,
      message: `Cannot append tracking event '${eventStatus}' for shipment in status '${shipment.status}'.`
    });
  }
  return eventStatus;
}

function validatePodTransition({ shipment, payload, actorUserId }) {
  if (!['DISPATCHED', 'IN_TRANSIT', 'OUT_FOR_DELIVERY'].includes(shipment.status)) {
    throw new AppError({
      statusCode: HTTP_STATUS.CONFLICT,
      code: ERROR_CODES.INVALID_STATE_TRANSITION,
      message: `Cannot record POD on shipment ${shipment.shipment_number} in status '${shipment.status}'.`
    });
  }

  if (shipment.dispatched_by && actorUserId && shipment.dispatched_by === actorUserId) {
    throw new AppError({
      statusCode: HTTP_STATUS.FORBIDDEN,
      code: ERROR_CODES.SOD_VIOLATION,
      message:
        'SoD policy SOD_LOGISTICS_DELIVERY_HANDOFF forbids the dispatcher from self-confirming Proof of Delivery.'
    });
  }

  const isSuccess =
    payload.deliveryOutcome === 'DELIVERED_FULL' || payload.deliveryOutcome === 'DELIVERED_PARTIAL';
  if (isSuccess && !payload.recipientName?.trim()) {
    throw new AppError({
      statusCode: HTTP_STATUS.BAD_REQUEST,
      code: ERROR_CODES.VALIDATION_ERROR,
      message: 'recipientName is required to confirm delivery POD.'
    });
  }
  if (!isSuccess && !payload.failureReason?.trim()) {
    throw new AppError({
      statusCode: HTTP_STATUS.BAD_REQUEST,
      code: ERROR_CODES.VALIDATION_ERROR,
      message: 'failureReason is required for refused or undeliverable deliveries.'
    });
  }

  return {
    nextShipmentStatus: isSuccess ? 'DELIVERED' : 'FAILED_DELIVERY',
    isDelivered: isSuccess
  };
}

function validateReturnHandoff({ shipment }) {
  if (shipment.status !== 'FAILED_DELIVERY') {
    throw new AppError({
      statusCode: HTTP_STATUS.CONFLICT,
      code: ERROR_CODES.INVALID_STATE_TRANSITION,
      message: `Return handoff requires status 'FAILED_DELIVERY' (currently '${shipment.status}').`
    });
  }
  if (!shipment.sales_order_id || !shipment.sales_delivery_id) {
    throw new AppError({
      statusCode: HTTP_STATUS.UNPROCESSABLE_ENTITY,
      code: ERROR_CODES.VALIDATION_ERROR,
      message: `Shipment ${shipment.shipment_number} is not linked to a Sales Order delivery for automated return handoff.`
    });
  }
}

function validateCancelShipment({ shipment }) {
  if (!['DRAFT', 'PICKING', 'PACKED'].includes(shipment.status)) {
    throw new AppError({
      statusCode: HTTP_STATUS.CONFLICT,
      code: ERROR_CODES.INVALID_STATE_TRANSITION,
      message: `Cannot cancel shipment ${shipment.shipment_number} after dispatch (currently '${shipment.status}'); record failed delivery and return handoff instead.`
    });
  }
}

module.exports = {
  assertVersionMatch,
  resolveShippingChargePkr,
  buildTrackingUrl,
  planPickPackLines,
  validateDispatchTransition,
  validateCarrierRetry,
  validateTrackingEventTransition,
  validatePodTransition,
  validateReturnHandoff,
  validateCancelShipment
};
