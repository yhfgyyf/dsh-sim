// Notice streams carry labels. Local speech checks accept one fixed PCM window.
const codec = (name, parse) => ({
  mode: 'strict', typeSymbol: 'dsh-sim#' + name, create: () => ({ parse }),
});
export const noticeRemote = {
  package: 'dsh-sim',
  descriptors: [{
    id: 'dsh-sim#simNotices/watch', service: 'simNoticesHost', namespace: 'simNotices',
    method: 'watch', invocation: { kind: 'direct' }, mode: 'stream',
    cancellation: { parameter: 'signal' },
    parameters: [{ name: 'sessionId', wire: 'sessionId', source: 'json', codec: codec('SessionId', id => {
      if (typeof id !== 'string' || !id.length || id.length > 256) throw Error('会话 ID 无效');
      return id;
    }) }],
    result: codec('Notice', kind => {
      if (!['ready', 'clear', 'investigate', 'replay', 'adopted', 'retained', 'completed'].includes(kind))
        throw Error('提醒状态无效');
      return kind;
    }),
  }, {
    id: 'dsh-sim#simNotices/speechActivity', service: 'simNoticesHost', namespace: 'simNotices',
    method: 'speechActivity', invocation: { kind: 'direct' }, cancellation: { parameter: 'signal' },
    parameters: [{ name: 'pcm', wire: 'pcm', source: 'json', codec: codec('SpeechWindow', value => {
      if (typeof value !== 'string' || value.length !== 21848 || !/^[A-Za-z0-9+/]+==$/.test(value)) throw Error('人声检测音频无效');
      return value;
    }) }],
    result: codec('SpeechActivity', value => {
      if (typeof value !== 'boolean') throw Error('人声状态无效');
      return value;
    }),
  }],
};
