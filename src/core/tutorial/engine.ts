// The interactive tutorial. While a lesson runs, MegaGit shows a sandbox project instead of the workspace:
// the user practises with the real Commit view, Log and Branches, and every step is verified by looking
// at what actually happened in the sandbox repository. Exiting removes the sandbox completely.
import * as path from 'path';
import { App } from '../app';
import { Emitter } from '../git/manager';
import { t } from '../i18n';
import { opInfo } from '../ops/catalog';
import { debounce } from '../util';
import { Ctx, Lesson, Vars } from './lesson';
import { chapters, findLesson, lessons } from './lessons';
import { Sandbox, cleanStale, sandboxEnv } from './sandbox';
import { LessonView, TutorialInit, TutorialState } from './types';

export interface TutorialDeps {
  app: App;
  /** Folder that holds the sandboxes (one per window). */
  base: string;
  /** Searches for repositories again; the folders to search come from folders(). */
  rediscover: () => Promise<void>;
  /** Called before sandbox files are removed: the IDE closes the editors that show them. */
  release?: (root: string) => Promise<void>;
}

const DONE = 'tutorial.done';
const LAST = 'tutorial.last';

export class Tutorial {
  /** Folder of this window's sandbox. It exists only while a lesson is open. */
  readonly root: string;
  readonly onState = new Emitter<TutorialState>();
  /** Fired when the tutorial takes over (true) or gives back (false) the list of repositories. */
  readonly onMode = new Emitter<boolean>();
  /** Lesson to show when the tutorial page opens (set by links from other views). */
  openLesson?: string;

  private mode: 'off' | 'building' | 'on' = 'off';
  private sandbox?: Sandbox;
  private lesson?: Lesson;
  private vars: Vars = {};
  private done: boolean[] = [];
  private busy = false;
  private wrong?: number;
  private error?: string;
  /** Changes whenever the sandbox is rebuilt, so that results of older checks are thrown away. */
  private epoch = 0;
  private evaluation?: Promise<void>;
  private again = false;
  private queue: Promise<unknown> = Promise.resolve();
  private subs: (() => void)[] = [];
  private poll?: ReturnType<typeof setInterval>;
  private readonly env: Record<string, string>;
  private readonly evaluateSoon = debounce(() => void this.evaluate(), 120);

  constructor(private readonly deps: TutorialDeps) {
    this.root = path.join(deps.base, 's' + process.pid);
    this.env = sandboxEnv(this.root);
    this.observe();
    void cleanStale(deps.base);
  }

  get active(): boolean {
    return this.mode !== 'off';
  }

  /** Folder of the practice project. */
  get project(): string | undefined {
    return this.sandbox?.project;
  }

  /** Folders MegaGit should show instead of the workspace, or undefined when the tutorial is not running. */
  folders(): string[] | undefined {
    if (this.mode === 'off') return undefined;
    return this.mode === 'on' && this.sandbox ? [this.sandbox.project] : [];
  }

  // ------------------------------------------------------------------ state for the page

  private completed(): string[] {
    return this.deps.app.host.getState<string[]>(DONE, []);
  }

  state(): TutorialState {
    return {
      active: this.mode === 'off' ? undefined : this.lesson?.id,
      done: [...this.done],
      completed: this.completed(),
      last: this.deps.app.host.getState<string | undefined>(LAST, undefined),
      busy: this.busy,
      wrong: this.wrong,
      error: this.error,
    };
  }

  init(): TutorialInit {
    const open = this.openLesson;
    this.openLesson = undefined;
    const views: LessonView[] = lessons().map(l => ({
      id: l.id,
      chapter: l.chapter,
      title: l.title,
      intro: l.intro,
      diagram: l.op ? opInfo(l.op).diagram : undefined,
      steps: l.steps.map(s => ({ text: s.text, hint: s.hint, buttons: s.buttons ?? [], quiz: s.quiz?.options })),
      outro: l.outro,
    }));
    return { chapters: chapters(), lessons: views, state: this.state(), open };
  }

  private push(): void {
    this.onState.fire(this.state());
  }

  // ------------------------------------------------------------------ entering and leaving sandbox mode

  /** Things done outside the Commit view / Log count as activity too (opening a diff, the Log…). */
  private observe(): void {
    const { app } = this.deps;
    const host = app.host;
    const openDiff = host.openDiff.bind(host);
    const openChanges = host.openChanges.bind(host);
    const showLog = host.showLog.bind(host);
    host.openDiff = req => (app.onActivity.fire('diff'), openDiff(req));
    host.openChanges = (title, reqs) => (app.onActivity.fire('diff'), openChanges(title, reqs));
    host.showLog = (filter, select) => (app.onActivity.fire('log'), showLog(filter, select));
  }

  private enter(): void {
    const { app } = this.deps;
    app.sandbox = true;
    Object.assign(app.git.env, this.env);
    this.subs = [
      app.repos.onStatus.on(() => this.evaluateSoon()),
      app.repos.onRefs.on(() => this.evaluateSoon()),
      app.repos.onRepos.on(() => this.evaluateSoon()),
      app.onActivity.on(name => this.signal(name)),
    ];
    // A safety net for IDEs whose file watchers miss changes outside the workspace.
    this.poll = setInterval(() => void this.tick(), 2500);
    (this.poll as { unref?: () => void }).unref?.();
    this.onMode.fire(true);
  }

  private leave(): void {
    const { app } = this.deps;
    app.sandbox = false;
    for (const key of Object.keys(this.env)) delete app.git.env[key];
    for (const off of this.subs) off();
    this.subs = [];
    if (this.poll) clearInterval(this.poll);
    this.poll = undefined;
    this.mode = 'off';
    this.onMode.fire(false);
  }

  private async tick(): Promise<void> {
    const { app } = this.deps;
    if (this.mode !== 'on' || this.busy || !this.sandbox || !app.isActive()) return;
    // A repository created behind MegaGit's back (e.g. `git init` in a terminal).
    if (!app.repos.repos.length && (await this.sandbox.exists('.git'))) await this.deps.rediscover();
    else await app.repos.refreshAll();
    this.evaluateSoon();
  }

  /** Runs the task after the previous one finished: lessons never start or stop concurrently. */
  private exclusive<T>(task: () => Promise<T>): Promise<T> {
    const next = this.queue.then(task, task);
    this.queue = next.catch(() => undefined);
    return next;
  }

  // ------------------------------------------------------------------ lessons

  /** Opens a lesson: builds its sandbox from scratch and shows it in MegaGit. Also restarts the current lesson. */
  start(id: string): Promise<void> {
    return this.exclusive(async () => {
      const lesson = findLesson(id);
      if (!lesson) return;
      const { app } = this.deps;
      this.epoch++;
      this.busy = true;
      this.error = undefined;
      this.wrong = undefined;
      const first = this.mode === 'off';
      this.mode = 'building';
      this.sandbox ??= new Sandbox(app.git, this.root);
      if (first) this.enter();
      this.lesson = lesson;
      this.vars = {};
      this.done = lesson.steps.map(() => false);
      this.push();
      try {
        await this.deps.rediscover(); // no repositories for a moment: nothing runs git in the folder being rebuilt
        await this.deps.release?.(this.root);
        await this.sandbox.prepare();
        this.vars = (await lesson.setup(this.sandbox)) ?? {};
        this.mode = 'on';
        app.host.setState(LAST, id);
        await this.deps.rediscover();
      } catch (e) {
        await this.shutdown();
        this.error = t('The practice project could not be prepared: {0}', e instanceof Error ? e.message : String(e));
      }
      this.busy = false;
      this.push();
      this.evaluateSoon();
    });
  }

  restart(): Promise<void> {
    return this.lesson ? this.start(this.lesson.id) : Promise.resolve();
  }

  /** Leaves the tutorial: the sandbox is deleted and MegaGit shows the workspace again. Progress is kept. */
  exit(): Promise<void> {
    return this.exclusive(async () => {
      if (this.mode === 'off') return;
      this.epoch++;
      this.busy = true;
      this.push();
      await this.shutdown();
      this.busy = false;
      this.push();
    });
  }

  /** Forgets all progress (and leaves the tutorial when it is running). */
  async resetAll(): Promise<void> {
    await this.exit();
    this.deps.app.host.setState(DONE, []);
    this.deps.app.host.setState(LAST, undefined);
    this.push();
  }

  private async shutdown(): Promise<void> {
    const sandbox = this.sandbox;
    this.mode = 'building';
    await this.deps.rediscover().catch(() => undefined);
    await this.deps.release?.(this.root).catch(() => undefined);
    this.leave();
    this.sandbox = undefined;
    this.lesson = undefined;
    this.vars = {};
    this.done = [];
    await sandbox?.destroy();
    await this.deps.rediscover().catch(() => undefined);
  }

  /** The window is closing: remove the sandbox right now. */
  dispose(): void {
    if (this.poll) clearInterval(this.poll);
    this.sandbox?.destroySync();
  }

  // ------------------------------------------------------------------ steps

  private ctx(): Ctx | undefined {
    return this.sandbox && this.lesson ? { sb: this.sandbox, vars: this.vars } : undefined;
  }

  private current(): number {
    return this.done.indexOf(false);
  }

  private mark(upTo: number): void {
    for (let i = 0; i <= upTo; i++) this.done[i] = true;
    this.wrong = undefined;
    if (this.lesson && this.done.every(Boolean)) {
      const list = this.completed();
      if (!list.includes(this.lesson.id)) this.deps.app.host.setState(DONE, [...list, this.lesson.id]);
    }
    this.push();
    this.evaluateSoon();
  }

  /** Looks at the sandbox and ticks off the steps that are done. */
  evaluate(): Promise<void> {
    if (this.evaluation) {
      this.again = true; // the running pass looks once more when it is through
      return this.evaluation;
    }
    this.evaluation = this.evaluateNow().finally(() => (this.evaluation = undefined));
    return this.evaluation;
  }

  private async evaluateNow(): Promise<void> {
    do {
      this.again = false;
      const ctx = this.ctx();
      const lesson = this.lesson;
      const epoch = this.epoch;
      const cur = this.current();
      if (!ctx || !lesson || this.busy || this.mode !== 'on' || cur < 0) break;
      // The furthest step that is done wins: doing two steps at once must not leave the user stuck.
      let reached = -1;
      for (let i = lesson.steps.length - 1; i >= cur && reached < 0; i--) {
        const check = lesson.steps[i].check;
        if (check && (await check(ctx).catch(() => false))) reached = i;
      }
      if (epoch === this.epoch && reached >= 0) this.mark(reached);
    } while (this.again);
  }

  /** Something happened in the UI; completes the current step when it was waiting for exactly that. */
  signal(name: string): void {
    const cur = this.current();
    if (this.mode !== 'on' || this.busy || cur < 0) return;
    if (this.lesson?.steps[cur].signal === name) this.mark(cur);
  }

  /** Answer to a question step. */
  answer(step: number, option: number): void {
    const quiz = this.lesson?.steps[step]?.quiz;
    if (!quiz || step !== this.current()) return;
    if (quiz.answer === option) this.mark(step);
    else {
      this.wrong = step;
      this.push();
    }
  }

  /** "Do it for me": performs the current step, so that a stuck user can go on. */
  solve(): Promise<void> {
    return this.exclusive(async () => {
      const ctx = this.ctx();
      const cur = this.current();
      const step = this.lesson?.steps[cur];
      if (!ctx || !step || this.mode !== 'on') return;
      const epoch = this.epoch;
      try {
        await step.solve?.(ctx);
      } catch (e) {
        this.deps.app.fail(e);
      }
      if (epoch !== this.epoch) return;
      // A repository may have appeared or changed behind MegaGit's back.
      if (!this.deps.app.repos.repos.length) await this.deps.rediscover();
      else await this.deps.app.repos.refreshAll();
      if (!step.check) this.mark(cur);
      else await this.evaluate();
    });
  }

  /** Requests from the tutorial page. */
  async handle(method: string, p: Record<string, unknown>): Promise<unknown> {
    switch (method) {
      case 'init':
        return this.init();
      case 'start':
        return this.start(String(p.id));
      case 'restart':
        return this.restart();
      case 'exit':
        return this.exit();
      case 'resetAll':
        return this.resetAll();
      case 'solve':
        return this.solve();
      case 'answer':
        return this.answer(Number(p.step), Number(p.option));
      case 'open':
        if (this.sandbox && this.mode === 'on') this.deps.app.host.openFile(this.sandbox.abs(String(p.path)), true);
        return;
    }
    return undefined;
  }
}
