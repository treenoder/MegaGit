// Messaging between a webview and its backend in the extension host.
import { RpcError, connect } from './link';

export { RpcError };

interface VsCodeApi {
  postMessage(msg: unknown): void;
  getState(): Record<string, unknown> | undefined;
  setState(state: Record<string, unknown>): void;
}
declare function acquireVsCodeApi(): VsCodeApi;

const api = acquireVsCodeApi();
const link = connect(api, window);

export function call<T = unknown>(method: string, params: object = {}): Promise<T> {
  return link.call<T>(method, params);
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
  link.on(name, handler);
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
