'use strict';

module.exports = {
  ...require('./mfgSetup.service'),
  ...require('./mfgOrder.service'),
  ...require('./mfgMrp.service')
};
