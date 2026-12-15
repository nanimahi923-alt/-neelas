function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

export async function hashPassword(password: string, customSalt?: string, iterations = 200000): Promise<string> {
  const saltBytes = new Uint8Array(16);
  if (!customSalt) {
    crypto.getRandomValues(saltBytes);
  }
  const salt = customSalt || bytesToHex(saltBytes);
  const enc = new TextEncoder();
  const keyMaterial = await crypto.subtle.importKey(
    'raw',
    enc.encode(password),
    { name: 'PBKDF2' },
    false,
    ['deriveBits']
  );
  const bits = await crypto.subtle.deriveBits(
    {
      name: 'PBKDF2',
      salt: enc.encode(salt),
      iterations,
      hash: 'SHA-256',
    },
    keyMaterial,
    256
  );
  const dk = bytesToHex(new Uint8Array(bits));
  return `pbkdf2$${iterations}$${salt}$${dk}`;
}

export async function verifyPassword(password: string, storedHash: string): Promise<boolean> {
  try {
    const parts = String(storedHash || '').split('$');
    if (parts.length !== 4 || parts[0] !== 'pbkdf2') return false;
    const iters = parseInt(parts[1], 10);
    const salt = parts[2];
    const expectedDk = parts[3];
    if (!Number.isFinite(iters) || iters <= 0 || !salt || !expectedDk) return false;
    const derived = await hashPassword(password, salt, iters);
    const derivedDk = derived.split('$')[3] || '';
    return constantTimeEqual(derivedDk, expectedDk);
  } catch {
    return false;
  }
}

async function sha256Hex(input: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(input));
  return bytesToHex(new Uint8Array(digest));
}

export const STAFF_AUTH_EMAIL_DOMAIN = 'staff.neelas.app';
export const MAX_STAFF_AUTH_SLOTS = 8;

export async function toStaffAuthEmail(
  workspaceId: string,
  username: string,
  slot = 1
): Promise<string> {
  const safeSlot = Number.isFinite(slot) && slot > 1 ? Math.floor(slot) : 1;
  const suffix = safeSlot > 1 ? `:v${safeSlot}` : '';
  const norm = `${workspaceId.trim()}:${username.trim().toLowerCase()}${suffix}`;
  const hash = await sha256Hex(`neela_staff_email_v1:${norm}`);
  return `stf_${hash.slice(0, 24)}@${STAFF_AUTH_EMAIL_DOMAIN}`;
}

export async function deriveStaffAuthSecret(
  workspaceId: string,
  username: string,
  password: string
): Promise<string> {
  const norm = `${workspaceId.trim()}:${username.trim().toLowerCase()}:${password}`;
  const hash = await sha256Hex(`neela_staff_secret_v1:${norm}`);
  return `Ns!${hash.slice(0, 40)}`;
}
