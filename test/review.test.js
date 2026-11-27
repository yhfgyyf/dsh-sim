import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { apply } from '../index.js';

test('review may steer once per turn, new chats apply automatically, and off cancels an outstanding verdict', async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'dsh-sim-hook-'));
  const previous = process.env.DSH_HOME;
  process.env.DSH_HOME = home;
  const hooks = new Map(),
    steers = [];
  let command,
    dispose,
    requests = 0,
    quote = '到账时间',
    barrier;
  const ctx = {
    effect(factory) {
      dispose = factory();
    },
    on(event, handler) {
      hooks.set(event, handler);
    },
    commands: {
      register(def) {
        command = def.handler;
      },
    },
    llm: {
      async *stream(opts) {
        if (opts.system.includes('会话路由器')) {
          yield {
            type: 'block-end',
            index: 0,
            block: { type: 'text', text: '{"use":"inventory","feedback":false,"topic":"inventory"}' },
          };
          yield { type: 'finish', reason: { kind: 'stop' } };
          return;
        }
        requests++;
        if (barrier) await barrier;
        yield {
          type: 'block-end',
          index: 0,
          block: {
            type: 'text',
            text: JSON.stringify({ decision: "check", reason: "核实业务事件时间", evidence: quote }),
          },
        };
        yield { type: 'finish', reason: { kind: 'stop' } };
      },
    },
  };
  t.after(async () => {
    await dispose?.();
    if (previous === undefined) delete process.env.DSH_HOME;
    else process.env.DSH_HOME = previous;
    rmSync(home, { recursive: true, force: true });
  });
  apply(ctx);
  const agent = {
    session: { id: 'test', header: { cwd: home }, seq: 1, snapshotEvents: () => [] },
    model: { current: () => ({ provider: 'fixture', model: 'fixture' }) },
    steer: (m) => steers.push(m),
  };
  const signal = new AbortController().signal;
  const user = { source: { kind: 'user' }, content: [{ type: 'text', text: '核实到账时间' }] };
  const enter = async (turn) =>
    hooks.get('agent/pre-step')(
      { agent, turn, modelSelection: agent.model.current(), messages: [user] },
      async () => ({ kind: 'enter', messages: [user] }),
    );
  const stop = (turn) => hooks.get('agent/turn-stopping')({ agent, turn, signal });
  assert.equal((await enter(1)).messages.length, 2);
  await stop(1);
  assert.equal(requests, 1);
  await command({ agent, rawInput: 'on inventory', signal });
  assert.equal((await enter(2)).messages.length, 2);
  await stop(2);
  assert.equal((await enter(2)).messages.length, 1);
  await stop(2);
  assert.equal(requests, 2);
  assert.equal(steers.length, 2);
  hooks.get('session/event')(agent.session, { type: 'turn/end' });
  let resume;
  barrier = new Promise((resolve) => {
    resume = resolve;
  });
  await enter(3);
  const pending = stop(3);
  await command({ agent, rawInput: 'off', signal });
  resume();
  await pending;
  assert.equal(requests, 3);
  assert.equal(steers.length, 2);
  assert.match((await command({ agent, rawInput: 'status', signal })).text, /最近收尾复核 T2/);
  await command({ agent, rawInput: 'on inventory', signal });
  quote = '原文从未报告的观测';
  await enter(4); await stop(4);
  assert.equal(steers.length, 2);
  assert.match((await command({ agent, rawInput: 'status', signal })).text, /T4 .*unsubstantiated/);
});
