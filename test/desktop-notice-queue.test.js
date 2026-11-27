import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const source = readFileSync(new URL('../client/desktop-overlay.js', import.meta.url), 'utf8');
const enqueue = () => vm.runInNewContext(source + '\nqueueWhaleNotice');

test('each completed turn queues a line while the previous line is playing or waiting', () => {
  const push = enqueue(), current = { id: 'a', kind: 'completed' }, queue = [];
  for (const id of ['a', 'b', 'a', 'a']) push(queue, current, id, 'completed');
  assert.deepEqual(queue.map(item => item.id), ['a', 'b', 'a', 'a']);
});

test('transient SIM notices coalesce and backlog eviction preserves completed turns', () => {
  const push = enqueue(), queue = [];
  push(queue, { id: 'a', kind: 'replay' }, 'a', 'replay');
  assert.equal(queue.length, 0);
  push(queue, null, 'b', 'replay');
  push(queue, null, 'b', 'replay');
  assert.equal(queue.length, 1);
  for (let i = 0; i < 13; i++) push(queue, null, 'a', 'completed');
  push(queue, null, 'b', 'investigate');
  assert.equal(queue.length, 13);
  assert.ok(queue.every(item => item.kind === 'completed'));
});
