// Low-level bounded decoding utilities: content sniffing, XOR(0x0B) + Base64URL,
// bounded gzip decompression (native DecompressionStream), and k146 second-layer decode.

export const LIMITS = Object.freeze({
  MAX_FILE_BYTES: 256 * 1024 * 1024,
  MAX_XML_BYTES: 1024 * 1024 * 1024,
  MAX_JSON_BYTES: 32 * 1024 * 1024,
  MAX_K146_ENCODED_CHARS: 512 * 1024,
  MAX_K146_BYTES: 256 * 1024,
  MAX_K136_CHARS: 512 * 1024,
  MAX_K88_CHARS: 16 * 1024,
  MAX_NAME_CHARS: 4096,
  MAX_KEY_CHARS: 256,
  MAX_XML_DEPTH: 64,
  MAX_ENTRIES: 500_000,
  MAX_SESSION_COUNT: 50_000,
  MAX_ATTEMPT_TOKENS: 200_000,
  MAX_REPEAT_COUNT: 100_000,
  MAX_TOTAL_PROGRESS_EVENTS: 2_000_000,
});

const XOR_KEY = 0x0b;
const CHUNK_SIZE = 131_072; // Divisible by 4 so streaming base64url chunks carry zero remainder.

// Pre-XOR values corresponding to '=', '\0', '\r', '\n'
const TRIM_PRE_XOR = new Set([0x3d ^ XOR_KEY, 0x00 ^ XOR_KEY, 0x0d ^ XOR_KEY, 0x0a ^ XOR_KEY]);

// Base64URL character lookup: -1 invalid, 0..63 value
const B64URL_MAP = new Int8Array(128).fill(-1);
for (let i = 0; i < 26; i++) B64URL_MAP[65 + i] = i;       // A-Z
for (let i = 0; i < 26; i++) B64URL_MAP[97 + i] = 26 + i;  // a-z
for (let i = 0; i < 10; i++) B64URL_MAP[48 + i] = 52 + i;  // 0-9
B64URL_MAP[45] = 62; // -
B64URL_MAP[95] = 63; // _

/**
 * Decode a strict Base64URL string (without XOR) into bytes.
 * Trailing '=' padding is optional; internal '=' or invalid characters throw.
 */
export function decodeBase64UrlString(input, maxOutputBytes = LIMITS.MAX_K146_BYTES) {
  if (typeof input !== 'string') throw new Error('BASE64_INVALID');
  let len = input.length;
  while (len > 0 && (input.charCodeAt(len - 1) === 0x0a || input.charCodeAt(len - 1) === 0x0d || input.charCodeAt(len - 1) === 0x20 || input.charCodeAt(len - 1) === 0x09)) {
    len--;
  }
  while (len > 0 && input.charCodeAt(len - 1) === 0x3d) {
    len--;
  }
  if (len === 0) return new Uint8Array(0);
  const rem = len & 3;
  if (rem === 1) throw new Error('BASE64_INVALID_LENGTH');
  const outLen = Math.floor(len / 4) * 3 + (rem === 2 ? 1 : rem === 3 ? 2 : 0);
  if (outLen > maxOutputBytes) throw new Error('BASE64_OUTPUT_TOO_LARGE');

  const out = new Uint8Array(outLen);
  let pos = 0;
  let i = 0;
  for (; i + 3 < len; i += 4) {
    const c0 = input.charCodeAt(i);
    const c1 = input.charCodeAt(i + 1);
    const c2 = input.charCodeAt(i + 2);
    const c3 = input.charCodeAt(i + 3);
    if ((c0 | c1 | c2 | c3) > 127) throw new Error('BASE64_INVALID_CHAR');
    const v0 = B64URL_MAP[c0];
    const v1 = B64URL_MAP[c1];
    const v2 = B64URL_MAP[c2];
    const v3 = B64URL_MAP[c3];
    if ((v0 | v1 | v2 | v3) < 0) throw new Error('BASE64_INVALID_CHAR');
    out[pos++] = (v0 << 2) | (v1 >> 4);
    out[pos++] = ((v1 & 0x0f) << 4) | (v2 >> 2);
    out[pos++] = ((v2 & 0x03) << 6) | v3;
  }
  if (rem === 2) {
    const c0 = input.charCodeAt(i);
    const c1 = input.charCodeAt(i + 1);
    if ((c0 | c1) > 127) throw new Error('BASE64_INVALID_CHAR');
    const v0 = B64URL_MAP[c0];
    const v1 = B64URL_MAP[c1];
    if ((v0 | v1) < 0) throw new Error('BASE64_INVALID_CHAR');
    out[pos++] = (v0 << 2) | (v1 >> 4);
  } else if (rem === 3) {
    const c0 = input.charCodeAt(i);
    const c1 = input.charCodeAt(i + 1);
    const c2 = input.charCodeAt(i + 2);
    if ((c0 | c1 | c2) > 127) throw new Error('BASE64_INVALID_CHAR');
    const v0 = B64URL_MAP[c0];
    const v1 = B64URL_MAP[c1];
    const v2 = B64URL_MAP[c2];
    if ((v0 | v1 | v2) < 0) throw new Error('BASE64_INVALID_CHAR');
    out[pos++] = (v0 << 2) | (v1 >> 4);
    out[pos++] = ((v1 & 0x0f) << 4) | (v2 >> 2);
  }
  return out;
}

/**
 * Decode a single chunk of pre-XOR bytes (length divisible by 4 unless final).
 */
function decodeXorBase64Chunk(view, start, end, isFinal) {
  const len = end - start;
  const rem = len & 3;
  if (rem === 1) throw new Error('BASE64_INVALID_LENGTH');
  if (!isFinal && rem !== 0) throw new Error('BASE64_CHUNK_MISALIGNED');
  const outLen = Math.floor(len / 4) * 3 + (rem === 2 ? 1 : rem === 3 ? 2 : 0);
  const out = new Uint8Array(outLen);
  let pos = 0;
  let i = start;
  for (; i + 3 < end; i += 4) {
    const c0 = view[i] ^ XOR_KEY;
    const c1 = view[i + 1] ^ XOR_KEY;
    const c2 = view[i + 2] ^ XOR_KEY;
    const c3 = view[i + 3] ^ XOR_KEY;
    if ((c0 | c1 | c2 | c3) > 127) throw new Error('BASE64_INVALID_CHAR');
    const v0 = B64URL_MAP[c0];
    const v1 = B64URL_MAP[c1];
    const v2 = B64URL_MAP[c2];
    const v3 = B64URL_MAP[c3];
    if ((v0 | v1 | v2 | v3) < 0) throw new Error('BASE64_INVALID_CHAR');
    out[pos++] = (v0 << 2) | (v1 >> 4);
    out[pos++] = ((v1 & 0x0f) << 4) | (v2 >> 2);
    out[pos++] = ((v2 & 0x03) << 6) | v3;
  }
  if (rem === 2) {
    const c0 = view[i] ^ XOR_KEY;
    const c1 = view[i + 1] ^ XOR_KEY;
    if ((c0 | c1) > 127) throw new Error('BASE64_INVALID_CHAR');
    const v0 = B64URL_MAP[c0];
    const v1 = B64URL_MAP[c1];
    if ((v0 | v1) < 0) throw new Error('BASE64_INVALID_CHAR');
    out[pos++] = (v0 << 2) | (v1 >> 4);
  } else if (rem === 3) {
    const c0 = view[i] ^ XOR_KEY;
    const c1 = view[i + 1] ^ XOR_KEY;
    const c2 = view[i + 2] ^ XOR_KEY;
    if ((c0 | c1 | c2) > 127) throw new Error('BASE64_INVALID_CHAR');
    const v0 = B64URL_MAP[c0];
    const v1 = B64URL_MAP[c1];
    const v2 = B64URL_MAP[c2];
    if ((v0 | v1 | v2) < 0) throw new Error('BASE64_INVALID_CHAR');
    out[pos++] = (v0 << 2) | (v1 >> 4);
    out[pos++] = ((v1 & 0x0f) << 4) | (v2 >> 2);
  }
  return out;
}

/**
 * Compute effective end offset after stripping trailing NUL bytes and
 * pre-XOR '=', '\0', '\r', '\n'.
 */
function findTrimmedEnd(bytes) {
  let end = bytes.length;
  while (end > 0 && bytes[end - 1] === 0) end--;
  while (end > 0 && TRIM_PRE_XOR.has(bytes[end - 1])) end--;
  return end;
}

/**
 * Sniff container format strictly by content, never by file extension.
 * Returns 'gd-dat' | 'plain-plist' | 'json' | 'empty' | 'unknown'.
 */
export function sniffContainerFormat(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.length === 0) return 'empty';
  let start = 0;
  // Optional UTF-8 BOM
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    start = 3;
  }
  while (
    start < bytes.length &&
    (bytes[start] === 0x20 || bytes[start] === 0x09 || bytes[start] === 0x0a || bytes[start] === 0x0d)
  ) {
    start++;
  }
  if (start >= bytes.length) return 'empty';

  const first = bytes[start];
  if (first === 0x7b /* '{' */) {
    return 'json';
  }
  if (first === 0x3c /* '<' */) {
    const head = new TextDecoder('ascii', { fatal: false }).decode(bytes.subarray(start, Math.min(bytes.length, start + 64)));
    if (head.startsWith('<?xml') || head.startsWith('<plist') || head.startsWith('<!')) {
      return 'plain-plist';
    }
  }

  // Test XOR(0x0B) + Base64URL leading 8 chars -> gzip magic 0x1F 0x8B
  const end = findTrimmedEnd(bytes);
  if (end >= 4) {
    try {
      const sampleEnd = Math.min(end, 8);
      const isFinal = sampleEnd === end;
      const head = decodeXorBase64Chunk(bytes, 0, sampleEnd, isFinal);
      if (head.length >= 2 && head[0] === 0x1f && head[1] === 0x8b) {
        return 'gd-dat';
      }
    } catch {
      // Not valid XOR+Base64URL GD container
    }
  }
  return 'unknown';
}

/**
 * Create a streaming ReadableStream that XOR(0x0B) + Base64URL-decodes a GD DAT buffer.
 */
export function createXorBase64GzipStream(bytes) {
  const end = findTrimmedEnd(bytes);
  if (end === 0) throw new Error('EMPTY_DAT');
  let pos = 0;
  return new ReadableStream({
    pull(controller) {
      if (pos >= end) {
        controller.close();
        return;
      }
      const next = Math.min(pos + CHUNK_SIZE, end);
      try {
        const chunk = decodeXorBase64Chunk(bytes, pos, next, next === end);
        pos = next;
        if (chunk.length > 0) controller.enqueue(chunk);
      } catch (err) {
        controller.error(err);
      }
    },
  });
}

/**
 * Stream-decompress a gzip ReadableStream enforcing a strict output byte cap.
 */
export function createBoundedGunzipStream(gzipStream, maxBytes = LIMITS.MAX_XML_BYTES) {
  if (typeof DecompressionStream !== 'function') {
    throw new Error('DECOMPRESSION_STREAM_UNSUPPORTED');
  }
  let total = 0;
  const limiter = new TransformStream({
    transform(chunk, controller) {
      total += chunk.byteLength;
      if (total > maxBytes) {
        controller.error(new Error('DECOMPRESSED_TOO_LARGE'));
        return;
      }
      controller.enqueue(chunk);
    },
  });
  return gzipStream.pipeThrough(new DecompressionStream('gzip')).pipeThrough(limiter);
}

/**
 * Decompress a small gzip Uint8Array (e.g. k146 entry) with a strict output byte limit.
 */
export async function gunzipBytesBounded(gzipBytes, maxBytes = LIMITS.MAX_K146_BYTES) {
  if (gzipBytes.length < 18 || gzipBytes[0] !== 0x1f || gzipBytes[1] !== 0x8b) {
    throw new Error('GZIP_INVALID_HEADER');
  }
  if (typeof DecompressionStream !== 'function') {
    throw new Error('DECOMPRESSION_STREAM_UNSUPPORTED');
  }
  const source = new ReadableStream({
    start(controller) {
      controller.enqueue(gzipBytes);
      controller.close();
    },
  });
  const ds = source.pipeThrough(new DecompressionStream('gzip'));
  const reader = ds.getReader();
  const chunks = [];
  let total = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel('DECOMPRESSED_TOO_LARGE').catch(() => {});
        throw new Error('K146_TOO_LARGE');
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.byteLength;
  }
  return out;
}

/**
 * Decode a single k146 field value: Base64URL (NO XOR) -> gzip -> UTF-8 text.
 */
export async function decodeK146Text(encoded) {
  if (typeof encoded !== 'string' || encoded.length === 0) return '';
  if (encoded.length > LIMITS.MAX_K146_ENCODED_CHARS) {
    throw new Error('K146_ENCODED_TOO_LARGE');
  }
  const gzipBytes = decodeBase64UrlString(encoded, LIMITS.MAX_K146_BYTES * 2);
  const raw = await gunzipBytesBounded(gzipBytes, LIMITS.MAX_K146_BYTES);
  return new TextDecoder('utf-8', { fatal: false }).decode(raw);
}
