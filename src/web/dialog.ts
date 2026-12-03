// Preview dialog: explains an operation, shows before/after, collects options, and confirms.
import { DialogResult, DialogSpec, Fact, Field, PatchPreview, TodoAction, TodoItem, Variant } from '../core/host';
import { t, tn } from '../core/i18n';
import { renderDiagram } from './diagram';
import { clear, dangerBadge, h, icon, rich } from './ui';

function validateName(value: string, kind: 'branch' | 'tag', taken: string[]): string | undefined {
  const v = value.trim();
  if (!v) return t('Enter a name.');
  if (/\s/.test(v)) return t('Spaces are not allowed. Use "-" or "_" instead.');
  if (/[~^:?*[\\\x00-\x1f\x7f]/.test(v) || v.includes('..') || v.includes('@{')) return t('These characters are not allowed: ~ ^ : ? * [ \\ ..');
  if (v.startsWith('-') || v.startsWith('/') || v.endsWith('/') || v.endsWith('.') || v.endsWith('.lock') || v.includes('//')) return t('The name cannot start with "-" or "/", or end with "/", "." or ".lock".');
  if (taken.includes(v)) return kind === 'branch' ? t('A branch with this name already exists.') : t('A tag with this name already exists.');
  return undefined;
}

const FACT_ICON: Record<Fact['kind'], string> = { ok: 'pass', info: 'info', warn: 'warning', danger: 'flame' };

function factList(facts: Fact[]): HTMLElement {
  const ul = h('ul', { class: 'facts' });
  for (const f of facts) {
    const li = h('li', { class: 'fact fact-' + f.kind }, icon(FACT_ICON[f.kind]), h('div', null, rich(f.text)));
    if (f.items?.length) {
      const sub = h('ul', { class: 'fact-items' });
      for (const it of f.items) sub.append(h('li', null, it));
      li.lastElementChild!.append(sub);
    }
    ul.append(li);
  }
  return ul;
}

/** The changes an operation is about, as a diff: removed lines in red, added lines in green. */
function patchView(patch: PatchPreview): HTMLElement {
  const sec = h('div', { class: 'dlg-section patch' }, h('h3', null, patch.title));
  sec.append(
    h(
      'div',
      { class: 'patch-legend' },
      h('span', { class: 'pl-add' }, '+ ' + t('lines you added: they will be deleted')),
      h('span', { class: 'pl-del' }, '− ' + t('lines you removed or changed: they will come back')),
    ),
  );
  for (const f of patch.files) {
    const note = f.binary ? t('binary file: no text to show') : f.deleted ? t('deleted file: it will come back') : f.added ? t('new file') : '';
    const box = h('div', { class: 'patch-file' }, h('div', { class: 'patch-name' }, icon('file'), h('b', null, f.from ? `${f.from} → ${f.path}` : f.path), note ? h('span', { class: 'dim' }, note) : null));
    const lines = h('div', { class: 'patch-lines' });
    for (const l of f.lines) {
      if (l.sign === '@') lines.append(h('div', { class: 'pl pl-hunk' }, t('Line {0}', l.text)));
      else lines.append(h('div', { class: 'pl' + (l.sign === '+' ? ' pl-add' : l.sign === '-' ? ' pl-del' : '') }, h('span', { class: 'pl-sign' }, l.sign === '-' ? '−' : l.sign), h('span', { class: 'pl-text' }, l.text.replace(/\t/g, '    ') || ' ')));
    }
    if (f.more) lines.append(h('div', { class: 'pl pl-hunk' }, tn(f.more, '…and {n} more line|…and {n} more lines')));
    if (f.lines.length || f.more) box.append(lines);
    sec.append(box);
  }
  if (patch.more) sec.append(h('div', { class: 'dim' }, tn(patch.more, '…and {n} more file|…and {n} more files')));
  return sec;
}

/**
 * Renders the dialog into `root`. `done` is called once with the result, or undefined when cancelled.
 * `onGuide` opens the guide page of the operation.
 * Returns a function that retires the dialog without an answer: the host has replaced it with another one.
 */
export function mountDialog(root: HTMLElement, spec: DialogSpec, done: (res: DialogResult | undefined) => void, onGuide?: (op: string) => void): () => void {
  clear(root);
  const values: Record<string, string | boolean> = {};
  for (const f of spec.fields ?? []) values[f.id] = f.value;
  const checked = new Set((spec.list?.items ?? []).filter(i => i.checked && !i.disabled).map(i => i.id));
  const errors = new Map<string, string>();
  let finished = false;
  // Interactive rebase: the commits with what to do with each of them, in the order shown (newest first).
  const todo: { item: TodoItem; action: TodoAction; message: string }[] = (spec.todo?.items ?? []).map(item => ({ item, action: 'pick', message: item.message }));
  const todoError = h('div', { class: 'field-error', role: 'alert' });
  const todoProblem = (): string | undefined => {
    if (!spec.todo) return undefined;
    const kept = todo.filter(r => r.action !== 'drop');
    if (!kept.length) return t('Every commit is marked for removal. Keep at least one.');
    const oldest = kept[kept.length - 1];
    if (oldest.action === 'squash' || oldest.action === 'fixup') return t('The lowest commit that stays has nothing below it to be joined with. Choose "Keep" for it or move it up.');
    if (todo.some(r => r.action === 'reword' && !r.message.trim())) return t('A commit message cannot be empty.');
    return undefined;
  };

  const variant = (): Variant => (spec.variants ? spec.variants.cases[String(values[spec.variants.field])] ?? {} : {});
  const danger = () => variant().danger ?? spec.danger;

  const head = h('div', { class: 'dlg-head' });
  const dynamic = h('div', { class: 'dlg-dynamic' });
  const commandBox = h('pre', { class: 'dlg-command' });
  const confirmBtn = h('button', { class: 'btn primary' }) as HTMLButtonElement;
  const dontShow = h('input', { type: 'checkbox', id: 'dlg-skip' }) as HTMLInputElement;

  const finish = (ok: boolean) => {
    if (finished) return;
    if (ok && (errors.size || confirmBtn.disabled)) return;
    finished = true;
    document.removeEventListener('keydown', onKey, true);
    const steps = spec.todo ? todo.map(r => ({ id: r.item.id, action: r.action, message: r.action === 'reword' ? r.message : undefined })) : undefined;
    done(ok ? { values: { ...values }, checked: [...checked], todo: steps, dontShowAgain: dontShow.checked } : undefined);
  };

  const validate = () => {
    errors.clear();
    for (const f of spec.fields ?? []) {
      const v = String(values[f.id] ?? '');
      let err: string | undefined;
      if (f.check === 'branch' || f.check === 'tag') err = validateName(v, f.check, f.taken ?? []);
      else if (f.check === 'required' && !v.trim()) err = t('This field cannot be empty.');
      if (err) errors.set(f.id, err);
    }
    for (const f of spec.fields ?? []) {
      const box = root.querySelector<HTMLElement>(`[data-err="${f.id}"]`);
      const touched = root.querySelector<HTMLElement>(`[data-field="${f.id}"]`)?.dataset.touched;
      if (box) box.textContent = touched ? errors.get(f.id) ?? '' : '';
    }
    const listEmpty = !!spec.list && checked.size === 0;
    const problem = todoProblem();
    todoError.textContent = problem ?? '';
    confirmBtn.disabled = errors.size > 0 || listEmpty || !!problem;
  };

  const renderDynamic = () => {
    const v = variant();
    const d = danger();
    clear(head);
    head.append(icon(d === 2 ? 'warning' : d === 1 ? 'info' : 'pass', 'dlg-icon danger-' + d), h('h2', null, spec.title), dangerBadge(d));
    clear(dynamic);
    const diagram = v.diagram ?? spec.diagram;
    if (diagram) dynamic.append(renderDiagram(diagram));
    const facts = [...(spec.facts ?? []), ...(v.facts ?? [])];
    if (facts.length) dynamic.append(h('div', { class: 'dlg-section' }, h('h3', null, t('What will happen')), factList(facts)));
    let cmd = v.command ?? spec.command ?? '';
    const name = String(values.name ?? '').trim();
    if (name) cmd = cmd.replace(/<(name|new-name)>/g, name);
    commandBox.textContent = cmd;
    commandBox.parentElement?.classList.toggle('hidden', !cmd);
    confirmBtn.textContent = v.confirm ?? spec.confirm;
    confirmBtn.className = 'btn primary' + (d === 2 ? ' danger' : '');
  };

  const fieldEl = (f: Field): HTMLElement => {
    const set = (v: string | boolean, el?: HTMLElement) => {
      values[f.id] = v;
      if (el) el.dataset.touched = '1';
      if (spec.variants?.field === f.id || f.id === 'name') renderDynamic();
      validate();
    };
    if (f.type === 'checkbox') {
      const id = 'f-' + f.id;
      const input = h('input', { type: 'checkbox', id, checked: !!f.value, onchange: (e: Event) => set((e.target as HTMLInputElement).checked) });
      return h('div', { class: 'field field-check' }, input, h('label', { for: id }, rich(f.label), f.hint ? h('small', null, f.hint) : null));
    }
    if (f.type === 'radio') {
      const group = h('div', { class: 'field field-radio', role: 'radiogroup', 'aria-label': f.label }, h('div', { class: 'field-label' }, f.label));
      for (const o of f.options ?? []) {
        const id = `f-${f.id}-${o.value}`;
        const input = h('input', { type: 'radio', name: 'f-' + f.id, id, value: o.value, checked: f.value === o.value, onchange: () => set(o.value) });
        group.append(h('div', { class: 'radio' + (o.danger ? ' danger' : '') }, input, h('label', { for: id }, h('span', null, o.label), o.hint ? h('small', null, o.hint) : null)));
      }
      return group;
    }
    if (f.type === 'select') {
      const sel = h('select', { 'data-field': f.id, onchange: (e: Event) => set((e.target as HTMLSelectElement).value) });
      for (const o of f.options ?? []) sel.append(h('option', { value: o.value, selected: o.value === f.value }, o.label));
      return h('div', { class: 'field' }, h('label', { class: 'field-label' }, f.label), sel);
    }
    const input =
      f.type === 'textarea'
        ? h('textarea', { rows: 5, 'data-field': f.id, placeholder: f.placeholder ?? '', spellcheck: true })
        : h('input', { type: 'text', 'data-field': f.id, placeholder: f.placeholder ?? '', spellcheck: false, autocomplete: 'off' });
    input.value = String(f.value ?? '');
    input.addEventListener('input', () => set(input.value, input));
    return h('div', { class: 'field' }, h('label', { class: 'field-label' }, f.label), input, h('div', { class: 'field-error', 'data-err': f.id, role: 'alert' }), f.hint ? h('small', null, f.hint) : null);
  };

  const body = h('div', { class: 'dlg-body' });
  body.append(rich(spec.intro, 'p'));
  body.lastElementChild!.classList.add('dlg-intro');
  body.append(dynamic);

  if (spec.patch) body.append(patchView(spec.patch));

  if (spec.list) {
    const sec = h('div', { class: 'dlg-section' }, h('h3', null, spec.list.title));
    const box = h('div', { class: 'checklist' });
    for (const it of spec.list.items) {
      const id = 'li-' + it.id;
      const input = h('input', {
        type: 'checkbox',
        id,
        checked: it.checked && !it.disabled,
        disabled: it.disabled,
        onchange: (e: Event) => {
          if ((e.target as HTMLInputElement).checked) checked.add(it.id);
          else checked.delete(it.id);
          validate();
        },
      });
      const label = h('label', { for: id }, h('span', { class: 'cl-label' }, it.label), it.desc ? h('span', { class: 'cl-desc' }, it.desc) : null);
      const row = h('div', { class: 'cl-item' }, input, h('div', { class: 'cl-main' }, label));
      if (it.warn) row.lastElementChild!.append(h('div', { class: 'cl-warn' }, icon('warning'), it.warn));
      if (it.sub?.length) {
        const sub = h('ul', { class: 'fact-items' });
        for (const sLine of it.sub) sub.append(h('li', null, sLine));
        row.lastElementChild!.append(sub);
      }
      box.append(row);
    }
    sec.append(box);
    body.append(sec);
  }

  if (spec.todo) {
    const box = h('div', { class: 'todo' });
    const ACTIONS: [TodoAction, string][] = [
      ['pick', t('Keep')],
      ['reword', t('Edit message')],
      ['squash', t('Squash into the one below')],
      ['fixup', t('Squash, drop message')],
      ['drop', t('Remove')],
    ];
    const render = (focus?: { row: number; sel: string }) => {
      clear(box);
      todo.forEach((r, i) => {
        const move = (d: number) => {
          const j = i + d;
          if (j < 0 || j >= todo.length) return;
          [todo[i], todo[j]] = [todo[j], todo[i]];
          render({ row: j, sel: d < 0 ? '.todo-up' : '.todo-down' });
          validate();
        };
        const sel = h('select', { class: 'todo-action', 'aria-label': t('What to do with this commit') }) as HTMLSelectElement;
        for (const [value, label] of ACTIONS) sel.append(h('option', { value, selected: r.action === value }, label));
        sel.addEventListener('change', () => {
          r.action = sel.value as TodoAction;
          render({ row: i, sel: r.action === 'reword' ? 'textarea' : '.todo-action' });
          validate();
        });
        const row = h(
          'div',
          { class: 'todo-row todo-' + r.action, 'data-row': String(i) },
          h('button', { class: 'todo-move todo-up', disabled: i === 0, 'aria-label': t('Move up'), 'data-tip': t('Move up: the commit becomes newer.'), onclick: () => move(-1) }, icon('arrow-up')),
          h('button', { class: 'todo-move todo-down', disabled: i === todo.length - 1, 'aria-label': t('Move down'), 'data-tip': t('Move down: the commit becomes older.'), onclick: () => move(1) }, icon('arrow-down')),
          sel,
          h('div', { class: 'todo-main' }, h('span', { class: 'todo-subject' }, r.item.label), h('span', { class: 'todo-desc' }, r.item.desc ?? '', r.item.pushed ? h('span', { class: 'todo-pushed', 'data-tip': t('This commit is already on the server. Changing it needs a force push afterwards.') }, icon('cloud'), t('on server')) : null)),
        );
        row.addEventListener('keydown', e => {
          if (!e.altKey || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown')) return;
          e.preventDefault();
          move(e.key === 'ArrowUp' ? -1 : 1);
        });
        box.append(row);
        if (r.action === 'reword') {
          const area = h('textarea', { class: 'todo-message', rows: Math.min(8, Math.max(2, r.message.split('\n').length)), spellcheck: true, 'aria-label': t('New commit message') }) as HTMLTextAreaElement;
          area.value = r.message;
          area.addEventListener('input', () => {
            r.message = area.value;
            validate();
          });
          row.append(area);
        }
      });
      if (focus) {
        const target = box.querySelector<HTMLElement>(`[data-row="${focus.row}"] ${focus.sel}`);
        const usable = target && !(target as HTMLButtonElement).disabled ? target : box.querySelector<HTMLElement>(`[data-row="${focus.row}"] .todo-action`);
        usable?.focus();
      }
    };
    render();
    body.append(h('div', { class: 'dlg-section' }, h('h3', null, spec.todo.title), box, todoError, h('small', { class: 'todo-hint' }, t('Tip: Alt+↑ / Alt+↓ move the commit the cursor is on.'))));
  }

  if (spec.fields?.length) {
    const sec = h('div', { class: 'dlg-section dlg-fields' });
    for (const f of spec.fields) sec.append(fieldEl(f));
    // Fields that drive the picture go above it.
    if (spec.fields.some(f => f.type === 'text' || f.type === 'textarea')) body.insertBefore(sec, dynamic);
    else body.append(sec);
  }

  body.append(h('details', { class: 'dlg-cmd' }, h('summary', null, icon('terminal'), t('Git command that will run')), commandBox));
  if (spec.undo) body.append(h('div', { class: 'dlg-undo' }, icon('discard'), h('div', null, h('b', null, t('How to undo: ')), spec.undo)));

  const canSkip = !spec.required && spec.danger < 2;
  const foot = h(
    'div',
    { class: 'dlg-foot' },
    canSkip ? h('label', { class: 'dlg-skip', for: 'dlg-skip', 'data-tip': t('This preview will not be shown for this operation any more. Dangerous operations always ask.\nTurn previews back on: Settings → MegaGit → Guidance.') }, dontShow, t("Don't show for this operation")) : null,
    onGuide ? h('button', { class: 'btn link', onclick: () => onGuide(spec.op) }, icon('book'), t('Learn more')) : null,
    h('span', { class: 'spacer' }),
    h('button', { class: 'btn', onclick: () => finish(false) }, t('Cancel')),
    confirmBtn,
  );
  confirmBtn.addEventListener('click', () => {
    root.querySelectorAll<HTMLElement>('[data-field]').forEach(el => (el.dataset.touched = '1'));
    validate();
    finish(true);
  });

  const dlg = h('div', { class: 'dialog', role: 'dialog', 'aria-modal': 'true', 'aria-label': spec.title }, head, body, foot);
  root.append(dlg);
  renderDynamic();
  validate();

  function onKey(e: KeyboardEvent): void {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      finish(false);
    } else if (e.key === 'Enter') {
      const tag = (e.target as HTMLElement).tagName;
      if (tag === 'TEXTAREA' && !(e.ctrlKey || e.metaKey)) return;
      if (tag === 'BUTTON' && e.target !== confirmBtn) return;
      e.preventDefault();
      e.stopPropagation();
      confirmBtn.click();
    }
  }
  document.addEventListener('keydown', onKey, true);
  const first = dlg.querySelector<HTMLElement>('input[type=text], textarea');
  (first ?? confirmBtn).focus();
  if (first instanceof HTMLInputElement) first.select();
  return () => {
    // Nobody waits for this answer any more; its keys must not reach the dialog shown instead.
    finished = true;
    document.removeEventListener('keydown', onKey, true);
  };
}
