// Before/after pictures.
//
// Graph notation: "<commits> | <refs>"
//   commit: id[<parent[,parent]][@lane][+|-]     "+" = new commit, "-" = commit that goes away
//   ref:    name@commit[!]                        "!" = you are here (HEAD); "#name" = tag; "origin/…" = server branch
// Example: "A B<A C<B D<B@1 | main@C! feature@D"
import { Diagram, Zones } from '../core/host';
import { t } from '../core/i18n';

const NS = 'http://www.w3.org/2000/svg';

function s(tag: string, attrs: Record<string, string | number>, text?: string): SVGElement {
  const el = document.createElementNS(NS, tag);
  for (const k in attrs) el.setAttribute(k, String(attrs[k]));
  if (text !== undefined) el.textContent = text;
  return el;
}

interface GNode {
  id: string;
  parents: string[];
  lane: number;
  flag: string;
  x: number;
  y: number;
}
interface GRef {
  name: string;
  at: string;
  current: boolean;
  kind: 'local' | 'remote' | 'tag' | 'head';
}

function parse(spec: string): { nodes: GNode[]; refs: GRef[] } {
  const [left, right = ''] = spec.split('|');
  const nodes: GNode[] = [];
  for (const tok of left.trim().split(/\s+/)) {
    const m = /^([^<@+-]+)(?:<([^@+-]+))?(?:@(\d))?([+-])?$/.exec(tok);
    if (!m) continue;
    nodes.push({ id: m[1], parents: m[2] ? m[2].split(',') : [], lane: m[3] ? +m[3] : 0, flag: m[4] ?? '', x: 0, y: 0 });
  }
  const refs: GRef[] = [];
  for (let tok of right.trim().split(/\s+/)) {
    if (!tok) continue;
    const current = tok.endsWith('!');
    if (current) tok = tok.slice(0, -1);
    const at = tok.lastIndexOf('@');
    if (at < 0) continue;
    let name = tok.slice(0, at);
    let kind: GRef['kind'] = 'local';
    if (name.startsWith('#')) {
      kind = 'tag';
      name = name.slice(1);
    } else if (name === 'HEAD') kind = 'head';
    else if (name.startsWith('origin/')) kind = 'remote';
    refs.push({ name, at: tok.slice(at + 1), current, kind });
  }
  return { nodes, refs };
}

const STEP = 40;
const LANE = 32;
const R = 10;
const LABEL_H = 17;

function renderGraph(spec: string): SVGElement {
  const { nodes, refs } = parse(spec);
  const byId = new Map(nodes.map(n => [n.id, n]));
  const maxLane = nodes.reduce((m, n) => Math.max(m, n.lane), 0);
  nodes.forEach((n, i) => (n.x = 16 + i * STEP));

  // Place labels in rows above lane 0 / below the other lanes so they never overlap.
  interface Label { ref: GRef; node: GNode; w: number; left: number; row: number; above: boolean }
  const labels: Label[] = [];
  const rowsAbove: number[] = [];
  const rowsBelow: number[] = [];
  const sorted = refs.map(r => ({ r, n: byId.get(r.at) })).filter((x): x is { r: GRef; n: GNode } => !!x.n).sort((a, b) => a.n.x - b.n.x || +b.r.current - +a.r.current);
  for (const { r, n } of sorted) {
    const w = Math.round(r.name.length * 6.4) + 14 + (r.current ? 12 : 0);
    const above = n.lane === 0;
    const rows = above ? rowsAbove : rowsBelow;
    const left = Math.max(2, n.x - w / 2);
    let row = rows.findIndex(end => end + 5 <= left);
    if (row < 0) row = rows.length;
    rows[row] = left + w;
    labels.push({ ref: r, node: n, w, left, row, above });
  }
  const top = rowsAbove.length * (LABEL_H + 3) + 8 + R;
  for (const n of nodes) n.y = top + n.lane * LANE;
  const bottom = top + maxLane * LANE + R + 6 + rowsBelow.length * (LABEL_H + 3) + 2;
  const width = Math.max(nodes.length ? nodes[nodes.length - 1].x + R + 8 : 40, ...rowsAbove, ...rowsBelow) + 4;

  const svg = s('svg', { class: 'dg', viewBox: `0 0 ${width} ${bottom}`, width, height: bottom, role: 'img' });
  // edges
  for (const n of nodes) {
    for (const pid of n.parents) {
      const p = byId.get(pid);
      if (!p) continue;
      const lane = n.lane === 0 && p.lane !== 0 ? p.lane : n.lane;
      const cls = `dg-edge dg-s${lane % 4}` + (n.flag === '-' || p.flag === '-' ? ' dg-ghost' : '');
      if (p.y === n.y) svg.append(s('line', { class: cls, x1: p.x, y1: p.y, x2: n.x, y2: n.y }));
      else {
        const dx = Math.max(12, (n.x - p.x) / 2);
        svg.append(s('path', { class: cls, d: `M${p.x} ${p.y} C${p.x + dx} ${p.y} ${n.x - dx} ${n.y} ${n.x} ${n.y}` }));
      }
    }
  }
  // label leaders
  for (const l of labels) {
    const y = l.above ? top - R - 6 - l.row * (LABEL_H + 3) : top + maxLane * LANE + R + 6 + l.row * (LABEL_H + 3);
    svg.append(s('line', { class: 'dg-leader', x1: l.node.x, y1: l.node.y + (l.above ? -R : R), x2: l.node.x, y2: y }));
  }
  // nodes
  for (const n of nodes) {
    const g = s('g', { class: `dg-node dg-f${n.lane % 4}` + (n.flag === '+' ? ' dg-new' : n.flag === '-' ? ' dg-ghost' : '') });
    if (n.flag === '+') g.append(s('circle', { class: 'dg-halo', cx: n.x, cy: n.y, r: R + 4 }));
    g.append(s('circle', { cx: n.x, cy: n.y, r: R }));
    g.append(s('text', { x: n.x, y: n.y + 3.5, 'text-anchor': 'middle', 'font-size': n.id.length > 2 ? 8 : 10 }, n.id));
    svg.append(g);
  }
  // labels
  for (const l of labels) {
    const y = l.above ? top - R - 6 - (l.row + 1) * (LABEL_H + 3) + 3 : top + maxLane * LANE + R + 6 + l.row * (LABEL_H + 3);
    const g = s('g', { class: `dg-ref dg-ref-${l.ref.kind}` + (l.ref.current ? ' dg-current' : '') });
    g.append(s('rect', { x: l.left, y, width: l.w, height: LABEL_H, rx: 4 }));
    if (l.ref.current) g.append(s('circle', { class: 'dg-here', cx: l.left + 9, cy: y + LABEL_H / 2, r: 3.2 }));
    g.append(s('text', { x: l.left + (l.ref.current ? 17 : 7), y: y + 12, 'font-size': 10.5 }, l.ref.name));
    svg.append(g);
  }
  return svg;
}

const el = (cls: string, ...children: (Node | string)[]): HTMLElement => {
  const d = document.createElement('div');
  d.className = cls;
  d.append(...children);
  return d;
};

const ZONES: { key: keyof Zones; icon: string; title: () => string }[] = [
  { key: 'work', icon: 'edit', title: () => t('Your files') },
  { key: 'stash', icon: 'archive', title: () => t('Shelf (stash)') },
  { key: 'stage', icon: 'check', title: () => t('Ticked for commit') },
  { key: 'local', icon: 'git-commit', title: () => t('Local history') },
  { key: 'remote', icon: 'cloud', title: () => t('Server') },
];

function renderZones(z: Zones, shown: (keyof Zones)[]): HTMLElement {
  const row = el('dz');
  for (const def of ZONES) {
    if (!shown.includes(def.key)) continue;
    const box = el('dz-zone dz-' + def.key);
    const title = el('dz-title');
    const i = document.createElement('i');
    i.className = 'codicon codicon-' + def.icon;
    title.append(i, def.title());
    box.append(title);
    const items = z[def.key] ?? [];
    const chips = el('dz-chips');
    for (const raw of items) {
      const flag = raw.endsWith('+') ? '+' : raw.endsWith('-') ? '-' : '';
      const chip = el('dz-chip' + (flag === '+' ? ' dz-new' : flag === '-' ? ' dz-gone' : ''), flag ? raw.slice(0, -1) : raw);
      chips.append(chip);
    }
    if (!items.length) chips.append(el('dz-empty', '—'));
    box.append(chips);
    row.append(box);
  }
  return row;
}

/** Renders a before/after picture. `compact` is used in tooltips. */
export function renderDiagram(d: Diagram, compact = false): HTMLElement {
  const wrap = el('diagram' + (compact ? ' compact' : '') + ' diagram-' + d.type);
  const before = el('dg-panel');
  const after = el('dg-panel dg-after');
  before.append(el('dg-cap', t('Now')));
  after.append(el('dg-cap', t('After')));
  if (d.type === 'graph') {
    before.append(renderGraph(d.before));
    after.append(renderGraph(d.after));
  } else {
    const shown = ZONES.map(z => z.key).filter(k => d.before[k] !== undefined || d.after[k] !== undefined);
    before.append(renderZones(d.before, shown));
    after.append(renderZones(d.after, shown));
  }
  const panels = el('dg-panels', before, after);
  wrap.append(panels);
  if (d.type === 'graph' && !compact) {
    const legend = el('dg-legend');
    const item = (cls: string, text: string) => {
      const dot = document.createElement('span');
      dot.className = 'dg-dot ' + cls;
      const w = el('dg-legend-item');
      w.append(dot, text);
      return w;
    };
    legend.append(item('', t('commit')));
    const commits = d.after.split('|')[0];
    if (/\+/.test(commits)) legend.append(item('new', t('new')));
    if (/[A-Za-z']-/.test(commits)) legend.append(item('ghost', t('goes away')));
    const here = el('dg-legend-item');
    const mark = document.createElement('span');
    mark.className = 'dg-dot here';
    here.append(mark, t('you are here'));
    legend.append(here);
    wrap.append(legend);
  }
  if (d.note) wrap.append(el('dg-note', d.note));
  return wrap;
}
