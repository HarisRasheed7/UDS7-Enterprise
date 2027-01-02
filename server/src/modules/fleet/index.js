'use strict';

const fleetService = require('./application/fleet.service');
const { registerFleetRoutes } = require('./api/fleet.routes');

module.exports = {
  ...fleetService,
  registerFleetRoutes
};
