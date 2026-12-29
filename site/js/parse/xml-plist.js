// Streaming XML plist state-machine parser (zero DOM, zero full-file regex).
// Supports GD short tags (<k>, <d>, <s>, <i>, <r>, <t>, <f>, <a>) and standard plist tags.
// Strictly forbids DOCTYPE, ENTITY, and external references.
// Only buffers text for whitelisted keys/fields, avoiding RAM spikes on k4 / k128 / k131 / GJA_*.

import { LIMITS } from '../decode/bytes.js';

const DICT_TAGS = new Set(['d', 'dict']);
const KEY_TAGS = new Set(['k', 'key']);
const STRING_TAGS = new Set(['s', 'string']);
const INT_TAGS = new Set(['i', 'integer']);
const REAL_TAGS = new Set(['r', 'real']);
const TRUE_TAGS = new Set(['t', 'true']);
const FALSE_TAGS = new Set(['f', 'false']);
const ARRAY_TAGS = new Set(['a', 'array']);

const NAMED_ENTITIES = Object.freeze({
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
});

function isValidXmlChar(cp) {
  return (
    cp === 0x09 ||
    cp === 0x0a ||
    cp === 0x0d ||
    (cp >= 0x20 && cp <= 0xd7ff) ||
    (cp >= 0xe000 && cp <= 0xfffd) ||
    (cp >= 0x10000 && cp <= 0x10ffff)
  );
}

function sanitizeControlChars(text) {
  let out = '';
  let last = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    // Surrogate pair handling
    if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) {
      const lo = text.charCodeAt(i + 1);
      if (lo >= 0xdc00 && lo <= 0xdfff) {
        const cp = ((code - 0xd800) << 10) + (lo - 0xdc00) + 0x10000;
        if (!isValidXmlChar(cp)) {
          out += text.slice(last, i) + '\ufffd';
          last = i + 2;
        }
        i++;
        continue;
      }
      out += text.slice(last, i) + '\ufffd';
      last = i + 1;
      continue;
    }
    if (code >= 0xdc00 && code <= 0xdfff) {
      out += text.slice(last, i) + '\ufffd';
      last = i + 1;
      continue;
    }
    if (!isValidXmlChar(code)) {
      out += text.slice(last, i) + '\ufffd';
      last = i + 1;
    }
  }
  return last === 0 ? text : out + text.slice(last);
}

function decodeEntities(raw) {
  if (raw.indexOf('&') === -1) return raw;
  return raw.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|[a-zA-Z]+);?/g, (match, body) => {
    if (!match.endsWith(';')) {
      return '\ufffd';
    }
    if (body.charCodeAt(0) === 35 /* '#' */) {
      const isHex = body.charCodeAt(1) === 120 /* 'x' */ || body.charCodeAt(1) === 88 /* 'X' */;
      const digits = isHex ? body.slice(2) : body.slice(1);
      if (digits.length === 0 || digits.length > 10) return '\ufffd';
      const cp = parseInt(digits, isHex ? 16 : 10);
      if (!Number.isInteger(cp) || !isValidXmlChar(cp)) return '\ufffd';
      return String.fromCodePoint(cp);
    }
    return Object.prototype.hasOwnProperty.call(NAMED_ENTITIES, body)
      ? NAMED_ENTITIES[body]
      : '\ufffd';
  });
}

function valueKindOf(tag) {
  if (DICT_TAGS.has(tag)) return 'dict';
  if (ARRAY_TAGS.has(tag)) return 'array';
  if (STRING_TAGS.has(tag)) return 'string';
  if (INT_TAGS.has(tag)) return 'int';
  if (REAL_TAGS.has(tag)) return 'real';
  if (TRUE_TAGS.has(tag)) return 'true';
  if (FALSE_TAGS.has(tag)) return 'false';
  return 'other';
}

function isSimpleTagChar(code) {
  return (
    (code >= 65 && code <= 90) ||
    (code >= 97 && code <= 122) ||
    (code >= 48 && code <= 57) ||
    code === 95 || // _
    code === 45 || // -
    code === 58    // :
  );
}

/**
 * Create a streaming XML plist parser driven by callback hooks.
 *
 * Hooks:
 * - shouldCaptureSection(sectionName): boolean
 * - onSectionStart(sectionName)
 * - onSectionEnd(sectionName)
 * - onSectionScalar(sectionName, key, value, kind)
 * - onTableEntryStart(sectionName, entryKey)
 * - onTableEntryEnd(sectionName, entryKey, malformed)
 * - getFieldCap(sectionName, entryKey, fieldKey): number (0 = skip without buffering)
 * - onTableField(sectionName, entryKey, fieldKey, value, kind, truncated)
 * - onDocScalar(sectionName, value, kind)
 * - getDocFieldCap(sectionName): number (0 = skip without buffering)
 * - onWarning(code)
 */
export function createPlistStreamParser(hooks, options = {}) {
  const maxDepth = options.maxDepth ?? LIMITS.MAX_XML_DEPTH;
  const maxEntries = options.maxEntries ?? LIMITS.MAX_ENTRIES;
  const maxKeyChars = options.maxKeyChars ?? LIMITS.MAX_KEY_CHARS;

  let leftover = '';
  let seenFirstChunk = false;
  let rootSeen = false;
  let plistOpen = false;
  let plistClosed = false;
  let entryCount = 0;

  // Element stack tracks structural context at every depth.
  // Frame: { tag, kind, phase?, key?, section?, captureSection?, isTableEntry?, malformed?, expectKey?, keyOverflow? }
  const stack = [];

  // Active text capture (only allocated for whitelisted fields!)
  let capturing = false;
  let captureBuf = '';
  let captureCap = 0;
  let captureTruncated = false;

  // Top-level dict frame (depth 2 inside plist->dict)
  let topExpectKey = true;
  let topKey = null;
  let topKeyCaptured = false;
  let topKeyOverflow = false;

  // Depth-3 selected section dict frame
  let sectionName = null;
  let sectionCapturing = false;
  let sectionExpectKey = true;
  let sectionEntryKey = null;
  let sectionEntryKeyOverflow = false;

  // Depth-4 level dict frame (inside a selected section entry)
  let entryOpen = false;
  let entryMalformed = false;
  let entryExpectKey = true;
  let entryFieldKey = null;
  let entryFieldKeyOverflow = false;

  function beginCapture(cap) {
    capturing = cap > 0;
    captureBuf = '';
    captureCap = cap;
    captureTruncated = false;
  }

  function appendText(text) {
    if (!capturing || text.length === 0) return;
    if (captureTruncated) return;
    const cleaned = sanitizeControlChars(text);
    const remaining = captureCap - captureBuf.length;
    if (cleaned.length <= remaining) {
      captureBuf += cleaned;
    } else {
      captureBuf += cleaned.slice(0, Math.max(0, remaining));
      captureTruncated = true;
    }
  }

  function finishCapture() {
    if (!capturing) return { text: '', truncated: false };
    const decoded = decodeEntities(captureBuf);
    const truncated = captureTruncated;
    capturing = false;
    captureBuf = '';
    captureCap = 0;
    captureTruncated = false;
    return { text: decoded, truncated };
  }

  function bumpEntry() {
    entryCount++;
    if (entryCount > maxEntries) {
      throw new Error('XML_MAX_ENTRIES_EXCEEDED');
    }
  }

  function handleStartTag(tag, selfClosing) {
    if (plistClosed) {
      throw new Error('XML_TRAILING_ELEMENT');
    }
    const nextDepth = stack.length + 1;
    if (nextDepth > maxDepth) {
      throw new Error('XML_MAX_DEPTH_EXCEEDED');
    }
    const kind = valueKindOf(tag);

    if (nextDepth === 1) {
      if (tag !== 'plist' || selfClosing) {
        throw new Error('XML_NOT_PLIST');
      }
      plistOpen = true;
      stack.push({ tag, kind: 'plist' });
      return;
    }

    if (nextDepth === 2) {
      if (rootSeen || kind !== 'dict') {
        throw new Error('XML_INVALID_ROOT_DICT');
      }
      rootSeen = true;
      topExpectKey = true;
      topKey = null;
      topKeyCaptured = false;
      topKeyOverflow = false;
      stack.push({ tag, kind: 'dict' });
      if (selfClosing) {
        stack.pop();
      }
      return;
    }

    if (nextDepth === 3) {
      if (topExpectKey) {
        if (!KEY_TAGS.has(tag)) {
          throw new Error('XML_EXPECTED_TOP_KEY');
        }
        topKey = null;
        topKeyCaptured = false;
        topKeyOverflow = false;
        beginCapture(maxKeyChars);
        stack.push({ tag, kind: 'key' });
        if (selfClosing) {
          handleEndTag(tag);
        }
        return;
      }
      bumpEntry();
      const sName = topKey;
      const shouldCap = sName !== null && !topKeyOverflow && hooks.shouldCaptureSection?.(sName);
      sectionName = sName;
      sectionCapturing = Boolean(shouldCap);
      sectionExpectKey = true;
      sectionEntryKey = null;
      sectionEntryKeyOverflow = false;

      if (kind === 'dict') {
        if (sectionCapturing) hooks.onSectionStart?.(sName);
        stack.push({ tag, kind: 'dict', isSectionDict: true });
        if (selfClosing) {
          handleEndTag(tag);
        }
        return;
      }
      const docCap = !topKeyOverflow && sName !== null ? (hooks.getDocFieldCap?.(sName) ?? 0) : 0;
      if (kind === 'true' || kind === 'false') {
        capturing = false;
        stack.push({ tag, kind, isDocScalar: true });
        if (selfClosing) handleEndTag(tag);
        return;
      }
      if (kind === 'array') {
        capturing = false;
        stack.push({ tag, kind: 'array', isDocScalar: false });
        if (selfClosing) handleEndTag(tag);
        return;
      }
      beginCapture(docCap);
      stack.push({ tag, kind, isDocScalar: docCap > 0 });
      if (selfClosing) handleEndTag(tag);
      return;
    }

    if (nextDepth === 4 && sectionName !== null && stack[2]?.isSectionDict) {
      if (sectionExpectKey) {
        if (!KEY_TAGS.has(tag)) {
          throw new Error('XML_EXPECTED_SECTION_KEY');
        }
        sectionEntryKey = null;
        sectionEntryKeyOverflow = false;
        beginCapture(maxKeyChars);
        stack.push({ tag, kind: 'key' });
        if (selfClosing) handleEndTag(tag);
        return;
      }
      bumpEntry();
      if (kind === 'dict') {
        entryOpen = true;
        entryMalformed = false;
        entryExpectKey = true;
        entryFieldKey = null;
        entryFieldKeyOverflow = false;
        if (sectionCapturing && sectionEntryKey !== null && !sectionEntryKeyOverflow) {
          hooks.onTableEntryStart?.(sectionName, sectionEntryKey);
        }
        stack.push({ tag, kind: 'dict', isTableEntry: true });
        if (selfClosing) handleEndTag(tag);
        return;
      }
      if (sectionCapturing && sectionEntryKey !== null && !sectionEntryKeyOverflow && kind !== 'array') {
        if (kind === 'true' || kind === 'false') {
          capturing = false;
          stack.push({ tag, kind, isSectionScalar: true });
        } else {
          beginCapture(maxKeyChars);
          stack.push({ tag, kind, isSectionScalar: true });
        }
      } else {
        capturing = false;
        stack.push({ tag, kind, isSectionScalar: false });
      }
      if (selfClosing) handleEndTag(tag);
      return;
    }

    if (nextDepth === 5 && entryOpen && stack[3]?.isTableEntry) {
      if (entryExpectKey) {
        if (!KEY_TAGS.has(tag)) {
          entryMalformed = true;
          capturing = false;
          stack.push({ tag, kind, isEntryField: false });
          if (selfClosing) handleEndTag(tag);
          return;
        }
        entryFieldKey = null;
        entryFieldKeyOverflow = false;
        beginCapture(maxKeyChars);
        stack.push({ tag, kind: 'key' });
        if (selfClosing) handleEndTag(tag);
        return;
      }
      if (kind === 'true' || kind === 'false') {
        capturing = false;
        stack.push({ tag, kind, isEntryField: true });
        if (selfClosing) handleEndTag(tag);
        return;
      }
      if (kind === 'dict' || kind === 'array') {
        capturing = false;
        stack.push({ tag, kind, isEntryField: false });
        if (selfClosing) handleEndTag(tag);
        return;
      }
      const fieldCap =
        sectionCapturing &&
        sectionEntryKey !== null &&
        !sectionEntryKeyOverflow &&
        entryFieldKey !== null &&
        !entryFieldKeyOverflow
          ? (hooks.getFieldCap?.(sectionName, sectionEntryKey, entryFieldKey) ?? 0)
          : 0;
      beginCapture(fieldCap);
      stack.push({ tag, kind, isEntryField: fieldCap > 0 });
      if (selfClosing) handleEndTag(tag);
      return;
    }

    // Deeper nested unknown elements: validate balanced tags only, never buffer text.
    capturing = false;
    stack.push({ tag, kind });
    if (selfClosing) handleEndTag(tag);
  }

  function handleEndTag(tag) {
    const depth = stack.length;
    if (depth === 0) {
      throw new Error('XML_UNEXPECTED_CLOSING_TAG');
    }
    const frame = stack.pop();
    if (frame.tag !== tag) {
      throw new Error('XML_MISMATCHED_TAG');
    }

    if (depth === 1) {
      plistClosed = true;
      return;
    }

    if (depth === 2) {
      if (!topExpectKey) {
        throw new Error('XML_DANGLING_TOP_KEY');
      }
      return;
    }

    if (depth === 3) {
      if (topExpectKey) {
        const res = finishCapture();
        topKey = res.text;
        topKeyCaptured = true;
        topKeyOverflow = res.truncated;
        if (!topKey && !topKeyOverflow) {
          throw new Error('XML_EMPTY_TOP_KEY');
        }
        topExpectKey = false;
        return;
      }
      const sName = sectionName;
      if (frame.isSectionDict) {
        if (!sectionExpectKey) {
          throw new Error('XML_DANGLING_SECTION_KEY');
        }
        if (sectionCapturing) hooks.onSectionEnd?.(sName);
      } else if (frame.isDocScalar) {
        if (frame.kind === 'true') {
          hooks.onDocScalar?.(sName, '1', 'true');
        } else if (frame.kind === 'false') {
          hooks.onDocScalar?.(sName, '0', 'false');
        } else {
          const res = finishCapture();
          if (!res.truncated) {
            hooks.onDocScalar?.(sName, res.text, frame.kind);
          }
        }
      } else {
        finishCapture();
      }
      sectionName = null;
      sectionCapturing = false;
      topExpectKey = true;
      topKey = null;
      topKeyCaptured = false;
      topKeyOverflow = false;
      return;
    }

    if (depth === 4 && stack[2]?.isSectionDict) {
      if (sectionExpectKey) {
        const res = finishCapture();
        sectionEntryKey = res.text;
        sectionEntryKeyOverflow = res.truncated;
        if (!sectionEntryKey && !sectionEntryKeyOverflow) {
          throw new Error('XML_EMPTY_SECTION_KEY');
        }
        sectionExpectKey = false;
        return;
      }
      if (frame.isTableEntry) {
        if (!entryExpectKey) {
          entryMalformed = true;
        }
        if (sectionCapturing && sectionEntryKey !== null && !sectionEntryKeyOverflow) {
          hooks.onTableEntryEnd?.(sectionName, sectionEntryKey, entryMalformed);
        }
        entryOpen = false;
        entryMalformed = false;
        entryExpectKey = true;
        entryFieldKey = null;
        entryFieldKeyOverflow = false;
      } else if (frame.isSectionScalar) {
        if (frame.kind === 'true') {
          hooks.onSectionScalar?.(sectionName, sectionEntryKey, '1', 'true');
        } else if (frame.kind === 'false') {
          hooks.onSectionScalar?.(sectionName, sectionEntryKey, '0', 'false');
        } else {
          const res = finishCapture();
          if (!res.truncated) {
            hooks.onSectionScalar?.(sectionName, sectionEntryKey, res.text, frame.kind);
          } else {
            hooks.onWarning?.('SECTION_VALUE_TRUNCATED');
          }
        }
      } else {
        finishCapture();
      }
      sectionExpectKey = true;
      sectionEntryKey = null;
      sectionEntryKeyOverflow = false;
      return;
    }

    if (depth === 5 && entryOpen && stack[3]?.isTableEntry) {
      if (entryExpectKey) {
        const res = finishCapture();
        entryFieldKey = res.text;
        entryFieldKeyOverflow = res.truncated;
        entryExpectKey = false;
        return;
      }
      if (frame.isEntryField && sectionCapturing && sectionEntryKey !== null && !sectionEntryKeyOverflow && entryFieldKey !== null && !entryFieldKeyOverflow) {
        if (frame.kind === 'true') {
          hooks.onTableField?.(sectionName, sectionEntryKey, entryFieldKey, '1', 'true', false);
        } else if (frame.kind === 'false') {
          hooks.onTableField?.(sectionName, sectionEntryKey, entryFieldKey, '0', 'false', false);
        } else {
          const res = finishCapture();
          hooks.onTableField?.(sectionName, sectionEntryKey, entryFieldKey, res.text, frame.kind, res.truncated);
        }
      } else {
        finishCapture();
      }
      entryExpectKey = true;
      entryFieldKey = null;
      entryFieldKeyOverflow = false;
      return;
    }

    finishCapture();
  }

  function processMarkup(data, isFinal) {
    let text = leftover + data;
    leftover = '';
    if (!seenFirstChunk && text.length > 0) {
      if (text.charCodeAt(0) === 0xfeff) {
        text = text.slice(1);
      }
      seenFirstChunk = true;
    }

    let pos = 0;
    const len = text.length;
    while (pos < len) {
      const lt = text.indexOf('<', pos);
      if (lt === -1) {
        if (capturing) {
          // Hold back trailing partial entity reference across chunk boundaries.
          if (!isFinal) {
            const amp = text.lastIndexOf('&');
            if (amp >= pos && len - amp <= 16) {
              appendText(text.slice(pos, amp));
              leftover = text.slice(amp);
              return;
            }
          }
          appendText(text.slice(pos));
        }
        return;
      }

      if (lt > pos && capturing) {
        appendText(text.slice(pos, lt));
      }

      // Need at least 2 chars to inspect construct type.
      if (lt + 1 >= len) {
        if (isFinal) throw new Error('XML_TRUNCATED_TAG');
        leftover = text.slice(lt);
        return;
      }

      const next = text.charCodeAt(lt + 1);

      // Processing instruction <?xml ... ?>
      if (next === 63 /* '?' */) {
        const end = text.indexOf('?>', lt + 2);
        if (end === -1) {
          if (isFinal) throw new Error('XML_UNCLOSED_PI');
          leftover = text.slice(lt);
          return;
        }
        const pi = text.slice(lt + 2, end);
        if (stack.length > 0 && !/^\s*xml\b/i.test(pi)) {
          throw new Error('XML_FORBIDDEN_PI');
        }
        pos = end + 2;
        continue;
      }

      // Declarations / comments / CDATA
      if (next === 33 /* '!' */) {
        if (lt + 3 >= len) {
          if (isFinal) throw new Error('XML_TRUNCATED_DECL');
          leftover = text.slice(lt);
          return;
        }
        // Comment <!-- ... -->
        if (text.startsWith('<!--', lt)) {
          const end = text.indexOf('-->', lt + 4);
          if (end === -1) {
            if (isFinal) throw new Error('XML_UNCLOSED_COMMENT');
            leftover = text.slice(lt);
            return;
          }
          pos = end + 3;
          continue;
        }
        // CDATA <![CDATA[ ... ]]>
        if (text.startsWith('<![CDATA[', lt)) {
          const end = text.indexOf(']]>', lt + 9);
          if (end === -1) {
            if (isFinal) throw new Error('XML_UNCLOSED_CDATA');
            leftover = text.slice(lt);
            return;
          }
          if (capturing) {
            // Raw literal text inside CDATA must not decode XML entities later;
            // escape '&' so decodeEntities preserves literal '&'.
            appendText(text.slice(lt + 9, end).replace(/&/g, '&amp;'));
          }
          pos = end + 3;
          continue;
        }
        // Wait if prefix could still become <!-- or <![CDATA[
        if (!isFinal && ('<!--'.startsWith(text.slice(lt)) || '<![CDATA['.startsWith(text.slice(lt)))) {
          leftover = text.slice(lt);
          return;
        }
        // Strictly reject <!DOCTYPE, <!ENTITY, <!ELEMENT, <!ATTLIST, <!NOTATION, etc.
        throw new Error('XML_FORBIDDEN_DTD_OR_ENTITY');
      }

      // Closing tag </tag>
      if (next === 47 /* '/' */) {
        const gt = text.indexOf('>', lt + 2);
        if (gt === -1) {
          if (isFinal) throw new Error('XML_UNCLOSED_END_TAG');
          leftover = text.slice(lt);
          return;
        }
        let nameStart = lt + 2;
        let nameEnd = gt;
        while (nameEnd > nameStart && text.charCodeAt(nameEnd - 1) <= 32) nameEnd--;
        const tag = text.slice(nameStart, nameEnd);
        if (!tag) throw new Error('XML_EMPTY_END_TAG');
        for (let i = 0; i < tag.length; i++) {
          if (!isSimpleTagChar(tag.charCodeAt(i))) {
            throw new Error('XML_INVALID_END_TAG');
          }
        }
        handleEndTag(tag);
        pos = gt + 1;
        continue;
      }

      // Opening or self-closing tag <tag ... /?>
      // Must find '>' outside quotes.
      let gt = -1;
      let quote = 0;
      for (let i = lt + 1; i < len; i++) {
        const ch = text.charCodeAt(i);
        if (quote) {
          if (ch === quote) quote = 0;
        } else if (ch === 34 || ch === 39) {
          quote = ch;
        } else if (ch === 62 /* '>' */) {
          gt = i;
          break;
        }
      }
      if (gt === -1) {
        if (isFinal) throw new Error('XML_UNCLOSED_START_TAG');
        if (len - lt > 64 * 1024) throw new Error('XML_TAG_TOO_LONG');
        leftover = text.slice(lt);
        return;
      }

      let nameEnd = lt + 1;
      while (nameEnd < gt && isSimpleTagChar(text.charCodeAt(nameEnd))) nameEnd++;
      if (nameEnd === lt + 1) throw new Error('XML_INVALID_START_TAG');
      const tag = text.slice(lt + 1, nameEnd);
      let tail = gt - 1;
      while (tail >= nameEnd && text.charCodeAt(tail) <= 32) tail--;
      const selfClosing = tail >= nameEnd && text.charCodeAt(tail) === 47 /* '/' */;
      handleStartTag(tag, selfClosing);
      pos = gt + 1;
    }
  }

  return {
    push(chunkText) {
      if (chunkText.length > 0) processMarkup(chunkText, false);
    },
    finish() {
      processMarkup('', true);
      if (leftover.length > 0) {
        throw new Error('XML_TRAILING_DATA');
      }
      if (!plistOpen || !plistClosed || !rootSeen || stack.length !== 0) {
        throw new Error('XML_INCOMPLETE_PLIST');
      }
    },
  };
}

/**
 * Consume a ReadableStream<Uint8Array> of UTF-8 XML bytes through a streaming plist parser.
 */
export async function parsePlistByteStream(byteStream, hooks, options = {}) {
  const parser = createPlistStreamParser(hooks, options);
  const decoder = new TextDecoder('utf-8', { fatal: false });
  const reader = byteStream.getReader();
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      const text = decoder.decode(value, { stream: true });
      if (text) parser.push(text);
    }
    const tail = decoder.decode();
    if (tail) parser.push(tail);
    parser.finish();
  } finally {
    reader.releaseLock();
  }
}
