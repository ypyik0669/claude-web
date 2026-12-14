// Coordinates are CSS pixels, measured from the left and UP from the edge of the input.
// Independent of DOM, React and the frame clock. A pet is supported by at most one other pet.
export const friends = ['cowboy', 'shades', 'wizard', 'whale', 'chan', 'dragon', 'cat'] as const;
export const studioFriends = ['ember', 'sprout', 'pixel', 'chan', 'cat', 'chick'] as const;
export type Friend = typeof friends[number] | typeof studioFriends[number];

export function company(crew: unknown, hidden: unknown, solo: boolean) {
  // Existing hand-picked line-ups keep their members until the user changes the cast.
  const classic = crew === 'classic' || (crew == null && Array.isArray(hidden) && hidden.length > 0);
  const roster: readonly Friend[] = classic ? friends : studioFriends;
  const off = [...new Set<Friend>([...friends, ...studioFriends])]
    .filter(id => id !== 'chan' && Array.isArray(hidden) && hidden.includes(id));
  return { classic, roster, off, cast: roster.filter(id => id === 'chan' || (!solo && !off.includes(id))) };
}
export type Mood = 'idle' | 'working' | 'waiting' | 'error';
export type Pose = 'idle' | 'blink' | 'sleep' | 'pet' | 'coffee' | 'donut' | 'wave' | 'stun' | 'heart' |
  'type' | 'book' | 'star' | 'look' | 'chat' | 'tune' | 'send' | 'clean' | 'search' | 'rocket' | 'code' | 'note';
export const mini = (id: Friend) => id === 'cowboy' || id === 'shades' || id === 'wizard';
export const clamp = (n: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, n));

export interface Pet {
  id: Friend;
  w: number;
  h: number;
  x: number;
  y: number;
  home: number;
  vx: number;
  vy: number;
  face: number;
  under?: Pet;
  held: boolean;
  flying: boolean;
  // settle onto the lower support after an intermediate pet was taken out
  falling: boolean;
  dest?: number;
  pose: Pose;
  start: number;
  end: number;
  land: number;
  bumps: number;
  lock: number;
  // Idle hops are little visits. A tower the user builds should stay where it was placed.
  visiting?: boolean;
  taps: number;
  lastTap: number;
}

export type Size = { id: Friend; w: number; h: number };
const seat = (p: Pet) => p.y + p.h - (p.id === 'chan' ? 5 : p.id === 'cat' ? 6 : 3);
const radius = (p: Pet) => p.w / 2;
export const moving = (p: Pet) => p.flying || p.dest != null;
export function pose(p: Pet, now: number, what: Pose, ms = 1100, delay = 0) {
  p.pose = what;
  p.start = now + delay;
  p.end = p.start + ms;
}
export function expression(p: Pick<Pet, 'start' | 'end' | 'pose'>, now: number) {
  return now < p.start || now >= p.end ? 'idle' : p.pose;
}

export class Stage {
  pets: Pet[] = [];
  width = 0;
  ceiling = 0;
  quiet = false;

  resize(width: number, ceiling: number, sizes: Size[]) {
    this.width = width;
    this.ceiling = Math.max(0, ceiling);
    const old = this.pets;
    let offset = width;
    this.pets = sizes.slice().reverse().map(({ id, w, h }): Pet => {
      const before = old.find(p => p.id === id);
      const home = offset - w / 2;
      offset -= w + (mini(id) ? 7 : 10);
      const p: Pet = before ?? { id, w, h, x: home, y: 0, home, vx: 0, vy: 0, face: -1, held: false,
        flying: false, falling: false, pose: 'idle', start: 0, end: 0, land: -1000, bumps: 0, lock: 0, taps: 0, lastTap: -5000 };
      if (before && !p.held) {
        const shift = home - p.home;
        p.x += shift;
        if (p.dest != null) p.dest = clamp(p.dest + shift, w / 2, width - w / 2);
      }
      p.w = w;
      p.h = h;
      p.home = home;
      p.x = this.limit(p, p.x);
      return p;
    }).reverse();
    for (const p of this.pets) {
      if (p.under && !this.pets.includes(p.under)) this.rest(p, p.home);
      p.y = clamp(p.y, 0, this.roof(p));
    }
    this.sync();
    if (this.pets.some(p => p.y > this.roof(p) && p.under)) this.reset();
    this.space();
  }

  private limit(p: Pet, x: number) { return clamp(x, radius(p), this.width - radius(p)); }
  private roof(p: Pet) { return Math.max(0, this.ceiling - p.h); }
  rider(p: Pet) { return this.pets.find(q => q.under === p); }
  private chain(p: Pet) {
    const chain = [p];
    for (let q = this.rider(p); q && !chain.includes(q); q = this.rider(q)) chain.push(q);
    return chain;
  }
  private sync() {
    for (const base of this.pets) {
      if (base.under) continue;
      let prev = base;
      for (const p of this.chain(base).slice(1)) {
        p.x = this.limit(p, prev.x);
        if (!p.falling) p.y = seat(prev);
        prev = p;
      }
    }
  }
  private rest(p: Pet, x: number, under?: Pet) {
    p.held = p.flying = p.falling = false;
    p.vx = p.vy = p.bumps = 0;
    p.under = under;
    if (!under) p.visiting = false;
    p.dest = undefined;
    p.x = this.limit(p, x);
    p.y = under ? seat(under) : 0;
  }
  reset() {
    for (const p of this.pets) {
      this.rest(p, p.home);
      p.end = p.lock = 0;
      p.land = -1000;
      p.taps = 0;
      p.lastTap = -5000;
      p.face = -1;
    }
  }
  // Keep standing bodies separated. A stack has the footprint of its widest rider.
  private space(fixed?: Pet) {
    const ground = this.pets.filter(p => !p.under && !p.flying && !p.held).sort((a, b) => a.x - b.x);
    const radii = ground.map(p => Math.max(...this.chain(p).map(radius)));
    for (let i = 0; i < ground.length; i++) {
      const p = ground[i], prev = ground[i - 1];
      const min = prev ? prev.x + radii[i - 1] + radii[i] + 3 : radii[i];
      if (p === fixed && p.x < min) {
        let edge = p.x - radii[i] - 3;
        for (let j = i - 1; j >= 0; j--) {
          ground[j].x = Math.min(ground[j].x, edge - radii[j]);
          edge = ground[j].x - radii[j] - 3;
        }
        if (edge < -3) for (let j = 0; j <= i; j++) ground[j].x -= edge + 3;
      } else p.x = Math.max(min, p.x);
    }
    let right = this.width;
    for (let i = ground.length - 1; i >= 0; i--) {
      const p = ground[i];
      p.x = this.limit(p, Math.min(p.x, right - radii[i]));
      right = p.x - radii[i] - 3;
    }
    this.sync();
  }

  grab(p: Pet, now: number) {
    const above = this.rider(p);
    if (above) {
      above.under = p.under;
      above.falling = above.flying = true;
      above.vy = above.vx = 0;
      if (this.quiet) this.rest(above, above.x, above.under);
      else pose(above, now, 'stun', 550);
    }
    p.under = undefined;
    p.visiting = false;
    p.held = true;
    p.flying = p.falling = false;
    p.dest = undefined;
    p.end = p.vx = p.vy = p.bumps = p.lock = 0;
    this.sync();
  }
  drag(p: Pet, x: number, y: number) {
    if (!p.held) return;
    p.face = Math.sign(x - p.x) || p.face;
    p.x = this.limit(p, x);
    p.y = clamp(y, 0, this.roof(p));
  }
  target(p: Pet, from = p.y) {
    let nearest: Pet | undefined;
    let distance = Infinity;
    for (const q of this.pets) {
      if (q === p || q.held || q.flying || this.rider(q) || this.chain(p).includes(q)) continue;
      const y = seat(q);
      const dx = Math.abs(q.x - p.x), dy = Math.abs(p.y - y);
      if (y > this.roof(p) || dx > Math.max(16, (q.w + p.w) * .33) || p.y > y + 21 || from < y - Math.min(14, q.h * .6)) continue;
      if (dx + dy < distance) { nearest = q; distance = dx + dy; }
    }
    return nearest;
  }
  private perch(p: Pet, q: Pet, now: number) {
    this.rest(p, q.x, q);
    p.land = now;
    pose(p, now, 'heart');
    pose(q, now, 'blink', 250);
    this.space();
  }
  private launch(p: Pet, vx: number, vy: number, now: number, lock = 0) {
    p.flying = true;
    p.visiting = false;
    p.vx = vx;
    p.vy = vy;
    p.lock = now + lock;
    p.bumps = 0;
  }
  drop(p: Pet, vx: number, vy: number, now: number) {
    if (!p.held) return;
    p.held = false;
    const q = this.target(p);
    const fast = !this.quiet && Math.hypot(vx, vy) > .38;
    if (q && !fast) this.perch(p, q, now);
    else if (this.quiet) { this.rest(p, p.x); this.space(p); }
    else {
      this.launch(p, clamp(vx, -1.36, 1.36), clamp(vy, -1.18, 1.18), now, fast ? 110 : 0);
      if (fast) pose(p, now, 'stun', 690);
    }
  }
  tower(now: number) {
    const base = this.pets.find(p => p.id === 'chan');
    if (!base || this.pets.some(p => p.held)) return;
    const x = base.x;
    this.reset();
    base.x = x;
    let q = base;
    let i = 0;
    for (const p of [...this.pets].sort((a, b) => b.w - a.w)) {
      if (base === p || seat(q) > this.roof(p)) continue;
      this.rest(p, q.x, q);
      pose(p, now, 'heart', 860, ++i * 85);
      q = p;
    }
    pose(base, now, 'wave');
    this.space(base);
  }
  scatter(now: number) {
    if (this.quiet) return this.reset();
    for (const [i, p] of this.pets.entries()) {
      if (p.held) continue;
      if (p.id === 'chan') { this.rest(p, p.home); pose(p, now, 'wave'); continue; }
      p.under = undefined;
      p.falling = false;
      p.dest = p.home;
      const lift = .28 + i * .024;
      this.launch(p, (p.home - p.x) / 380, lift, now, 1400);
      pose(p, now, 'star', 860);
    }
  }
  tap(p: Pet, now: number) {
    const again = now - p.lastTap < 3000;
    p.taps = again ? p.taps + 1 : 1;
    p.lastTap = now;
    if (p.id === 'chan' && this.pets.length > 1) {
      if (p.taps === 2) { this.tower(now); return 'tower'; }
      if (this.pets.some(q => q.under)) {
        this.scatter(now);
        // A second tap also gathers a crew that was already playing in a little stack.
        p.taps = 1;
        p.lastTap = now;
        return 'scatter';
      }
      this.pets.forEach((q, i) => pose(q, now, q === p ? 'heart' : 'wave', 890, 55 * i));
    } else {
      pose(p, now, p.taps > 3 ? 'stun' : p.taps === 2 ? 'star' : 'heart');
      if (!this.quiet && !p.under && !this.rider(p) && !p.flying) this.launch(p, 0, .31, now, 500);
    }
    return 'poke';
  }
  play(now: number, rand = Math.random) {
    if (this.quiet || !this.pets.length) return;
    const visitor = this.pets.find(p => p.visiting && p.under && !this.rider(p) && !moving(p) && !p.held && p.end <= now);
    if (visitor) {
      visitor.under = undefined;
      visitor.dest = visitor.home;
      this.launch(visitor, (visitor.home - visitor.x) / 380, .34, now, 800);
      return;
    }
    const free = this.pets.filter(p => !p.held && !moving(p) && !p.under && !this.rider(p) && p.end <= now);
    if (!free.length) return;
    const a = free[Math.floor(rand() * free.length)];
    const b = free.filter(p => a !== p).sort((p, q) => Math.abs(p.x - a.x) - Math.abs(q.x - a.x))[0];
    const r = rand();
    if (r < .24) pose(a, now, 'blink', 200);
    else if (r < .45 && b && Math.abs(b.x - a.x) < 90) {
      a.face = Math.sign(b.x - a.x); b.face = -a.face;
      pose(a, now, 'chat', 1500);
      pose(b, now, 'note', 1200, 510);
    } else if (r < .69 && a.id !== 'chan' && b && Math.abs(b.x - a.x) < 78 && this.ceiling > 85) {
      // A hop with an actual landing. The pet can be picked up in mid-air.
      a.face = Math.sign(b.x - a.x);
      this.launch(a, (b.x - a.x) / 330, .505, now, 140);
      a.visiting = true;
    } else if (r < .84 || free.length === 1 || a.id === 'chan') pose(a, now, r < .78 ? 'sleep' : 'book', 5800);
    else {
      a.face = a.x > this.width / 2 ? -1 : 1;
      a.dest = this.limit(a, a.x + a.face * (48 + 100 * rand()));
    }
  }

  step(now: number, elapsed: number) {
    if (this.quiet) return;
    // Small substeps keep collisions stable at both 60 and 120Hz and after a slow layout.
    let left = Math.min(elapsed, 72);
    while (left > 0) {
      const dt = Math.min(9, left);
      left -= dt;
      for (const p of this.pets) {
        if (p.held) continue;
        if (!p.flying) {
          if (p.dest == null) continue;
          const dx = p.dest - p.x;
          const step = Math.sign(dx) * Math.min(Math.abs(dx), dt * (mini(p.id) ? .107 : .088));
          p.x += step;
          const obstacle = this.pets.find(q => q !== p && !q.under && !q.held && !q.flying && Math.abs(q.x - p.x) < radius(q) + radius(p));
          if (obstacle && this.ceiling > 75) {
            const aim = this.limit(p, obstacle.x + Math.sign(dx) * (radius(p) + radius(obstacle) + 5));
            p.dest = undefined;
            this.launch(p, (aim - p.x) / 400, .51, now, 600);
            pose(obstacle, now, 'look', 630);
          } else if (Math.abs(dx) < 1 || obstacle) { p.dest = undefined; this.space(); }
          continue;
        }
        const y = p.y;
        p.x += p.vx * dt;
        p.vy -= .00255 * dt;
        p.y += p.vy * dt;
        if (this.limit(p, p.x) !== p.x) {
          p.x = this.limit(p, p.x);
          p.vx *= -.57;
        }
        if (p.y > this.roof(p)) { p.y = this.roof(p); p.vy = Math.min(0, -p.vy * .42); }
        if (p.vy > 0) continue;
        if (p.falling && p.under && p.y <= seat(p.under)) {
          this.rest(p, p.under.x, p.under);
          p.land = now;
          continue;
        }
        if (!p.falling && now > p.lock && Math.abs(p.vx) < .51) {
          const q = this.target(p, y);
          if (q && p.y <= seat(q) + 2) { this.perch(p, q, now); continue; }
        }
        if (p.y > 0) continue;
        p.y = 0;
        p.land = now;
        if (p.vy < -.38 && ++p.bumps < 3 && p.dest == null && !p.falling) {
          p.vy *= -.37;
          p.vx *= .56;
        } else {
          this.rest(p, p.dest ?? p.x);
          this.space(p);
        }
      }
      this.sync();
    }
  }
}
