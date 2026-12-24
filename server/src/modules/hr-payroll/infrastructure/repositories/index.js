'use strict';

module.exports = {
  ...require('./payrollCommon.repository'),
  ...require('./payrollSetup.repository'),
  ...require('./payrollRun.repository')
};
