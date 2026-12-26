'use strict';

const { registerManufacturingRoutes } = require('./api/manufacturing.routes');
const manufacturingService = require('./application/manufacturing.service');
const manufacturingDomain = require('./domain');

module.exports = {
  registerManufacturingRoutes,
  manufacturingService,
  manufacturingDomain
};
