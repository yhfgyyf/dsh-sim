// Desktop routing and the in-page companion share one recorder per client.
const voiceChatTarget = 'dsh-sim:voice-chat';
function createVoiceChat(ctx, detectSpeech) {
  const slot = 'conversation.input.activity', key = 'dsh-sim.voice-session.v1';
  const listeners = new Set();
  let actions, unwatch, active, sessionId, phase = 'idle', message = '';
  let state = { action: null, busy: false, message: '', phase };
  try { sessionId = localStorage.getItem(key); } catch {}
  const showHint = createWhaleHint(text => { message = text; refresh(); });
  function publish(next = phase, text) {
    phase = next;
    if (text === undefined) refresh();
    else showHint(text);
  }
  function refresh() {
    const ready = actions?.hooks.speechReadiness.getSnapshot();
    const catalog = ready?.catalog;
    const provider = catalog?.providers.find(p => p.id === catalog.selection.providerId);
    const usable = ready?.connected && ['standby', 'ready', 'waking'].includes(provider?.preparation.phase);
    const action = phase === 'recording' ? 'stop' :
      usable && phase === 'idle' ? 'start' : usable && phase === 'feedback' ? 'retryRecording' : null;
    state = { action, busy: !!active, message, phase, draftSession: active?.draft?.sessionId,
      speaking: phase === 'recording' && active?.speaking === true };
    for (const fn of listeners) fn();
  }
  function stopTimers(run) {
    clearInterval(run.meter);
    clearTimeout(run.timer);
    run.speechWindow?.close();
    run.speechWindow = undefined;
  }
  function watchSilence(run) {
    let lastVoice = performance.now(), floor = 0.002;
    let levels = [], pending = false;
    try { run.speechWindow = openSpeechWindow(run.capture, detectSpeech); }
    catch { /* An older voice plugin can expose a different audio graph. */ }
    function activity(detected, now, classified) {
      if (active !== run || phase !== 'recording') return;
      if (detected) { lastVoice = now; run.heard = true; }
      const speaking = classified && !!run.heard && now - lastVoice < 240;
      if (speaking !== run.speaking) { run.speaking = speaking; refresh(); }
      if (now - lastVoice >= 5000) void finish(run, true);
    }
    run.meter = setInterval(async () => {
      const now = performance.now();
      if (run.speechWindow) {
        if (pending) return;
        pending = true;
        try {
          const signal = AbortSignal.any([run.abort.signal, AbortSignal.timeout(1200)]);
          activity(await run.speechWindow.read(signal), now, true);
          return;
        } catch {
          if (active !== run || phase !== 'recording') return;
          run.speechWindow?.close();
          run.speechWindow = undefined;
        } finally { pending = false; }
      }
      // Older recorders and hosts without local Silero retain level-based auto-stop.
      const rms = run.capture.amplitude();
      const audible = rms > Math.max(0.003, floor * 2.5);
      // Estimate the background from quiet frames, not the loudest syllables.
      levels.push(rms);
      if (levels.length === 15) {
        floor = Math.min(0.02, Math.min(...levels));
        levels = [];
      }
      activity(audible, now, false);
    }, run.speechWindow ? 128 : 80);
  }
  function cancel() {
    const run = active;
    active = undefined;
    if (run) {
      stopTimers(run);
      run.abort.abort();
      void run.capture.dispose().catch(() => {});
    }
    publish('idle', '');
  }
  function feedback(run, text) {
    if (active !== run) return;
    cancel();
    publish('feedback', text);
  }
  function bindVoice() {
    const entry = ctx.slots.entriesOfSlot(slot).find(e => e.locale === 'voice-input');
    const next = entry?.inject?.();
    if (next === actions) return;
    unwatch?.();
    if (active) cancel();
    actions = next?.createRecording && next?.transcribe && next?.hooks?.speechReadiness ? next : undefined;
    unwatch = actions?.hooks.speechReadiness.subscribe(() => publish());
    publish();
  }
  const unbind = ctx.slots.subscribe(slot, bindVoice);
  bindVoice();
  function remember(id) {
    sessionId = id;
    try { if (id) localStorage.setItem(key, id); else localStorage.removeItem(key); } catch {}
  }
  async function send(run, text) {
    const sessions = ctx.sessions, list = sessions.list.getSnapshot();
    if (list.phase !== 'ready') throw Error('正在连接会话列表');
    const archived = ctx.get('workspaces')?.list.getSnapshot().archivedSessionIds;
    let id = sessionId;
    if (!id || !list.ids.includes(id) || archived?.includes(id)) {
      id = await sessions.create();
      remember(id);
      run.abort.signal.throwIfAborted();
      run.fresh = true;
    }
    await sessions.using(id, { source: 'controllerOperation', signal: run.abort.signal }, async ref => {
      const session = ref.binding.session;
      if (run.fresh) await session.rename('汐汐语音对话');
      run.abort.signal.throwIfAborted();
      const result = await session.prompt([{ type: 'text', text }], 'queue', run.abort.signal);
      if (!result.ok) throw result.error;
    });
    if (active === run) ctx.get('uiWorkspace')?.openSession(id);
  }
  async function finish(run, silenceTimeout = false) {
    if (active !== run || phase !== 'recording') return;
    stopTimers(run);
    publish('recognizing', '正在识别…');
    let transcript = '';
    try {
      const wav = await run.capture.stop(run.catalog.maxDurationSeconds);
      run.abort.signal.throwIfAborted();
      if (wav.length > run.catalog.maxAudioBytes) throw Error('录音过长，请缩短后重试');
      // Native Recording.stop returns a canonical 44-byte header and mono PCM16.
      // Reject digital silence before ASR. SenseVoice also checks for speech.
      const samples = new DataView(wav.buffer, wav.byteOffset, wav.byteLength);
      let energy = 0, audible = false;
      for (let i = 44, n = 0; i + 1 < wav.length; i += 2) {
        energy += samples.getInt16(i, true) ** 2;
        if (++n === 320) {
          if (energy > 320 * 16 ** 2) { audible = true; break; }
          energy = 0; n = 0;
        }
      }
      if (audible && (!silenceTimeout || run.heard)) {
        let binary = '';
        for (let i = 0; i < wav.length; i += 8192) binary += String.fromCharCode(...wav.subarray(i, i + 8192));
        const result = await run.voice.transcribe({ ...run.catalog.selection, audioBase64: btoa(binary) }, run.abort.signal);
        run.abort.signal.throwIfAborted();
        if (!result.ok) throw result.error;
        transcript = result.value.text.trim();
      }
      if (!/[\p{L}\p{N}]/u.test(transcript)) {
        feedback(run, '未检测到语音，点汐汐可以重录。');
        return;
      }
      if (run.draft) run.draft.insert(transcript);
      else {
        publish('sending', '正在发送到汐汐语音对话…');
        await send(run, transcript);
      }
      if (active === run) { active = undefined; publish('idle', ''); }
    } catch (error) {
      feedback(run, (transcript ? '发送未确认。识别内容：' + transcript + '。' : '') + (error?.message || '语音对话失败，请重试。'));
    }
  }
  async function tap(action, draft) {
    if (!action || action !== state.action) return;
    if (action === 'stop') { await finish(active); return; }
    const voice = actions, catalog = voice?.hooks.speechReadiness.getSnapshot().catalog;
    if (active || !catalog) return;
    if (document.querySelector('[data-voice-activity="recording"],[data-voice-activity="requesting"]')) {
      publish('feedback', '请先结束输入框中的录音。');
      return;
    }
    let capture;
    try { capture = voice.createRecording(); }
    catch (error) { publish('feedback', error?.message || '无法打开麦克风'); return; }
    const run = { voice, catalog, capture, draft, abort: new AbortController() };
    active = run;
    publish('requesting', '正在打开麦克风…');
    try {
      await run.capture.start(error => feedback(run, error?.message || '录音中断'));
      if (active !== run) return;
      publish('recording', '');
      watchSilence(run);
      run.timer = setTimeout(() => void finish(run), catalog.maxDurationSeconds * 1000);
    } catch (error) { feedback(run, error?.message || '无法打开麦克风'); }
  }
  return {
    getSnapshot: () => state,
    subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    tap, cancel,
    newConversation() { if (!active) { remember(null); publish('idle', '下次识别到语音后会开启新对话。'); } },
    dispose() { unbind(); unwatch?.(); cancel(); listeners.clear(); },
  };
}
