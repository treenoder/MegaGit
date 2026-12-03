// The Guide: "I want to…" recipes with pictures and buttons that perform the steps.
import { GuideTopic, OP_TOPIC, guideGroups, guideTopics } from '../core/guide';
import type { DialogSpec } from '../core/host';
import { t } from '../core/i18n';
import { OpInfo, allOps } from '../core/ops/catalog';
import { renderDiagram } from './diagram';
import { mountDialog } from './dialog';
import { action, call, getState, on, setState } from './rpc';
import { clear, dangerBadge, h, icon, rich, setOps } from './ui';

let topics: GuideTopic[] = [];
let ops: Record<string, OpInfo> = {};
let current = '';
let nav: HTMLElement;
let content: HTMLElement;
let query = '';

function opCard(op: OpInfo): HTMLElement {
  const card = h('div', { class: 'op-card' });
  card.append(h('div', { class: 'op-head' }, h('h3', null, op.title), dangerBadge(op.danger)));
  card.append(rich(op.what, 'p'));
  if (op.diagram) card.append(renderDiagram(op.diagram));
  if (op.when) card.append(h('p', null, h('b', null, t('When to use: ')), op.when));
  if (op.undo) card.append(h('p', { class: 'op-undo' }, icon('discard'), h('span', null, h('b', null, t('How to undo: ')), op.undo)));
  return card;
}

function renderTopic(id: string): void {
  let topic = topics.find(x => x.id === id);
  // An operation id (from a dialog's "Learn more") maps to the topic that explains it.
  const opId = !topic && ops[id] ? id : undefined;
  if (!topic && OP_TOPIC[id]) topic = topics.find(x => x.id === OP_TOPIC[id]);
  if (!topic) topic = topics[0];
  current = topic.id;
  setState('topic', current);
  clear(content);
  content.append(h('h1', null, topic.title), rich(topic.lead, 'p'));
  content.lastElementChild!.classList.add('lead');
  if (topic.terms) {
    const dl = h('dl', { class: 'terms' });
    for (const [term, text] of topic.terms) dl.append(h('dt', null, term), h('dd', null, text));
    content.append(dl);
  }
  if (topic.steps) {
    const ol = h('ol', { class: 'steps' });
    for (const s of topic.steps) {
      const li = h('li', null, rich(s.text, 'div'));
      if (s.button) {
        const b = s.button;
        li.append(h('button', { class: 'btn', onclick: () => (b.command ? call('command', { id: b.command }) : action(b.action!)) }, icon('play'), b.label));
      }
      ol.append(li);
    }
    content.append(h('h2', null, t('Step by step')), ol);
  }
  if (topic.ops?.length) {
    content.append(h('h2', null, t('What these operations do')));
    for (const o of topic.ops) if (ops[o]) content.append(opCard(ops[o]));
  }
  if (topic.tips?.length) {
    const box = h('div', { class: 'tips' }, h('h2', null, icon('lightbulb'), t('Good to know')));
    const ul = h('ul');
    for (const tip of topic.tips) ul.append(h('li', null, rich(tip)));
    box.append(ul);
    content.append(box);
  }
  content.scrollTop = 0;
  renderNav();
  if (opId) content.querySelectorAll('.op-card').forEach(c => c.querySelector('h3')?.textContent === ops[opId].title && c.scrollIntoView({ block: 'center' }));
}

function renderNav(): void {
  clear(nav);
  const q = query.trim().toLowerCase();
  const match = (x: GuideTopic) => !q || [x.title, x.lead, ...(x.steps ?? []).map(s => s.text), ...(x.terms ?? []).flat(), ...(x.ops ?? []).map(o => ops[o]?.title ?? '')].join(' ').toLowerCase().includes(q);
  let any = false;
  for (const g of guideGroups()) {
    const list = topics.filter(x => x.group === g.id && match(x));
    if (!list.length) continue;
    any = true;
    nav.append(h('div', { class: 'nav-group' }, g.title));
    for (const x of list) {
      nav.append(h('a', { class: 'nav-item' + (x.id === current ? ' active' : ''), href: '#', onclick: (e: Event) => { e.preventDefault(); renderTopic(x.id); } }, x.title));
    }
  }
  if (!any) nav.append(h('div', { class: 'dim pad' }, t('Nothing found')));
}

export function mountGuide(root: HTMLElement): void {
  topics = guideTopics();
  ops = allOps();
  setOps(ops, true);
  const search = h('input', { type: 'text', class: 'search', placeholder: t('I want to… (search)'), spellcheck: false });
  search.addEventListener('input', () => {
    query = search.value;
    renderNav();
  });
  nav = h('div', { class: 'nav-list' });
  content = h('div', { class: 'guide-content' });
  root.className = 'guide';
  root.append(h('div', { class: 'guide-nav' }, h('div', { class: 'guide-title' }, icon('book'), t('MegaGit Guide')), h('div', { class: 'search-wrap' }, icon('search'), search), nav, h('div', { class: 'tut-nav-foot' }, h('button', { class: 'btn link', onclick: () => call('command', { id: 'megagit.tutorial' }) }, icon('mortar-board'), t('Interactive tutorial: practise in a sandbox')))), content);
  on<string>('topic', id => renderTopic(id));
  void call<{ topic?: string }>('init').then(init => renderTopic(init.topic || getState('topic', 'places')));
}

/** A page that only hosts preview dialogs (used when no MegaGit view with enough room is visible). */
export function mountDialogHost(root: HTMLElement): void {
  root.className = 'dialog-host';
  setOps(allOps(), true);
  let retire: (() => void) | undefined;
  const show = (d: { id: number; spec: DialogSpec }) => {
    // A newer dialog replaces the one on screen: the old one must stop listening to the keyboard.
    retire?.();
    retire = mountDialog(root, d.spec, result => {
      clear(root);
      void call('dialogResult', { id: d.id, result });
    }, op => action('guide', { ref: op }));
  };
  on<{ id: number; spec: DialogSpec }>('dialog', show);
  void call<{ id: number; spec: DialogSpec } | undefined>('init').then(d => d && show(d));
}
