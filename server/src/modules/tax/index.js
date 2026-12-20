'use strict';

const { registerTaxRoutes } = require('./api/tax.routes');
const taxService = require('./application/tax.service');
const taxDomain = require('./domain');

module.exports = {
  registerTaxRoutes,
  taxService,
  taxDomain
};
