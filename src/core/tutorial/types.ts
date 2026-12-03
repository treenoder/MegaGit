// Data shared by the tutorial engine (extension host) and the tutorial page (webview). No Node imports here.
import type { Diagram } from '../host';

export interface StepButton {
  label: string;
  /** VS Code command to run (megagit.*). */
  command?: string;
  /** File of the sandbox project to open in the editor (path relative to the project). */
  open?: string;
}

export interface StepView {
  /** What to do. Supports **bold** and `code`. */
  text: string;
  /** Where to click / what to expect; shown while the step is the current one. */
  hint?: string;
  buttons: StepButton[];
  /** Answer options of a question step. */
  quiz?: string[];
}

export interface LessonView {
  id: string;
  chapter: string;
  title: string;
  /** The idea in two or three sentences. */
  intro: string;
  /** Before/after picture of the main operation. */
  diagram?: Diagram;
  steps: StepView[];
  /** Shown when every step is done. */
  outro: string;
}

export interface ChapterView {
  id: string;
  title: string;
}

export interface TutorialState {
  /** Id of the lesson whose sandbox is open right now. */
  active?: string;
  /** Per step of the active lesson. */
  done: boolean[];
  /** Ids of lessons finished at least once. */
  completed: string[];
  /** Lesson to suggest when nothing is active. */
  last?: string;
  /** The sandbox is being built or removed. */
  busy: boolean;
  /** Step whose question was just answered wrongly. */
  wrong?: number;
  error?: string;
}

export interface TutorialInit {
  chapters: ChapterView[];
  lessons: LessonView[];
  state: TutorialState;
  /** Lesson the page should show first (e.g. opened by a link from the guide). */
  open?: string;
}
