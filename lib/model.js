import { randomUUID } from 'node:crypto';
export function message(text) {
  return {
    id: randomUUID(),
    role: 'user',
    source: { kind: 'plugin:dsh-sim' },
    content: [{ type: 'text', text }],
  };
}
export function textOf(m) {
  return (m?.content ?? [])
    .filter((x) => x.type === 'text')
    .map((x) => x.text)
    .join('\n');
}
export function excerpt(value, limit = 1400) {
  return String(value ?? '')
    .replace(
      /-----BEGIN [^-]*PRIVATE KEY-----[\s\S]*?(?:-----END [^-]*PRIVATE KEY-----|$)/gi,
      '[redacted]',
    )
    .replace(/\b(?:sk-|gh[pousr]_|xox[baprs]-)[A-Za-z0-9_-]{8,}/g, '[redacted]')
    .replace(
      /((?:authorization|api[_-]?key|password|secret|token|cookie|密码|密钥)["']?\s*[:=：]\s*["']?)(?:bearer\s+)?[^"\s,;]+/gi,
      '$1[redacted]',
    )
    .slice(0, limit);
}
export async function ask(llm, route, system, data, signal) {
  if (!route?.provider || !route?.model) throw Error('当前会话尚无可用模型路由');
  const timeout = AbortSignal.timeout(55000);
  const bounded = signal ? AbortSignal.any([signal, timeout]) : timeout;
  let answer = '',
    finish;
  const blocks = new Map();
  for await (const c of llm.stream({
    provider: route.provider,
    model: route.model,
    system,
    messages: [message(JSON.stringify(data))],
    tools: [],
    maxTokens: 1800,
    ...(route.provider === 'deepseek-official' ? { reasoningEffort: 'off' } : {}),
    temperature: 0,
    signal: bounded,
  })) {
    if (c.type === 'text-delta') blocks.set(c.index, (blocks.get(c.index) ?? '') + c.text);
    if (c.type === 'block-end' && c.block?.type === 'text') blocks.set(c.index, c.block.text);
    if (c.type === 'finish') finish = c.reason;
  }
  if (finish?.kind !== 'stop') throw Error('SIM 模型调用未正常完成：' + (finish?.kind ?? '无结束回执'));
  answer = [...blocks.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([, v]) => v)
    .join('')
    .trim();
  const match = answer.match(/^\s*```(?:json)?\s*([\s\S]*?)\s*```\s*$/i);
  try {
    return JSON.parse(match ? match[1] : answer);
  } catch {
    throw Error('模型没有返回可解析的 JSON，本次未更改策略');
  }
}
