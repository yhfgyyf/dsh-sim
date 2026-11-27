// Positions are fractions of the viewport available to the model (excluding an edge margin).
function useWhalePosition(React, dock, button, enabled) {
  const { useRef, useLayoutEffect } = React;
  const key = 'dsh-sim.companion.position.v1';
  const gesture = useRef(null),
    placed = useRef(null),
    suppressClick = useRef(false);
  const clamp = (value) => Math.max(0, Math.min(1, value));
  function read() {
    try {
      const p = JSON.parse(localStorage.getItem(key));
      return p && Number.isFinite(p.x) && Number.isFinite(p.y)
        ? { x: clamp(p.x), y: clamp(p.y) }
        : null;
    } catch {
      return null;
    }
  }
  function limits() {
    return {
      x: Math.max(1, innerWidth - button.current.offsetWidth - 16),
      y: Math.max(1, innerHeight - button.current.offsetHeight - 16),
    };
  }
  function layout() {
    if (!dock.current || !button.current) return;
    const el = dock.current,
      span = limits(),
      p = placed.current;
    el.toggleAttribute('data-placed', !!p);
    el.style.left = p ? 8 + span.x * p.x + 'px' : '';
    el.style.top = p ? 8 + span.y * p.y + 'px' : '';
    const rect = button.current.getBoundingClientRect(),
      width = Math.min(198, innerWidth - 16);
    const left =
      rect.left > width + 12
        ? rect.left - width - 3
        : rect.right + width < innerWidth - 8
          ? rect.right + 3
          : Math.min(innerWidth - 8 - width, Math.max(8, rect.left));
    const beside = left + width <= rect.left || left >= rect.right;
    el.style.setProperty('--caption-x', left - rect.left + 'px');
    el.style.setProperty(
      '--caption-y',
      beside ? '12px' : rect.top > 92 ? '-83px' : rect.height + 'px',
    );
  }
  function place(x, y) {
    const span = limits();
    placed.current = { x: clamp((x - 8) / span.x), y: clamp((y - 8) / span.y) };
    layout();
  }
  function persist() {
    try {
      localStorage.setItem(key, JSON.stringify(placed.current));
    } catch {}
  }
  useLayoutEffect(() => {
    if (!enabled) return;
    placed.current = read();
    layout();
    const resize = new ResizeObserver(layout);
    resize.observe(button.current);
    const reset = () => {
      placed.current = null;
      layout();
    };
    window.addEventListener('resize', layout);
    window.addEventListener('dsh-sim:reset-position', reset);
    return () => {
      resize.disconnect();
      window.removeEventListener('resize', layout);
      window.removeEventListener('dsh-sim:reset-position', reset);
    };
  }, [enabled]);
  function end(e, cancelled) {
    const g = gesture.current;
    if (!g || e.pointerId !== g.id) return;
    gesture.current = null;
    button.current?.removeAttribute('data-dragging');
    if (g.moved) {
      suppressClick.current = true;
      if (cancelled) {
        placed.current = g.previous;
        layout();
      } else persist();
    }
    if (e.currentTarget.hasPointerCapture(e.pointerId))
      e.currentTarget.releasePointerCapture(e.pointerId);
  }
  return {
    drag: {
      onPointerDown(e) {
        if (!e.isPrimary || e.button !== 0) return;
        const r = e.currentTarget.getBoundingClientRect();
        suppressClick.current = false;
        gesture.current = {
          id: e.pointerId,
          x: e.clientX,
          y: e.clientY,
          left: r.left,
          top: r.top,
          previous: placed.current,
          moved: false,
        };
        e.currentTarget.setPointerCapture(e.pointerId);
      },
      onPointerMove(e) {
        const g = gesture.current;
        if (!g || e.pointerId !== g.id) return;
        const dx = e.clientX - g.x,
          dy = e.clientY - g.y;
        if (!g.moved && Math.hypot(dx, dy) < 6) return;
        g.moved = true;
        e.currentTarget.setAttribute('data-dragging', '');
        place(g.left + dx, g.top + dy);
      },
      onPointerUp: (e) => end(e, false),
      onPointerCancel: (e) => end(e, true),
      onLostPointerCapture: (e) => end(e, true),
      onKeyDown(e) {
        const dir = {
          ArrowLeft: [-1, 0],
          ArrowRight: [1, 0],
          ArrowUp: [0, -1],
          ArrowDown: [0, 1],
        }[e.key];
        if (!dir) return;
        e.preventDefault();
        const r = e.currentTarget.getBoundingClientRect();
        place(r.left + dir[0] * 16, r.top + dir[1] * 16);
        persist();
      },
    },
    allowClick(e) {
      if (e.detail > 0 && suppressClick.current) {
        suppressClick.current = false;
        return false;
      }
      return true;
    },
    reset() {
      try {
        localStorage.removeItem(key);
      } catch {}
      window.dispatchEvent(new Event('dsh-sim:reset-position'));
    },
  };
}
