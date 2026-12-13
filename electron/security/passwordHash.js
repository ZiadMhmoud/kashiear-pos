// One place for password hashing, so the cost factor is raised in one edit.
const bcrypt = require('bcryptjs');

const BCRYPT_COST = 12;

const hashPassword = (password) => bcrypt.hashSync(String(password), BCRYPT_COST);

// True when the stored hash was made with a weaker cost (or is not bcrypt at all).
function needsRehash(hash) {
  try {
    return !(bcrypt.getRounds(String(hash)) >= BCRYPT_COST); // NaN (not bcrypt) also lands here
  } catch {
    return true;
  }
}

module.exports = { BCRYPT_COST, hashPassword, needsRehash };
