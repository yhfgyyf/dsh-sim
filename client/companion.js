// Desktop client. Build embeds the artwork, recorded lines and their matching captions.
function companionPlugin(
  React,
  { createPortal },
  remote,
  assets,
  css,
  modelData,
) {
  const h = React.createElement;
  const { useEffect, useRef, useState } = React;
  const titles = {
    investigate: '补查线索',
    replay: '策略回放',
    adopted: '采用新策略',
    retained: '保留原策略',
    completed: '本轮完成',
  };
  const styles = assets.completed.voices;
  const micLabels = {
    start: '开始语音输入',
    stop: '停止并识别',
    retryRecording: '重新录音',
  };
  const key = 'dsh-sim.companion.v1',
    changed = 'dsh-sim:companion-settings';
  function preferences() {
    let saved;
    try {
      saved = JSON.parse(localStorage.getItem(key));
    } catch {}
    return {
      enabled: saved?.enabled !== false,
      complete: saved?.complete !== false,
      sound: saved?.sound !== false,
      mic: saved?.mic === true,
      voiceMode: saved?.voiceMode === 'draft' ? 'draft' : 'chat',
      compact: saved?.compact === true,
      style: Object.hasOwn(styles, saved?.style) ? saved.style : 'bubble',
      volume: Number.isFinite(saved?.volume)
        ? Math.max(0, Math.min(1, saved.volume))
        : 0.6,
    };
  }
  const desktop = window.dshSimDesktop;
  function desktopInput(id, action, busy, speaking) {
    // A stop action already identifies an open mic. On this action the host's
    // activity bit can carry speech presence without changing the tap target.
    desktop.input(id, action, action === 'stop' ? !!speaking : busy);
  }
  let model;
  function Model({ event, sessionId }) {
    const canvas = useRef(null),
      player = useRef(null);
    React.useLayoutEffect(() => {
      model ??= readWhaleModel(modelData);
      player.current = whalePlayer(canvas.current, model, sessionId);
      return () => {
        player.current.dispose();
        player.current = null;
      };
    }, [sessionId]);
    React.useLayoutEffect(() => {
      player.current.set(event);
    }, [event, sessionId]);
    return h('canvas', {
      ref: canvas,
      className: 'sc-model',
      'aria-hidden': true,
    });
  }
  function Companion({ sessionId, inputActions, watch, voiceLabel, voiceChat, settingsPage = false }) {
    const [prefs, setPrefs] = useState(preferences);
    const chat = React.useSyncExternalStore(voiceChat.subscribe, voiceChat.getSnapshot);
    const independent = prefs.voiceMode !== 'draft';
    const [event, setEvent] = useState(null);
    const [pendingDraft, setPendingDraft] = useState('');
    const [blocked, setBlocked] = useState(false),
      [micState, setMicState] = useState(null);
    const [visible, setVisible] = useState(() => !document.hidden);
    const marker = useRef(null),
      button = useRef(null),
      dockRef = useRef(null),
      audio = useRef(null);
    const queue = useRef([]),
      clock = useRef(0),
      recent = useRef(new Map());
    const settings = useRef(prefs);
    const inputCard = () => marker.current?.closest('[data-composer-card]');
    const position = useWhalePosition(React, dockRef, button, !settingsPage && !desktop);
    // Native VoiceInput owns recording; its ready button differs from the setup dialog trigger.
    function microphone() {
      const card = inputCard();
      if (!card) return null;
      const activity = card.querySelector('[data-voice-activity]');
      let action = 'start';
      if (activity) {
        const phase = activity.dataset.voiceActivity;
        if (phase === 'recording') action = 'stop';
        else if (phase === 'feedback') action = 'retryRecording';
        else return null;
      }
      const label = voiceLabel?.(action);
      const target = [
        ...(activity ?? card).querySelectorAll(
          'button[aria-label]:not([aria-haspopup]):not(:disabled)',
        ),
      ].find(
        (el) =>
          el.getAttribute('aria-label') === label &&
          el.getClientRects().length &&
          !el.closest('[hidden]'),
      );
      return target && { action, target };
    }
    function stopVoice() {
      const clip = audio.current;
      audio.current = null;
      if (clip) clip.pause();
      setBlocked(false);
    }
    function play(kind, style) {
      stopVoice();
      if (
        !settings.current.sound ||
        !settings.current.volume ||
        inputCard()?.querySelector('[data-voice-activity]')
      )
        return;
      const clip = new Audio(assets[kind].voices[style].clip);
      audio.current = clip;
      clip.volume = settings.current.volume;
      clip.play().catch(() => {
        if (audio.current === clip) setBlocked(true);
      });
      return clip;
    }
    function clear() {
      clearTimeout(clock.current);
      clock.current = 0;
      queue.current = [];
      recent.current.clear();
      stopVoice();
      setEvent(null);
    }
    function next() {
      clock.current = 0;
      stopVoice();
      const item = queue.current.shift();
      if (!item || document.hidden) {
        setEvent(null);
        return;
      }
      const style = settings.current.style;
      setEvent({ ...item, style, audio: play(item.kind, style) });
      clock.current = setTimeout(next, 4600);
    }
    function notify(kind, preview = false) {
      if (kind === 'clear') {
        clear();
        return;
      }
      if (!Object.hasOwn(titles, kind) || document.hidden) return;
      if (preview) {
        clear();
      } else {
        if (
          !settings.current.enabled ||
          (kind === 'completed' && !settings.current.complete)
        )
          return;
        const now = Date.now();
        if (
          kind !== 'completed' &&
          now - (recent.current.get(kind) ?? 0) < 4500
        )
          return;
        recent.current.set(kind, now);
      }
      if (queue.current.length >= 4) queue.current.shift();
      queue.current.push({ kind, preview });
      if (!clock.current) next();
    }
    function sync(value) {
      const previous = settings.current;
      settings.current = value;
      setPrefs(value);
      if (
        (previous.enabled && !value.enabled) ||
        (previous.complete && !value.complete)
      )
        clear();
      if (!value.sound || !value.volume || previous.style !== value.style)
        stopVoice();
      else if (audio.current) audio.current.volume = value.volume;
    }
    function update(patch) {
      const value = { ...settings.current, ...patch };
      try {
        localStorage.setItem(key, JSON.stringify(value));
      } catch {}
      window.dispatchEvent(new CustomEvent(changed, { detail: value }));
    }
    function dictate() {
      if (settings.current.voiceMode !== 'draft') {
        if (settings.current.mic) { clear(); void voiceChat.tap(voiceChat.getSnapshot().action); }
        return;
      }
      if (!settings.current.mic || !inputActions || pendingDraft) return;
      if (chat.busy) {
        if (chat.draftSession === sessionId) void voiceChat.tap(chat.action);
        return;
      }
      const nativeButton = microphone();
      if (!nativeButton) return;
      if (nativeButton.action === 'stop') { nativeButton.target.click(); return; }
      const span = inputActions.captureInsertion();
      clear();
      void voiceChat.tap(chat.action, { sessionId, insert(text) {
        if (!inputActions.insertText(text, span)) setPendingDraft(text);
      } });
    }
    useEffect(() => {
      const onPrefs = (e) => sync(e.detail);
      const onStorage = (e) => {
        if (e.key === key) sync(preferences());
      };
      const visibility = () => {
        if (document.hidden) clear();
        setVisible(!document.hidden);
      };
      window.addEventListener(changed, onPrefs);
      window.addEventListener('storage', onStorage);
      document.addEventListener('visibilitychange', visibility);
      return () => {
        window.removeEventListener(changed, onPrefs);
        window.removeEventListener('storage', onStorage);
        document.removeEventListener('visibilitychange', visibility);
        clear();
      };
    }, []);
    useEffect(() => {
      const card = inputCard();
      if (independent || !card || !prefs.mic) {
        setMicState(null);
        return;
      }
      const refresh = () => {
        setMicState(microphone()?.action ?? null);
        if (card.querySelector('[data-voice-activity]')) stopVoice();
      };
      refresh();
      const observer = new MutationObserver(refresh);
      observer.observe(card, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: [
          'aria-label',
          'disabled',
          'hidden',
          'aria-haspopup',
          'data-voice-activity',
        ],
      });
      return () => observer.disconnect();
    }, [prefs.mic, sessionId, independent]);
    const buddyAction = independent && prefs.mic ? chat.action : chat.busy ?
      (chat.draftSession === sessionId ? chat.action : null) : pendingDraft ? null : micState;
    useEffect(() => {
      if (!desktop || settingsPage || independent) return;
      desktopInput(sessionId ?? '', prefs.mic ? buddyAction : null, chat.busy || !!inputCard()?.querySelector('[data-voice-activity]'), chat.speaking);
      return desktop.onDictate((target, action) => {
        if (target === (sessionId ?? '') && buddyAction === action) dictate();
      });
    }, [sessionId, buddyAction, chat.action, chat.busy, chat.speaking, prefs.mic, independent]);
    useEffect(() => () => {
      if (sessionId && voiceChat.getSnapshot().draftSession === sessionId) voiceChat.cancel();
      if (desktop && !settingsPage && settings.current.voiceMode === 'draft') desktop.input(sessionId ?? '', null, false);
    }, [sessionId]);
    useEffect(() => {
      if (desktop || !prefs.enabled || !visible || !sessionId) return;
      let active = true,
        stream,
        retry;
      async function connect() {
        try {
          stream = watch(sessionId);
          for await (const kind of stream) if (active) notify(kind);
        } catch {
          /* DSH may reset the transport when plugins change. */
        }
        if (active) retry = setTimeout(connect, 2500);
      }
      void connect();
      return () => {
        active = false;
        clearTimeout(retry);
        stream?.dispose();
      };
    }, [sessionId, prefs.enabled, visible, watch]);
    const toggle = (label, field) =>
      h(
        'label',
        { className: 'sc-row' },
        label,
        h('input', {
          type: 'checkbox',
          checked: prefs[field],
          onChange: (e) => update({ [field]: e.target.checked }),
        }),
      );
    function settingsView() {
      return h(
        'section',
        { className: 'sc-panel', role: 'region', 'aria-label': '汐汐提醒设置' },
        h('header', null, h('strong', null, '汐汐的伙伴设置')),
        h(
          'label',
          { className: 'sc-row' },
          '角色声线',
          h(
            'select',
            {
              value: prefs.style,
              onChange: (e) => update({ style: e.target.value }),
            },
            Object.entries(styles).map(([id, voice]) =>
              h('option', { key: id, value: id }, voice.name),
            ),
          ),
        ),
        toggle('自动提醒', 'enabled'),
        toggle('DSH 执行完成提醒', 'complete'),
        toggle('语音提示', 'sound'),
        h(
          'label',
          { className: 'sc-row' },
          '音量',
          h('input', {
            type: 'range',
            min: 0,
            max: 1,
            step: 0.05,
            value: prefs.volume,
            disabled: !prefs.sound,
            onChange: (e) => update({ volume: Number(e.target.value) }),
          }),
        ),
        toggle('收起待机角色', 'compact'),
        toggle('伙伴语音输入', 'mic'),
        h('label', { className: 'sc-row' }, '点击汐汐说话',
          h('select', { value: prefs.voiceMode, onChange: e => update({ voiceMode: e.target.value }) },
            h('option', { value: 'chat' }, '独立语音对话'),
            h('option', { value: 'draft' }, '写入当前草稿'))),
        independent && h('button', { type: 'button', className: 'sc-reset', disabled: chat.busy,
          onClick: voiceChat.newConversation }, '下次语音开始新对话'),
        independent && chat.message && h('small', { role: 'status' }, chat.message),
        h(
          'small',
          null,
          '拖动可移动汐汐，轻点开始录音。停说 5 秒会自动结束，也可轻点提前结束。' + (desktop?.doubleClickRestore ? '双击角色可打开 DSH 主窗口。' : '') + (desktop ? '短按右键或双指辅助点按可潜水，点尾鳍召唤。按住右键或在 Mac 触控板上双指按下并拖动可旋转模型。' : ''),
        ),
        h(
          'button',
          { type: 'button', className: 'sc-reset', onClick: () => { position.reset(); desktop?.reset(); } },
          '恢复右下角位置',
        ),
        h(
          'fieldset',
          null,
          h('legend', null, '动作与声音试听'),
          Object.entries(titles).map(([kind, title]) =>
            h(
              'button',
              { key: kind, type: 'button', onClick: () => notify(kind, true) },
              title,
            ),
          ),
        ),
        h('div', { className: 'sc-stage' }, h(Model, { event }), caption),
        h('small', { className: 'sc-reduced-motion' }, '系统已开启减少动态效果，汐汐会显示静态姿势。'),
      );
    }
    const caption =
      event &&
      h(
        'section',
        { className: 'sc-alert', 'data-sim-state': event.kind },
        h(
          'div',
          { className: 'sc-caption', role: 'status', 'aria-live': 'polite' },
          h(
            'div',
            { className: 'sc-label' },
            (event.preview
              ? '动作预览'
              : event.kind === 'completed'
                ? 'DSH'
                : 'SIM') +
              ' · ' +
              titles[event.kind],
          ),
          h('strong', null, assets[event.kind].voices[event.style].text),
          blocked &&
            h(
              'button',
              {
                type: 'button',
                className: 'sc-play',
                onClick: () => {
                  clearTimeout(clock.current);
                  setEvent({ ...event, audio: play(event.kind, event.style) });
                  clock.current = setTimeout(next, 4600);
                },
              },
              '播放语音',
            ),
        ),
      );
    const label =
      (independent && prefs.mic && (chat.message || (buddyAction === 'start' ? '开启语音对话' : null))) || micLabels[buddyAction] || (prefs.mic ? '听写未就绪' : '语音输入已关闭');
    const { allowClick, drag } = position;
    const dock = h(
      'div',
      {
        ref: dockRef,
        className:
          'sim-companion-dock sim-companion-layer' +
          (!event && prefs.compact ? ' sc-compact' : ''),
      },
      caption,
      h(
        'button',
        {
          ...drag,
          ref: button,
          type: 'button',
          className: 'sim-companion-button',
          'aria-label': '汐汐 · ' + label,
          'aria-pressed': buddyAction === 'stop',
          title: '汐汐 · ' + label + ' · 拖动可移动',
          onClick: (e) => {
            e.stopPropagation();
            if (allowClick(e)) dictate();
          },
        },
        h(Model, { event, sessionId }),
        buddyAction === 'stop' &&
          h('span', { className: 'sc-recording', 'data-speaking': !!chat.speaking,
            role: 'img', 'aria-label': chat.speaking ? '检测到人声' : '麦克风已开启' }),
      ),
    );
    return h(
      React.Fragment,
      null,
      settingsPage
        ? h('div', { className: 'sim-companion-config' }, settingsView())
        : h(React.Fragment, null, h('span', { ref: marker, hidden: true }),
            prefs.mic && chat.message && h('small', { role: 'status', className: 'sim-chat-status', title: chat.message }, chat.message),
            pendingDraft && h('span', null, pendingDraft, h('button', { type: 'button', onClick: () => {
              if (inputActions.insertText(pendingDraft, inputActions.captureInsertion())) setPendingDraft('');
            } }, '插入到当前光标'), h('button', { type: 'button', onClick: () => setPendingDraft('') }, '丢弃转写'))),
      !settingsPage && !desktop && createPortal(dock, document.body),
    );
  }
  return {
    inject: ['remote', 'slots', 'locale', 'sessions'],
    async apply(ctx) {
      const unmount = await ctx.remote.$mount(remote);
      ctx.effect(() => unmount);
      ctx.inject(['remote.simNotices'], (inner) => {
        const local = ['127.0.0.1', 'localhost', '[::1]'].includes(window.location.hostname);
        const detectSpeech = local ? (pcm, signal) => inner.remote.simNotices.speechActivity(pcm, signal) : undefined;
        const voiceChat = createVoiceChat(inner, detectSpeech);
        inner.effect(() => () => voiceChat.dispose());
        inner.effect(() => {
          let prefs;
          const publish = () => {
            if (desktop && prefs?.voiceMode === 'chat') {
              const chat = voiceChat.getSnapshot();
              desktopInput(voiceChatTarget, prefs.mic ? chat.action : null, chat.busy, chat.speaking);
            }
          };
          const sync = () => {
            const previous = prefs;
            prefs = preferences();
            if (!prefs.mic || (previous && prefs.voiceMode !== previous.voiceMode)) voiceChat.cancel();
            if (desktop) desktop.configure(desktop.shortcutModifier ? { ...prefs, restoreKey: 'off' } : prefs);
            publish();
          };
          sync();
          const unsubscribe = voiceChat.subscribe(publish);
          const unlisten = desktop?.onDictate((target, action) => {
            if (target === voiceChatTarget && prefs.mic && prefs.voiceMode === 'chat') void voiceChat.tap(action);
          });
          window.addEventListener(changed, sync);
          window.addEventListener('storage', sync);
          return () => {
            window.removeEventListener(changed, sync);
            window.removeEventListener('storage', sync);
            unsubscribe(); unlisten?.(); desktop?.configure(null);
          };
        });
        const watch = (id) => inner.remote.simNotices.watch(id);
        const voiceLabel = (key) => inner.locale.bind('voice-input')(key);
        inner.effect(() => {
          const style = document.createElement('style');
          style.textContent = css;
          document.head.append(style);
          return () => style.remove();
        });
        inner.slots.inject('conversation.input.right', () =>
          inner.slots.register(
            {
              name: 'conversation.input.right',
              id: 'dsh-sim-companion',
              order: 48,
            },
            ({ sessionId, inputActions }) =>
              h(Companion, { key: sessionId, sessionId, inputActions, watch, voiceLabel, voiceChat }),
          ),
        );
        inner.slots.inject('plugins.bundle.config', () =>
          inner.slots.register(
            {
              name: 'plugins.bundle.config',
              key: 'dsh-sim',
            },
            () => h(Companion, { settingsPage: true, voiceChat }),
          ),
        );
      });
    },
  };
}
