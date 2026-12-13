/* global module */
'use strict';

const ALLOWED_STATUSES = new Set([
  'received',
  'diagnosing',
  'awaiting_approval',
  'in_progress',
  'ready',
  'delivered',
  'cancelled',
]);

const SAFE_PHOTO_RE = /^(?:https:\/\/[^\s"'<>]+|data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/=]+)$/i;

function cleanStr(val, max = 300) {
  if (val === null || val === undefined) return null;
  const s = String(val).trim();
  return s ? s.slice(0, max) : null;
}

function cleanNum(val, fallback = 0) {
  const n = Number(val);
  if (!Number.isFinite(n) || n < 0) return fallback;
  return Math.round(n * 100) / 100;
}

function cleanYear(val) {
  if (val === null || val === undefined || val === '') return null;
  const n = Math.trunc(Number(val));
  if (!Number.isFinite(n) || n < 1950 || n > 2100) return null;
  return n;
}

function cleanIso(val) {
  const s = cleanStr(val, 64);
  if (!s) return null;
  const parsed = Date.parse(s);
  return Number.isNaN(parsed) ? null : s;
}

function cleanPhone(val) {
  const s = cleanStr(val, 40);
  if (!s) return null;
  const head = s.split(/[^0-9+\-\s()]/)[0].trim();
  return head || null;
}

function isSnapshotExpired(data, nowMs = Date.now()) {
  if (!data || !data.expires_at) return false;
  const expiresMs = Date.parse(String(data.expires_at));
  return Number.isFinite(expiresMs) && expiresMs <= nowMs;
}

/**
 * Strict customer-facing allowlist for tracking snapshots and public API responses.
 * Excludes purchase costs, profit margins, supplier info, internal notes, VIN, and customer PII.
 */
function sanitizeTrackingSnapshot(raw, { includeDecision = true } = {}) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const shopSrc = src.shop && typeof src.shop === 'object' ? src.shop : {};
  const orderSrc = src.order && typeof src.order === 'object' ? src.order : {};
  const vehicleSrc = src.vehicle && typeof src.vehicle === 'object' ? src.vehicle : {};
  const invSrc = src.invoice && typeof src.invoice === 'object' ? src.invoice : null;

  const statusRaw = cleanStr(orderSrc.status, 32);
  const status = statusRaw && ALLOWED_STATUSES.has(statusRaw) ? statusRaw : 'received';

  const out = {
    v: 1,
    expires_at: cleanIso(src.expires_at),
    shop: {
      name: cleanStr(shopSrc.name, 120) || 'الورشة',
      tagline: cleanStr(shopSrc.tagline, 160),
      phone: cleanPhone(shopSrc.phone),
      address: cleanStr(shopSrc.address, 240),
      hours: cleanStr(shopSrc.hours, 120),
    },
    order: {
      number: cleanStr(orderSrc.number, 40) || '',
      status,
      opened_at: cleanIso(orderSrc.opened_at),
      closed_at: cleanIso(orderSrc.closed_at),
      ready_at: cleanIso(orderSrc.ready_at),
      expected_delivery_at: cleanIso(orderSrc.expected_delivery_at) || cleanStr(orderSrc.expected_delivery_at, 40),
      diagnosis: cleanStr(orderSrc.diagnosis, 2000),
      mechanic: cleanStr(orderSrc.mechanic, 80),
    },
    vehicle: {
      plate: cleanStr(vehicleSrc.plate, 32),
      city: cleanStr(vehicleSrc.city, 40),
      kind: cleanStr(vehicleSrc.kind, 24),
      make: cleanStr(vehicleSrc.make, 60),
      model: cleanStr(vehicleSrc.model, 60),
      year: cleanYear(vehicleSrc.year),
      color: cleanStr(vehicleSrc.color, 30),
    },
    faults: Array.isArray(src.faults)
      ? src.faults.slice(0, 50).map((f) => ({
          title: cleanStr(f?.title, 200) || '',
          note: cleanStr(f?.note, 300),
          source: f?.source === 'intake' ? 'intake' : 'diagnosis',
        })).filter((f) => f.title)
      : [],
    lines: Array.isArray(src.lines)
      ? src.lines.slice(0, 200).map((l) => ({
          description: cleanStr(l?.description, 200) || '',
          quantity: cleanNum(l?.quantity, 1),
          total: cleanNum(l?.total, 0),
          done: Boolean(l?.done),
        })).filter((l) => l.description)
      : [],
    total: cleanNum(src.total, 0),
    due: cleanNum(src.due, 0),
    timeline: Array.isArray(src.timeline)
      ? src.timeline.slice(0, 100).map((t) => ({
          at: cleanIso(t?.at),
          title: cleanStr(t?.title, 120) || '',
          note: cleanStr(t?.note, 300),
        })).filter((t) => t.title)
      : [],
    photos: Array.isArray(src.photos)
      ? src.photos.slice(0, 12).map((p) => {
          const safeSrc = typeof p?.src === 'string' && SAFE_PHOTO_RE.test(p.src.trim()) ? p.src.trim() : null;
          if (!safeSrc) return null;
          return {
            id: Number.isSafeInteger(Number(p?.id)) ? Number(p.id) : cleanStr(p?.id, 40),
            phase: p?.phase === 'after' ? 'after' : 'before',
            caption: cleanStr(p?.caption, 120),
            src: safeSrc,
          };
        }).filter(Boolean)
      : [],
    invoice: invSrc && cleanStr(invSrc.number, 40)
      ? {
          number: cleanStr(invSrc.number, 40),
          at: cleanIso(invSrc.at),
          total: cleanNum(invSrc.total, 0),
        }
      : null,
    next_service: cleanStr(src.next_service, 240),
  };

  const totalNote = cleanStr(src.total_note, 80);
  if (totalNote) out.total_note = totalNote;
  const dueNote = cleanStr(src.due_note, 80);
  if (dueNote) out.due_note = dueNote;
  const updatedAt = cleanStr(src.updated_at, 64);
  if (updatedAt) out.updated_at = updatedAt;
  if (includeDecision && (src.decision === 'approve' || src.decision === 'decline')) {
    out.decision = src.decision;
  }

  return out;
}

module.exports = {
  sanitizeTrackingSnapshot,
  isSnapshotExpired,
};
