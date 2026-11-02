import { createHash, timingSafeEqual } from 'node:crypto';

/** Verify-only compatibility. Never use this module to create a new credential.
 * Session.java:511–525,3501–3535,4433–4457; System.HTML:145–146.
 * Charset is owner-established evidence about the original JVM, not the host's
 * locale, the definition XML encoding, or an inference from stored hashes. */
export type LegacyCredentialInput = {
  format?: string;
  charset: string;
  userId: string;
  password: string;
  digest: string;
};
export type LegacyVerification = 'verified' | 'incorrect' | 'reset-required';
const algorithms = new Map([
  ['MD2', { node: 'md2', bytes: 16 }],
  ['MD5', { node: 'md5', bytes: 16 }],
  ['SHA', { node: 'sha1', bytes: 20 }],
  ['SHA1', { node: 'sha1', bytes: 20 }],
  ['SHA-1', { node: 'sha1', bytes: 20 }],
  ['SHA-256', { node: 'sha256', bytes: 32 }],
  ['SHA-384', { node: 'sha384', bytes: 48 }],
  ['SHA-512', { node: 'sha512', bytes: 64 }],
]);
// Bound synchronous compatibility work. Larger legacy policies need an owner
// reset; malformed metadata never inherits the Driver's exception swallowing.
export const MAX_LEGACY_DIGEST_ROUNDS = 10_000;
/** Host-only, no-argument observer for testing completed digest work. Never
 * exposes plaintext, stored/computed bytes, user identity or request data. */
export const legacyCredentialWork = { round: () => {} };
function parseFormat(format: string | undefined) {
  if (format !== undefined && typeof format !== 'string') return undefined;
  const parts = (format || 'MD5;1;false').split(';');
  if (parts.length > 3) return undefined;
  const algorithm = algorithms.get(parts[0]!.toUpperCase());
  const rounds = parts[1] === undefined ? '1' : parts[1];
  const salted = parts[2] === undefined ? 'false' : parts[2].toLowerCase();
  if (!algorithm || !/^\+?\d{1,6}$/.test(rounds) || !['true', 'false'].includes(salted))
    return undefined;
  const count = Number(rounds);
  return count >= 1 && count <= MAX_LEGACY_DIGEST_ROUNDS
    ? { ...algorithm, count, salted: salted === 'true' }
    : undefined;
}

let windows31j: Map<string, Uint8Array | null> | undefined;
function windows31jMap() {
  if (windows31j) return windows31j;
  const map = new Map<string, Uint8Array | null>();
  const decoder = new TextDecoder('shift_jis', { fatal: true });
  const add = (bytes: number[]) => {
    try {
      const text = decoder.decode(Uint8Array.from(bytes));
      if ([...text].length !== 1) return;
      if (!map.has(text)) map.set(text, Uint8Array.from(bytes));
      else map.set(text, null); // Non-canonical duplicate mappings are not guessed.
    } catch {
      /* Unassigned code point. */
    }
  };
  for (let i = 0; i <= 255; i++) add([i]);
  for (let lead = 0x81; lead <= 0xfc; lead++) {
    if (lead > 0x9f && lead < 0xe0) continue;
    for (let trail = 0x40; trail <= 0xfc; trail++) if (trail !== 0x7f) add([lead, trail]);
  }
  windows31j = map;
  return map;
}
function encode(text: string, charset: string): Uint8Array | undefined {
  // Java replaces unmappable input by default. Do not risk authenticating a
  // lossy replacement collision: require a reset for unrepresentable strings.
  if (Buffer.from(text, 'utf8').toString('utf8') !== text) return undefined;
  switch (charset.toUpperCase()) {
    case 'UTF-8':
      return Buffer.from(text, 'utf8');
    case 'US-ASCII':
      return [...text].every((char) => char.charCodeAt(0) <= 127)
        ? Buffer.from(text, 'ascii')
        : undefined;
    case 'ISO-8859-1':
      return [...text].every((char) => char.charCodeAt(0) <= 255)
        ? Buffer.from(text, 'latin1')
        : undefined;
    case 'UTF-16LE':
      return Buffer.from(text, 'utf16le');
    case 'UTF-16BE':
      return Buffer.from(text, 'utf16le').swap16();
    case 'WINDOWS-31J': {
      const map = windows31jMap();
      const chunks = [...text].map((char) => map.get(char));
      return chunks.every((chunk) => chunk != null)
        ? Buffer.concat(chunks as Uint8Array[])
        : undefined;
    }
    default:
      return undefined;
  }
}

// RFC 1319 section 3, the pi-derived permutation table. Portable MD2 is kept
// here solely because OpenSSL/Node commonly omit this documented legacy scheme.
const substitution = Uint8Array.from([
  41, 46, 67, 201, 162, 216, 124, 1, 61, 54, 84, 161, 236, 240, 6, 19, 98, 167, 5, 243, 192, 199,
  115, 140, 152, 147, 43, 217, 188, 76, 130, 202, 30, 155, 87, 60, 253, 212, 224, 22, 103, 66, 111,
  24, 138, 23, 229, 18, 190, 78, 196, 214, 218, 158, 222, 73, 160, 251, 245, 142, 187, 47, 238, 122,
  169, 104, 121, 145, 21, 178, 7, 63, 148, 194, 16, 137, 11, 34, 95, 33, 128, 127, 93, 154, 90, 144,
  50, 39, 53, 62, 204, 231, 191, 247, 151, 3, 255, 25, 48, 179, 72, 165, 181, 209, 215, 94, 146, 42,
  172, 86, 170, 198, 79, 184, 56, 210, 150, 164, 125, 182, 118, 252, 107, 226, 156, 116, 4, 241, 69,
  157, 112, 89, 100, 113, 135, 32, 134, 91, 207, 101, 230, 45, 168, 2, 27, 96, 37, 173, 174, 176,
  185, 246, 28, 70, 97, 105, 52, 64, 126, 15, 85, 71, 163, 35, 221, 81, 175, 58, 195, 92, 249, 206,
  186, 197, 234, 38, 44, 83, 13, 110, 133, 40, 132, 9, 211, 223, 205, 244, 65, 129, 77, 82, 106,
  220, 55, 200, 108, 193, 171, 250, 36, 225, 123, 8, 12, 189, 177, 74, 120, 136, 149, 139, 227, 99,
  232, 109, 233, 203, 213, 254, 59, 0, 29, 57, 242, 239, 183, 14, 102, 88, 208, 228, 166, 119, 114,
  248, 235, 117, 75, 10, 49, 68, 80, 180, 143, 237, 31, 26, 219, 153, 141, 51, 159, 17, 131, 20,
]);
function md2(bytes: Uint8Array): Buffer {
  const padding = 16 - (bytes.length % 16);
  const padded = Buffer.concat([bytes, Buffer.alloc(padding, padding)]);
  const checksum = new Uint8Array(16);
  let last = 0;
  for (let block = 0; block < padded.length; block += 16)
    for (let j = 0; j < 16; j++) {
      checksum[j] = checksum[j]! ^ substitution[padded[block + j]! ^ last]!;
      last = checksum[j]!;
    }
  const input = Buffer.concat([padded, checksum]);
  const state = new Uint8Array(48);
  for (let block = 0; block < input.length; block += 16) {
    for (let j = 0; j < 16; j++) {
      state[16 + j] = input[block + j]!;
      state[32 + j] = state[j]! ^ state[16 + j]!;
    }
    let t = 0;
    for (let round = 0; round < 18; round++) {
      for (let k = 0; k < 48; k++) {
        state[k] = state[k]! ^ substitution[t]!;
        t = state[k]!;
      }
      t = (t + round) & 255;
    }
  }
  return Buffer.from(state.subarray(0, 16));
}

/** Returns only a disposition, never a plaintext, computed or stored digest.
 * Owner guidance belongs to an authenticated management channel; runtime login
 * must map BOTH incorrect and reset-required to its uniform denial response. */
export function verifyLegacyCredential(input: LegacyCredentialInput): LegacyVerification {
  try {
    const policy = parseFormat(input.format);
    if (
      !policy ||
      typeof input.charset !== 'string' ||
      !input.charset ||
      typeof input.userId !== 'string' ||
      !input.userId ||
      input.userId.length > 256 ||
      Buffer.byteLength(input.userId, 'utf8') > 256
    )
      return 'reset-required';
    if (
      typeof input.password !== 'string' ||
      !input.password ||
      Buffer.byteLength(input.password, 'utf8') > 1024
    )
      return 'incorrect';
    let value = input.password;
    let computed: Buffer | undefined;
    for (let i = 0; i < policy.count; i++) {
      const bytes = encode(value + (policy.salted ? input.userId : ''), input.charset);
      if (!bytes) return 'reset-required';
      computed =
        policy.node === 'md2' ? md2(bytes) : createHash(policy.node).update(bytes).digest();
      value = computed.toString('hex');
      legacyCredentialWork.round();
    }
    // Stored digest presence/shape is private account state. It cannot select
    // how much legacy work is done for a failed login. Validate only after the
    // full project-policy work (including a missing account's dummy candidate).
    if (
      typeof input.digest !== 'string' ||
      !new RegExp(`^[0-9a-f]{${policy.bytes * 2}}$`).test(input.digest)
    )
      return 'reset-required';
    return timingSafeEqual(computed!, Buffer.from(input.digest, 'hex')) ? 'verified' : 'incorrect';
  } catch {
    // Includes unsupported host crypto algorithms; no silent MD5 fallback/log.
    return 'reset-required';
  }
}
