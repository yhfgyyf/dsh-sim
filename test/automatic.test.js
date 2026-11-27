import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { background, decide, ratingInput } from '../lib/automatic.js';
import { Store } from '../lib/store.js';

const route = { provider: 'fixture', model: 'local' };
const jobInput = {
  route,
  context: {
    turn: 2,
    seq: 20,
    history: [
      { role: 'user', text: '核对散装清单' },
      { role: 'assistant', text: '建议加名称' },
    ],
    feedback: '请重做，要求匿名清单。',
  },
};
function database(t) {
  const dir = mkdtempSync(join(tmpdir(), 'sim-worker-')),
    db = new Store(dir);
  t.after(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  return db;
}
async function until(f) {
  for (let i = 0; i < 250; i++) {
    const value = f();
    if (value) return value;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw Error('worker timeout');
}
function model(verification, { baselineChoicePass = false, openRegresses = false } = {}) {
  return {
    async *stream(options) {
      const s = options.system,
        data = JSON.parse(options.messages[0].content[0].text);
      let value;
      if (s.includes('反馈案例提炼器'))
        value = {
          learn: true,
          quote: '要求匿名清单',
          problem: '项目打包约定',
          item: { prompt: '本项目散装清单的类型？', options: ['具名', '匿名'], answer: 1 },
        };
      else if (s.includes('案例证据复核员')) value = { choice: await verification() };
      else if (s.includes('提议器'))
        value = {
          rule: { terms: ['清单'], instruction: '散装目录采用匿名清单。', review: true },
          predicted: [data.cases.at(-1).id],
          rationale: '遵守已确认的发布约定',
        };
      else if (s.includes('开放作答回放'))
        value = { response: s.includes('匿名清单') !== openRegresses ? '使用匿名清单' : '缺少依据' };
      else if (s.includes('盲评两份答复'))
        value = { pass: data.answers.map((x) => x === '使用匿名清单'), reason: '已确认的类型' };
      else if (s.includes('选择器')) value = { accept: true, reason: '无回归并修正本案例' };
      else {
        const actual = data.task.includes('表头')
          ? '翻译给定表头即可'
          : s.includes('匿名清单') || baselineChoicePass
            ? '匿名'
            : '具名';
        value = { choice: data.actions.indexOf(actual) };
      }
      yield { type: 'block-end', index: 0, block: { type: 'text', text: JSON.stringify(value) } };
      yield { type: 'finish', reason: { kind: 'stop' } };
    },
  };
}
test('auto feedback is scored and promoted once and retrieved only in its workspace', async (t) => {
  const db = database(t),
    controller = new AbortController(),
    worker = background(
      db,
      model(() => 0),
      controller.signal,
    );
  try {
    for (let i = 0; i < 2; i++) worker.enqueue('s/text/2', 's', '/project', 'manifest', jobInput);
    await until(() => db.latestJobs('s')[0]?.status === 'adopted');
    assert.equal(db.latestJobs('s').length, 1);
    const [topic] = db.topics('/project');
    assert.equal(topic.state.active, 1);
    assert.equal(topic.state.cases.length, 2);
    assert.equal(db.topics('/different').length, 0);
    assert.equal(db.db.prepare('SELECT payload FROM feedback_jobs').get().payload, null);
    const choose = async (_system, data) => ({
      use: data.policies.find((x) => x.rule?.includes('匿名'))?.key ?? 'none',
      feedback: false,
    });
    for (const workspace of ['/project', '/different']) {
      const s = { id: 'another', seq: 0, header: { cwd: workspace }, snapshotEvents: () => [] };
      const d = await decide(db, s, null, '那份文件怎么交付？', choose, controller.signal);
      assert.equal(d.use?.key, workspace === '/project' ? 'manifest' : undefined);
    }
  } finally {
    controller.abort();
    await worker.close();
  }
});
for (const [name, options, expected] of [
  ['open-answer gain can promote a policy when both choices were correct', { baselineChoicePass: true }, 'adopted'],
  ['open-answer regression blocks promotion even when the choice improved', { openRegresses: true }, 'retained'],
]) {
  test(name, async (t) => {
    const db = database(t);
    const controller = new AbortController();
    const notices = [];
    const worker = background(db, model(() => 0, options), controller.signal, undefined, (...event) => notices.push(event));
    try {
      worker.enqueue('f', 's', '/p', 'manifest', jobInput);
      await until(() => db.latestJobs('s')[0]?.status === expected);
      assert.equal(db.topics('/p')[0].state.active, expected === 'adopted' ? 1 : 0);
      assert.deepEqual(notices, [['s', 'investigate'], ['s', 'replay'], ['s', expected]]);
    } finally {
      controller.abort();
      await worker.close();
    }
  });
}
test('disagreement on a generated label cannot enter the development set', async (t) => {
  const db = database(t),
    controller = new AbortController(),
    worker = background(
      db,
      model(() => 1),
      controller.signal,
    );
  try {
    worker.enqueue('f', 's', '/p', 'manifest', jobInput);
    await until(() => db.latestJobs('s')[0]?.status === 'skipped');
    assert.equal(db.topics('/p').length, 0);
  } finally {
    controller.abort();
    await worker.close();
  }
});
test('turning off during extraction prevents a late proposal or case commit', async (t) => {
  const db = database(t),
    controller = new AbortController(),
    started = Promise.withResolvers(),
    gate = Promise.withResolvers();
  const worker = background(
    db,
    model(() => {
      started.resolve();
      return gate.promise;
    }),
    controller.signal,
  );
  try {
    worker.enqueue('f', 's', '/p', 'manifest', jobInput);
    await until(() => db.latestJobs('s')[0]?.status === 'running');
    await started.promise;
    worker.cancel('s');
    gate.resolve(0);
    assert.equal(db.latestJobs('s')[0].status, 'cancelled');
  } finally {
    controller.abort();
    await worker.close();
  }
  assert.equal(db.topics('/p').length, 0);
});
test('an expired worker cannot commit after a later claim', (t) => {
  const db = database(t);
  db.enqueue('f', 's', '/p', 'manifest', jobInput);
  const a = db.claim(5);
  const b = db.claim(10 * 60_000);
  assert.equal(db.owns(a), false);
  assert.equal(db.owns(b), true);
  db.settle(a, 'adopted');
  assert.equal(db.latestJobs('s')[0].status, 'running');
  db.settle(b, 'retained');
  assert.equal(db.latestJobs('s')[0].status, 'retained');
});
test('negative ratings use the target answer and its route, excluding later turns', () => {
  const events = [
    {
      seq: 0,
      type: 'user/message',
      data: { source: { kind: 'user' }, content: [{ type: 'text', text: '需要匿名清单' }] },
    },
    {
      seq: 1,
      type: 'assistant/message',
      data: {
        turn: 4,
        message: {
          id: 'a',
          source: { kind: 'model', ...route },
          content: [{ type: 'text', text: '使用具名清单' }],
        },
      },
    },
    {
      seq: 2,
      type: 'user/message',
      data: { source: { kind: 'user' }, content: [{ type: 'text', text: '无关任务' }] },
    },
  ];
  const e = { seq: 3, data: { item: { rating: 'negative', messageId: 'a' } } };
  const { context, route: r } = ratingInput(events, e);
  assert.deepEqual(r, route);
  assert.equal(context.noNote, true);
  assert.equal(context.turn, 4);
  assert.deepEqual(
    context.history.map((x) => x.text),
    ['需要匿名清单', '使用具名清单'],
  );
});
