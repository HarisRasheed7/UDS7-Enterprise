'use strict';

const { registerBomRoutes } = require('./api/bom.routes');
const bomService = require('./application/bom.service');
const bomDomain = require('./domain');

module.exports = {
  registerBomRoutes,
  bomService,
  bomDomain
};
