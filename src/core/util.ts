import { t, tn } from './i18n';

/** "5 minutes ago", "yesterday", or a date. `ts` is in seconds. */
export function ago(ts: number, now = Date.now()): string {
  const s = Math.max(0, Math.floor(now / 1000 - ts));
  if (s < 60) return t('just now');
  if (s < 3600) return tn(Math.floor(s / 60), '{n} minute ago|{n} minutes ago');
  if (s < 86400) return tn(Math.floor(s / 3600), '{n} hour ago|{n} hours ago');
  if (s < 86400 * 30) return tn(Math.floor(s / 86400), '{n} day ago|{n} days ago');
  return new Date(ts * 1000).toLocaleDateString();
}

/** First `max` items plus an "…and N more" line. */
export function clip(items: string[], max: number): string[] {
  if (items.length <= max) return items;
  return [...items.slice(0, max), tn(items.length - max, '…and {n} more|…and {n} more')];
}

export function debounce<A extends unknown[]>(fn: (...a: A) => void, ms: number): (...a: A) => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return (...a: A) => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => fn(...a), ms);
  };
}
