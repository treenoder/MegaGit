// Shape of a tutorial lesson: texts, the script that builds its sandbox, and how each step is verified.
import { Sandbox } from './sandbox';
import { StepButton } from './types';

/** Facts remembered while the sandbox is built (commit ids…), used later by the checks. */
export type Vars = Record<string, string>;

export interface Ctx {
  sb: Sandbox;
  vars: Vars;
}

export interface Step {
  text: string;
  hint?: string;
  buttons?: StepButton[];
  /**
   * Looks at the sandbox and tells whether the step is done. A check must be false right after setup and
   * while only earlier steps are done: the engine skips ahead to the furthest step whose check passes.
   */
  check?: (c: Ctx) => Promise<boolean>;
  /** The step is done when this activity happens (see App.onActivity), e.g. 'diff' or 'log'. */
  signal?: string;
  /** A question about what the user sees. */
  quiz?: { options: string[]; answer: number };
  /** Performs the step for a user who is stuck. Also used by the tests as the reference solution. */
  solve?: (c: Ctx) => Promise<void>;
}

export interface Lesson {
  id: string;
  chapter: string;
  title: string;
  intro: string;
  /** Operation (ops/catalog.ts) whose before/after picture illustrates the lesson. */
  op?: string;
  /** Builds the starting state in an empty sandbox. */
  setup: (sb: Sandbox) => Promise<Vars | void>;
  steps: Step[];
  outro: string;
}

export interface Chapter {
  id: string;
  title: string;
}
