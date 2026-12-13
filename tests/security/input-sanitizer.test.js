const { EventEmitter } = require('node:events');
const {
  sanitizePlainText,
  sanitizeRichHtml,
  sanitizeInputValue,
  xssSanitizerMiddleware,
} = require('../../electron/security/inputSanitizer');
const { sanitizeString } = require('../../electron/validators/onboarding.validator');
const { parseJsonBody } = require('../../electron/utils/httpCompression');

describe('sanitize-html XSS & input sanitization hardening', () => {
  afterEach(() => {
    delete Object.prototype.polluted;
  });

  test('sanitizePlainText neutralizes nested, entity-encoded, SVG, and URI XSS payloads', () => {
    expect(sanitizePlainText('<script>alert(1)</script>مرحبا')).toBe('مرحبا');
    expect(sanitizePlainText('<<script>script>alert(1)</script>script>alert(1)<</script>/script>')).toBe('');
    expect(sanitizePlainText('&lt;script&gt;alert(1)&lt;/script&gt;safe')).toBe('safe');
    expect(sanitizePlainText('<img src=x onerror=alert(1)>متجر الفجر')).toBe('متجر الفجر');
    expect(sanitizePlainText('<svg/onload=alert(1)>hello')).toBe('hello');
    expect(sanitizePlainText('<a href="javascript:alert(1)">click</a>')).toBe('click');
    expect(sanitizePlainText('javascript:alert(1)')).toBe('alert(1)');
    expect(sanitizePlainText('data:text/html,<script>alert(1)</script>')).toBe(',');
  });

  test('sanitizePlainText preserves legitimate business symbols and safe raster data URLs', () => {
    expect(sanitizePlainText('أحمد & شركاه')).toBe('أحمد & شركاه');
    expect(sanitizePlainText('2 < 4 && 5 > 3')).toBe('2 < 4 && 5 > 3');
    expect(sanitizePlainText('https://example.com/hook?a=1&b=2')).toBe('https://example.com/hook?a=1&b=2');
    const pngUrl = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
    expect(sanitizePlainText(pngUrl)).toBe(pngUrl);
  });

  test('sanitizeInputValue drops prototype pollution keys and preserves sensitive auth fields', () => {
    const raw = JSON.parse('{"name":"<b>أحمد</b>","nested":{"note":"<script>x()</script>تجربة"},"__proto__":{"polluted":true},"constructor":"bad","password":"My<Pass>&1!","token":"abc<123>","items":["<img src=x onerror=1>صنف"]}');
    const clean = sanitizeInputValue(raw);

    expect(clean.name).toBe('أحمد');
    expect(clean.nested.note).toBe('تجربة');
    expect(clean.items).toEqual(['صنف']);
    expect(clean.password).toBe('My<Pass>&1!');
    expect(clean.token).toBe('abc<123>');
    expect(Object.prototype.polluted).toBeUndefined();
    expect(Object.hasOwn(clean, '__proto__')).toBe(false);
    expect(Object.hasOwn(clean, 'constructor')).toBe(false);
  });

  test('xssSanitizerMiddleware sanitizes Express req.body, req.query, and req.params', () => {
    const mw = xssSanitizerMiddleware();
    const req = {
      body: { title: '<script>evil()</script>منتج', password: 'P@ss<word>!' },
      query: { q: '<img src=x onerror=alert(1)>بحث' },
      params: { id: '<b>42</b>' },
    };
    const next = jest.fn();

    mw(req, {}, next);
    expect(next).toHaveBeenCalledTimes(1);
    expect(req.body).toEqual({ title: 'منتج', password: 'P@ss<word>!' });
    expect(req.query).toEqual({ q: 'بحث' });
    expect(req.params).toEqual({ id: '42' });
  });

  test('onboarding sanitizeString and parseJsonBody strip XSS via sanitize-html', async () => {
    expect(sanitizeString('<<script>script>alert(1)</script>script>alert(1)<</script>/script>اسم المتجر')).toBe('اسم المتجر');
    expect(sanitizeRichHtml('<p onclick="alert(1)">مرحبا</p><script>bad()</script>')).toBe('<p>مرحبا</p>');

    const req = new EventEmitter();
    req.headers = {};
    const payload = JSON.stringify({
      name: '<svg onload=alert(1)>عميل جديد',
      password: 'Keep<Special>&Chars',
    });
    const bodyPromise = parseJsonBody(req);
    process.nextTick(() => {
      req.emit('data', Buffer.from(payload, 'utf8'));
      req.emit('end');
    });

    const parsed = await bodyPromise;
    expect(parsed).toEqual({
      name: 'عميل جديد',
      password: 'Keep<Special>&Chars',
    });
  });
});
