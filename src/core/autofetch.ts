// Background fetch: every few minutes asks the servers what is new, so the "↓ 3" counters are true without pressing Fetch.
// Fetch never touches files or local branches. It runs one repository at a time and never asks anything.
import { App, explain } from './app';
import { t } from './i18n';
import { fetch } from './ops/sync';

/** A background job must not pop up sign-in windows: every way git could ask is switched off. */
export const QUIET_ENV: Record<string, string> = {
  GIT_TERMINAL_PROMPT: '0',
  GIT_ASKPASS: '',
  SSH_ASKPASS: '',
  SSH_ASKPASS_REQUIRE: 'never',
  GCM_INTERACTIVE: 'never',
};

const PAUSE_MS = 60 * 60 * 1000;

export class AutoFetch {
  private last: number;
  private busy = false;
  /** Repositories whose server wanted a sign-in: left alone for an hour (repeated failures can lock an account). */
  private paused = new Map<number, number>();
  private told = false;

  constructor(
    private readonly app: App,
    private readonly opts: { minutes: () => number; focused: () => boolean; now?: () => number },
  ) {
    this.last = this.now();
  }

  private now(): number {
    return this.opts.now?.() ?? Date.now();
  }

  /** Called about once a minute. Returns how many repositories were fetched. */
  async tick(): Promise<number> {
    const minutes = Number(this.opts.minutes()) || 0;
    const now = this.now();
    if (minutes <= 0 || this.busy || this.app.sandbox || !this.opts.focused()) return 0;
    if (now - this.last < minutes * 60_000) return 0;
    this.busy = true;
    this.last = now;
    let done = 0;
    try {
      for (const repo of [...this.app.repos.repos]) {
        if ((this.paused.get(repo.id) ?? 0) > now) continue;
        // In the middle of a merge or rebase the picture must not move under the user's hands.
        if (repo.status && repo.status.state !== 'none') continue;
        if (!(await repo.remotes().catch(() => [])).length) continue;
        try {
          await repo.mutate(['fetch', '--all', '--prune', '--quiet'], { env: QUIET_ENV, quiet: true });
          done++;
          await this.app.repos.refreshNow(repo, true);
        } catch (e) {
          if (explain(e).kind !== 'auth') continue; // no network, VPN is off…: try again next time, silently
          this.paused.set(repo.id, now + PAUSE_MS);
          if (this.told) continue;
          this.told = true;
          this.app.host.notify('info', this.app.label(repo) + t('Background fetch is paused for this repository: the server wants you to sign in. Press Fetch once and sign in — after that it works by itself.'), [
            { label: t('Fetch Now'), run: () => fetch(this.app, [repo]).then(() => void this.paused.delete(repo.id)) },
            { label: t('Help'), run: () => this.app.host.showGuide('auth') },
          ]);
        }
      }
    } finally {
      this.busy = false;
    }
    return done;
  }
}
