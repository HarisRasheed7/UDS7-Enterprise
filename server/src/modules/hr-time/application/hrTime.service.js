'use strict';

module.exports = {
  ...require('./attendance.service'),
  ...require('./leaveSnapshot.service')
};
