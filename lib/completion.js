// Only a live main-session turn that entered an execution step can complete.
export function completionTracker() {
  const turns = new Map();
  return {
    observe(session, event) {
      if (session.header?.origin === 'subagent' || event.seq < session.firstLiveSeq) return false;
      const id = String(session.id), turn = event.data?.turn;
      if (!Number.isSafeInteger(turn)) return false;
      if (event.type === 'turn/start') turns.set(id, { turn, stepped: false });
      const active = turns.get(id);
      if (active?.turn !== turn) return false;
      if (event.type === 'step/start') active.stepped = true;
      if (event.type !== 'turn/end') return false;
      turns.delete(id);
      return active.stepped && event.data.reason?.kind === 'completed';
    },
    drop(id) { turns.delete(String(id)); },
  };
}
