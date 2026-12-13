const bcrypt = require('bcryptjs');
const { BCRYPT_COST, hashPassword, needsRehash } = require('../../electron/security/passwordHash');

test('new hashes use the current cost and verify', () => {
  const hash = hashPassword('secret123');
  expect(bcrypt.getRounds(hash)).toBe(BCRYPT_COST);
  expect(bcrypt.compareSync('secret123', hash)).toBe(true);
  expect(needsRehash(hash)).toBe(false);
});

test('weak or non-bcrypt hashes are flagged for rehash', () => {
  expect(needsRehash(bcrypt.hashSync('x', 4))).toBe(true);
  expect(needsRehash('plaintext')).toBe(true);
});
