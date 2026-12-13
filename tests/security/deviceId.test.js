const REAL_PLATFORM = Object.getOwnPropertyDescriptor(process, 'platform');
const REAL_ENV = process.env.NODE_ENV;

// Loads deviceId.js as if on Windows (not under NODE_ENV=test, which skips the PowerShell read).
function loadWindows({ guid = 'GUID-1', powershell }) {
  jest.resetModules();
  Object.defineProperty(process, 'platform', { value: 'win32' });
  process.env.NODE_ENV = 'production';
  const calls = { reg: 0, powershell: 0 };
  jest.doMock('node:child_process', () => ({
    execFileSync: (command) => {
      if (command === 'reg') {
        calls.reg += 1;
        if (guid === null) throw new Error('reg failed');
        return `    MachineGuid    REG_SZ    ${guid}\r\n`;
      }
      calls.powershell += 1;
      return powershell(calls.powershell);
    },
  }));
  return { ...require('../../electron/security/deviceId'), calls };
}

afterEach(() => {
  Object.defineProperty(process, 'platform', REAL_PLATFORM);
  process.env.NODE_ENV = REAL_ENV;
  jest.dontMock('node:child_process');
  jest.resetModules();
});

const hw = (uuid, board, cpu) => `uuid=${uuid}\r\nboard=${board}\r\ncpu=${cpu}\r\n`;

describe('deviceId', () => {
  test('is a stable 64-hex id and an 8-char code derived from it', () => {
    const { getDeviceId, getMachineHardwareId } = loadWindows({ powershell: () => hw('U1', 'B1', 'C1') });
    const id = getDeviceId();
    expect(id).toMatch(/^[0-9a-f]{64}$/);
    expect(getDeviceId()).toBe(id);
    expect(getMachineHardwareId()).toBe(id.slice(0, 8).toUpperCase());
  });

  test('changes when any hardware part or the OS id changes (cannot be cloned by copying one value)', () => {
    const base = loadWindows({ powershell: () => hw('U1', 'B1', 'C1') }).getDeviceId();
    expect(loadWindows({ powershell: () => hw('U2', 'B1', 'C1') }).getDeviceId()).not.toBe(base);
    expect(loadWindows({ powershell: () => hw('U1', 'B2', 'C1') }).getDeviceId()).not.toBe(base);
    expect(loadWindows({ powershell: () => hw('U1', 'B1', 'C2') }).getDeviceId()).not.toBe(base);
    expect(loadWindows({ guid: 'GUID-2', powershell: () => hw('U1', 'B1', 'C1') }).getDeviceId()).not.toBe(base);
  });

  test('a missing value does not shift the others (the PowerShell line is simply absent)', () => {
    const blank = loadWindows({ powershell: () => 'uuid=U1\r\nboard=\r\ncpu=C1\r\n' }).getDeviceId();
    const absent = loadWindows({ powershell: () => 'uuid=U1\r\ncpu=C1\r\n' }).getDeviceId();
    const spaces = loadWindows({ powershell: () => 'uuid=U1\r\nboard= \r\ncpu=C1\r\n' }).getDeviceId();
    expect(absent).toBe(blank);
    expect(spaces).toBe(blank);
    expect(loadWindows({ powershell: () => 'uuid=U1\r\nboard=C1\r\ncpu=\r\n' }).getDeviceId()).not.toBe(blank);
  });

  test('firmware placeholder values count as missing', () => {
    const junk = loadWindows({
      powershell: () => hw('FFFFFFFF-FFFF-FFFF-FFFF-FFFFFFFFFFFF', 'To be filled by O.E.M.', 'Default string'),
    }).getDeviceId();
    const none = loadWindows({ powershell: () => hw('', '', '') }).getDeviceId();
    expect(junk).toBe(none);
  });

  test('retries a failed hardware read before giving up', () => {
    const loaded = loadWindows({
      powershell: (n) => {
        if (n < 3) throw new Error('WMI busy');
        return hw('U1', 'B1', 'C1');
      },
    });
    const withRetry = loaded.getDeviceId();
    expect(loaded.calls.powershell).toBe(3);
    expect(withRetry).toBe(loadWindows({ powershell: () => hw('U1', 'B1', 'C1') }).getDeviceId());
  });

  test('still yields an id when PowerShell is blocked, from the OS id alone', () => {
    const loaded = loadWindows({ powershell: () => { throw new Error('blocked'); } });
    expect(loaded.getDeviceId()).toMatch(/^[0-9a-f]{64}$/);
    expect(loaded.calls.powershell).toBe(3);
  });

  test('still yields an id with no OS id and no hardware at all (hostname fallback)', () => {
    const loaded = loadWindows({ guid: null, powershell: () => { throw new Error('blocked'); } });
    expect(loaded.getDeviceId()).toMatch(/^[0-9a-f]{64}$/);
  });

  test('under NODE_ENV=test the hardware is not read', () => {
    jest.resetModules();
    process.env.NODE_ENV = 'test';
    Object.defineProperty(process, 'platform', { value: 'win32' });
    const execFileSync = jest.fn((command) => (command === 'reg' ? '    MachineGuid    REG_SZ    G\r\n' : ''));
    jest.doMock('node:child_process', () => ({ execFileSync }));
    require('../../electron/security/deviceId').getDeviceId();
    expect(execFileSync.mock.calls.every(([command]) => command === 'reg')).toBe(true);
  });
});
