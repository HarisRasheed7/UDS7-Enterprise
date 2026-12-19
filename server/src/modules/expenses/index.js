'use strict';

const { registerExpenseRoutes } = require('./api/expenses.routes');
const expenseService = require('./application/expense.service');
const expenseDomain = require('./domain');

module.exports = {
  registerExpenseRoutes,
  expenseService,
  expenseDomain
};
