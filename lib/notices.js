import { createRequire } from 'node:module';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { noticeRemote } from './notice-remote.js';
import { createSpeechDetector } from './speech-activity.js';

export function desktopNotice(sessionId, kind) {
  if (process.env.DSH_DESKTOP_STATE_HOME && process.connected && process.send)
    process.send({ type: 'sim-companion', sessionId: String(sessionId), kind }, () => {});
}

export function createNotices(shutdown) {
  const watchers = new Map();
  return {
    publish(id, kind) {
      desktopNotice(id, kind);
      for (const receive of watchers.get(id) ?? []) receive(kind);
    },
    async *watch(id, signal) {
      const lifetime = AbortSignal.any([shutdown, signal]);
      if (lifetime.aborted) return;
      const queue = [];
      let wake;
      const receive = kind => {
        if (kind === 'clear') queue.length = 0;
        if (queue.at(-1) !== kind) queue.push(kind);
        if (queue.length > 6) queue.shift();
        wake?.();
      };
      const group = watchers.get(id) ?? new Set();
      watchers.set(id, group);
      group.add(receive);
      const stop = () => wake?.();
      lifetime.addEventListener('abort', stop);
      try {
        yield 'ready';
        while (!lifetime.aborted) {
          if (queue.length) yield queue.shift();
          else await new Promise(resolve => { wake = resolve; });
        }
      } finally {
        lifetime.removeEventListener('abort', stop);
        group.delete(receive);
        if (!group.size) watchers.delete(id);
      }
    },
  };
}

export async function mountNotices(ctx, notices) {
  const protocol = '@deepseek-ai/dsh-typert-protocol';
  let api;
  try {
    api = await import(protocol);
  } catch (error) {
    if (error.code !== 'ERR_MODULE_NOT_FOUND' || !process.env.DSH_DESKTOP_RUNTIME_ROOT) throw error;
    const runtime = createRequire(join(process.env.DSH_DESKTOP_RUNTIME_ROOT, 'package.json'));
    api = await import(pathToFileURL(runtime.resolve(protocol)));
  }
  const lifetime = new AbortController();
  ctx.effect(() => () => lifetime.abort());
  const detectSpeech = createSpeechDetector(lifetime.signal);
  class NoticeHost extends api.TypertRemoteService {
    constructor(inner) { super(inner, 'simNoticesHost', { namespace: 'simNotices' }); }
    watch(id, signal) { return notices.watch(id, signal); }
    speechActivity(pcm, signal) { signal.throwIfAborted(); return detectSpeech(pcm); }
  }
  ctx.plugin(NoticeHost);
  ctx.effect(() => ctx.typert.register({
    package: noticeRemote.package, face: 'host', schemas: [],
    model: { services: [], events: [], objects: [] }, invocations: noticeRemote.descriptors,
  }));
}
