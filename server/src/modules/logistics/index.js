'use strict';

const logService = require('./application/log.service');
const { registerLogisticsRoutes } = require('./api/logistics.routes');

module.exports = {
  ...logService,
  registerLogisticsRoutes
};
