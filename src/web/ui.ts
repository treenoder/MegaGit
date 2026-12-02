// Small DOM toolkit shared by all MegaGit webviews: element builder, virtual list, context menu, rich tooltips.
import { getLang, t } from '../core/i18n';
import { OpInfo } from '../core/ops/catalog';
import { renderDiagram } from './diagram';

type Child = Node | string | number | null | undefined | false;
type Attrs = Record<string, unknown>;

export function h<K extends keyof HTMLElementTagNameMap>(tag: K, attrs?: Attrs | null, ...children: Child[]): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  if (attrs) {
    for (const k in attrs) {
      const v = attrs[k];
      if (v === undefined || v === null || v === false) continue;
      if (k === 'class') el.className = String(v);
      else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v as EventListener);
      else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
      else if (k in el && k !== 'list') (el as unknown as Attrs)[k] = v;
      else el.setAttribute(k, String(v));
    }
  }
  for (const c of children) if (c !== null && c !== undefined && c !== false) el.append(c as Node | string);
  return el;
}

export function icon(name: string, cls = ''): HTMLElement {
  return h('i', { class: `codicon codicon-${name} ${cls}`, 'aria-hidden': 'true' });
}

export function clear(el: Element): void {
  el.textContent = '';
}

/** Renders **bold** and `code` safely. */
export function rich(text: string, tag: 'span' | 'p' | 'div' = 'span'): HTMLElement {
  const el = h(tag);
  const re = /\*\*(.+?)\*\*|`([^`]+)`/g;
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    if (m.index > last) el.append(text.slice(last, m.index));
    el.append(m[1] !== undefined ? h('b', null, m[1]) : h('code', null, m[2]));
    last = re.lastIndex;
  }
  if (last < text.length) el.append(text.slice(last));
  return el;
}

let dateFmt: Intl.DateTimeFormat | undefined;
let timeFmt: Intl.DateTimeFormat | undefined;
let yearFmt: Intl.DateTimeFormat | undefined;
let fullFmt: Intl.DateTimeFormat | undefined;

/** Compact date for lists: time for today, "Yesterday", day+month this year, full date otherwise. */
export function fmtTime(ts: number): string {
  const lang = getLang();
  timeFmt ??= new Intl.DateTimeFormat(lang, { hour: '2-digit', minute: '2-digit' });
  dateFmt ??= new Intl.DateTimeFormat(lang, { day: 'numeric', month: 'short' });
  yearFmt ??= new Intl.DateTimeFormat(lang, { day: 'numeric', month: 'short', year: 'numeric' });
  const d = new Date(ts * 1000);
  const now = new Date();
  const day0 = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  if (d.getTime() >= day0) return timeFmt.format(d);
  if (d.getTime() >= day0 - 86400000) return t('Yesterday') + ' ' + timeFmt.format(d);
  if (d.getFullYear() === now.getFullYear()) return dateFmt.format(d) + ' ' + timeFmt.format(d);
  return yearFmt.format(d);
}

export function fmtFull(ts: number): string {
  fullFmt ??= new Intl.DateTimeFormat(getLang(), { dateStyle: 'long', timeStyle: 'short' });
  return fullFmt.format(new Date(ts * 1000));
}

// ---------------------------------------------------------------- virtual list

/** Fixed-row-height virtual list: only visible rows exist in the DOM. */
export class VList {
  readonly el: HTMLElement;
  private spacer: HTMLElement;
  private rows = new Map<number, HTMLElement>();
  private count = 0;
  private raf = 0;
  first = 0;
  last = -1;
  onScroll?: () => void;

  constructor(
    readonly rowHeight: number,
    private readonly render: (index: number) => HTMLElement,
    cls = '',
  ) {
    this.spacer = h('div', { class: 'vlist-spacer' });
    this.el = h('div', { class: 'vlist ' + cls, tabIndex: 0 }, this.spacer);
    this.el.addEventListener('scroll', () => this.schedule(), { passive: true });
    new ResizeObserver(() => this.schedule()).observe(this.el);
  }

  setCount(n: number): void {
    this.count = n;
    this.spacer.style.height = n * this.rowHeight + 'px';
    this.refresh();
  }

  /** Re-renders all visible rows. */
  refresh(): void {
    for (const el of this.rows.values()) el.remove();
    this.rows.clear();
    this.update();
  }

  /** Re-renders one row if visible. */
  refreshRow(i: number): void {
    const old = this.rows.get(i);
    if (!old) return;
    const el = this.make(i);
    old.replaceWith(el);
    this.rows.set(i, el);
  }

  private schedule(): void {
    if (this.raf) return;
    this.raf = requestAnimationFrame(() => {
      this.raf = 0;
      this.update();
    });
  }

  private make(i: number): HTMLElement {
    const el = this.render(i);
    el.style.top = i * this.rowHeight + 'px';
    el.style.height = this.rowHeight + 'px';
    el.dataset.i = String(i);
    return el;
  }

  private update(): void {
    const top = this.el.scrollTop;
    const height = this.el.clientHeight;
    const first = Math.max(0, Math.floor(top / this.rowHeight) - 4);
    const last = Math.min(this.count - 1, Math.ceil((top + height) / this.rowHeight) + 4);
    for (const [i, el] of this.rows) {
      if (i < first || i > last) {
        el.remove();
        this.rows.delete(i);
      }
    }
    for (let i = first; i <= last; i++) {
      if (!this.rows.has(i)) {
        const el = this.make(i);
        this.rows.set(i, el);
        this.spacer.append(el);
      }
    }
    this.first = Math.max(0, Math.floor(top / this.rowHeight));
    this.last = Math.min(this.count - 1, Math.floor((top + height) / this.rowHeight));
    this.onScroll?.();
  }

  /** Scrolls the minimum distance needed to make row i visible. */
  reveal(i: number): void {
    const top = i * this.rowHeight;
    const st = this.el.scrollTop;
    const hgt = this.el.clientHeight;
    if (top < st) this.el.scrollTop = top;
    else if (top + this.rowHeight > st + hgt) this.el.scrollTop = top + this.rowHeight - hgt;
  }

  /** Index of the row under a mouse event, or -1. */
  indexOf(e: Event): number {
    const row = (e.target as HTMLElement).closest<HTMLElement>('[data-i]');
    return row && this.spacer.contains(row) ? +row.dataset.i! : -1;
  }

  pageSize(): number {
    return Math.max(1, Math.floor(this.el.clientHeight / this.rowHeight) - 1);
  }
}

// ---------------------------------------------------------------- context menu

export interface MenuItem {
  id?: string;
  label?: string;
  icon?: string;
  /** Operation id: shows the explanation card next to the menu. */
  op?: string;
  /** Plain hint text. */
  hint?: string;
  danger?: boolean;
  disabled?: boolean;
  checked?: boolean;
  separator?: boolean;
  /** Right-aligned shortcut / note. */
  note?: string;
  run?: () => void;
}

let openMenu: HTMLElement | undefined;

export function closeMenu(): void {
  openMenu?.remove();
  openMenu = undefined;
  hideTip();
}

/** Shows a context menu at the given point. Keyboard: arrows, Enter, Esc. */
export function showMenu(x: number, y: number, items: MenuItem[], anchorRight = false): void {
  closeMenu();
  const menu = h('div', { class: 'menu', role: 'menu', tabIndex: -1 });
  const els: HTMLElement[] = [];
  let lastSep = true;
  for (const it of items) {
    if (it.separator) {
      if (!lastSep) menu.append(h('div', { class: 'menu-sep' }));
      lastSep = true;
      continue;
    }
    lastSep = false;
    const el = h(
      'div',
      { class: 'menu-item' + (it.danger ? ' danger' : '') + (it.disabled ? ' disabled' : ''), role: 'menuitem', 'data-op': it.op, 'data-tip': it.op ? undefined : it.hint, 'data-tip-side': 'right' },
      it.checked !== undefined ? icon(it.checked ? 'check' : 'blank') : it.icon ? icon(it.icon) : icon('blank'),
      h('span', { class: 'menu-label' }, it.label ?? ''),
      it.note ? h('span', { class: 'menu-note' }, it.note) : null,
    );
    if (!it.disabled) {
      el.addEventListener('click', () => {
        closeMenu();
        it.run?.();
      });
      els.push(el);
    }
    menu.append(el);
  }
  document.body.append(menu);
  const r = menu.getBoundingClientRect();
  const vw = document.documentElement.clientWidth;
  const vh = document.documentElement.clientHeight;
  let left = anchorRight ? x - r.width : x;
  if (left + r.width > vw - 4) left = vw - r.width - 4;
  let top = y;
  if (top + r.height > vh - 4) top = Math.max(4, vh - r.height - 4);
  menu.style.left = Math.max(4, left) + 'px';
  menu.style.top = top + 'px';
  openMenu = menu;
  let active = -1;
  const setActive = (i: number) => {
    els[active]?.classList.remove('active');
    active = (i + els.length) % els.length;
    els[active]?.classList.add('active');
    els[active]?.scrollIntoView({ block: 'nearest' });
    if (els[active]) showTipFor(els[active]);
  };
  menu.addEventListener('keydown', e => {
    if (e.key === 'ArrowDown') setActive(active + 1);
    else if (e.key === 'ArrowUp') setActive(active < 0 ? els.length - 1 : active - 1);
    else if (e.key === 'Enter' || e.key === ' ') els[active]?.click();
    else if (e.key === 'Escape') closeMenu();
    else return;
    e.preventDefault();
    e.stopPropagation();
  });
  menu.focus();
}

document.addEventListener('mousedown', e => {
  if (openMenu && !openMenu.contains(e.target as Node)) closeMenu();
}, true);
window.addEventListener('blur', closeMenu);
window.addEventListener('resize', closeMenu);

/** Menu anchored below a button. */
export function menuBelow(anchor: HTMLElement, items: MenuItem[]): void {
  const r = anchor.getBoundingClientRect();
  showMenu(r.left, r.bottom + 2, items);
}

// ---------------------------------------------------------------- rich tooltips

let ops: Record<string, OpInfo> = {};
let tipsEnabled = true;
let tipEl: HTMLElement | undefined;
let tipTimer: ReturnType<typeof setTimeout> | undefined;
let tipTarget: HTMLElement | undefined;

export function setOps(o: Record<string, OpInfo>, enabled: boolean): void {
  ops = o;
  tipsEnabled = enabled;
}

export function getOp(id: string): OpInfo | undefined {
  return ops[id];
}

export function dangerBadge(danger: number): HTMLElement {
  const label = danger === 0 ? t('Safe') : danger === 1 ? t('Changes history') : t('Can lose work');
  return h('span', { class: 'badge danger-' + danger }, icon(danger === 0 ? 'pass' : danger === 1 ? 'info' : 'warning'), label);
}

function buildTip(target: HTMLElement): HTMLElement | undefined {
  const opId = target.dataset.op;
  if (opId && ops[opId]) {
    const op = ops[opId];
    const card = h('div', { class: 'tip tip-op' });
    card.append(h('div', { class: 'tip-head' }, h('b', null, target.dataset.tipTitle ?? op.title), dangerBadge(op.danger)));
    card.append(rich(op.what, 'p'));
    if (tipsEnabled) {
      if (op.diagram) card.append(renderDiagram(op.diagram, true));
      if (op.when) card.append(h('p', { class: 'tip-when' }, h('b', null, t('When to use: ')), op.when));
      if (op.undo) card.append(h('p', { class: 'tip-undo' }, icon('discard'), h('span', null, h('b', null, t('Undo: ')), op.undo)));
    }
    return card;
  }
  const text = target.dataset.tip;
  if (!text) return undefined;
  const card = h('div', { class: 'tip' });
  const nl = text.indexOf('\n');
  if (nl > 0) card.append(h('b', null, text.slice(0, nl)), h('p', null, text.slice(nl + 1)));
  else card.append(text);
  return card;
}

export function hideTip(): void {
  if (tipTimer) clearTimeout(tipTimer);
  tipTimer = undefined;
  tipEl?.remove();
  tipEl = undefined;
  tipTarget = undefined;
}

function showTipFor(target: HTMLElement): void {
  hideTip();
  const card = buildTip(target);
  if (!card) return;
  tipTarget = target;
  tipEl = card;
  document.body.append(card);
  const r = target.getBoundingClientRect();
  let c = card.getBoundingClientRect();
  const vw = document.documentElement.clientWidth;
  const vh = document.documentElement.clientHeight;
  const GAP = 6;
  let left: number;
  let top: number;
  // Below the rectangle if it fits, else above it; `undefined` when neither fits.
  const stack = (a: DOMRect): number | undefined =>
    a.bottom + GAP + c.height <= vh - 4 ? a.bottom + GAP : a.top - GAP - c.height >= 4 ? a.top - GAP - c.height : undefined;
  if (target.dataset.tipSide === 'right' && r.right + GAP + c.width <= vw - 4) {
    // Beside the element (used for menus): right if it fits…
    left = r.right + GAP;
    top = Math.min(r.top, vh - c.height - 4);
  } else if (target.dataset.tipSide === 'right' && r.left - GAP - c.width >= 4) {
    // …otherwise left…
    left = r.left - c.width - GAP;
    top = Math.min(r.top, vh - c.height - 4);
  } else {
    // …and in a narrow view (side bar) below or above. For a menu item try not to cover the menu itself.
    const menu = target.dataset.tipSide === 'right' ? target.closest<HTMLElement>('.menu')?.getBoundingClientRect() : undefined;
    // Too tall for the free space? Drop the secondary paragraphs, keep the explanation and the picture.
    const anchor = menu ?? r;
    const room = Math.max(anchor.top - GAP - 4, vh - 4 - anchor.bottom - GAP);
    for (const extra of ['.tip-when', '.tip-undo']) {
      if (c.height <= room) break;
      card.querySelector(extra)?.remove();
      c = card.getBoundingClientRect();
    }
    left = Math.min(r.left, vw - c.width - 4);
    top = (menu ? stack(menu) : undefined) ?? stack(r) ?? (vh - r.bottom >= r.top ? r.bottom + GAP : r.top - GAP - c.height);
  }
  card.style.left = Math.max(4, left) + 'px';
  card.style.top = Math.max(4, Math.min(top, vh - c.height - 4)) + 'px';
}

document.addEventListener('mouseover', e => {
  const target = (e.target as HTMLElement).closest?.<HTMLElement>('[data-op],[data-tip]');
  if (target === tipTarget) return;
  if (tipTimer) clearTimeout(tipTimer);
  if (!target) {
    hideTip();
    return;
  }
  const delay = tipEl ? 80 : target.dataset.op ? 550 : 400;
  tipTimer = setTimeout(() => showTipFor(target), delay);
});
document.addEventListener('mouseleave', hideTip);
document.addEventListener('mousedown', hideTip, true);
document.addEventListener('keydown', e => {
  if (e.key === 'Escape') hideTip();
}, true);
document.addEventListener('scroll', hideTip, true);

// ---------------------------------------------------------------- misc widgets

/** Toolbar button with icon, optional label and an explanation tooltip. */
export function button(opts: { icon?: string; label?: string; op?: string; tip?: string; cls?: string; onclick: (e: MouseEvent) => void }): HTMLButtonElement {
  return h(
    'button',
    { class: 'btn ' + (opts.cls ?? ''), 'data-op': opts.op, 'data-tip': opts.op ? undefined : opts.tip, 'aria-label': opts.label ?? opts.tip?.split('\n')[0], onclick: opts.onclick },
    opts.icon ? icon(opts.icon) : null,
    opts.label ? h('span', null, opts.label) : null,
  );
}

/** Draggable splitter that resizes `target` (the element before or after it). */
export function splitter(target: HTMLElement, side: 'before' | 'after', min: number, onDone: (size: number) => void): HTMLElement {
  const el = h('div', { class: 'splitter', role: 'separator' });
  el.addEventListener('mousedown', e => {
    e.preventDefault();
    const start = e.clientX;
    const w0 = target.getBoundingClientRect().width;
    document.body.classList.add('resizing');
    const move = (ev: MouseEvent) => {
      const delta = side === 'before' ? ev.clientX - start : start - ev.clientX;
      target.style.width = Math.max(min, w0 + delta) + 'px';
    };
    const up = () => {
      document.removeEventListener('mousemove', move);
      document.removeEventListener('mouseup', up);
      document.body.classList.remove('resizing');
      onDone(target.getBoundingClientRect().width);
    };
    document.addEventListener('mousemove', move);
    document.addEventListener('mouseup', up);
  });
  return el;
}

/** Status letter + css class for a change. */
export function statusClass(letter: string): string {
  switch (letter) {
    case 'A': case '?': return 'st-added';
    case 'D': return 'st-deleted';
    case 'R': case 'C': return 'st-renamed';
    case 'U': case '!': return 'st-conflict';
    default: return 'st-modified';
  }
}

export function statusTitle(letter: string): string {
  switch (letter) {
    case 'A': return t('Added: a new file');
    case '?': return t('Unversioned: Git does not track this file yet');
    case 'D': return t('Deleted');
    case 'R': return t('Renamed or moved');
    case 'C': return t('Copied');
    case 'U': case '!': return t('Conflict: changed on both sides');
    case 'T': return t('File type changed');
    default: return t('Modified');
  }
}
