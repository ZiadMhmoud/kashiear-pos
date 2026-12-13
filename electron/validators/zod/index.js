module.exports = {
  ...require('./middleware'),
  ...require('./env.schema'),
  ...require('./auth.schema'),
  ...require('./pos.schema'),
  ...require('./central.schema'),
};
