// Messaging between a webview and its backend in the extension host.
interface VsCodeApi {
  postMessage(msg: unknown): void;
  getState(): Record<string, unknown> | undefined;
  setState(state: Record<string, unknown>): void;
}
declare function acquireVsCodeApi(): VsCodeApi;

/** The backend answered a request with an error. (Anything else that goes wrong in a page is a fault of the page itself.) */
export class RpcError extends Error {}

const api = acquireVsCodeApi();
let seq = 0;
const pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
const handlers = new Map<string, ((data: never) => void)[]>();

window.addEventListener('message', e => {
  const m = e.data as { type: string; id?: number; result?: unknown; error?: string; name?: string; data?: unknown };
  if (m.type === 'res' && m.id !== undefined) {
    const p = pending.get(m.id);
    pending.delete(m.id);
    if (!p) return;
    if (m.error) p.reject(new RpcError(m.error));
    else p.resolve(m.result);
  } else if (m.type === 'ev' && m.name) {
    for (const h of handlers.get(m.name) ?? []) (h as (d: unknown) => void)(m.data);
  }
});

export function call<T = unknown>(method: string, params: object = {}): Promise<T> {
  const id = ++seq;
  return new Promise<T>((resolve, reject) => {
    pending.set(id, { resolve: resolve as (v: unknown) => void, reject });
    api.postMessage({ type: 'req', id, method, params });
  });
}

/**
 * The first request of a page. The page may have been loaded while the IDE was busy starting, so the request is
 * repeated until it is answered; `waiting` is told when the answer takes long.
 */
export function callInit<T>(waiting?: (seconds: number) => void): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const started = Date.now();
    let done = false;
    const ask = () =>
      call<T>('init').then(
        r => {
          if (!done) resolve(r);
          done = true;
          clearInterval(timer);
        },
        e => {
          if (!done) reject(e);
          done = true;
          clearInterval(timer);
        },
      );
    const timer = setInterval(() => {
      waiting?.(Math.round((Date.now() - started) / 1000));
      void ask();
    }, 4000);
    void ask();
  });
}

export function on<T>(name: string, handler: (data: T) => void): void {
  const list = handlers.get(name) ?? [];
  list.push(handler as (data: never) => void);
  handlers.set(name, list);
}

let state = api.getState() ?? {};
export function getState<T>(key: string, def: T): T {
  return (state[key] as T) ?? def;
}
export function setState(key: string, value: unknown): void {
  state = { ...state, [key]: value };
  api.setState(state);
}

/** Runs a host action (see core/actions.ts). */
export function action(id: string, ctx: object = {}): Promise<void> {
  return call('action', { id, ctx });
}
