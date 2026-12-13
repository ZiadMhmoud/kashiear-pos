const os = require('node:os');
const fs = require('node:fs');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');

let cachedDeviceId = null;

// Placeholder values vendors leave in firmware; they are identical across machines, so they add nothing.
const JUNK = /^([0f\-\s]+|none|default string|to be filled.*|not (applicable|specified)|n\/a|system serial number|o\.?e\.?m.*|unknown)$/i;

function clean(value) {
  const text = String(value ?? '').trim();
  return text && !JUNK.test(text) ? text.toUpperCase() : '';
}

function readOsMachineId() {
  try {
    if (process.platform === 'win32') {
      const out = execFileSync('reg', ['query', 'HKLM\\SOFTWARE\\Microsoft\\Cryptography', '/v', 'MachineGuid'], {
        encoding: 'utf8',
        windowsHide: true,
        timeout: 5000,
      });
      return out.match(/MachineGuid\s+REG_SZ\s+(\S+)/)?.[1] || null;
    }
    return fs.readFileSync('/etc/machine-id', 'utf8').trim() || null;
  } catch {
    return null;
  }
}

// Hardware that survives an OS reinstall and is not changed by editing the registry:
// motherboard UUID + serial and CPU ID. Disks and NICs are left out on purpose (swapped too often).
function readWindowsHardware() {
  // Tests must not spawn PowerShell (slow, and the ID would differ per machine).
  if (process.platform !== 'win32' || process.env.NODE_ENV === 'test') return {};
  // One labelled line per value: a missing value prints no line at all, which would shift the others.
  const script = [
    '$ErrorActionPreference="Stop"',
    '"uuid=" + (Get-CimInstance Win32_ComputerSystemProduct).UUID',
    '"board=" + (Get-CimInstance Win32_BaseBoard).SerialNumber',
    '"cpu=" + (Get-CimInstance Win32_Processor | Select-Object -First 1).ProcessorId',
  ].join(';');
  // Retry: a transient WMI hiccup must not flip the ID and lock the shop out.
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      const out = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
        encoding: 'utf8',
        windowsHide: true,
        timeout: 10000,
      });
      const parts = {};
      for (const line of out.split(/\r?\n/)) {
        const [name, ...rest] = line.split('=');
        if (['uuid', 'board', 'cpu'].includes(name)) parts[name] = clean(rest.join('='));
      }
      return parts;
    } catch {
      // try again
    }
  }
  return {};
}

/** Full 64-hex device ID, sent to the license time server to remember the trial. */
function getDeviceId() {
  if (!cachedDeviceId) {
    const osId = readOsMachineId();
    const { uuid: biosUuid = '', board: boardSerial = '', cpu: cpuId = '' } = readWindowsHardware();
    const source = osId || biosUuid || boardSerial || cpuId
      ? ['guid', clean(osId), 'uuid', biosUuid, 'board', boardSerial, 'cpu', cpuId].join('|')
      : [os.hostname(), os.arch(), os.platform(), os.cpus()?.[0]?.model || 'GENERIC_CPU', os.totalmem()].join('||');
    // Domain-separated, multi-round hash: the ID cannot be guessed from the parts without the app's scheme.
    let digest = crypto.createHash('sha256').update(`foxcloud-device-v2:${source}`).digest();
    for (let i = 0; i < 1000; i += 1) {
      digest = crypto.createHmac('sha256', 'foxcloud-device-v2').update(digest).digest();
    }
    cachedDeviceId = digest.toString('hex');
  }
  return cachedDeviceId;
}

/** Short 8-character machine code the customer reads out to support (HWID). */
function getMachineHardwareId() {
  return getDeviceId().substring(0, 8).toUpperCase();
}

module.exports = { getDeviceId, getMachineHardwareId };
