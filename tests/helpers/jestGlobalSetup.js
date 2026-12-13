// Snapshots and day-boundary assertions were recorded in Cairo time; CI runs in UTC.
module.exports = async () => {
  process.env.TZ = 'Africa/Cairo';
};
