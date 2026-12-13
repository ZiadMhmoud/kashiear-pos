const { assertPublicHttpsUrl, isBlockedAddress, safeLookup } =require('../../electron/security/safeUrl');

describe('safeUrl', () => {
  test.each([
    '127.0.0.1', '10.1.2.3', '172.16.0.1', '172.31.255.255', '192.168.1.1', '169.254.169.254', '100.64.0.1', '0.0.0.0',
    '::1', '::', 'fe80::1', 'fd00::1', '::ffff:127.0.0.1', '::ffff:10.0.0.1',
    '::127.0.0.1', 'fec0::1', '2001::1', '192.0.2.1', '198.51.100.1', '203.0.113.1',
  ])('blocks %s', (ip) => expect(isBlockedAddress(ip)).toBe(true));

  test.each(['8.8.8.8', '93.184.216.34', '172.32.0.1', '2606:4700:4700::1111'])('allows %s', (ip) =>
    expect(isBlockedAddress(ip)).toBe(false));

  test('rejects non-https, garbage and internal literals without DNS', async () => {
    await expect(assertPublicHttpsUrl('http://8.8.8.8')).rejects.toThrow('https');
    await expect(assertPublicHttpsUrl('not a url')).rejects.toThrow();
    await expect(assertPublicHttpsUrl('https://169.254.169.254/latest/meta-data')).rejects.toThrow('داخلي');
    await expect(assertPublicHttpsUrl('https://[::1]:8080')).rejects.toThrow('داخلي');
    await expect(assertPublicHttpsUrl('https://0x7f.1/')).rejects.toThrow('داخلي'); // URL parser normalises to 127.0.0.1
  });

  test('rejects credentials inside the URL', async () => {
    await expect(assertPublicHttpsUrl('https://user:pass@8.8.8.8/hook')).rejects.toThrow('اسم مستخدم');
  });

  describe('safeLookup (connect-time check)', () => {
    const dns = require('node:dns');
    const lookupAs = (result) => jest.spyOn(dns, 'lookup').mockImplementation((h, o, cb) => cb(null, result, 4));
    afterEach(() => jest.restoreAllMocks());

    test('passes a public answer through untouched', (done) => {
      lookupAs('93.184.216.34');
      safeLookup('a.test', {}, (err, address) => { expect(err).toBeNull(); expect(address).toBe('93.184.216.34'); done(); });
    });

    test('refuses an internal answer, including inside an { all: true } list', (done) => {
      lookupAs([{ address: '93.184.216.34', family: 4 }, { address: '10.0.0.9', family: 4 }]);
      safeLookup('rebind.test', { all: true }, (err) => { expect(err.code).toBe('EBLOCKED'); done(); });
    });

    test('forwards DNS errors', (done) => {
      jest.spyOn(dns, 'lookup').mockImplementation((h, o, cb) => cb(Object.assign(new Error('nx'), { code: 'ENOTFOUND' })));
      safeLookup('nope.test', {}, (err) => { expect(err.code).toBe('ENOTFOUND'); done(); });
    });
  });

  test('accepts a public literal', async () => {
    await expect(assertPublicHttpsUrl('https://8.8.8.8/hook')).resolves.toBeInstanceOf(URL);
  });
});
