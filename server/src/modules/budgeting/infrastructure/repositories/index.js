'use strict';

module.exports = {
  ...require('./budgetingCommon.repository'),
  ...require('./budgetingSetup.repository'),
  ...require('./budgetingExecution.repository')
};
