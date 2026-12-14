import { useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { create } from 'zustand';
import { useStore } from '@/store';
import { authToken } from '@/ws/client';
import { useActivePack } from '@/themes/apply';
import { appUrl } from '@/util/app-url';
import { backdropKind, keepOn, opacityOf, packFileUrl, packOf, shellSolid } from './model';
import { useOpeningPacks } from './packs';
import { EMBER_COLORS, EMBER_HALO, emberAlpha, emberCount, rgba, spawn, stepEmbers, type Ember } from './embers';
import { DRIFT_COLORS, RAIN_CELL, makeRain, makeStars, rainChar, starAlpha, stepRain, stepStars, type Drop, type Star } from './drift';

// Every welcome tile registers only while visible (a split may have more than one). Keep the last
// painted frame behind the sidebar when working in a conversation. No per-frame DOM scan or polling.
const useMotion = create<{ homes: number; enabled: boolean }>(() => ({ homes: 0, enabled: false }));
export function useVisibleHome(visible: boolean) {
  useEffect(() => {
    if (!visible) return;
    useMotion.setState((s) => ({ homes: s.homes + 1 }));
    return () => useMotion.setState((s) => ({ homes: s.homes - 1 }));
  }, [visible]);
}

function followMotion(apply: (running: boolean) => void) {
  const prefers = typeof matchMedia === 'function' ? matchMedia('(prefers-reduced-motion: reduce)') : null;
  const sync = () => {
    const { homes, enabled } = useMotion.getState();
    apply(enabled && homes > 0 && !prefers?.matches && document.visibilityState === 'visible' && document.hasFocus());
  };
  const unsubscribe = useMotion.subscribe(sync);
  prefers?.addEventListener('change', sync);
  document.addEventListener('visibilitychange', sync);
  window.addEventListener('focus', sync);
  window.addEventListener('blur', sync);
  sync();
  return () => {
    unsubscribe();
    prefers?.removeEventListener('change', sync);
    document.removeEventListener('visibilitychange', sync);
    window.removeEventListener('focus', sync);
    window.removeEventListener('blur', sync);
    apply(false);
  };
}

/** Light themes: the film is dark, under a light shell it would only turn grey. */
const LIGHT = new Set(['light', 'paper']);

/** Is the background on screen (the start page then leaves out its own 字流). */
export const useOpeningBackdropOn = create<{ on: boolean }>(() => ({ on: false }));

/**
 * 放完留作背景 (设置 › 外观 › 开场和背景): her loop — or 火星 — under the app. It is drawn behind everything (fixed,
 * z-index −1, outside .app) and shows only where the shell lets it: the shell ground (sidebar, the gaps between the
 * cards) and the start page get a little see-through (`html.obd-on`, styles/opening.css); conversations, code and the
 * input box stay solid. Paused while the window is minimized or another program is in front.
 */
export function OpeningBackdrop() {
  const mobile = useStore((s) => s.mobile);
  const metaLoaded = useStore((s) => s.metaLoaded);
  const keep = useStore((s) => keepOn(s.settings));
  const opacity = useStore((s) => opacityOf(s.settings));
  const pack = useStore((s) => packOf(s.settings));
  const theme = useStore((s) => s.theme);
  const themeBackdrop = !!useActivePack()?.backdrop;
  const packs = useOpeningPacks((s) => s.list);
  const load = useOpeningPacks((s) => s.load);
  useEffect(() => { if (metaLoaded && keep && !mobile && packs === null) void load(); }, [metaLoaded, keep, mobile, packs, load]);
  const kind = metaLoaded ? backdropKind({ keep, mobile, light: LIGHT.has(theme), themeBackdrop, pack, packs, url: (id, f) => appUrl(packFileUrl(id, f, authToken())) }) : null;
  const on = !!kind && opacity > 0;
  const animate = useStore((s) => !s.settings['ui.reduceMotion'] && !s.settingsOpen);
  useEffect(() => { useMotion.setState({ enabled: on && animate }); }, [on, animate]);
  useEffect(() => {
    const root = document.documentElement;
    root.classList.toggle('obd-on', on);
    const solid = shellSolid(opacity);
    root.style.setProperty('--obd-side', solid.side);
    root.style.setProperty('--obd-main', solid.main);
    useOpeningBackdropOn.setState({ on });
    return () => { root.classList.remove('obd-on'); useOpeningBackdropOn.setState({ on: false }); };
  }, [on, opacity]);
  if (!kind || !on) return null;
  return createPortal(
    <div className="obd" aria-hidden data-kind={kind.kind}>
      {kind.kind === 'video' ? <LoopVideo key={kind.src} src={kind.src} />
        : kind.kind === 'stars' || kind.kind === 'rain' ? <Drift key={`${kind.kind}-${theme}`} what={kind.kind} light={LIGHT.has(theme)} />
          : <Embers key={theme} light={LIGHT.has(theme)} />}
    </div>,
    document.body,
  );
}

/** The pack's loop: muted, looping, playing only while watched; motion reduced → its first frame, still. */
function LoopVideo({ src }: { src: string }) {
  const ref = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    const v = ref.current;
    if (!v) return;
    const stop = followMotion((running) => {
      if (running && v.paused) void v.play().catch(() => { /* next focus will try again */ });
      else if (!running) v.pause();
    });
    const shown = () => v.classList.add('on');
    v.addEventListener('loadeddata', shown);
    if (v.readyState >= 2) shown();
    return () => { v.removeEventListener('loadeddata', shown); stop(); };
  }, [src]);
  return <video ref={ref} src={src} muted loop playsInline preload="auto" disablePictureInPicture />;
}

/** One spark per colour, drawn once and stamped: a solid core and the glow around it (no gradient per ember per frame). */
function sparkSprite(color: string): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = c.height = 64;
  const x = c.getContext('2d');
  if (x) {
    const g = x.createRadialGradient(32, 32, 0, 32, 32, 32);
    g.addColorStop(0, color);
    g.addColorStop(1 / EMBER_HALO, color);
    g.addColorStop(1.7 / EMBER_HALO, rgba(color, 0.38));
    g.addColorStop(1, rgba(color, 0));
    x.fillStyle = g;
    x.fillRect(0, 0, 64, 64);
  }
  return c;
}

/** 火星 (embers.ts): ~24 fps while watched, one still frame when motion is reduced. */
function Embers({ light }: { light: boolean }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = ref.current;
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx) return;
    const rand = Math.random;
    const colors = light ? EMBER_COLORS.light : EMBER_COLORS.dark;
    const sprites = colors.map(sparkSprite);
    let w = 0, h = 0, list: Ember[] = [], raf = 0, last = 0, wash: CanvasGradient | null = null;
    const resize = () => {
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      w = window.innerWidth; h = window.innerHeight;
      canvas.width = Math.max(1, Math.round(w * dpr)); canvas.height = Math.max(1, Math.round(h * dpr));
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      // the warmth they rise from: a faint glow below the bottom edge
      wash = ctx.createRadialGradient(w / 2, h * 1.15, 0, w / 2, h * 1.15, Math.max(w, h) * 0.8);
      wash.addColorStop(0, rgba(colors[0], light ? 0.3 : 0.2));
      wash.addColorStop(1, rgba(colors[0], 0));
      const want = emberCount(w, h);
      list = list.slice(0, want);
      while (list.length < want) list.push(spawn(w, h, rand, true));
      // a new size clears the canvas: draw again at once (motion reduced: this is the only frame)
      draw();
    };
    const draw = () => {
      ctx.clearRect(0, 0, w, h);
      if (wash) { ctx.fillStyle = wash; ctx.fillRect(0, 0, w, h); }
      ctx.save();
      ctx.globalCompositeOperation = light ? 'source-over' : 'lighter';
      for (const e of list) {
        const r = e.s * EMBER_HALO;
        ctx.globalAlpha = emberAlpha(e) * (light ? 1 : 0.9);
        ctx.drawImage(sprites[Math.floor((e.life / e.max) * sprites.length) % sprites.length], e.x - r, e.y - r, r * 2, r * 2);
      }
      ctx.restore();
    };
    const tick = (now: number) => {
      raf = 0;
      const dt = Math.min(0.1, (now - last) / 1000);
      if (dt >= 1 / 24) { last = now; stepEmbers(list, dt, w, h, rand); draw(); }
      raf = requestAnimationFrame(tick);
    };
    resize();
    canvas.classList.add('on');
    const stop = followMotion((running) => {
      if (running && !raf) { last = performance.now(); raf = requestAnimationFrame(tick); }
      else if (!running) { cancelAnimationFrame(raf); raf = 0; }
    });
    window.addEventListener('resize', resize);
    return () => { stop(); window.removeEventListener('resize', resize); };
  }, [light]);
  return <canvas ref={ref} />;
}

/**
 * 星图's stars or 字符雨's characters (drift.ts), what those two leave behind: ~24 fps while watched, one still frame
 * when motion is reduced. The bigger stars get a small glow (a stamped sprite, like 火星's).
 */
function Drift({ what, light }: { what: 'stars' | 'rain'; light: boolean }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = ref.current;
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx) return;
    const rand = Math.random;
    const col = light ? DRIFT_COLORS.light : DRIFT_COLORS.dark;
    // ink on paper under a 70 % shell all but vanishes (火星 on a light theme did): stronger there
    const boost = light ? 1.6 : 1;
    const glow = sparkSprite(col.star);
    let w = 0, h = 0, stars: Star[] = [], drops: Drop[] = [], raf = 0, last = 0, t = 0;
    const resize = () => {
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      w = window.innerWidth; h = window.innerHeight;
      canvas.width = Math.max(1, Math.round(w * dpr)); canvas.height = Math.max(1, Math.round(h * dpr));
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      if (what === 'stars') stars = makeStars(w, h, rand); else drops = makeRain(w, h, rand);
      draw();
    };
    const draw = () => {
      ctx.clearRect(0, 0, w, h);
      ctx.save();
      if (what === 'stars') {
        ctx.globalCompositeOperation = light ? 'source-over' : 'lighter';
        ctx.fillStyle = col.star;
        for (const s of stars) {
          const a = Math.min(1, starAlpha(s, t) * boost);
          if (s.s > 1.3) { ctx.globalAlpha = a * 0.55; const r = s.s * EMBER_HALO; ctx.drawImage(glow, s.x - r, s.y - r, r * 2, r * 2); }
          ctx.globalAlpha = a;
          ctx.beginPath(); ctx.arc(s.x, s.y, s.s, 0, Math.PI * 2); ctx.fill();
        }
      } else {
        ctx.font = '13px "JetBrains Mono Variable", "JetBrains Mono", Consolas, ui-monospace, monospace';
        ctx.textBaseline = 'top';
        const rows = Math.ceil(h / RAIN_CELL.h);
        for (const d of drops) {
          for (let j = 0; j < d.len; j++) {
            const r = Math.floor(d.y) - j;
            if (r < 0 || r >= rows) continue;
            ctx.globalAlpha = Math.min(1, (1 - j / d.len) * (j ? 0.5 : 0.85) * boost);
            ctx.fillStyle = j ? col.rain : col.head;
            ctx.fillText(rainChar(d.c, r, t), d.c * RAIN_CELL.w, r * RAIN_CELL.h);
          }
        }
      }
      ctx.restore();
    };
    const tick = (now: number) => {
      raf = 0;
      const dt = Math.min(0.1, (now - last) / 1000);
      if (dt >= 1 / 24) {
        last = now; t += dt;
        if (what === 'stars') stepStars(stars, dt, w, h); else stepRain(drops, dt, Math.ceil(h / RAIN_CELL.h), rand);
        draw();
      }
      raf = requestAnimationFrame(tick);
    };
    resize();
    canvas.classList.add('on');
    const stop = followMotion((running) => {
      if (running && !raf) { last = performance.now(); raf = requestAnimationFrame(tick); }
      else if (!running) { cancelAnimationFrame(raf); raf = 0; }
    });
    window.addEventListener('resize', resize);
    return () => { stop(); window.removeEventListener('resize', resize); };
  }, [what, light]);
  return <canvas ref={ref} data-drift={what} />;
}
