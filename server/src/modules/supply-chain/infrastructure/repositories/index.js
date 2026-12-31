'use strict';

const scmCommon = require('./scmCommon.repository');
const scmCore = require('./scmCore.repository');

module.exports = {
  ...scmCommon,
  ...scmCore
};
