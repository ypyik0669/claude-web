import { reducedMotion } from '@/ui/input-intent';
import { Stage, clamp, expression, moving, pose, type Friend, type Mood, type Pet, type Pose } from './stage';
import { paint } from './sprites';

type Gesture = { id: number; p: Pet; el: HTMLButtonElement; x: number; y: number; ox: number; oy: number;
  lastX: number; lastY: number; last: number; vx: number; vy: number; drag: boolean; pet: boolean; zoom: number };
type Part = { el: HTMLButtonElement; body: HTMLElement; canvas: HTMLCanvasElement; frame?: string; pos?: string };

const tricks: Record<string, Pose> = {
  clear: 'clean', compact: 'clean', reset: 'clean', model: 'tune', effort: 'tune', help: 'book', memory: 'book',
  plan: 'book', review: 'search', search: 'search', init: 'rocket', code: 'code', test: 'code', status: 'chat',
  cost: 'stun', usage: 'stun', agent: 'wave', agents: 'wave', btw: 'chat', theme: 'star', doctor: 'coffee',
};

// Only moving bodies need a display-rate clock. At rest one wakeup chooses the next
// expression. A background pane has no timer, frame, or animation running.
export function mountStage(root: HTMLDivElement, initial: Mood) {
  const stage = new Stage();
  const parts = new Map<Friend, Part>();
  for (const el of root.querySelectorAll<HTMLButtonElement>('[data-friend]')) {
    parts.set(el.dataset.friend as Friend, { el, body: el.querySelector('.cw-body')!, canvas: el.querySelector('canvas')! });
  }
  const composer = root.closest('.composer');
  const intro = root.closest('.home-col')?.querySelector<HTMLElement>('.home-intro');
  let clearance = 0;
  let mood = initial;
  let covered = !!composer?.hasAttribute('data-paused');
  let shown = true, visible = true, active = true, gone = false;
  let raf = 0, timer = 0, press = 0, last = 0, next = 0, lastTyped = 0;
  let hand: Gesture | undefined, suppress: HTMLButtonElement | undefined;
  let pointerAt = -1000;
  const pause = () => {
    cancelAnimationFrame(raf);
    clearTimeout(timer);
    raf = timer = 0;
  };
  const lively = () => shown && visible && active && !covered && !document.hidden && !gone && stage.pets.length > 0;
  const postpone = () => { next = performance.now() + 4800 + Math.random() * 5400; };
  const render = (p: Pet, now: number, target?: Pet) => {
    const part = parts.get(p.id)!;
    const { el, body, canvas } = part;
    const action = expression(p, now);
    const flight = p.flying || p.held;
    const stride = moving(p);
    const tick = Math.floor((now - p.start) / 125);
    const frame = [action, flight || stride || action !== 'idle' || (p.id === 'chan' && mood === 'working') ? tick % 2 : 0, p.face, p.held, p.flying, stride, mood, stage.quiet].join('/');
    if (part.frame !== frame) {
      paint(canvas, p, now, mood, stage.quiet);
      part.frame = frame;
    }
    const land = now - p.land;
    const squash = stage.quiet || flight || land > 235 ? 0 : land < 83 ? .23 : land < 156 ? -.085 : .035;
    const jump = stage.quiet || p.held || p.under ? 0 : action === 'wave' ? Math.round(8 * Math.max(0, Math.sin((now - p.start) * .012))) : stride || action === 'pet' ? tick % 2 * 2 : 0;
    const tilt = stage.quiet ? 0 : p.held ? clamp((hand?.vx ?? 0) * 10, -14, 14) : flight ? clamp(p.vx * 14, -24, 24) : action === 'look' ? p.face * 6 : 0;
    const transform = 'translate3d(' + Math.round(p.x - p.w / 2) + 'px,' + -Math.round(p.y + jump) + 'px,0)';
    if (part.pos !== transform) { el.style.transform = transform; part.pos = transform; }
    body.style.transform = 'rotate(' + Math.round(tilt) + 'deg) scale(' + (1 + squash * .7) + ',' + (1 - squash) + ')';
    el.toggleAttribute('data-held', p.held);
    el.toggleAttribute('data-catch', p === target);
    el.toggleAttribute('data-air', flight);
    if (el.dataset.pose !== action) el.dataset.pose = action;
    if (p.under) {
      if (el.dataset.on !== p.under.id) el.dataset.on = p.under.id;
    } else if (el.dataset.on) delete el.dataset.on;
    if (p.under && !stage.quiet && !p.falling) {
      const h = -p.y + 'px';
      if (body.dataset.hop !== 'tower') body.dataset.hop = 'tower';
      if (body.style.getPropertyValue('--tower-y') !== h) body.style.setProperty('--tower-y', h);
    } else if (body.dataset.hop) {
      delete body.dataset.hop;
      body.style.removeProperty('--tower-y');
    }
  };
  function update() {
    pause();
    if (!lively()) return;
    const now = performance.now();
    if (!hand && now > next && !stage.quiet) {
      if (mood === 'idle') stage.play(now);
      postpone();
    }
    // The time spent asleep isn't part of a launch that just began.
    if (stage.pets.some(moving)) stage.step(now, now - last > 220 ? 0 : now - last);
    last = now;
    const target = hand?.drag ? stage.target(hand.p) : undefined;
    let delay = stage.quiet ? Infinity : next - now;
    let motion = false, stack = 0;
    for (const p of stage.pets) {
      render(p, now, target);
      if (intro && p.under && !p.visiting && !p.falling) stack = Math.max(stack, p.y + p.h);
      if (p.end > now && isFinite(p.end)) delay = Math.min(delay, p.end - now, stage.quiet ? Infinity : 110);
      if (!stage.quiet && p.id === 'chan' && mood === 'working') delay = Math.min(delay, 220);
      if (moving(p) || now - p.land < 235) motion = true;
    }
    // Move the greeting out of a settled tower's way without moving the input
    // or the base character under the pointer. No layout reads while animating.
    if (intro && !stage.pets.some(p => p.falling)) {
      const rise = Math.max(0, Math.ceil(stack) - 54);
      if (rise !== clearance) {
        clearance = rise;
        intro.style.setProperty('--crew-rise', rise + 'px');
      }
    }
    if (motion && !stage.quiet) raf = requestAnimationFrame(update);
    else if (isFinite(delay)) timer = window.setTimeout(update, Math.max(hand && delay < 1 ? 500 : 20, delay));
  }

  function cancel() {
    clearTimeout(press);
    if (!hand) return;
    const { el, id, p, drag } = hand;
    hand = undefined;
    if (el.hasPointerCapture(id)) el.releasePointerCapture(id);
    if (drag) stage.drop(p, 0, 0, performance.now());
    update();
  }
  function layout() {
    const bounds = root.getBoundingClientRect();
    const width = root.offsetWidth;
    if (!width) { shown = false; cancel(); pause(); return; }
    shown = true;
    const zoom = bounds.width / width;
    const room = Math.max(0, (bounds.bottom - 44) / zoom);
    const sizes = [...parts].flatMap(([id, { body, el }]) => body.offsetWidth ? [{ id, w: el.offsetWidth, h: body.offsetHeight }] : []);
    if (hand && !sizes.some(s => s.id === hand?.p.id)) cancel();
    stage.resize(width, room, sizes);
    update();
  }
  const settings = () => {
    covered = !!composer?.hasAttribute('data-paused');
    if (covered) cancel();
    const reduced = reducedMotion();
    if (stage.quiet !== reduced) { cancel(); stage.reset(); stage.quiet = reduced; }
    postpone();
    update();
  };
  let resizeFrame = 0;
  const observe = new ResizeObserver(() => {
    if (!resizeFrame) resizeFrame = requestAnimationFrame(() => { resizeFrame = 0; layout(); });
  });
  observe.observe(root);
  for (const { body } of parts.values()) observe.observe(body);
  const io = new IntersectionObserver(entries => {
    visible = entries[entries.length - 1].isIntersecting;
    if (!visible) cancel();
    update();
  });
  io.observe(root);
  const pref = matchMedia('(prefers-reduced-motion: reduce)');
  const mo = new MutationObserver(settings);
  mo.observe(document.documentElement, { attributes: true, attributeFilter: ['data-reduce-motion'] });
  if (composer) mo.observe(composer, { attributes: true, attributeFilter: ['data-paused'] });
  pref.addEventListener('change', settings);
  const blur = () => { active = false; cancel(); pause(); };
  const focus = () => { active = true; last = performance.now(); postpone(); update(); };
  const visibility = () => document.hidden ? blur() : focus();
  window.addEventListener('blur', blur);
  window.addEventListener('focus', focus);
  window.addEventListener('resize', layout);
  document.addEventListener('visibilitychange', visibility);
  function act(p: Pet, action: Pose, ms = 1300) {
    pose(p, performance.now(), action, ms);
    postpone();
    update();
  }
  function greet(p: Pet) {
    const now = performance.now();
    const before = stage.pets.map(q => [q.x, q.y]);
    const result = stage.tap(p, now);
    for (const { body } of parts.values()) body.getAnimations().forEach(a => a.cancel());
    if (result === 'tower' && !stage.quiet) {
      stage.pets.forEach((q, i) => {
        if (!q.under) return;
        const dx = before[i][0] - q.x, dy = q.y - before[i][1];
        const translate = (x: number, y: number) => 'translate(' + x + 'px,' + y + 'px)';
        parts.get(q.id)!.body.animate([
          { transform: translate(dx, dy) },
          { transform: translate(dx * .44, -18) + ' rotate(-6deg)', offset: .6 },
          { transform: 'scale(1.14,.82)', offset: .85 },
          { transform: 'none' },
        ], { duration: 395, delay: q.start - now, fill: 'backwards', easing: 'ease-out' });
      });
    }
    postpone();
    update();
  }
  const find = (el: HTMLButtonElement) => stage.pets.find(p => p.id === el.dataset.friend);
  function down(e: PointerEvent, el: HTMLButtonElement) {
    if (hand || e.button !== 0 || !e.isPrimary) return;
    const p = find(el);
    if (!p) return;
    e.preventDefault();
    e.stopPropagation();
    suppress = undefined;
    focus();
    if (e.altKey) { suppress = el; act(p, 'coffee', 1800); return; }
    el.setPointerCapture(e.pointerId);
    const zoom = root.getBoundingClientRect().width / root.offsetWidth;
    hand = { id: e.pointerId, p, el, x: e.clientX, y: e.clientY, ox: p.x, oy: p.y, last: e.timeStamp,
      lastX: e.clientX, lastY: e.clientY, vx: 0, vy: 0, drag: false, pet: false, zoom };
    if (moving(p)) { stage.grab(p, performance.now()); hand.drag = true; }
    if (expression(p, performance.now()) === 'sleep') act(p, 'blink', 150);
    press = window.setTimeout(() => {
      if (!hand || hand.drag) return;
      hand.pet = true;
      act(p, 'pet', 2600);
    }, 440);
  }
  function move(e: PointerEvent, el: HTMLButtonElement) {
    const a = hand;
    if (!a || a.id !== e.pointerId || a.el !== el) return;
    const dx = (e.clientX - a.x) / a.zoom, dy = (a.y - e.clientY) / a.zoom;
    if (!a.drag && Math.hypot(dx, dy) < 4) return;
    if (!a.drag) {
      for (const { body } of parts.values()) body.getAnimations().forEach(anim => anim.cancel());
      stage.grab(a.p, performance.now());
      a.drag = true;
    }
    const dt = Math.max(7, e.timeStamp - a.last);
    a.vx = (e.clientX - a.lastX) / dt / a.zoom;
    a.vy = (a.lastY - e.clientY) / dt / a.zoom;
    a.last = e.timeStamp;
    a.lastX = e.clientX; a.lastY = e.clientY;
    stage.drag(a.p, a.ox + dx, a.oy + dy);
    update();
  }

  function up(e: PointerEvent, el: HTMLButtonElement) {
    const a = hand;
    if (!a || a.id !== e.pointerId || a.el !== el) return;
    clearTimeout(press);
    hand = undefined;
    suppress = el;
    if (el.hasPointerCapture(e.pointerId)) el.releasePointerCapture(e.pointerId);
    if (a.drag) {
      const speed = e.timeStamp - a.last > 55 ? 0 : .74;
      stage.drop(a.p, a.vx * speed, a.vy * speed, performance.now());
    } else if (!a.pet) greet(a.p);
    else act(a.p, 'heart');
    postpone();
    update();
  }
  function click(el: HTMLButtonElement, mouse: boolean) {
    if (mouse && suppress === el) { suppress = undefined; return; }
    const p = find(el);
    if (p) greet(p);
  }
  function feed(el: HTMLButtonElement, coffee = false) {
    const p = find(el);
    if (p) act(p, coffee ? 'coffee' : 'donut', 1800);
  }
  function show(what: Pose, ms = 1100) {
    if (hand || !lively()) return;
    const now = performance.now();
    for (const [i, p] of stage.pets.entries()) {
      if (!moving(p)) pose(p, now, what, ms, stage.quiet ? 0 : i * 50);
    }
    postpone();
    update();
  }
  const ta = composer?.querySelector('textarea');
  function typing() {
    if (hand || !lively() || !ta) return;
    const now = performance.now();
    if (now - lastTyped < 500) return;
    lastTyped = now;
    const what = /^\/([a-z]+)/i.exec(ta.value)?.[1];
    const effect = what && Object.hasOwn(tricks, what) ? tricks[what] : 'type';
    const main = stage.pets.find(p => p.id === 'chan');
    if (main && !moving(main)) act(main, effect, 1250);
  }
  ta?.addEventListener('input', typing);
  settings();
  layout();
  return {
    down, move, up, cancel, click, feed, show,
    look(el: HTMLButtonElement, x: number) {
      const p = find(el);
      const now = performance.now();
      if (!p || hand || stage.quiet || p.end > now || moving(p) || now - pointerAt < 570) return;
      pointerAt = now;
      p.face = x > el.getBoundingClientRect().left + el.offsetWidth / 2 ? 1 : -1;
      act(p, 'look', 650);
    },
    command(cmd: 'tower' | 'reset' | 'sleep' | 'snack' | 'coffee') {
      cancel();
      if (cmd === 'tower') stage.tower(performance.now());
      else if (cmd === 'reset') stage.scatter(performance.now());
      else show(cmd === 'snack' ? 'donut' : cmd, cmd === 'sleep' ? 30000 : 2100);
      postpone();
      update();
    },
    mood(value: Mood) {
      if (value === mood) return;
      const old = mood;
      mood = value;
      if (value === 'working') show('send', 700);
      else if (old === 'working' && mood === 'idle') show('star');
      else { for (const p of stage.pets) p.end = 0; update(); }
    },
    dispose() {
      gone = true;
      intro?.style.removeProperty('--crew-rise');
      cancel();
      pause();
      mo.disconnect();
      observe.disconnect();
      cancelAnimationFrame(resizeFrame);
      io.disconnect();
      pref.removeEventListener('change', settings);
      ta?.removeEventListener('input', typing);
      document.removeEventListener('visibilitychange', visibility);
      window.removeEventListener('blur', blur);
      window.removeEventListener('focus', focus);
      window.removeEventListener('resize', layout);
    },
  };
}
