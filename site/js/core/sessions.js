// Group B vanilla session candidate parser (k146 archived sessions + k138/k136 current session).
// Pure conservative rules per GD_WRAPPED_HANDOFF.md.
// Counts occurrences of 100 directly without allocating expanded repeat arrays.

import { LIMITS } from '../decode/bytes.js';
import { formatUtc8Date, parseStrictPosInt, parseStrictUint, toUtc8Parts } from './keys.js';

/**
 * Parse a comma-separated normal attempt sequence supporting `progress` and `progressxN`.
 * Strictly accepts integers 0..100 and positive bounded repeat counts.
 * Returns { ok: true, count100, eventCount } or { ok: false, reason }.
 */
export function parseAttemptSequence(seq) {
  if (typeof seq !== 'string') return { ok: false, reason: 'invalid_sequence' };
  if (seq === '') return { ok: true, count100: 0, eventCount: 0 };

  const tokens = seq.split(',');
  if (tokens.length > LIMITS.MAX_ATTEMPT_TOKENS) {
    return { ok: false, reason: 'sequence_too_large' };
  }

  let count100 = 0;
  let eventCount = 0;

  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i];
    if (tok === '') return { ok: false, reason: 'invalid_sequence' };

    const xIdx = tok.indexOf('x');
    if (xIdx === -1) {
      const pct = parseStrictUint(tok, 100);
      if (pct === null) return { ok: false, reason: 'invalid_sequence' };
      eventCount += 1;
      if (eventCount > LIMITS.MAX_TOTAL_PROGRESS_EVENTS) {
        return { ok: false, reason: 'sequence_too_large' };
      }
      if (pct === 100) count100 += 1;
    } else {
      // Only allow one 'x'
      if (tok.indexOf('x', xIdx + 1) !== -1) {
        return { ok: false, reason: 'invalid_sequence' };
      }
      const pctStr = tok.slice(0, xIdx);
      const repStr = tok.slice(xIdx + 1);
      const pct = parseStrictUint(pctStr, 100);
      const rep = parseStrictPosInt(repStr, LIMITS.MAX_REPEAT_COUNT);
      if (pct === null || rep === null) return { ok: false, reason: 'invalid_sequence' };
      eventCount += rep;
      if (eventCount > LIMITS.MAX_TOTAL_PROGRESS_EVENTS) {
        return { ok: false, reason: 'sequence_too_large' };
      }
      if (pct === 100) count100 += rep;
    }
  }

  return { ok: true, count100, eventCount };
}

/**
 * Parse a decompressed k146 string: pipe-delimited segments of
 *   `start:attempts:startPos:duration:maxPct`
 * Preserves empty segments cleanly.
 */
export function parseK146Sessions(text) {
  if (typeof text !== 'string' || text === '') {
    return { ok: true, sessions: [], total100: 0, totalEvents: 0 };
  }
  const segments = text.split('|');
  if (segments.length > LIMITS.MAX_SESSION_COUNT) {
    return { ok: false, reason: 'k146_too_many_sessions' };
  }

  const sessions = [];
  let total100 = 0;
  let totalEvents = 0;

  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i];
    if (seg === '') continue; // Empty segment preserved without crashing
    const fields = seg.split(':');
    if (fields.length !== 5) {
      return { ok: false, reason: 'k146_bad_segment' };
    }
    const startTs = parseStrictPosInt(fields[0], 4_102_444_800); // Allow up to year 2100 for future detection
    if (startTs === null) {
      return { ok: false, reason: 'k146_bad_timestamp' };
    }
    const seqRes = parseAttemptSequence(fields[1]);
    if (!seqRes.ok) {
      return { ok: false, reason: `k146_${seqRes.reason}` };
    }
    // fields[2] = StartPos history (ignored for win determination)
    // fields[3] = session duration (never added to startTs for win time)
    // fields[4] = session max percentage (never treated as another win)
    if (fields[3] !== '' && parseStrictUint(fields[3], 2_147_483_647) === null) {
      return { ok: false, reason: 'k146_bad_duration' };
    }
    if (fields[4] !== '' && parseStrictUint(fields[4], 100) === null) {
      return { ok: false, reason: 'k146_bad_max_pct' };
    }

    totalEvents += seqRes.eventCount;
    if (totalEvents > LIMITS.MAX_TOTAL_PROGRESS_EVENTS) {
      return { ok: false, reason: 'k146_sequence_too_large' };
    }
    total100 += seqRes.count100;
    sessions.push({
      kind: 'archived',
      startTs,
      count100: seqRes.count100,
    });
  }

  return { ok: true, sessions, total100, totalEvents };
}

/**
 * Evaluate Group B conservative vanilla session candidate eligibility for a single source row.
 * Preconditions checked here (cross-year BetterInfo conflict is checked in aggregate.js):
 *   1. Currently completed (k19=100 AND GS_completed mark)
 *   2. Explicit Classic mode (k23 in 0..4; Plat and unknown excluded)
 *   3. No k146 decode / truncation / k136 truncation failure
 *   4. k145 === 1
 *   5. Total 100 count across current (k138 + k136) + archived (k146) == 1
 *   6. Session containing 100 has valid positive startTs
 *   7. k139 present, valid, and satisfies startTs <= k139 <= cutoffSec
 *   8. Also check k133 if present: known format (2) — unknown format excluded conservatively
 *
 * Returns either:
 *   { eligible: true, startTs, k139, sessionKind, crossDay, hasArchived, singlePointShape }
 * or:
 *   { eligible: false, reason }
 */
export function evaluateSessionCandidate(src, cutoffSec) {
  if (!src.completed) return { eligible: false, reason: 'not_completed' };
  if (src.mode === 'plat') return { eligible: false, reason: 'plat_excluded' };
  if (src.mode !== 'classic') return { eligible: false, reason: 'mode_unknown' };
  if (src.k146Error) return { eligible: false, reason: 'k146_corrupt' };
  if (src.k136Truncated) return { eligible: false, reason: 'k136_corrupt' };
  if (src.rawK133 !== null && src.rawK133 !== '2') return { eligible: false, reason: 'unsupported_k133' };

  const k145 = src.rawK145 === null ? null : parseStrictUint(src.rawK145, 2_147_483_647);
  if (k145 === null || k145 === 0) return { eligible: false, reason: 'k145_missing_or_zero' };
  if (k145 !== 1) return { eligible: false, reason: 'k145_not_one' };

  const archived = src.parsedK146 || { ok: true, sessions: [], total100: 0, totalEvents: 0 };
  if (!archived.ok) return { eligible: false, reason: 'k146_corrupt' };

  // Parse current session (k138 + k136)
  let currentCount100 = 0;
  let currentStartTs = null;
  let currentHasSeq = src.rawK136 !== null && src.rawK136 !== '';
  let currentSeqInfo = { ok: true, count100: 0, eventCount: 0 };

  if (currentHasSeq) {
    currentSeqInfo = parseAttemptSequence(src.rawK136);
    if (!currentSeqInfo.ok) {
      return { eligible: false, reason: 'k136_invalid' };
    }
    currentCount100 = currentSeqInfo.count100;
    if (currentCount100 > 0) {
      currentStartTs = src.rawK138 === null ? null : parseStrictPosInt(src.rawK138, 4_102_444_800);
      if (currentStartTs === null) {
        return { eligible: false, reason: 'k138_missing_or_invalid' };
      }
    }
  }

  const total100 = archived.total100 + currentCount100;
  if (total100 === 0) return { eligible: false, reason: 'no_100_in_sessions' };
  if (total100 > 1) return { eligible: false, reason: 'multiple_100_in_sessions' };

  // Locate the single session containing 100
  let chosenKind = null;
  let startTs = null;
  if (currentCount100 === 1) {
    chosenKind = 'current';
    startTs = currentStartTs;
  } else {
    for (const sess of archived.sessions) {
      if (sess.count100 === 1) {
        chosenKind = 'archived';
        startTs = sess.startTs;
        break;
      }
    }
  }
  if (startTs === null) return { eligible: false, reason: 'missing_session_start' };

  // Validate k139 upper bound: startTs <= k139 <= cutoffSec
  const k139 = src.rawK139 === null ? null : parseStrictPosInt(src.rawK139, 4_102_444_800);
  if (k139 === null) return { eligible: false, reason: 'k139_missing_or_invalid' };
  if (startTs > cutoffSec) return { eligible: false, reason: 'future_timestamp' };
  if (k139 > cutoffSec) return { eligible: false, reason: 'k139_after_cutoff' };
  if (startTs > k139) return { eligible: false, reason: 'k139_before_start' };

  const startParts = toUtc8Parts(startTs);
  const k139Parts = toUtc8Parts(k139);
  if (startParts.year !== k139Parts.year) {
    return { eligible: false, reason: 'cross_year_boundary_unclear' };
  }

  // Flag suspicious single-point shape `ts:100::dur:100` (cannot be upgraded to exact record)
  const singlePointShape =
    (chosenKind === 'current' && src.rawK136 === '100' && archived.sessions.length === 0) ||
    (chosenKind === 'archived' && currentSeqInfo.eventCount === 0 && archived.sessions.length === 1 && archived.totalEvents === 1);

  const crossDay = formatUtc8Date(startTs) !== formatUtc8Date(k139);

  return {
    eligible: true,
    startTs,
    k139,
    sessionKind: chosenKind,
    hasArchived: archived.sessions.length > 0,
    crossDay,
    singlePointShape,
  };
}
