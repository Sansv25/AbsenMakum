import { CANONICAL_APP_URL } from '@/lib/url';

const MAX_EVIDENCE_PATH_LENGTH = 500;
const ALLOWED_PATH_RE = /^[a-zA-Z0-9._/\-()]+$/;

export interface NeonEvidenceFile {
  path: string;
  user_id: string;
  content_type: string;
  size_bytes: number;
  data_base64: string;
  created_at: string;
}

function getNeonConnectionString(): string {
  const url = (
    process.env.DATABASE_URL ||
    process.env.DATABASE_URL_UNPOOLED ||
    ''
  ).trim();
  if (!url) {
    throw new Error('DATABASE_URL tidak dikonfigurasi untuk penyimpanan media.');
  }
  return url;
}

async function runNeonSql<T = Record<string, unknown>>(
  query: string,
  params: unknown[] = []
): Promise<T[]> {
  const dbUrl = getNeonConnectionString();
  const host = new URL(dbUrl).hostname;

  const response = await fetch(`https://${host}/sql`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Neon-Connection-String': dbUrl,
    },
    body: JSON.stringify({ query, params }),
  });

  const payload = (await response.json().catch(() => ({}))) as {
    rows?: T[];
    message?: string;
    detail?: string;
  };

  if (!response.ok) {
    throw new Error(
      payload.message || payload.detail || `Neon SQL error (${response.status})`
    );
  }

  return Array.isArray(payload.rows) ? payload.rows : [];
}

export type SupportedMediaBucket = 'evidence' | 'ticket-images';

export function normalizeMediaBucket(rawBucket?: string | null): SupportedMediaBucket {
  return rawBucket === 'ticket-images' ? 'ticket-images' : 'evidence';
}

export function sanitizeEvidencePath(rawPath: string): string | null {
  const normalized = String(rawPath || '')
    .trim()
    .replace(/\\/g, '/')
    .replace(/^\/+/, '');

  if (
    !normalized ||
    normalized.length > MAX_EVIDENCE_PATH_LENGTH ||
    normalized.includes('..') ||
    normalized.includes('//') ||
    !ALLOWED_PATH_RE.test(normalized)
  ) {
    return null;
  }

  return normalized;
}

export function toStoredMediaPath(
  bucket: SupportedMediaBucket,
  cleanPath: string
): string {
  if (bucket === 'ticket-images' && !cleanPath.startsWith('ticket-images/')) {
    return `ticket-images/${cleanPath}`;
  }
  return cleanPath;
}

function getSigningSecret(): string {
  return (
    process.env.NEON_AUTH_COOKIE_SECRET ||
    process.env.CRON_SECRET ||
    process.env.DATABASE_URL ||
    ''
  ).trim();
}

function toBase64Url(bytes: Uint8Array): string {
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

async function computeSignature(message: string): Promise<string> {
  const secret = getSigningSecret();
  if (!secret) {
    throw new Error('Secret penandatanganan URL media tidak tersedia.');
  }
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const sigBuffer = await crypto.subtle.sign('HMAC', key, encoder.encode(message));
  return toBase64Url(new Uint8Array(sigBuffer));
}

function constantTimeEquals(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

export function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

export function base64ToBytes(base64: string): Uint8Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export async function createSignedEvidenceUrl(
  rawPath: string,
  expiresInSeconds = 3600,
  options?: { relative?: boolean; bucket?: SupportedMediaBucket }
): Promise<string> {
  const cleanPath = sanitizeEvidencePath(rawPath);
  if (!cleanPath) {
    throw new Error('Path media tidak valid.');
  }

  const bucket = normalizeMediaBucket(options?.bucket);
  const storedPath = toStoredMediaPath(bucket, cleanPath);
  const safeTtl = Math.max(60, Math.min(Number(expiresInSeconds) || 3600, 60 * 60 * 24 * 7));
  const exp = Math.floor(Date.now() / 1000) + safeTtl;
  const sig = await computeSignature(`evidence:${storedPath}:${exp}`);
  const bucketParam = bucket === 'ticket-images' ? `&b=${bucket}` : '';
  const query = `/api/media?p=${encodeURIComponent(cleanPath)}${bucketParam}&exp=${exp}&sig=${encodeURIComponent(sig)}`;

  return options?.relative ? query : `${CANONICAL_APP_URL}${query}`;
}

export async function verifyEvidenceToken(
  rawPath: string,
  expStr: string | null,
  sig: string | null,
  bucket: SupportedMediaBucket = 'evidence'
): Promise<boolean> {
  const cleanPath = sanitizeEvidencePath(rawPath);
  if (!cleanPath || !expStr || !sig) return false;

  const exp = Number(expStr);
  if (!Number.isFinite(exp) || exp < Math.floor(Date.now() / 1000)) {
    return false;
  }

  try {
    const storedPath = toStoredMediaPath(bucket, cleanPath);
    const expected = await computeSignature(`evidence:${storedPath}:${exp}`);
    return constantTimeEquals(sig, expected);
  } catch {
    return false;
  }
}

const TICKET_ID_RE = /^[a-zA-Z0-9-]{8,80}$/;
const GROUP_HASH_RE = /^[a-zA-Z0-9_-]{3,40}$/;
const CUSTOMER_ID_RE = /^\d{8,16}$/;

export async function createSignedTicketPhotoUploadUrl(
  ticketId: string,
  expiresInSeconds = 60 * 60 * 24 * 3,
  options?: { relative?: boolean; baseUrl?: string }
): Promise<string> {
  const cleanId = String(ticketId || '').trim();
  if (!TICKET_ID_RE.test(cleanId)) {
    throw new Error('ID tiket tidak valid untuk tautan upload foto.');
  }

  const safeTtl = Math.max(300, Math.min(Number(expiresInSeconds) || 60 * 60 * 24 * 3, 60 * 60 * 24 * 7));
  const exp = Math.floor(Date.now() / 1000) + safeTtl;
  const sig = await computeSignature(`ticket-photo-upload:${cleanId}:${exp}`);
  const pathWithQuery = `/upload-foto/${encodeURIComponent(cleanId)}?exp=${exp}&sig=${encodeURIComponent(sig)}`;
  if (options?.relative) return pathWithQuery;
  const base = (options?.baseUrl || CANONICAL_APP_URL).trim().replace(/\/+$/, '');
  return `${base}${pathWithQuery}`;
}

export async function verifyTicketPhotoUploadToken(
  ticketId: string,
  expStr: string | null,
  sig: string | null
): Promise<boolean> {
  const cleanId = String(ticketId || '').trim();
  if (!TICKET_ID_RE.test(cleanId) || !expStr || !sig) return false;

  const exp = Number(expStr);
  if (!Number.isFinite(exp) || exp < Math.floor(Date.now() / 1000)) {
    return false;
  }

  try {
    const expected = await computeSignature(`ticket-photo-upload:${cleanId}:${exp}`);
    return constantTimeEquals(sig, expected);
  } catch {
    return false;
  }
}

export async function createSignedWaPendingConfirmUrl(
  groupHash: string,
  customerId: string,
  expiresInSeconds = 1800,
  options?: { relative?: boolean; baseUrl?: string }
): Promise<string> {
  const cleanGroup = String(groupHash || '').trim();
  const cleanCustomer = String(customerId || '').trim();
  if (!GROUP_HASH_RE.test(cleanGroup) || !CUSTOMER_ID_RE.test(cleanCustomer)) {
    throw new Error('Parameter konfirmasi WA tidak valid.');
  }

  const safeTtl = Math.max(300, Math.min(Number(expiresInSeconds) || 1800, 60 * 60 * 24));
  const exp = Math.floor(Date.now() / 1000) + safeTtl;
  const sig = await computeSignature(`wa-pending-confirm:${cleanGroup}:${cleanCustomer}:${exp}`);
  const pathWithQuery = `/konfirmasi-tiket?g=${encodeURIComponent(cleanGroup)}&c=${encodeURIComponent(cleanCustomer)}&exp=${exp}&sig=${encodeURIComponent(sig)}`;
  if (options?.relative) return pathWithQuery;
  const base = (options?.baseUrl || CANONICAL_APP_URL).trim().replace(/\/+$/, '');
  return `${base}${pathWithQuery}`;
}

export async function verifyWaPendingConfirmToken(
  groupHash: string | null,
  customerId: string | null,
  expStr: string | null,
  sig: string | null
): Promise<boolean> {
  const cleanGroup = String(groupHash || '').trim();
  const cleanCustomer = String(customerId || '').trim();
  if (!GROUP_HASH_RE.test(cleanGroup) || !CUSTOMER_ID_RE.test(cleanCustomer) || !expStr || !sig) {
    return false;
  }

  const exp = Number(expStr);
  if (!Number.isFinite(exp) || exp < Math.floor(Date.now() / 1000)) {
    return false;
  }

  try {
    const expected = await computeSignature(`wa-pending-confirm:${cleanGroup}:${cleanCustomer}:${exp}`);
    return constantTimeEquals(sig, expected);
  } catch {
    return false;
  }
}

export async function saveEvidenceFileToNeon(params: {
  path: string;
  userId: string;
  contentType: string;
  bytes: Uint8Array;
}): Promise<{ path: string; sizeBytes: number }> {
  const cleanPath = sanitizeEvidencePath(params.path);
  if (!cleanPath) {
    throw new Error('Path upload tidak valid.');
  }

  const dataBase64 = bytesToBase64(params.bytes);
  const sizeBytes = params.bytes.byteLength;
  const safeContentType = (params.contentType || 'image/jpeg').slice(0, 120);

  await runNeonSql(
    `INSERT INTO public.evidence_files (path, user_id, content_type, size_bytes, data_base64)
     VALUES ($1, $2::uuid, $3, $4, $5)
     ON CONFLICT (path) DO UPDATE
     SET user_id = EXCLUDED.user_id,
         content_type = EXCLUDED.content_type,
         size_bytes = EXCLUDED.size_bytes,
         data_base64 = EXCLUDED.data_base64,
         created_at = now()`,
    [cleanPath, params.userId, safeContentType, sizeBytes, dataBase64]
  );

  return { path: cleanPath, sizeBytes };
}

export async function getEvidenceFileFromNeon(
  rawPath: string
): Promise<NeonEvidenceFile | null> {
  const cleanPath = sanitizeEvidencePath(rawPath);
  if (!cleanPath) return null;

  const rows = await runNeonSql<NeonEvidenceFile>(
    `SELECT path, user_id::text AS user_id, content_type, size_bytes, data_base64, created_at::text AS created_at
     FROM public.evidence_files
     WHERE path = $1
     LIMIT 1`,
    [cleanPath]
  );

  return rows[0] ?? null;
}

export async function findExistingEvidencePathsInNeon(
  rawPaths: string[]
): Promise<Set<string>> {
  const cleanPaths = Array.from(
    new Set(
      rawPaths
        .map((p) => sanitizeEvidencePath(p))
        .filter((p): p is string => Boolean(p))
    )
  );
  if (cleanPaths.length === 0) return new Set();

  const rows = await runNeonSql<{ path: string }>(
    `SELECT path FROM public.evidence_files WHERE path = ANY($1::text[])`,
    [cleanPaths]
  );

  return new Set(rows.map((r) => r.path));
}

export async function deleteEvidenceFilesFromNeon(
  rawPaths: string[],
  ownerUserId?: string | null
): Promise<number> {
  const cleanPaths = Array.from(
    new Set(
      rawPaths
        .map((p) => sanitizeEvidencePath(p))
        .filter((p): p is string => Boolean(p))
    )
  );
  if (cleanPaths.length === 0) return 0;

  if (ownerUserId) {
    const deleted = await runNeonSql<{ path: string }>(
      `DELETE FROM public.evidence_files
       WHERE path = ANY($1::text[]) AND user_id = $2::uuid
       RETURNING path`,
      [cleanPaths, ownerUserId]
    );
    return deleted.length;
  }

  const deleted = await runNeonSql<{ path: string }>(
    `DELETE FROM public.evidence_files
     WHERE path = ANY($1::text[])
     RETURNING path`,
    [cleanPaths]
  );
  return deleted.length;
}

export async function getEvidenceStatsFromNeon(): Promise<{
  fileCount: number;
  totalBytes: number;
}> {
  const rows = await runNeonSql<{ file_count: number; total_bytes: string | number }>(
    `SELECT count(*)::int AS file_count, COALESCE(sum(size_bytes), 0)::bigint AS total_bytes
     FROM public.evidence_files`
  );
  const row = rows[0];
  return {
    fileCount: Number(row?.file_count ?? 0),
    totalBytes: Number(row?.total_bytes ?? 0),
  };
}
