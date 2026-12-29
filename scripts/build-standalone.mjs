// Zero-dependency bundler that compiles site/ into a single double-clickable
// offline HTML artifact at dist/gd-wrapped.html (inline CSS, JS, and Blob Worker).
// Keeps connect-src 'none' so zero network requests remain enforced even on file://.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const siteDir = path.join(rootDir, 'site');
const jsRoot = path.join(siteDir, 'js');
const distDir = path.join(rootDir, 'dist');

function normId(absPath) {
  return path.relative(jsRoot, absPath).replace(/\\/g, '/');
}

function collectGraph(entryAbs) {
  const visited = new Set();
  const order = [];
  const sources = new Map();

  function visit(fileAbs) {
    if (visited.has(fileAbs)) return;
    visited.add(fileAbs);
    const code = fs.readFileSync(fileAbs, 'utf8');
    sources.set(fileAbs, code);

    const importRe = /import\s+(?:[\s\S]*?\s+from\s+)?['"](\.[^'"]+)['"]\s*;/g;
    let m;
    while ((m = importRe.exec(code)) !== null) {
      const target = path.resolve(path.dirname(fileAbs), m[1]);
      visit(target);
    }
    order.push(fileAbs);
  }

  visit(entryAbs);
  return { order, sources };
}

function transformModule(code, fileAbs) {
  const dir = path.dirname(fileAbs);
  const exportsList = [];

  // Replace `import { a, b as c } from './rel.js';`
  let out = code.replace(
    /import\s+\{([\s\S]*?)\}\s+from\s+['"](\.[^'"]+)['"]\s*;/g,
    (_, specs, rel) => {
      const targetId = normId(path.resolve(dir, rel));
      const mapped = specs
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
        .map((s) => {
          const asMatch = /^(\w+)\s+as\s+(\w+)$/.exec(s);
          return asMatch ? `${asMatch[1]}: ${asMatch[2]}` : s;
        })
        .join(', ');
      return `const { ${mapped} } = __req(${JSON.stringify(targetId)});`;
    },
  );

  // Guard against any remaining import statements we don't expect
  if (/^\s*import\s/m.test(out)) {
    throw new Error(`Unsupported import syntax in ${normId(fileAbs)}`);
  }

  // Transform `export async function name` / `export function name`
  out = out.replace(/export\s+(async\s+)?function\s+(\w+)\s*\(/g, (_, asyncKw, name) => {
    exportsList.push(name);
    return `${asyncKw || ''}function ${name}(`;
  });

  // Transform `export const NAME` / `export let NAME`
  out = out.replace(/export\s+(const|let|var)\s+(\w+)\b/g, (_, kw, name) => {
    exportsList.push(name);
    return `${kw} ${name}`;
  });

  // Avoid `import.meta.url` syntax error in classic script context (standalone uses Blob Worker)
  out = out.replace(/new\s+Worker\(\s*new\s+URL\([^)]+import\.meta\.url[^)]*\)\s*,\s*\{[^}]*\}\s*\)/g, 'null');

  // Guard against any remaining export keyword
  if (/^\s*export\s/m.test(out)) {
    throw new Error(`Unsupported export syntax in ${normId(fileAbs)}`);
  }

  if (exportsList.length > 0) {
    out += `\n` + exportsList.map((n) => `__exp.${n} = ${n};`).join('\n') + `\n`;
  }
  return out;
}

function buildBundle(entryRel, { isWorker = false } = {}) {
  const entryAbs = path.join(jsRoot, entryRel);
  const { order, sources } = collectGraph(entryAbs);
  const lines = [
    '(function(){',
    '"use strict";',
    'const __mods = Object.create(null);',
    'const __cache = Object.create(null);',
    'function __def(id, fn){ __mods[id] = fn; }',
    'function __req(id){',
    '  if (__cache[id]) return __cache[id].exports;',
    '  const fn = __mods[id];',
    '  if (!fn) throw new Error("Missing bundled module: " + id);',
    '  const mod = { exports: {} };',
    '  __cache[id] = mod;',
    '  fn(__req, mod.exports);',
    '  return mod.exports;',
    '}',
  ];

  for (const fileAbs of order) {
    const id = normId(fileAbs);
    const body = transformModule(sources.get(fileAbs), fileAbs);
    lines.push(`__def(${JSON.stringify(id)}, function(__req, __exp){\n${body}\n});`);
  }

  lines.push(`__req(${JSON.stringify(normId(entryAbs))});`);
  lines.push('})();');
  const bundled = lines.join('\n');
  if (isWorker) {
    return bundled;
  }
  return bundled;
}

function escapeInlineScript(code) {
  return code.replace(/<\/script/gi, '<\\/script');
}

function main() {
  fs.mkdirSync(distDir, { recursive: true });
  const htmlTemplate = fs.readFileSync(path.join(siteDir, 'index.html'), 'utf8');
  const contourCss = fs.readFileSync(path.join(siteDir, 'contour.css'), 'utf8');
  const stylesCss = fs.readFileSync(path.join(siteDir, 'styles.css'), 'utf8');

  const workerCode = buildBundle('worker.js', { isWorker: true });
  const appCode = buildBundle('app.js', { isWorker: false });

  // Strict offline CSP compatible with inline style/script and Blob Worker on file://,
  // while keeping connect-src 'none' (zero network requests physically enforced).
  let outHtml = htmlTemplate.replace(
    /<meta\s+http-equiv="Content-Security-Policy"[^>]*>/i,
    '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; script-src \'unsafe-inline\' blob:; style-src \'unsafe-inline\'; img-src data:; worker-src blob:; connect-src \'none\'; base-uri \'none\'; form-action \'none\';" />',
  );

  // Inline stylesheets
  outHtml = outHtml.replace(
    /<link\s+rel="stylesheet"\s+href="\.\/contour\.css"\s*\/?>/i,
    `<style>\n${contourCss}\n</style>`,
  );
  outHtml = outHtml.replace(
    /<link\s+rel="stylesheet"\s+href="\.\/styles\.css"\s*\/?>/i,
    `<style>\n${stylesCss}\n</style>`,
  );

  // Embed worker source + main app bundle before </body>
  outHtml = outHtml.replace(
    /<script\s+type="module"\s+src="\.\/js\/app\.js"><\/script>/i,
    `<script type="text/plain" id="gd-worker-source">\n${escapeInlineScript(workerCode)}\n</script>\n  <script>\n${escapeInlineScript(appCode)}\n</script>`,
  );

  const outPath = path.join(distDir, 'gd-wrapped.html');
  fs.writeFileSync(outPath, outHtml, 'utf8');
  console.log(`Built standalone HTML: ${outPath} (${Buffer.byteLength(outHtml, 'utf8')} bytes)`);
}

main();
