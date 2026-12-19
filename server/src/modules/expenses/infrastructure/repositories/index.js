'use strict';

const expenseCommon = require('./expenseCommon.repository');
const expenseSetup = require('./expenseSetup.repository');
const expenseClaim = require('./expenseClaim.repository');
const expenseReimbursement = require('./expenseReimbursement.repository');

module.exports = {
  ...expenseCommon,
  ...expenseSetup,
  ...expenseClaim,
  ...expenseReimbursement
};
