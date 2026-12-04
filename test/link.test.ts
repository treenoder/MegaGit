import assert from 'node:assert/strict';
import { test } from 'node:test';
import { RpcError, connect } from '../src/web/link';

interface Req {
  type: string;
  id: string;
  method: string;
}

/** One load of a page: what it sent, and a way to hand it a message of the backend. */
function page() {
  const sent: Req[] = [];
  const target = new EventTarget();
  const link = connect({ postMessage: m => sent.push(m as Req) }, target as never);
  const deliver = (data: unknown): void => void target.dispatchEvent(Object.assign(new Event('message'), { data }));
  return { link, sent, deliver };
}

const settled = async (p: Promise<unknown>): Promise<boolean> => {
  let done = false;
  void p.then(
    () => (done = true),
    () => (done = true),
  );
  await new Promise(r => setImmediate(r));
  return done;
};

test('page link: an answer goes to the request it belongs to', async () => {
  const p = page();
  const a = p.link.call<string>('one');
  const b = p.link.call<string>('two');
  p.deliver({ type: 'res', id: p.sent[1].id, result: 'second' });
  p.deliver({ type: 'res', id: p.sent[0].id, result: 'first' });
  assert.deepEqual(await Promise.all([a, b]), ['first', 'second']);
});

test('page link: an error of the backend rejects the request', async () => {
  const p = page();
  const a = p.link.call('one');
  p.deliver({ type: 'res', id: p.sent[0].id, error: 'no such branch' });
  await assert.rejects(a, e => e instanceof RpcError && e.message === 'no such branch');
});

test('page link: events reach their handlers', () => {
  const p = page();
  const got: unknown[] = [];
  p.link.on('refs', d => got.push(d));
  p.deliver({ type: 'ev', name: 'refs', data: 7 });
  p.deliver({ type: 'ev', name: 'other', data: 8 });
  assert.deepEqual(got, [7]);
});

test('page link: a late answer to the page that was here before is not taken for an answer of this one', async () => {
  // The Log as it starts in a busy window: the first page asks for "init" again and again, then its content is loaded
  // again and the answers to the first page arrive in the second one.
  const first = page();
  void first.link.call('viewport');
  void first.link.call('init');
  void first.link.call('init');
  void first.link.call('init');

  const second = page();
  void second.link.call('viewport');
  void second.link.call('init');
  void second.link.call('servers');
  const load = second.link.call<{ rows: unknown[] }>('load');

  for (const r of first.sent) second.deliver({ type: 'res', id: r.id, result: r.method === 'init' ? { repos: [] } : undefined });
  assert.equal(await settled(load), false, 'the fourth request of the first page was an "init": its answer is not the commits');

  second.deliver({ type: 'res', id: second.sent[3].id, result: { rows: [1, 2] } });
  assert.deepEqual(await load, { rows: [1, 2] });
  // Ids never repeat between loads of a page.
  assert.equal(new Set([...first.sent, ...second.sent].map(r => r.id)).size, 8);
});
