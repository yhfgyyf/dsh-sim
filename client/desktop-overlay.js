// The host sends one completion per finished turn. Other labels describe repeatable SIM states.
function queueWhaleNotice(queue, current, id, kind) {
  if (kind !== 'completed' && (
    (current?.id === id && current.kind === kind) ||
    queue.some(item => item.id === id && item.kind === kind)
  )) return false;
  if (queue.length >= 12) {
    const transient = queue.findIndex(item => item.kind !== 'completed');
    if (transient >= 0) queue.splice(transient, 1);
    else if (kind !== 'completed') return false;
  }
  queue.push({ id, kind });
  return true;
}

// The desktop host owns the screen position. This window owns animation and speech.
function mountWhaleDesktop(assets, modelData) {
  const host = window.whaleHost, buddy = document.querySelector('#buddy'),
    water = document.querySelector('#water'), canvas = buddy.querySelector('canvas'),
    splash = document.querySelector('#splash'), sleepy = document.querySelector('#sleepy'),
    caption = document.querySelector('#caption'), recording = document.querySelector('#recording');
  const model = readWhaleModel(modelData), reduced = matchMedia('(prefers-reduced-motion: reduce)');
  function elementHint(element) {
    return createWhaleHint(text => {
      element.textContent = text;
      element.hidden = !text;
    });
  }
  const showCaption = elementHint(caption);
  const showVoiceHint = elementHint(document.querySelector('#voice-status'));
  let lastVoiceHint = '';
  const sample = document.createElement('canvas');
  sample.width = 24; sample.height = 28;
  const pixels = sample.getContext('2d', { willReadFrequently: true });
  let sentWater;
  let rotationCapture = false;
  let lastMask = '', sampledAt = 0, maskWidth = 0, maskHeight = 0, lastRows;
  function painted() {
    const width = buddy.clientWidth, height = buddy.clientHeight;
    if (rotationCapture || buddy.hidden || !width || !height) return;
    const resized = width !== maskWidth || height !== maskHeight;
    const now = performance.now();
    if (!resized && now - sampledAt < 100) return;
    sampledAt = now;
    pixels.clearRect(0, 0, 24, 28);
    pixels.drawImage(canvas, 0, 0, 24, 28);
    const data = pixels.getImageData(0, 0, 24, 28).data;
    const rows = [];
    for (let y = 0; y < 28; y++) {
      let row = 0;
      for (let x = 0; x < 24; x++)
        if (data[(y * 24 + x) * 4 + 3] > 22) row |= 1 << x;
      rows.push(row);
    }
    // An empty readback can occur during resize or renderer recovery. Keep
    // the last visible silhouette, or use the centre until a frame arrives.
    if (rows.some(Boolean)) lastRows = rows;
    else if (!resized) return;
    const hitRows = lastRows ?? Array(28).fill(0).fill(0x0ffff0, 3, 25);
    const signature = width + '/' + height + '/' + hitRows.join(',');
    if (signature !== lastMask) {
      lastMask = signature;
      maskWidth = width;
      maskHeight = height;
      host.mask(width, height, hitRows);
    }
  }
  let depth = 0, goal = 0, frame = 0, plunge = false, initialized = false, hidden = false;
  let sleepTimer;
  const view = { yaw: 0, pitch: 0 };
  let player, actor, prefs = {}, input = {}, clip, current, playTimer, returnTimer, intent = 0;
  const queue = [], activeTurns = new Set(), jobs = new Map(), participating = new Set(), mutedTurns = new Set();
  function setActor(id) {
    if (player && id === actor) return;
    player?.dispose();
    actor = id;
    player = whalePlayer(canvas, model, id, { depth: () => depth, plunge: () => plunge, view: () => view, painted });
  }
  function showSleepAfterDive() {
    if (depth !== 1 || goal !== 1) {
      clearTimeout(sleepTimer);
      sleepTimer = undefined;
      sleepy.hidden = true;
    } else if (sleepTimer === undefined && sleepy.hidden) {
      sleepTimer = setTimeout(() => {
        sleepTimer = undefined;
        sleepy.hidden = depth !== 1 || goal !== 1;
      }, 10000);
    }
  }
  function paintDepth() {
    buddy.hidden = depth === 1;
    canvas.style.opacity = reduced.matches ? String(1 - depth) : '1';
    const at = plunge ? .53 : .27;
    const splashTime = Math.max(0, (depth - at) / (1 - at));
    const ripple = reduced.matches ? 0 : whalePulse(splashTime, 0, .23, .52, 1);
    water.style.opacity = String(whaleEase((depth - .79) / .21));
    splash.style.setProperty('--ripple', String(ripple));
    splash.style.setProperty('--spread', String(.43 + splashTime * 1.34));
    splash.style.setProperty('--scatter', `${Math.sin(Math.PI * splashTime) * 26}px`);
    splash.style.setProperty('--drift', `${splashTime * 15}px`);
    document.body.dataset.control = goal ? 'water' : 'buddy';
    document.body.dataset.phase = depth === goal ? (goal ? 'hidden' : 'shown') : (goal ? 'diving' : 'rising');
    showSleepAfterDive();
    if (sentWater !== !!goal) { sentWater = !!goal; host.water(sentWater); }
    player?.refresh();
  }
  function moveTo(destination) {
    if (frame) cancelAnimationFrame(frame);
    frame = 0; goal = destination;
    const from = depth, distance = Math.abs(goal - from);
    // An interrupted transition keeps its current path so it can turn back
    // immediately without snapping to a different pose.
    if (from === 0 || from === 1) plunge = goal === 1;
    const start = performance.now(), ms = (reduced.matches ? 120 : goal ? 985 : 720) * distance;
    const step = now => {
      const t = ms ? Math.min(1, Math.max(0, (now - start) / ms)) : 1;
      depth = from + (destination - from) * whaleEase(t);
      if (t === 1) depth = destination;
      paintDepth();
      frame = t === 1 ? 0 : requestAnimationFrame(step);
      if (!frame && !goal) next();
    };
    step(start);
  }
  function stopLine() {
    clearTimeout(playTimer); playTimer = 0;
    if (clip) { clip.onended = null; clip.pause(); clip = null; }
    current = null; showCaption(''); player?.set(null);
  }
  function rest() {
    clearTimeout(returnTimer);
    if (!hidden || current || queue.length || participating.size || input.busy) return;
    returnTimer = setTimeout(() => { if (hidden && !current && !queue.length && !participating.size && !input.busy) moveTo(1); }, 2000);
  }
  function next() {
    if (current || frame || depth !== 0) return;
    const item = queue.shift();
    if (!item) { setActor(input.id); rest(); return; }
    clearTimeout(returnTimer);
    current = item;
    setActor(item.id);
    const voice = assets[item.kind].voices[prefs.style] ?? assets[item.kind].voices.bubble;
    showCaption(voice.text);
    document.body.classList.remove('compact');
    const sound = prefs.sound && prefs.volume && !input.busy;
    if (sound) {
      clip = new Audio(voice.clip);
      clip.volume = prefs.volume;
      clip.play().catch(() => {});
    }
    player.set({ kind: item.kind, style: prefs.style || 'bubble', audio: clip });
    // Finish the whole skeletal clip even when the spoken line is shorter.
    const duration = model.clips.get((prefs.style || 'bubble') + '.' + item.kind)[0].times.at(-1);
    const finish = () => {
      if (clip && !clip.paused && !clip.ended) { clip.onended = finish; return; }
      stopLine();
      document.body.classList.toggle('compact', !!prefs.compact);
      next();
    };
    playTimer = setTimeout(finish, duration * 1000 + 120);
  }
  function notice({ id, kind }) {
    if (kind === 'begin' || kind === 'work-start') {
      if (!activeTurns.has(id) && !jobs.has(id)) mutedTurns.delete(id);
      if (kind === 'begin') activeTurns.add(id);
      else jobs.set(id, (jobs.get(id) ?? 0) + 1);
      return;
    }
    if (kind === 'end' || kind === 'work-end' || kind === 'clear') {
      if (kind !== 'work-end') activeTurns.delete(id);
      if (kind === 'work-end' && jobs.get(id) > 1) jobs.set(id, jobs.get(id)-1);
      else if (kind !== 'end') jobs.delete(id);
      if (!activeTurns.has(id) && !jobs.has(id)) { participating.delete(id); mutedTurns.delete(id); }
      if (kind === 'clear') {
        mutedTurns.delete(id);
        for (let i = queue.length - 1; i >= 0; i--) if (queue[i].id === id) queue.splice(i, 1);
        if (current?.id === id) { stopLine(); next(); }
      }
      rest(); return;
    }
    if (!prefs.enabled || !Object.hasOwn(assets, kind) || (kind === 'completed' && !prefs.complete)) return;
    if (mutedTurns.has(id)) return;
    if (activeTurns.has(id) || jobs.has(id)) participating.add(id);
    if (!queueWhaleNotice(queue, current, id, kind)) return;
    clearTimeout(returnTimer);
    if (goal) moveTo(0); else next();
  }
  function conceal() {
    if (input.action === 'stop') return;
    hidden = true; ++intent;
    for (const id of participating) mutedTurns.add(id);
    if (current && (activeTurns.has(current.id) || jobs.has(current.id))) mutedTurns.add(current.id);
    for (const n of queue) if (activeTurns.has(n.id) || jobs.has(n.id)) mutedTurns.add(n.id);
    participating.clear(); queue.length = 0;
    clearTimeout(returnTimer); stopLine();
    host.saveHidden(true); moveTo(1);
  }
  function summon() {
    ++intent; hidden = false; clearTimeout(returnTimer);
    host.saveHidden(false); moveTo(0);
  }
  const updateLabel = () => {
    const chat = input.id === 'dsh-sim:voice-chat';
    const label = (chat ? {start:'开始独立语音对话', stop:'结束并发送', retryRecording:'重新录音'}
      : {start:'开始语音输入', stop:'停止并识别', retryRecording:'重新录音'})[input.action];
    const message = !chat || input.action === 'stop' ? '' :
      input.action === 'retryRecording' ? '语音未发送，点我重录' : input.busy ? '正在处理语音…' : '';
    if (message !== lastVoiceHint) { lastVoiceHint = message; showVoiceHint(message); }
    buddy.title = '汐汐 · ' + (label || (prefs.mic ? '听写未就绪' : '语音输入已关闭')) + (host.bodyGestures ? ' · 双击打开 DSH' : '') + ' · 辅助点按潜水 · 按住辅助键拖动旋转';
    buddy.setAttribute('aria-label', buddy.title);
    recording.hidden = input.action !== 'stop';
    recording.dataset.speaking = String(input.speaking);
    recording.setAttribute('aria-label', input.speaking ? '检测到人声' : '麦克风已开启');
  };
  let gesture, rotationFrame = 0, suppressMenuUntil = 0;
  function takeGesture() {
    const current = gesture;
    gesture = null;
    clearInterval(current?.watch);
    if (current?.rotate) {
      cancelAnimationFrame(rotationFrame);
      rotationFrame = 0;
      suppressMenuUntil = performance.now() + 600;
      rotationCapture = false;
      delete buddy.dataset.rotating;
      lastMask = '';
      sampledAt = -Infinity;
      // Restore the detailed hit mask even when reduced motion has no frame timer.
      player?.refresh();
      rest();
    }
    return current;
  }
  function cancelGesture() {
    const current = takeGesture();
    if (current?.button.hasPointerCapture(current.id)) current.button.releasePointerCapture(current.id);
    if (!current?.rotate) host.cancel();
  }
  function rotateView(g, e) {
    const dx = e.screenX - g.x, dy = e.screenY - g.y;
    if (!g.moved && Math.hypot(dx, dy) < 6) return;
    g.moved = true;
    view.yaw = (g.yaw + dx * .047) % (2 * Math.PI);
    view.pitch = Math.max(-.43, Math.min(.43, g.pitch - dy * .013));
    if (!rotationFrame) rotationFrame = requestAnimationFrame(() => {
      rotationFrame = 0;
      player?.refresh();
    });
  }
  window.addEventListener('blur', () => { if (gesture) cancelGesture(); });
  document.addEventListener('visibilitychange', () => { if (document.hidden && gesture) cancelGesture(); });
  for (const button of [buddy, water]) {
    button.onpointerdown = e => {
      const rotate = e.button === 2;
      if (!e.isPrimary || (rotate ? button !== buddy || goal || frame : e.button !== 0 || e.ctrlKey)) return;
      e.preventDefault();
      if (gesture) cancelGesture();
      try { button.setPointerCapture(e.pointerId); }
      catch { return; } // This pointer may have gone away before capture.
      const id = e.pointerId;
      const g = gesture = { id, button, rotate, intent:++intent };
      if (rotate) {
        // The native host owns left-button dragging. Holding the secondary
        // button must never arm its move or dictation path.
        host.cancel();
        clearTimeout(returnTimer);
        const now = performance.now();
        Object.assign(g, { x:e.screenX, y:e.screenY, ...view, started:now, lastEvent:now });
        rotationCapture = true;
        buddy.dataset.rotating = 'true';
        // Keep the capture over the previous silhouette as it turns, including
        // in compact mode. The host still lets clicks outside the panel through.
        host.mask(108, 123, Array(28).fill(0xffffff));
      } else host.down(button === buddy && !goal && !frame ? 'buddy' : 'other');
      g.watch = setInterval(() => {
        if (!button.hasPointerCapture(id) || (rotate && performance.now() - g.lastEvent > 5000))
          cancelGesture();
      }, 200);
    };
    button.onpointerup = async e => {
      const g = gesture;
      if (!g || e.pointerId !== g.id || g.button !== button || e.button !== (g.rotate ? 2 : 0)) return;
      if (g.rotate) {
        rotateView(g, e);
        takeGesture();
        if (!g.moved && performance.now() - g.started < 320 && !goal && !frame) conceal();
        return;
      }
      takeGesture();
      const tapped = await host.up();
      if (!tapped || g.intent !== intent) return;
      if (button === water) { if (goal) summon(); }
      else if (!host.bodyGestures && !goal && !frame && prefs.mic && input.action) host.dictate(input.id, input.action);
    };
    button.onpointermove = e => {
      const g = gesture;
      if (g?.id !== e.pointerId) return;
      if (!(e.buttons & (g.rotate ? 2 : 1))) { cancelGesture(); return; }
      if (g.rotate) {
        g.lastEvent = performance.now();
        rotateView(g, e);
      }
    };
    button.onpointercancel = button.onlostpointercapture = e => {
      if (gesture?.id === e.pointerId) cancelGesture();
    };
    button.oncontextmenu = e => {
      e.preventDefault();
      // Chromium can dispatch the menu before or after release, depending on
      // the platform. Gestures with a press are decided by pointerup.
      if (gesture?.rotate || performance.now() < suppressMenuUntil) return;
      cancelGesture();
      if (button === buddy && !goal && !frame) conceal();
    };
  }
  host.onState(state => {
    const wasBusy = input.busy;
    prefs = state.prefs;
    const { action, busy } = state.input;
    input = { ...state.input, speaking: action === 'stop' && busy, busy: action === 'stop' || busy };
    if (input.busy) clearTimeout(returnTimer);
    else if (wasBusy) rest();
    if (!initialized) {
      hidden = state.hidden; depth = goal = Number(hidden); initialized = true;
      setActor(input.id); paintDepth();
    }
    if (!prefs.enabled) { queue.length = 0; participating.clear(); stopLine(); if (hidden && !goal) moveTo(1); }
    if (clip && (!prefs.sound || input.busy || !prefs.volume)) { clip.pause(); clip = null; }
    if (clip) clip.volume = prefs.volume;
    if (!current) setActor(input.id);
    document.body.classList.toggle('compact', !current && !!prefs.compact);
    updateLabel();
  });
  host.onNotice(notice);
  host.ready();
}
