// Gettext-style localization: the English text is the key. Works in the extension host and in webviews.
import { ru } from './ru';

const dictionaries: Record<string, Record<string, string>> = { ru };
let dict: Record<string, string> | undefined;
let lang = 'en';

export function setLang(l: string): void {
  lang = l.toLowerCase().split(/[-_]/)[0];
  dict = dictionaries[lang];
}
export function getLang(): string {
  return dict ? lang : 'en';
}

function fill(s: string, args: unknown[]): string {
  return args.length ? s.replace(/\{(\d+)\}/g, (_, i) => String(args[+i] ?? '')) : s;
}

/** Translates `text`; `{0}`, `{1}`… are replaced with the arguments. */
export function t(text: string, ...args: unknown[]): string {
  return fill(dict?.[text] ?? text, args);
}

/**
 * Plural-aware translation. `forms` is "one|many" in English, e.g. tn(3, '{n} commit|{n} commits').
 * Russian translations provide three forms: "one|few|many".
 */
export function tn(n: number, forms: string, ...args: unknown[]): string {
  const f = (dict?.[forms] ?? forms).split('|');
  let i: number;
  if (dict && lang === 'ru' && f.length >= 3) {
    const m10 = n % 10;
    const m100 = n % 100;
    i = m10 === 1 && m100 !== 11 ? 0 : m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14) ? 1 : 2;
  } else {
    i = n === 1 ? 0 : 1;
  }
  return fill((f[i] ?? f[f.length - 1]).replace(/\{n\}/g, String(n)), args);
}
