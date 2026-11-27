import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const source = ['hint', 'speech-window', 'voice-chat'].map(name =>
  readFileSync(new URL('../client/' + name + '.js', import.meta.url), 'utf8')).join('\n');
function fixture(detectSpeech) {
  const memory = new Map(), sent = [], opened = [], ids = [];
  const data = new Uint8Array(44 + 640);
  const setup = { transcript: '你好，汐汐。', fail: false, asr: 0 };
  const ready = { connected: true, catalog: { selection: { providerId: 'test' },
    providers: [{ id: 'test', preparation: { phase: 'ready' } }], maxDurationSeconds: 10, maxAudioBytes: 4096 } };
  const voice = { hooks: { speechReadiness: { subscribe: () => () => {}, getSnapshot: () => ready } },
    createRecording: () => ({ analyser: setup.analyser, async start() {}, amplitude: () => setup.level ?? 0, async stop() { return data; }, async dispose() {} }),
    async transcribe() { setup.asr++; return { ok: true, value: { text: await setup.transcript } }; } };
  const ctx = { slots: { subscribe: () => () => {}, entriesOfSlot: () => [{ locale: 'voice-input', inject: () => voice }] },
    sessions: { list: { getSnapshot: () => ({ phase: 'ready', ids }) },
      async create() { const id = 'voice-' + (ids.length + 1); ids.push(id); return id; },
      async using(id, opts, fn) { return fn({ binding: { session: { async rename() {},
        async prompt(content) { sent.push([id, content[0].text]); return { ok: !setup.fail, error: Error('拒收') }; } } } }); } },
    get: name => name === 'uiWorkspace' ? { openSession: id => opened.push(id) } : undefined };
  const chat = vm.runInNewContext(source + '\ncreateVoiceChat', { localStorage: {
    getItem: k => memory.get(k), setItem: (k,v) => memory.set(k,v), removeItem: k => memory.delete(k) },
    document: { querySelector: () => null }, AbortController, AbortSignal, setTimeout, clearTimeout, setInterval, clearInterval,
    performance: { now: () => Date.now() }, btoa })(ctx, detectSpeech);
  const speak = async () => { await chat.tap(chat.getSnapshot().action); await chat.tap('stop'); };
  return { chat, setup, ids, sent, opened, speak, sound: () => data.fill(32, 44) };
}

test('silence, empty recognition and punctuation never create a session or send a prompt', async () => {
  const f = fixture();
  await f.speak(); assert.equal(f.setup.asr, 0);
  f.sound();
  for (const text of ['', '  ', '……！']) { f.setup.transcript = text; await f.speak(); }
  assert.deepEqual(f.ids, []); assert.deepEqual(f.sent, []); assert.deepEqual(f.opened, []);
  assert.equal(f.chat.getSnapshot().action, 'retryRecording'); f.chat.dispose();
});

test('new feedback gets five seconds and expiration preserves the retry control', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = fixture();
  await f.chat.tap('start');
  t.mock.timers.tick(4000);
  await f.chat.tap('stop');
  t.mock.timers.tick(1000);
  assert.match(f.chat.getSnapshot().message, /未检测到语音/);
  t.mock.timers.tick(4000);
  assert.equal(f.chat.getSnapshot().message, '');
  assert.equal(f.chat.getSnapshot().action, 'retryRecording');
  await f.chat.tap('retryRecording');
  assert.equal(f.chat.getSnapshot().message, '');
  assert.equal(f.chat.getSnapshot().action, 'stop');
  assert.deepEqual(f.sent, []);
  f.chat.dispose();
});

test('silence ends an empty recording; resumed speech restarts the five-second wait', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout', 'setInterval'] });
  const f = fixture();
  const advance = ms => { for (let i = 0; i < ms; i += 80) t.mock.timers.tick(80); };
  await f.chat.tap('start');
  advance(4960);
  assert.equal(f.chat.getSnapshot().action, 'stop');
  advance(80);
  await new Promise(setImmediate);
  assert.deepEqual(f.ids, []);
  assert.equal(f.setup.asr, 0);
  assert.equal(f.chat.getSnapshot().action, 'retryRecording');
  f.sound(); f.setup.level = 0.15;
  const draft = [];
  await f.chat.tap('retryRecording', { sessionId: 'original', insert: text => draft.push(text) });
  advance(160); f.setup.level = 0; advance(4480);
  f.setup.level = 0.12; advance(160); f.setup.level = 0; advance(4960);
  assert.equal(f.chat.getSnapshot().action, 'stop');
  advance(80);
  await new Promise(setImmediate);
  assert.deepEqual(draft, ['你好，汐汐。']);
  assert.deepEqual(f.ids, []); assert.equal(f.setup.asr, 1);
  assert.equal(f.chat.getSnapshot().action, 'start'); f.chat.dispose();
});

test('speech state follows classified frames while recording and ignores results after cancellation', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout', 'setInterval'] });
  let complete, disconnected = 0;
  const f = fixture(pcm => {
    assert.equal(Buffer.from(pcm, 'base64').length, 16384);
    return new Promise(resolve => { complete = value => resolve({ ok: true, value }); });
  });
  f.setup.analyser = { context: { sampleRate: 48000, createAnalyser: () => ({
    getFloatTimeDomainData: buffer => buffer.fill(0.13),
  }) }, connect() {}, disconnect() { disconnected++; } };
  await f.chat.tap('start');
  const frame = async result => {
    t.mock.timers.tick(128); complete(result); await new Promise(setImmediate);
  };
  await frame(false);
  assert.equal(f.chat.getSnapshot().speaking, false);
  await frame(true);
  assert.equal(f.chat.getSnapshot().speaking, true);
  await frame(false); await frame(false);
  assert.equal(f.chat.getSnapshot().speaking, false);
  assert.equal(f.chat.getSnapshot().action, 'stop');
  t.mock.timers.tick(128);
  f.chat.cancel(); complete(true); await new Promise(setImmediate);
  assert.equal(f.chat.getSnapshot().speaking, false);
  assert.equal(disconnected, 1);
  assert.deepEqual(f.sent, []); f.chat.dispose();
});

test('a recognized turn opens its own conversation, followups reuse it, resetting waits for speech', async () => {
  const f = fixture(); f.sound(); await f.speak(); await f.speak();
  assert.deepEqual(f.opened, ['voice-1', 'voice-1']);
  f.chat.newConversation(); assert.deepEqual(f.ids, ['voice-1']);
  f.setup.transcript = 'OK'; await f.speak();
  assert.deepEqual(f.sent, [['voice-1', '你好，汐汐。'], ['voice-1','你好，汐汐。'], ['voice-2','OK']]); f.chat.dispose();
});

test('disabling while recognition is pending discards the result, and a rejected prompt never opens another chat', async () => {
  const f = fixture(); f.sound(); let resolve;
  f.setup.transcript = new Promise(done => { resolve = done; });
  await f.chat.tap('start'); const stopped = f.chat.tap('stop'); await Promise.resolve(); f.chat.cancel();
  resolve('迟到的转写'); await stopped;
  assert.deepEqual(f.ids, []); assert.deepEqual(f.sent, []);
  f.setup.transcript = '重试'; f.setup.fail = true;
  await f.speak(); assert.deepEqual(f.opened, []); assert.match(f.chat.getSnapshot().message, /重试/);
  f.setup.fail = false; await f.speak(); assert.deepEqual(f.ids, ['voice-1']); assert.deepEqual(f.opened, ['voice-1']);
  f.chat.dispose();
});
