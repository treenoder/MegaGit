// Localization helper. English text is the key: t('Text {0}') / tn(n, 'one|many').
//   node scripts/l10n-check.mjs            report keys missing from / unused in src/core/i18n/ru.json
//   node scripts/l10n-check.mjs --dump F   write all keys (JSON array) to file F
//   node scripts/l10n-check.mjs --missing F  write the missing keys to file F
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';

function files(dir) {
  return readdirSync(dir).flatMap(f => {
    const p = path.join(dir, f);
    return statSync(p).isDirectory() ? files(p) : p.endsWith('.ts') ? [p] : [];
  });
}

/** Reads a JS string literal starting at src[i] (quote char). Returns [value, endIndex] or undefined. */
function literal(src, i) {
  const q = src[i];
  if (q !== "'" && q !== '"' && q !== '`') return undefined;
  let out = '';
  for (let k = i + 1; k < src.length; k++) {
    const c = src[k];
    if (c === '\\') {
      const n = src[++k];
      out += n === 'n' ? '\n' : n === 't' ? '\t' : n === 'u' ? String.fromCharCode(parseInt(src.slice(k + 1, (k += 4) + 1), 16)) : n;
    } else if (c === q) return [out, k + 1];
    else if (q === '`' && c === '$' && src[k + 1] === '{') return undefined; // template with expressions: not a key
    else out += c;
  }
  return undefined;
}

const keys = new Map(); // key -> first location
const problems = [];
for (const file of [...files('src/core'), ...files('src/web'), ...files('src/ext')]) {
  if (file.includes('i18n')) continue;
  const src = readFileSync(file, 'utf8');
  const re = /(?<![\w.$])(tn?)\(/g;
  let m;
  while ((m = re.exec(src))) {
    let i = m.index + m[0].length;
    if (m[1] === 'tn') {
      // skip the first argument (the number) up to the top-level comma
      let depth = 0;
      for (; i < src.length; i++) {
        const c = src[i];
        if (c === '(' || c === '[') depth++;
        else if (c === ')' || c === ']') depth--;
        else if (c === ',' && depth === 0) break;
      }
      i++;
    }
    while (/\s/.test(src[i])) i++;
    const lit = literal(src, i);
    const line = src.slice(0, m.index).split('\n').length;
    if (!lit) {
      if (m[1] === 't' && /[)\w]/.test(src[i]) && !/^(tn?)\(\s*[a-z]\w*\s*[,)]/.test(src.slice(m.index, m.index + 40))) problems.push(`${file}:${line}: not a string literal`);
      continue;
    }
    let j = lit[1];
    while (/\s/.test(src[j])) j++;
    if (src[j] === '+') problems.push(`${file}:${line}: concatenated key`);
    if (!keys.has(lit[0])) keys.set(lit[0], `${file}:${line}`);
  }
}

const ru = JSON.parse(readFileSync('src/core/i18n/ru.json', 'utf8'));
const all = [...keys.keys()];
const missing = all.filter(k => !(k in ru));
const unused = Object.keys(ru).filter(k => !keys.has(k));
const bad = all.filter(k => k in ru).filter(k => {
  const ph = s => (s.match(/\{(\d+|n)\}/g) ?? []).sort().filter((v, i, a) => a.indexOf(v) === i).join();
  if (k.includes('|') && /\{n\}/.test(k)) return ru[k].split('|').length < 3 && ru[k].split('|').length !== k.split('|').length;
  return ph(k) !== ph(ru[k]);
});
const arg = flag => process.argv[process.argv.indexOf(flag) + 1];
if (process.argv.includes('--dump')) writeFileSync(arg('--dump'), JSON.stringify(all, null, 1));
if (process.argv.includes('--missing')) writeFileSync(arg('--missing'), JSON.stringify(missing, null, 1));
console.log(`${all.length} keys, ${missing.length} missing in ru, ${unused.length} unused, ${bad.length} with different placeholders`);
for (const p of problems) console.log('  ? ' + p);
if (process.argv.includes('--verbose')) {
  for (const k of missing) console.log('  - missing: ' + JSON.stringify(k).slice(0, 110) + '  (' + keys.get(k) + ')');
  for (const k of unused) console.log('  - unused: ' + JSON.stringify(k).slice(0, 110));
}
for (const k of bad) console.log('  ! placeholders differ: ' + JSON.stringify(k).slice(0, 110));
process.exitCode = missing.length || bad.length ? 1 : 0;
