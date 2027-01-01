import { createHash, createHmac, randomBytes, timingSafeEqual, scryptSync } from 'node:crypto';
import { DomainError } from './errors.js';

export function randomToken(bytes = 32): string {
  return randomBytes(bytes).toString('base64url');
}

export function sha256Hex(input: string): string {
  return createHash('sha256').update(input, 'utf8').digest('hex');
}

export function hashPassword(password: string): string {
  const salt = randomBytes(16).toString('hex');
  const derived = scryptSync(password, salt, 64).toString('hex');
  return `scrypt:${salt}:${derived}`;
}

export function verifyPassword(password: string, stored: string): boolean {
  const parts = stored.split(':');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  const [, salt, hex] = parts;
  const derived = scryptSync(password, salt, 64);
  const expected = Buffer.from(hex, 'hex');
  if (derived.length !== expected.length) return false;
  return timingSafeEqual(derived, expected);
}

export function verifyPkceS256(codeVerifier: string, codeChallenge: string): boolean {
  if (!codeVerifier || !codeChallenge || codeVerifier.length < 43 || codeVerifier.length > 128) {
    return false;
  }
  const computed = createHash('sha256').update(codeVerifier, 'ascii').digest('base64url');
  const a = Buffer.from(computed, 'utf8');
  const b = Buffer.from(codeChallenge, 'utf8');
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJson(item)).join(',')}]`;
  }
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record)
    .filter((k) => record[k] !== undefined)
    .sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(record[k])}`).join(',')}}`;
}

export function computePayloadFingerprint(payload: unknown): string {
  return sha256Hex(canonicalJson(payload));
}

export function computeDraftDigest(snapshot: {
  orgId: string;
  dealId: string;
  purpose: string;
  sender: string;
  channel: string;
  destination: string;
  subject?: string;
  body: string;
  assets: ReadonlyArray<{ id: string; version: number }>;
  termsId?: string;
  threadWatermark?: string;
}): string {
  return sha256Hex(
    canonicalJson({
      orgId: snapshot.orgId,
      dealId: snapshot.dealId,
      purpose: snapshot.purpose,
      sender: snapshot.sender,
      channel: snapshot.channel,
      destination: snapshot.destination,
      subject: snapshot.subject ?? null,
      body: snapshot.body,
      assets: [...snapshot.assets].sort((a, b) => a.id.localeCompare(b.id) || a.version - b.version),
      termsId: snapshot.termsId ?? null,
      threadWatermark: snapshot.threadWatermark ?? null
    })
  );
}

export interface CursorPayload {
  offset: number;
  queryHash: string;
  memberId: string;
  orgId: string;
}

export function signCursor(payload: CursorPayload, secret: string): string {
  const data = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = createHmac('sha256', secret).update(data).digest('base64url');
  return `${data}.${sig}`;
}

export function verifyCursor(
  cursor: string,
  expected: { queryHash: string; memberId: string; orgId: string },
  secret: string
): number {
  const parts = cursor.split('.');
  if (parts.length !== 2) {
    throw new DomainError('INVALID_INPUT', 'Malformed pagination cursor');
  }
  const [data, sig] = parts;
  const computed = createHmac('sha256', secret).update(data).digest('base64url');
  const a = Buffer.from(sig, 'utf8');
  const b = Buffer.from(computed, 'utf8');
  if (a.length !== b.length || !timingSafeEqual(a, b)) {
    throw new DomainError('INVALID_INPUT', 'Invalid pagination cursor signature');
  }
  let parsed: CursorPayload;
  try {
    parsed = JSON.parse(Buffer.from(data, 'base64url').toString('utf8')) as CursorPayload;
  } catch {
    throw new DomainError('INVALID_INPUT', 'Corrupt pagination cursor payload');
  }
  if (
    parsed.orgId !== expected.orgId ||
    parsed.memberId !== expected.memberId ||
    parsed.queryHash !== expected.queryHash ||
    !Number.isSafeInteger(parsed.offset) ||
    parsed.offset < 0
  ) {
    throw new DomainError('INVALID_INPUT', 'Pagination cursor does not match query or principal');
  }
  return parsed.offset;
}

/**
 * Validates that a URL is HTTPS, has no embedded credentials, is not a private/loopback host,
 * and uses no executable scheme.
 */
export function assertSafeHttpsUrl(raw: string, options?: { allowInvalidTld?: boolean }): URL {
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > 4000) {
    throw new DomainError('INVALID_INPUT', 'URL must be a non-empty string up to 4000 chars');
  }
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new DomainError('INVALID_INPUT', `Invalid URL: ${raw}`);
  }
  if (url.protocol !== 'https:') {
    throw new DomainError('INVALID_INPUT', 'Only HTTPS URLs are permitted');
  }
  if (url.username || url.password) {
    throw new DomainError('INVALID_INPUT', 'URLs with embedded credentials are forbidden');
  }
  const host = url.hostname.toLowerCase();
  if (
    host === 'localhost' ||
    host === '::1' ||
    host === '[::1]' ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    /^127\./.test(host) ||
    /^10\./.test(host) ||
    /^192\.168\./.test(host) ||
    /^169\.254\./.test(host) ||
    /^172\.(1[6-9]|2\d|3[0-1])\./.test(host) ||
    /^0\./.test(host)
  ) {
    throw new DomainError('INVALID_INPUT', `Private or loopback host forbidden: ${host}`);
  }
  if (!options?.allowInvalidTld && !host.includes('.')) {
    throw new DomainError('INVALID_INPUT', `Invalid hostname: ${host}`);
  }
  return url;
}

const TRACKING_PARAMS = new Set([
  'utm_source',
  'utm_medium',
  'utm_campaign',
  'utm_term',
  'utm_content',
  'fbclid',
  'gclid',
  'mc_cid',
  'mc_eid',
  'ref'
]);

export function stripTrackingParams(rawUrl: string): string {
  const url = assertSafeHttpsUrl(rawUrl, { allowInvalidTld: true });
  for (const key of [...url.searchParams.keys()]) {
    if (TRACKING_PARAMS.has(key.toLowerCase())) {
      url.searchParams.delete(key);
    }
  }
  return url.toString();
}
