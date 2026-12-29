'use strict';

const Decimal = require('decimal.js');
const { AppError } = require('../../../utils/errors');
const { ERROR_CODES, HTTP_STATUS } = require('@platform/shared');

function toDec(value, fallback = '0') {
  if (value === null || value === undefined || value === '') {
    return new Decimal(fallback);
  }
  return new Decimal(String(value));
}

function fmt4(decimalVal) {
  return new Decimal(decimalVal).toDecimalPlaces(4, Decimal.ROUND_HALF_UP).toFixed(4);
}

function computeSampleQty({
  inspectedQty,
  samplingType = 'FIXED_QTY',
  sampleSizeValue = '1.0000'
}) {
  const total = toDec(inspectedQty);
  if (total.lte(0)) {
    throw new AppError({
      statusCode: HTTP_STATUS.BAD_REQUEST,
      code: ERROR_CODES.VALIDATION_ERROR,
      message: 'Inspected quantity must be greater than zero.'
    });
  }

  if (samplingType === 'FULL_100') {
    return fmt4(total);
  }

  const param = toDec(sampleSizeValue, '1');
  if (samplingType === 'PERCENTAGE') {
    if (param.lte(0) || param.gt(100)) {
      throw new AppError({
        statusCode: HTTP_STATUS.UNPROCESSABLE_ENTITY,
        code: ERROR_CODES.VALIDATION_ERROR,
        message: 'Percentage sample size must be between 0 and 100.'
      });
    }
    const calculated = total.mul(param).div(100);
    const bounded = calculated.lt(1)
      ? Decimal.min(total, new Decimal(1))
      : Decimal.min(total, calculated);
    return fmt4(bounded);
  }

  return fmt4(Decimal.min(total, param));
}

function validateCheckpointDefinitions(checkpoints) {
  if (!Array.isArray(checkpoints) || checkpoints.length === 0) {
    throw new AppError({
      statusCode: HTTP_STATUS.BAD_REQUEST,
      code: ERROR_CODES.VALIDATION_ERROR,
      message: 'Inspection plan must define at least one checkpoint.'
    });
  }

  const seenCodes = new Set();
  return checkpoints.map((cp, idx) => {
    const code = String(cp.checkpointCode || '')
      .trim()
      .toUpperCase();
    if (!code || seenCodes.has(code)) {
      throw new AppError({
        statusCode: HTTP_STATUS.UNPROCESSABLE_ENTITY,
        code: ERROR_CODES.VALIDATION_ERROR,
        message: `Duplicate or empty checkpoint code '${code}'.`
      });
    }
    seenCodes.add(code);

    const checkType = cp.checkType;
    let minValue = cp.minValue !== undefined && cp.minValue !== null ? fmt4(cp.minValue) : null;
    let maxValue = cp.maxValue !== undefined && cp.maxValue !== null ? fmt4(cp.maxValue) : null;
    const targetValue =
      cp.targetValue !== undefined && cp.targetValue !== null ? fmt4(cp.targetValue) : null;

    if (checkType === 'NUMERIC_RANGE') {
      if (minValue === null && maxValue === null && targetValue === null) {
        throw new AppError({
          statusCode: HTTP_STATUS.UNPROCESSABLE_ENTITY,
          code: ERROR_CODES.VALIDATION_ERROR,
          message: `NUMERIC_RANGE checkpoint '${code}' requires minValue, maxValue, or targetValue.`
        });
      }
      if (minValue !== null && maxValue !== null && toDec(minValue).gt(toDec(maxValue))) {
        throw new AppError({
          statusCode: HTTP_STATUS.UNPROCESSABLE_ENTITY,
          code: ERROR_CODES.VALIDATION_ERROR,
          message: `Checkpoint '${code}' has minValue greater than maxValue.`
        });
      }
      if (minValue === null && maxValue === null && targetValue !== null) {
        minValue = targetValue;
        maxValue = targetValue;
      }
    }

    const expectedBoolean =
      checkType === 'BOOLEAN_PASS_FAIL'
        ? cp.expectedBoolean === undefined || cp.expectedBoolean === null
          ? true
          : Boolean(cp.expectedBoolean)
        : null;

    const acceptableGrades =
      checkType === 'VISUAL_GRADE'
        ? Array.from(
            new Set(
              (cp.acceptableGrades && cp.acceptableGrades.length > 0
                ? cp.acceptableGrades
                : ['A', 'B']
              ).map((g) => String(g).trim().toUpperCase())
            )
          )
        : ['A', 'B'];

    return {
      lineNo: cp.lineNo || idx + 1,
      checkpointCode: code,
      checkpointName: String(cp.checkpointName).trim(),
      checkType,
      uomId: cp.uomId || null,
      targetValue,
      minValue,
      maxValue,
      expectedBoolean,
      acceptableGrades,
      isCritical: Boolean(cp.isCritical),
      instructions: cp.instructions || null
    };
  });
}

function evaluateCheckpointMeasurement({ checkpoint = null, measurement }) {
  const checkType = checkpoint?.check_type || checkpoint?.checkType || measurement.checkType;
  const isCritical = Boolean(
    checkpoint?.is_critical ?? checkpoint?.isCritical ?? measurement.isCritical
  );

  if (checkType === 'NUMERIC_RANGE') {
    if (measurement.measuredValue === undefined || measurement.measuredValue === null) {
      return {
        isPassed: false,
        isCritical,
        evaluationNote: 'Missing numeric measurement value.'
      };
    }
    const measured = toDec(measurement.measuredValue);
    const minVal = checkpoint?.min_value ?? checkpoint?.minValue ?? null;
    const maxVal = checkpoint?.max_value ?? checkpoint?.maxValue ?? null;

    if (minVal !== null && measured.lt(toDec(minVal))) {
      return {
        isPassed: false,
        isCritical,
        evaluationNote: `Measured ${fmt4(measured)} is below minimum tolerance ${fmt4(minVal)}.`
      };
    }
    if (maxVal !== null && measured.gt(toDec(maxVal))) {
      return {
        isPassed: false,
        isCritical,
        evaluationNote: `Measured ${fmt4(measured)} exceeds maximum tolerance ${fmt4(maxVal)}.`
      };
    }
    return {
      isPassed: true,
      isCritical,
      evaluationNote: measurement.evaluationNote || `Within tolerance (${fmt4(measured)}).`
    };
  }

  if (checkType === 'BOOLEAN_PASS_FAIL') {
    if (measurement.measuredBoolean === undefined || measurement.measuredBoolean === null) {
      return {
        isPassed: false,
        isCritical,
        evaluationNote: 'Missing boolean pass/fail observation.'
      };
    }
    const expected =
      checkpoint?.expected_boolean !== undefined && checkpoint?.expected_boolean !== null
        ? Boolean(checkpoint.expected_boolean)
        : checkpoint?.expectedBoolean !== undefined && checkpoint?.expectedBoolean !== null
          ? Boolean(checkpoint.expectedBoolean)
          : true;
    const passed = Boolean(measurement.measuredBoolean) === expected;
    return {
      isPassed: passed,
      isCritical,
      evaluationNote: passed
        ? measurement.evaluationNote || 'Check met boolean criteria.'
        : `Observed ${Boolean(measurement.measuredBoolean)}, expected ${expected}.`
    };
  }

  if (checkType === 'VISUAL_GRADE') {
    const grade = String(measurement.measuredGrade || '')
      .trim()
      .toUpperCase();
    const rawGrades = checkpoint?.acceptable_grades || checkpoint?.acceptableGrades || ['A', 'B'];
    const acceptable = (Array.isArray(rawGrades) ? rawGrades : ['A', 'B']).map((g) =>
      String(g).trim().toUpperCase()
    );
    const passed = Boolean(grade) && acceptable.includes(grade);
    return {
      isPassed: passed,
      isCritical,
      evaluationNote: passed
        ? measurement.evaluationNote || `Visual grade '${grade}' accepted.`
        : `Visual grade '${grade || 'N/A'}' outside acceptable grades (${acceptable.join(', ')}).`
    };
  }

  throw new AppError({
    statusCode: HTTP_STATUS.BAD_REQUEST,
    code: ERROR_CODES.VALIDATION_ERROR,
    message: `Unsupported checkpoint type '${checkType}'.`
  });
}

function evaluateInspectionBatch({
  inspectedQty,
  sampleQty,
  aqlPercent = '0.0000',
  evaluatedResults,
  explicitPassedQty = null,
  explicitFailedQty = null
}) {
  const totalInspected = toDec(inspectedQty);
  const totalSample = toDec(sampleQty);
  const aql = toDec(aqlPercent, '0');

  const failedChecks = evaluatedResults.filter((r) => !r.isPassed);
  const criticalFailures = failedChecks.filter((r) => r.isCritical);
  const totalDefects = evaluatedResults.reduce(
    (sum, item) => sum + Number(item.defectCount || 0),
    0
  );

  let passedQtyDec;
  let failedQtyDec;
  if (
    explicitPassedQty !== null &&
    explicitPassedQty !== undefined &&
    explicitFailedQty !== null &&
    explicitFailedQty !== undefined
  ) {
    passedQtyDec = toDec(explicitPassedQty);
    failedQtyDec = toDec(explicitFailedQty);
    if (passedQtyDec.plus(failedQtyDec).gt(totalInspected)) {
      throw new AppError({
        statusCode: HTTP_STATUS.UNPROCESSABLE_ENTITY,
        code: ERROR_CODES.VALIDATION_ERROR,
        message: 'Sum of passedQty and failedQty cannot exceed inspectedQty.'
      });
    }
  } else if (failedChecks.length === 0 && totalDefects === 0) {
    passedQtyDec = totalInspected;
    failedQtyDec = new Decimal(0);
  } else {
    const estimatedBad =
      totalDefects > 0 ? Decimal.min(totalInspected, new Decimal(totalDefects)) : totalSample;
    failedQtyDec = Decimal.min(totalInspected, Decimal.max(new Decimal(1), estimatedBad));
    passedQtyDec = Decimal.max(new Decimal(0), totalInspected.minus(failedQtyDec));
  }

  const defectRatePct = totalSample.gt(0) ? failedQtyDec.div(totalSample).mul(100) : new Decimal(0);

  const hasFailure =
    criticalFailures.length > 0 ||
    failedChecks.length > 0 ||
    (aql.gt(0) ? defectRatePct.gt(aql) : failedQtyDec.gt(0));

  return {
    passedQty: fmt4(passedQtyDec),
    failedQty: fmt4(failedQtyDec),
    failedCheckCount: failedChecks.length,
    criticalFailureCount: criticalFailures.length,
    totalDefectCount: totalDefects,
    defectRatePercent: fmt4(defectRatePct),
    overallPassed: !hasFailure
  };
}

function validateDispositionTransition({ inspection, disposition, actorUserId }) {
  if (!['PENDING_APPROVAL', 'IN_PROGRESS', 'PASSED', 'FAILED'].includes(inspection.status)) {
    throw new AppError({
      statusCode: HTTP_STATUS.CONFLICT,
      code: ERROR_CODES.INVALID_STATE_TRANSITION,
      message: `Cannot approve disposition for inspection in status '${inspection.status}'.`
    });
  }

  if (inspection.disposition && inspection.disposition !== 'PENDING') {
    throw new AppError({
      statusCode: HTTP_STATUS.CONFLICT,
      code: ERROR_CODES.INVALID_STATE_TRANSITION,
      message: `Inspection ${inspection.inspection_number} already has final disposition '${inspection.disposition}'.`
    });
  }

  const makerUserId = inspection.submitted_by || inspection.created_by || null;
  if (makerUserId && actorUserId && makerUserId === actorUserId) {
    throw new AppError({
      statusCode: HTTP_STATUS.FORBIDDEN,
      code: ERROR_CODES.SOD_VIOLATION,
      message:
        'SoD policy SOD_QUALITY_DISPOSITION_APPROVAL forbids the inspector/submitter from self-approving inspection disposition.'
    });
  }

  const hasFailures = toDec(inspection.failed_qty || 0).gt(0);

  switch (disposition) {
    case 'ACCEPT':
      return {
        nextStatus: hasFailures ? 'CONDITIONALLY_APPROVED' : 'PASSED',
        targetLotQcStatus: 'RELEASED',
        shouldCreateHold: false,
        holdType: null
      };
    case 'QUARANTINE':
      return {
        nextStatus: 'FAILED',
        targetLotQcStatus: 'QUARANTINED',
        shouldCreateHold: true,
        holdType: 'QUARANTINE'
      };
    case 'REJECT':
      return {
        nextStatus: 'FAILED',
        targetLotQcStatus: 'QUARANTINED',
        shouldCreateHold: true,
        holdType: 'QUALITY_HOLD'
      };
    case 'REWORK':
      return {
        nextStatus: 'FAILED',
        targetLotQcStatus: 'QUARANTINED',
        shouldCreateHold: true,
        holdType: 'REWORK_HOLD'
      };
    case 'SCRAP':
      return {
        nextStatus: 'FAILED',
        targetLotQcStatus: 'QUARANTINED',
        shouldCreateHold: true,
        holdType: 'SCRAP_HOLD'
      };
    default:
      throw new AppError({
        statusCode: HTTP_STATUS.BAD_REQUEST,
        code: ERROR_CODES.VALIDATION_ERROR,
        message: `Invalid disposition '${disposition}'.`
      });
  }
}

function validateHoldResolution({ hold, action }) {
  if (hold.status !== 'ACTIVE') {
    throw new AppError({
      statusCode: HTTP_STATUS.CONFLICT,
      code: ERROR_CODES.INVALID_STATE_TRANSITION,
      message: `Quality hold ${hold.hold_number} is already '${hold.status}'.`
    });
  }

  if (action === 'RELEASE') {
    return { nextStatus: 'RELEASED', targetLotQcStatus: 'RELEASED' };
  }
  if (action === 'OVERRIDE') {
    return { nextStatus: 'OVERRIDDEN', targetLotQcStatus: 'RELEASED' };
  }
  if (action === 'SCRAP') {
    return { nextStatus: 'SCRAPPED', targetLotQcStatus: 'EXPIRED' };
  }

  throw new AppError({
    statusCode: HTTP_STATUS.BAD_REQUEST,
    code: ERROR_CODES.VALIDATION_ERROR,
    message: `Unsupported hold resolution action '${action}'.`
  });
}

function validateNcrTransition({ ncr, nextStatus, capas = [] }) {
  if (!nextStatus) return;
  if (ncr.status === 'CLOSED' || ncr.status === 'CANCELLED') {
    throw new AppError({
      statusCode: HTTP_STATUS.CONFLICT,
      code: ERROR_CODES.INVALID_STATE_TRANSITION,
      message: `NCR ${ncr.ncr_number} is already '${ncr.status}' and cannot transition.`
    });
  }

  if (nextStatus === 'CLOSED' && ncr.requires_capa) {
    if (!capas || capas.length === 0) {
      throw new AppError({
        statusCode: HTTP_STATUS.UNPROCESSABLE_ENTITY,
        code: ERROR_CODES.VALIDATION_ERROR,
        message: `NCR ${ncr.ncr_number} requires at least one verified CAPA before closing.`
      });
    }
    const pendingCapas = capas.filter((c) => !['VERIFIED', 'CLOSED'].includes(c.status));
    if (pendingCapas.length > 0) {
      throw new AppError({
        statusCode: HTTP_STATUS.UNPROCESSABLE_ENTITY,
        code: ERROR_CODES.VALIDATION_ERROR,
        message: `NCR ${ncr.ncr_number} has ${pendingCapas.length} unverified CAPA item(s) still open.`
      });
    }
  }
}

function validateCapaTransition({ capa, nextStatus }) {
  const allowed = {
    OPEN: ['IN_PROGRESS', 'VERIFIED', 'CANCELLED'],
    IN_PROGRESS: ['VERIFIED', 'CANCELLED'],
    VERIFIED: ['CLOSED', 'IN_PROGRESS'],
    CLOSED: [],
    CANCELLED: []
  };

  if (!allowed[capa.status]?.includes(nextStatus)) {
    throw new AppError({
      statusCode: HTTP_STATUS.CONFLICT,
      code: ERROR_CODES.INVALID_STATE_TRANSITION,
      message: `CAPA ${capa.capa_number} cannot transition from '${capa.status}' to '${nextStatus}'.`
    });
  }
}

function assertVersionMatch(currentVersion, expectedVersion, entityName = 'quality record') {
  if (expectedVersion === undefined || expectedVersion === null) return;
  if (Number(currentVersion) !== Number(expectedVersion)) {
    throw new AppError({
      statusCode: HTTP_STATUS.CONFLICT,
      code: ERROR_CODES.CONFLICT,
      message: `Stale version on ${entityName}: expected v${expectedVersion}, found v${currentVersion}.`
    });
  }
}

module.exports = {
  assertVersionMatch,
  computeSampleQty,
  validateCheckpointDefinitions,
  evaluateCheckpointMeasurement,
  evaluateInspectionBatch,
  validateDispositionTransition,
  validateHoldResolution,
  validateNcrTransition,
  validateCapaTransition
};
