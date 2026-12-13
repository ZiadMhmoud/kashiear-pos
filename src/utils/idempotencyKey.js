let fallbackSeq = 0;

/** Generate a unique key per UI submission so double-clicks and retries stay idempotent on the backend. */
export function makeIdempotencyKey(prefix, id = 0) {
  fallbackSeq += 1;
  const rand = globalThis.crypto?.randomUUID
    ? globalThis.crypto.randomUUID()
    : `${Date.now().toString(36)}_${fallbackSeq}`;
  return `${prefix}_${id}_${rand}`;
}
