'use strict';

const { formatMoney, toDecimal } = require('@platform/shared');
const { BusinessRuleError } = require('../../../utils/errors');

function toDateOnlyString(value) {
  if (!value) return null;
  if (typeof value === 'string') return value.slice(0, 10);
  if (value instanceof Date) {
    const y = value.getFullYear();
    const m = String(value.getMonth() + 1).padStart(2, '0');
    const d = String(value.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }
  return String(value).slice(0, 10);
}

function computeStatementSignedLineAmount({ direction, amount }) {
  const abs = formatMoney(amount);
  return direction === 'DEBIT' ? `-${abs}` : abs;
}

function prepareStatementLines(lines) {
  return lines.map((line, index) => ({
    lineNumber: index + 1,
    txDate: line.txDate,
    valueDate: line.valueDate || line.txDate,
    reference: line.reference || null,
    description: line.description,
    direction: line.direction,
    amount: formatMoney(line.amount),
    signedAmount: computeStatementSignedLineAmount({
      direction: line.direction,
      amount: line.amount
    })
  }));
}

function findAutoMatchCandidate(line, unreconciledPostedTxs) {
  const expectedTxDirection = line.direction === 'CREDIT' ? 'INFLOW' : 'OUTFLOW';
  const lineAmount = toDecimal(line.amount);
  const lineDate = new Date(`${toDateOnlyString(line.tx_date)}T00:00:00Z`).getTime();
  const normalizedRef = (line.reference || '').trim().toLowerCase();

  let bestMatch = null;
  let bestScore = -1;

  for (const tx of unreconciledPostedTxs) {
    if (tx.direction !== expectedTxDirection) continue;
    if (!toDecimal(tx.amount).eq(lineAmount)) continue;

    const txRef = (tx.reference_number || '').trim().toLowerCase();
    const refMatch = normalizedRef && txRef && txRef === normalizedRef;

    const txDate = new Date(`${toDateOnlyString(tx.tx_date)}T00:00:00Z`).getTime();
    const daysDiff = Math.abs(lineDate - txDate) / 86400000;
    if (!refMatch && daysDiff > 3) continue;

    const score = (refMatch ? 10 : 0) + Math.max(0, 5 - daysDiff);
    if (score > bestScore) {
      bestScore = score;
      bestMatch = tx;
    }
  }

  return bestMatch;
}

function assertLineTxMatchCompatible(statementLine, bankTx, bankAccountId) {
  if (!bankTx) {
    throw new BusinessRuleError('Target bank transaction for matching was not found.');
  }
  if (bankTx.bank_account_id !== bankAccountId) {
    throw new BusinessRuleError('Bank transaction belongs to a different cash/bank account.');
  }
  if (bankTx.status !== 'POSTED') {
    throw new BusinessRuleError(
      `Only POSTED bank transactions can be matched (transaction ${bankTx.tx_number} is ${bankTx.status}).`
    );
  }
  if (bankTx.is_reconciled) {
    throw new BusinessRuleError(
      `Bank transaction ${bankTx.tx_number} is already reconciled in another statement.`
    );
  }
  const expectedDir = statementLine.direction === 'CREDIT' ? 'INFLOW' : 'OUTFLOW';
  if (bankTx.direction !== expectedDir) {
    throw new BusinessRuleError(
      `Statement ${statementLine.direction} line #${statementLine.line_number} must match an ${expectedDir} bank transaction.`
    );
  }
  if (!toDecimal(statementLine.amount).eq(toDecimal(bankTx.amount))) {
    throw new BusinessRuleError(
      `Statement line #${statementLine.line_number} amount (${statementLine.amount}) does not equal bank transaction ${bankTx.tx_number} amount (${bankTx.amount}).`
    );
  }
}

function computeBankReconciliationSummary({
  bankAccount,
  statement,
  statementLines,
  unreconciledPostedTxs,
  asOfDate = null
}) {
  const cutoff = asOfDate || toDateOnlyString(statement.period_end_date);
  const matchedTxIds = new Set(
    statementLines
      .filter((l) => l.match_status === 'MATCHED' || l.match_status === 'FEE_OR_INTEREST')
      .map((l) => l.matched_bank_tx_id || l.adjustment_bank_tx_id)
      .filter(Boolean)
  );

  let unreconciledBookInflows = toDecimal('0');
  let unreconciledBookOutflows = toDecimal('0');
  let bookAsOfBalance = toDecimal(bankAccount.opening_balance || '0');

  for (const tx of unreconciledPostedTxs) {
    const txDate = toDateOnlyString(tx.tx_date);
    if (tx.status === 'POSTED' && txDate <= cutoff) {
      const amt = toDecimal(tx.amount);
      bookAsOfBalance =
        tx.direction === 'INFLOW' ? bookAsOfBalance.plus(amt) : bookAsOfBalance.minus(amt);
      if (!tx.is_reconciled && !matchedTxIds.has(tx.id)) {
        if (tx.direction === 'INFLOW') {
          unreconciledBookInflows = unreconciledBookInflows.plus(amt);
        } else {
          unreconciledBookOutflows = unreconciledBookOutflows.plus(amt);
        }
      }
    }
  }

  let unmatchedStatementNet = toDecimal('0');
  let unmatchedCount = 0;
  let matchedCount = 0;
  for (const line of statementLines) {
    if (line.match_status === 'UNMATCHED') {
      unmatchedStatementNet = unmatchedStatementNet.plus(toDecimal(line.signed_amount));
      unmatchedCount += 1;
    } else if (line.match_status !== 'EXCLUDED') {
      matchedCount += 1;
    }
  }

  const stmtClosing = toDecimal(statement.closing_balance);
  const bookSnapshot = toDecimal(bankAccount.book_balance);
  // Adjusted statement balance = statement closing + deposits in transit - unpresented checks
  const adjustedStatementBalance = stmtClosing
    .plus(unreconciledBookInflows)
    .minus(unreconciledBookOutflows);
  const differenceAmount = adjustedStatementBalance.minus(bookSnapshot);

  return {
    asOfDate: cutoff,
    statementClosingBalance: formatMoney(stmtClosing),
    bookBalanceSnapshot: formatMoney(bookSnapshot),
    unreconciledBookInflows: formatMoney(unreconciledBookInflows),
    unreconciledBookOutflows: formatMoney(unreconciledBookOutflows),
    unmatchedStatementNet: formatMoney(unmatchedStatementNet),
    adjustedBookBalance: formatMoney(adjustedStatementBalance),
    differenceAmount: formatMoney(differenceAmount),
    reconciled: differenceAmount.eq(0) && unmatchedCount === 0,
    unmatchedLineCount: unmatchedCount,
    matchedLineCount: matchedCount
  };
}

module.exports = {
  toDateOnlyString,
  computeStatementSignedLineAmount,
  prepareStatementLines,
  findAutoMatchCandidate,
  assertLineTxMatchCompatible,
  computeBankReconciliationSummary
};
