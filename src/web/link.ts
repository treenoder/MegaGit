// The requests and events of one load of a page (no globals here: see rpc.ts for the page's own link).

/** The backend answered a request with an error. (Anything else that goes wrong in a page is a fault of the page itself.) */
export class RpcError extends Error {}

export interface Link {
  call<T = unknown>(method: string, params?: object): Promise<T>;
  on<T>(name: string, handler: (data: T) => void): void;
}

/**
 * Connects a page to its backend: `out` takes the requests, `source` brings the answers and the events.
 *
 * The IDE keeps the channel of a webview when its content is loaded again, so an answer to a request of the page that
 * was there before arrives in the new one. Counting from 1 in every page made such an answer look like the answer to
 * a request of the new page (the Log took a late "init" for its commits). The ids of a page start with a mark of
 * their own, and an answer with another mark matches nothing.
 */
export function connect(out: { postMessage(msg: unknown): void }, source: { addEventListener(type: 'message', listener: (e: MessageEvent) => void): void }): Link {
  const mark = Math.random().toString(36).slice(2, 10);
  let seq = 0;
  const pending = new Map<string, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
  const handlers = new Map<string, ((data: never) => void)[]>();

  source.addEventListener('message', e => {
    const m = e.data as { type: string; id?: string; result?: unknown; error?: string; name?: string; data?: unknown };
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

  return {
    call<T = unknown>(method: string, params: object = {}): Promise<T> {
      const id = `${mark}.${++seq}`;
      return new Promise<T>((resolve, reject) => {
        pending.set(id, { resolve: resolve as (v: unknown) => void, reject });
        out.postMessage({ type: 'req', id, method, params });
      });
    },
    on<T>(name: string, handler: (data: T) => void): void {
      const list = handlers.get(name) ?? [];
      list.push(handler as (data: never) => void);
      handlers.set(name, list);
    },
  };
}
