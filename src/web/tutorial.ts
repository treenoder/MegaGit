// The interactive tutorial page: lessons on the left, the current task on the right.
// The practice itself happens in the real Commit view / Log / Branches; this page only guides and checks.
import { t, tn } from '../core/i18n';
import type { ChapterView, LessonView, StepView, TutorialInit, TutorialState } from '../core/tutorial/types';
import { renderDiagram } from './diagram';
import { call, getState, on, setState } from './rpc';
import { clear, h, icon, rich } from './ui';

let chapters: ChapterView[] = [];
let lessons: LessonView[] = [];
let state: TutorialState = { done: [], completed: [], busy: false };
/** Lesson shown on the right; '' = the start page. */
let shown = '';
let nav: HTMLElement;
let content: HTMLElement;
let confirmReset = false;

const lessonOf = (id?: string) => lessons.find(l => l.id === id);
const isDone = (id: string) => state.completed.includes(id);
const send = (method: string, params: object = {}) => void call(method, params);

function show(id: string): void {
  shown = lessonOf(id) ? id : '';
  setState('lesson', shown);
  render();
  content.scrollTop = 0;
}

function start(id: string): void {
  shown = id;
  setState('lesson', shown);
  state = { ...state, busy: true };
  render();
  content.scrollTop = 0;
  send('start', { id });
}

/** The lesson to suggest: the first one that is not completed yet. */
function nextUp(): LessonView | undefined {
  return lessons.find(l => !isDone(l.id));
}

// ------------------------------------------------------------------ navigation

function renderNav(): void {
  clear(nav);
  const total = lessons.length;
  const done = lessons.filter(l => isDone(l.id)).length;
  nav.append(
    h('a', { class: 'guide-title tut-home' + (shown ? '' : ' active'), href: '#', onclick: (e: Event) => { e.preventDefault(); show(''); } }, icon('mortar-board'), t('Git tutorial')),
    h('div', { class: 'tut-progress', title: t('{0} of {1} lessons completed', done, total) }, h('div', { class: 'tut-bar' }, h('div', { class: 'tut-bar-fill', style: { width: (total ? (done / total) * 100 : 0) + '%' } })), h('span', null, `${done} / ${total}`)),
  );
  const list = h('div', { class: 'nav-list' });
  for (const c of chapters) {
    list.append(h('div', { class: 'nav-group' }, c.title));
    for (const l of lessons.filter(x => x.chapter === c.id)) {
      const active = state.active === l.id;
      const mark = isDone(l.id) ? icon('pass-filled', 'tut-ok') : active ? icon('play-circle', 'tut-now') : icon('circle-large-outline', 'dim');
      list.append(h('a', { class: 'nav-item tut-item' + (shown === l.id ? ' active' : ''), href: '#', title: active ? t('This lesson is open now') : undefined, onclick: (e: Event) => { e.preventDefault(); show(l.id); } }, mark, h('span', null, l.title)));
    }
  }
  nav.append(list);
  const foot = h('div', { class: 'tut-nav-foot' });
  if (state.active) foot.append(h('button', { class: 'btn', disabled: state.busy, onclick: () => send('exit'), 'data-tip': t('Exit the tutorial\nDeletes the practice project and shows your own repositories again. Your progress is kept.') }, icon('sign-out'), t('Exit Tutorial')));
  if (state.completed.length) {
    foot.append(
      h('button', {
        class: 'btn link',
        disabled: state.busy,
        onclick: () => {
          if (!confirmReset) {
            confirmReset = true;
            renderNav();
            setTimeout(() => { confirmReset = false; renderNav(); }, 4000);
            return;
          }
          confirmReset = false;
          send('resetAll');
        },
      }, icon('discard'), confirmReset ? t('Click again to forget all progress') : t('Reset Progress')),
    );
  }
  nav.append(foot);
}

// ------------------------------------------------------------------ pages

function sandboxNote(): HTMLElement | null {
  if (!state.active) return null;
  return h('div', { class: 'tut-sandbox' }, icon('beaker'), rich(t('**Sandbox mode.** MegaGit is showing the practice project `coffee-shop`. Your own repositories are hidden and untouched until you exit the tutorial.'), 'div'));
}

function renderHome(): void {
  const next = nextUp();
  const first = lessons[0];
  const started = state.completed.length > 0;
  content.append(
    h('h1', null, t('Learn Git by doing')),
    h('p', { class: 'lead' }, t('Short lessons with tasks that you do yourself in the real MegaGit views. Every lesson builds a throwaway practice project — a sandbox. Your own repositories are never touched, and when you exit, the sandbox is deleted without a trace.')),
  );
  const note = sandboxNote();
  if (note) content.append(note);
  const ul = h('ul', { class: 'tut-how' });
  for (const line of [
    t('Take the lessons in order, or pick any topic on the left: every lesson starts from scratch and does not depend on the others.'),
    t('Do the task in the Commit view, the Log or Branches. A step ticks itself off as soon as you have really done it.'),
    t('Stuck? Any step can be done for you, and any lesson can be restarted — you cannot break anything here.'),
  ]) ul.append(h('li', null, line));
  content.append(ul);
  const actions = h('div', { class: 'tut-actions' });
  const active = lessonOf(state.active);
  if (active) actions.append(h('button', { class: 'btn primary', onclick: () => show(active.id) }, icon('play'), t('Back to the lesson: {0}', active.title)));
  else if (next) actions.append(h('button', { class: 'btn primary', disabled: state.busy, onclick: () => start(next.id) }, icon('play'), started ? t('Continue: {0}', next.title) : t('Start with the first lesson')));
  else if (first) {
    content.append(h('div', { class: 'tut-done' }, icon('pass-filled', 'tut-ok'), h('div', null, h('b', null, t('All lessons completed')), h('p', null, t('You can repeat any lesson from the list on the left, as many times as you like.')))));
    actions.append(h('button', { class: 'btn', disabled: state.busy, onclick: () => start(first.id) }, icon('debug-restart'), t('Start again from the first lesson')));
  }
  content.append(actions);
  if (state.error) content.append(h('div', { class: 'tut-error' }, icon('error'), state.error));
}

function stepItem(step: StepView, i: number, live: boolean): HTMLElement {
  const done = live && !!state.done[i];
  const current = live && !done && state.done.indexOf(false) === i;
  const li = h('li', { class: 'tut-step' + (done ? ' done' : current ? ' current' : '') });
  li.append(h('div', { class: 'tut-num' }, done ? icon('check') : String(i + 1)));
  const body = h('div', { class: 'tut-step-body' }, rich(step.text, 'div'));
  if (current) {
    if (step.hint) body.append(h('div', { class: 'tut-hint' }, icon('lightbulb'), rich(step.hint, 'div')));
    if (step.quiz) {
      const options = h('div', { class: 'tut-quiz' });
      step.quiz.forEach((label, option) => options.append(h('button', { class: 'btn', disabled: state.busy, onclick: () => send('answer', { step: i, option }) }, label)));
      body.append(options);
      if (state.wrong === i) body.append(h('div', { class: 'tut-wrong' }, icon('close'), t('Not quite. Look again and try another answer.')));
    }
    const row = h('div', { class: 'tut-step-actions' });
    for (const b of step.buttons) {
      row.append(h('button', { class: 'btn', disabled: state.busy, onclick: () => (b.command ? send('command', { id: b.command }) : send('open', { path: b.open })) }, icon(b.open ? 'go-to-file' : 'play'), b.label));
    }
    row.append(
      h('button', { class: 'btn link tut-solve', disabled: state.busy, onclick: () => send('solve'), 'data-tip': t('Performs this step in the practice project, so that you can go on.') }, step.quiz ? t('Show the answer') : t('Stuck? Do this step for me')),
    );
    body.append(row);
    if (!step.quiz) body.append(h('div', { class: 'tut-wait' }, icon('loading', 'codicon-modifier-spin'), t('Waiting for you to do it…')));
  }
  li.append(body);
  return li;
}

function renderLesson(lesson: LessonView): void {
  const index = lessons.indexOf(lesson);
  const chapter = chapters.find(c => c.id === lesson.chapter);
  const live = state.active === lesson.id;
  const complete = live && state.done.length > 0 && state.done.every(Boolean);
  const other = !live ? lessonOf(state.active) : undefined;
  content.append(
    h('div', { class: 'tut-crumb' }, `${chapter?.title ?? ''} · ${t('Lesson {0} of {1}', index + 1, lessons.length)}`, isDone(lesson.id) ? h('span', { class: 'tut-badge' }, icon('pass-filled'), t('completed')) : null),
    h('h1', null, lesson.title),
    h('div', { class: 'lead' }, rich(lesson.intro, 'p')),
  );
  if (lesson.diagram) content.append(h('div', { class: 'tut-picture' }, renderDiagram(lesson.diagram)));
  if (state.error) content.append(h('div', { class: 'tut-error' }, icon('error'), state.error));

  content.append(h('h2', null, icon('tools'), t('Practice')));
  if (!live) {
    const box = h('div', { class: 'tut-start' });
    box.append(
      h('button', { class: 'btn primary', disabled: state.busy, onclick: () => start(lesson.id) }, icon(state.busy ? 'loading' : 'play', state.busy ? 'codicon-modifier-spin' : ''), state.busy ? t('Preparing the practice project…') : t('Start This Lesson')),
      h('span', { class: 'dim' }, other ? t('The lesson "{0}" is open now. Starting this one replaces its practice project.', other.title) : t('A fresh practice project is built for this lesson. Your own repositories stay untouched.')),
    );
    content.append(box);
  } else {
    const note = sandboxNote();
    if (note) content.append(note);
  }
  const ol = h('ol', { class: 'tut-steps' + (live ? '' : ' preview') + (state.busy ? ' busy' : '') });
  lesson.steps.forEach((s, i) => ol.append(stepItem(s, i, live && !state.busy)));
  content.append(ol);

  if (complete) {
    const next = lessons[index + 1];
    const box = h('div', { class: 'tut-done' }, icon('pass-filled', 'tut-ok'));
    const text = h('div', null, h('b', null, t('Lesson completed')), rich(lesson.outro, 'p'));
    const actions = h('div', { class: 'tut-actions' });
    if (next) actions.append(h('button', { class: 'btn primary', onclick: () => start(next.id) }, t('Next: {0}', next.title), icon('arrow-right')));
    else actions.append(h('button', { class: 'btn primary', onclick: () => { send('exit'); show(''); } }, icon('check'), t('Finish the Tutorial')));
    text.append(actions, h('p', { class: 'dim' }, t('The practice project stays open: experiment freely. It is rebuilt when you start a lesson and deleted when you exit.')));
    box.append(text);
    content.append(box);
  }
  if (live) {
    content.append(
      h(
        'div',
        { class: 'tut-foot' },
        h('button', { class: 'btn', disabled: state.busy, onclick: () => send('restart'), 'data-tip': t('Restart lesson\nThrows the practice project away and builds it again, exactly as it was at the start of this lesson.') }, icon('debug-restart'), t('Restart Lesson')),
        h('span', { class: 'dim' }, tn(lesson.steps.length, '{n} step|{n} steps')),
      ),
    );
  }
}

function render(): void {
  const top = content.scrollTop;
  clear(content);
  const lesson = lessonOf(shown);
  if (lesson) renderLesson(lesson);
  else renderHome();
  content.scrollTop = top;
  renderNav();
}

function apply(next: TutorialState): void {
  const before = state;
  state = next;
  // Follow the engine when it opens another lesson or closes the one being shown.
  if (next.active && next.active !== before.active) shown = next.active;
  render();
  const finished = !!next.active && next.done.length > 0 && next.done.every(Boolean) && !(before.done.length > 0 && before.done.every(Boolean));
  if (finished) content.querySelector('.tut-done')?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  else if (next.done.filter(Boolean).length > before.done.filter(Boolean).length) content.querySelector('.tut-step.current')?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
}

export function mountTutorial(root: HTMLElement): void {
  nav = h('div', { class: 'guide-nav tut-nav' });
  content = h('div', { class: 'guide-content tut-content' });
  root.className = 'guide tutorial';
  root.append(nav, content);
  on<TutorialState>('state', apply);
  on<string>('open', id => show(id));
  void call<TutorialInit>('init').then(init => {
    chapters = init.chapters;
    lessons = init.lessons;
    state = init.state;
    shown = lessonOf(init.open)?.id ?? lessonOf(state.active)?.id ?? lessonOf(getState('lesson', ''))?.id ?? '';
    render();
  });
}
