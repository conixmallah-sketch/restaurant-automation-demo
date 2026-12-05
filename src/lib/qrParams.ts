export const MAX_TABLES = 50;
export const TABLE_CODE_LENGTH = 7;
export const TABLE_CODE_ALPHABET = 'abcdefghijklmnopqrstuvwxyz0123456789';

export interface ParsedTableCodeParams {
  rawTableParam: string;
  validTableCode: string;
  rawSessionParam: string;
  validSessionId: string;
}

export function clampNumberOfTables(val: unknown): number {
  const n = Number(val);
  if (!Number.isFinite(n) || n < 1) return 12;
  return Math.max(1, Math.min(MAX_TABLES, Math.round(n)));
}

export function isValidTableNumberStr(val: string): boolean {
  return /^([1-9]|[1-4][0-9]|50)$/.test(val);
}

export function isValidTableCode(val: string): boolean {
  return val.length === TABLE_CODE_LENGTH && /^[a-z0-9]{7}$/.test(val);
}

export function isValidTableSessionId(val: string): boolean {
  return val.length >= 20 && val.length <= 64 && /^[a-zA-Z0-9_-]+$/.test(val);
}

/**
 * Generates a cryptographically uniform 7-character lowercase alphanumeric code,
 * checking against any already-used codes to avoid in-memory collisions.
 */
export function generateRandomTableCode(
  usedCodes?: Set<string>,
  maxAttempts = 100
): string {
  const alphabetLen = TABLE_CODE_ALPHABET.length; // 36
  const maxValidUint32 = Math.floor(0x100000000 / alphabetLen) * alphabetLen;
  const buf = new Uint32Array(1);

  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    let code = '';
    for (let i = 0; i < TABLE_CODE_LENGTH; i += 1) {
      let rand: number;
      do {
        crypto.getRandomValues(buf);
        rand = buf[0];
      } while (rand >= maxValidUint32);
      code += TABLE_CODE_ALPHABET[rand % alphabetLen];
    }
    if (!usedCodes || !usedCodes.has(code)) {
      return code;
    }
  }

  throw new Error('Could not generate a unique table code after maximum attempts.');
}

export function extractTableCodeParam(search: string): ParsedTableCodeParams {
  const params = new URLSearchParams(search);
  const rawTableParam = (params.get('table') || '').trim();
  const normalized = rawTableParam.toLowerCase();
  const rawSessionParam = (params.get('session') || '').trim();
  return {
    rawTableParam,
    validTableCode: isValidTableCode(normalized) ? normalized : '',
    rawSessionParam,
    validSessionId: isValidTableSessionId(rawSessionParam) ? rawSessionParam : '',
  };
}

export function buildTableQrUrl(origin: string, tableCode: string): string {
  return `${origin}/?table=${encodeURIComponent(tableCode)}`;
}

export function buildTableSessionPath(tableCode: string, sessionId: string): string {
  return `/?table=${encodeURIComponent(tableCode)}&session=${encodeURIComponent(sessionId)}`;
}

