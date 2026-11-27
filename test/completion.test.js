import test from 'node:test';
import assert from 'node:assert/strict';
import { completionTracker } from '../lib/completion.js';
test('notify exactly once for a live completed main turn with a step', () => {
  const t = completionTracker(), session = { id: 's', header: {}, firstLiveSeq: 5 };
  const event = (type, seq, kind, owner = session) => t.observe(owner, {type, seq, data:{turn:1, reason:{kind}}});
  for (const [owner, start, end, reason, expected] of [
    [session,1,3,'completed',false], [{...session,header:{origin:'subagent'}},5,7,'completed',false],
    [session,5,7,'aborted',false], [session,5,7,'error',false], [session,5,7,'completed',true],
  ]) {
    event('turn/start',start,null,owner);event('step/start',start+1,null,owner);
    assert.equal(event('turn/end',end,reason,owner),expected);
    assert.equal(event('turn/end',end,reason,owner),false);
  }
  event('turn/start',8);assert.equal(event('turn/end',9,'completed'),false);
});
