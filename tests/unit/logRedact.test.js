jest.mock('electron', () => ({ app: null }), { virtual: true });
const { redact } = require('../../electron/services/logger.service');

test('redacts bearer tokens, vendor keys and key=value pairs', () => {
  expect(redact('Authorization: Bearer abcdef1234567890')).not.toMatch(/abcdef1234567890/);
  expect(redact('key sk-abcdefghijklmnopqrstuv')).toBe('key [REDACTED]');
  expect(redact('{"apiKey":"supersecretvalue"}')).not.toMatch(/supersecretvalue/);
  expect(redact('url?token=abc12345&x=1')).toBe('url?token=[REDACTED]&x=1');
  expect(redact('plain message')).toBe('plain message');
});
