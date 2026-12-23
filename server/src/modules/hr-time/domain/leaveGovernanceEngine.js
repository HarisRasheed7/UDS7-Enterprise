'use strict';

const Decimal = require('decimal.js');
const { BusinessRuleError, ForbiddenError } = require('../../../utils/errors');

function computeInclusiveDayCount(startDate, endDate, isHalfDay = false) {
  if (isHalfDay) {
    if (startDate !== endDate) {
      throw new BusinessRuleError(
        'Half-day leave requests must have matching startDate and endDate.'
      );
    }
    return '0.5000';
  }
  const s = new Date(`${startDate}T00:00:00Z`).getTime();
  const e = new Date(`${endDate}T00:00:00Z`).getTime();
  if (!Number.isFinite(s) || !Number.isFinite(e) || e < s) {
    throw new BusinessRuleError('Invalid leave startDate / endDate range.');
  }
  const days = Math.floor((e - s) / 86400000) + 1;
  return new Decimal(days).toFixed(4);
}

function assertNoOverlappingLeave(startDate, endDate, existingRequests = []) {
  for (const req of existingRequests) {
    if (!['SUBMITTED', 'APPROVED'].includes(req.status)) continue;
    const reqStart = req.startDate;
    const reqEnd = req.endDate;
    if (reqStart <= endDate && reqEnd >= startDate) {
      throw new BusinessRuleError(
        `Leave dates ${startDate}..${endDate} overlap existing ${req.status} request ${req.requestNumber} (${reqStart}..${reqEnd}).`
      );
    }
  }
}

function assertLeaveBalanceAvailable(leaveType, balance, requestedDays) {
  if (leaveType && leaveType.allowNegativeBalance) return;
  const req = new Decimal(requestedDays || 0);
  const allocated = new Decimal(balance ? balance.allocatedDays : 0);
  const carried = new Decimal(balance ? balance.carriedOverDays : 0);
  const used = new Decimal(balance ? balance.usedDays : 0);
  const pending = new Decimal(balance ? balance.pendingDays : 0);
  const available = allocated.plus(carried).sub(used).sub(pending);

  if (available.lt(req)) {
    throw new BusinessRuleError(
      `Insufficient leave balance: available ${available.toFixed(4)} day(s), requested ${req.toFixed(4)} day(s).`
    );
  }
}

function assertLeaveDecisionAllowed(request, decision, actorUserId) {
  if (!request) throw new BusinessRuleError('Leave request not found.');
  if (decision === 'CANCEL') {
    if (!['DRAFT', 'SUBMITTED', 'APPROVED'].includes(request.status)) {
      throw new BusinessRuleError(`Cannot cancel leave request in status ${request.status}.`);
    }
    return;
  }
  if (!['DRAFT', 'SUBMITTED'].includes(request.status)) {
    throw new BusinessRuleError(
      `Leave request ${request.requestNumber} cannot be decided from status ${request.status}.`
    );
  }
  if (actorUserId && request.createdBy === actorUserId) {
    throw new ForbiddenError(
      `Segregation of Duties (SOD_HR_LEAVE_APPROVAL): requester cannot self-${decision.toLowerCase()} leave ${request.requestNumber}.`
    );
  }
}

module.exports = {
  computeInclusiveDayCount,
  assertNoOverlappingLeave,
  assertLeaveBalanceAvailable,
  assertLeaveDecisionAllowed
};
