// A restaurant ingredient is counted by quantity in a unit (kg, liter, piece...).
const { addColumnIfMissing } = require('../helpers');

module.exports = {
  up(db) {
    addColumnIfMissing('products', 'unit', 'TEXT', db);
  },
};
