'use strict';

const { registerBudgetingRoutes } = require('./api/budgeting.routes');
const budgetingService = require('./application/budgeting.service');
const budgetingDomain = require('./domain');

module.exports = {
  registerBudgetingRoutes,
  budgetingService,
  budgetingDomain
};
