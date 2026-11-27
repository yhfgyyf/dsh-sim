import test from 'node:test';
import assert from 'node:assert/strict';
import { createNotices } from '../lib/notices.js';
import { noticeRemote } from '../lib/notice-remote.js';

test('notices stay in their session, clear pending items, never replay on connect, and release idle streams', async () => {
  const shutdown = new AbortController(), tab = new AbortController();
  const notices = createNotices(shutdown.signal);
  notices.publish('a', 'adopted');
  const a = notices.watch('a', tab.signal), b = notices.watch('b', shutdown.signal);
  assert.equal((await a.next()).value, 'ready');
  assert.equal((await b.next()).value, 'ready');
  notices.publish('a', 'investigate');
  notices.publish('b', 'replay');
  assert.equal((await a.next()).value, 'investigate');
  assert.equal((await b.next()).value, 'replay');
  notices.publish('a', 'replay');
  notices.publish('a', 'clear');
  assert.equal((await a.next()).value, 'clear');
  const wait = a.next();
  tab.abort();
  assert.equal((await wait).done, true);
  notices.publish('a', 'adopted');
  const fresh = notices.watch('a', shutdown.signal);
  assert.equal((await fresh.next()).value, 'ready');
  notices.publish('a', 'retained');
  assert.equal((await fresh.next()).value, 'retained');
  shutdown.abort();
  assert.equal((await fresh.next()).done, true);
  assert.equal((await b.next()).done, true);
});

test('notice wire contract accepts only known status labels', () => {
  const codec = noticeRemote.descriptors[0].result.create();
  assert.equal(codec.parse('investigate'), 'investigate');
  assert.throws(() => codec.parse({ kind: 'investigate', text: 'evidence' }));
});
