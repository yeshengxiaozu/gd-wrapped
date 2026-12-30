// Generates site/js/core/level-names.js from the sibling gd-search repo's static data files.
// Keeps gd-wrapped 100% offline (connect-src 'none') and compatible with single-file bundling.
//
// Usage:
//   node scripts/sync-level-names.mjs [path/to/gd-search/site/data]

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const defaultDataDir = path.resolve(rootDir, '..', 'gd-search', 'site', 'data');
const dataDir = path.resolve(process.argv[2] || defaultDataDir);
const outPath = path.join(rootDir, 'site', 'js', 'core', 'level-names.js');

// Priority order:
// 1) gddl_levels.json first for clean canonical in-game names (no list disambiguation suffixes).
// 2) Specialized list datasets (plat, ratedplus, nlw, ids, hds, lw, *dl).
// 3) aredl / arepl last as fallback (they sometimes append "(Creator)" or "(Solo)").
const SOURCE_FILES = [
  'gddl_levels.json',
  'plat_combined.json',
  'ratedplus.json',
  'nlw_levels.json',
  'ids_levels.json',
  'hds_levels.json',
  'lw_levels.json',
  'edl.json',
  'hdl.json',
  'idl.json',
  'mdl.json',
  'aredl_levels.json',
  'arepl_levels.json',
];

const MIN_ONLINE_LEVEL_ID = 128;

function parseIntId(raw) {
  if (typeof raw === 'number' && Number.isSafeInteger(raw) && raw > 0) return raw;
  if (typeof raw === 'string' && /^[0-9]{1,15}$/.test(raw.trim())) {
    const n = Number(raw.trim());
    return Number.isSafeInteger(n) && n > 0 ? n : null;
  }
  return null;
}

function cleanName(raw) {
  if (typeof raw !== 'string') return null;
  const cleaned = raw
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\ufffe\uffff]/g, '\ufffd')
    .trim();
  return cleaned.length > 0 ? cleaned : null;
}

function extractEntries(data) {
  if (Array.isArray(data)) return data;
  if (data && typeof data === 'object' && Array.isArray(data.levels)) return data.levels;
  return [];
}

function main() {
  if (!fs.existsSync(dataDir)) {
    throw new Error(`gd-search data directory not found: ${dataDir}`);
  }

  const map = new Map();
  const stats = [];

  for (const fileName of SOURCE_FILES) {
    const fullPath = path.join(dataDir, fileName);
    if (!fs.existsSync(fullPath)) continue;
    const data = JSON.parse(fs.readFileSync(fullPath, 'utf8'));
    const entries = extractEntries(data);
    let added = 0;

    for (const item of entries) {
      if (!item || typeof item !== 'object') continue;
      // Check level_id before id because AREDL/AREPL store a UUID in `id`.
      const id = parseIntId(item.level_id) ?? parseIntId(item.levelID) ?? parseIntId(item.id);
      if (id === null || id < MIN_ONLINE_LEVEL_ID) continue;
      const name = cleanName(item.name);
      if (!name) continue;
      if (!map.has(id)) {
        map.set(id, name);
        added++;
      }
    }

    stats.push(`${fileName}: +${added}`);
  }

  const sortedObj = Object.fromEntries(Array.from(map.entries()).sort((a, b) => a[0] - b[0]));
  const jsonText = JSON.stringify(sortedObj);
  // Escape inside a JS single-quoted string literal so JSON.parse runs fast in browsers and Node.
  const escapedLiteral = jsonText
    .replace(/\\/g, '\\\\')
    .replace(/'/g, "\\'")
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');

  const sourceCode = [
    '// Auto-generated offline online level ID -> name fallback map.',
    '// Source: sibling repo gd-search/site/data (regenerate with: npm run sync:names).',
    `// Entries: ${map.size}`,
    '',
    `export const LEVEL_NAMES = JSON.parse('${escapedLiteral}');`,
    '',
    'export function lookupLevelName(levelID) {',
    '  const key = String(levelID);',
    '  return Object.prototype.hasOwnProperty.call(LEVEL_NAMES, key) ? LEVEL_NAMES[key] : null;',
    '}',
    '',
  ].join('\n');

  fs.writeFileSync(outPath, sourceCode, 'utf8');
  console.log(`Generated ${outPath}`);
  console.log(`Total online IDs: ${map.size} (${Buffer.byteLength(jsonText, 'utf8')} bytes JSON)`);
  for (const line of stats) console.log('  ' + line);
}

main();
