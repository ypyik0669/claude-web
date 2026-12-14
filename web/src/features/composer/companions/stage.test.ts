import { describe, expect, it } from 'vitest';
import { sizeOf } from './sprites';
import { Stage, company, friends, studioFriends, moving, expression, type Pet } from './stage';

const sizes = friends.map(id => ({ id, w: id === 'chan' ? 48 : 32, h: id === 'chan' ? 52 : 32 }));
function scene(roof = 340) {
  const s = new Stage();
  s.resize(640, roof, sizes);
  return { s, base: s.pets.find(p => p.id === 'chan')! };
}
function rest(s: Stage) {
  for (let n = 0; n < 180 && s.pets.some(moving); n++) s.step(300 + n * 16, 16);
  expect(s.pets.some(moving)).toBe(false);
}
function sane(s: Stage) {
  for (const p of s.pets) {
    expect(p.x).toBeGreaterThanOrEqual(p.w / 2);
    expect(p.x).toBeLessThanOrEqual(s.width - p.w / 2);
    expect(p.y).toBeGreaterThanOrEqual(0);
    expect(p.y + p.h).toBeLessThanOrEqual(s.ceiling);
    const above = new Set<Pet>();
    for (let q: Pet | undefined = p; q; q = s.rider(q)) {
      expect(above.has(q)).toBe(false);
      above.add(q);
    }
    if (p.under) {
      expect(s.pets).toContain(p.under);
      expect(s.rider(p.under)).toBe(p);
    }
  }
}

describe('composer stage', () => {
  it('keeps both casts, including a user’s previous exclusions and solo preference', () => {
    expect(company(undefined, undefined, false).cast).toEqual(studioFriends);
    expect(company(undefined, ['whale'], false).cast).toEqual(friends.filter(x => x !== 'whale'));
    expect(company('classic', [], false).cast).toEqual(friends);
    expect(company('studio', ['ember', 'chan', 'unknown'], false).cast).toEqual(studioFriends.slice(1));
    expect(company('studio', [], true).cast).toEqual(['chan']);
  });
  it('stacks the new pixel team using each member’s real height and settles after removing a middle pet', () => {
    const s = new Stage();
    s.resize(620, 320, studioFriends.map(id => ({ id, w: sizeOf(id).width * 2, h: sizeOf(id).height * 2 })));
    s.tower(0);
    expect(s.pets.filter(p => p.under)).toHaveLength(studioFriends.length - 1);
    const middle = s.pets.find(p => p.under && s.rider(p))!;
    s.grab(middle, 360);
    expect(s.pets.filter(p => p.under)).toHaveLength(studioFriends.length - 2);
    sane(s);
  });
  it('greets on one tap, towers on two, scatters back to each home on the next', () => {
    const { s, base } = scene();
    expect(s.tap(base, 10)).toBe('poke');
    expect(expression(base, 500)).toBe('heart');
    expect(s.tap(base, 120)).toBe('tower');
    expect(new Set(s.pets.map(p => p.y)).size).toBe(7);
    expect(s.pets.filter(p => p.under)).toHaveLength(6);
    sane(s);
    expect(s.tap(base, 250)).toBe('scatter');
    rest(s);
    expect(s.pets.every(p => !p.under && p.y === 0 && p.x === p.home)).toBe(true);
    sane(s);
  });
  it('a spontaneous hop ends on the next idle turn without taking apart a handmade stack', () => {
    const { s } = scene();
    const values = [0, .55];
    s.play(0, () => values.shift()!);
    const guest = s.pets[0];
    rest(s);
    expect(guest.under?.id).toBe('shades');
    s.play(6000);
    rest(s);
    expect(guest.under).toBeUndefined();
    expect(guest.x).toBe(guest.home);
    s.tower(7000);
    s.play(14000);
    expect(s.pets.filter(p => p.under)).toHaveLength(6);
    sane(s);
  });
  it('can grab an intermediate support and the rest land on the support underneath it', () => {
    const { s, base } = scene();
    s.tower(5);
    const middle = s.rider(base)!;
    const top = s.rider(middle)!;
    const start = top.y;
    s.grab(middle, 110);
    expect(top.under).toBe(base);
    expect(top.falling).toBe(true);
    s.drag(middle, 62, 145);
    s.drop(middle, 0, 0, 220);
    rest(s);
    expect(top.y).toBeLessThan(start);
    expect(top.under).toBe(base);
    expect(middle.y).toBe(0);
    expect(middle.x).toBe(62);
    sane(s);
  });
  it('lands on a head for a gentle placement and lets a fast flick bounce off walls', () => {
    const { s, base } = scene();
    const a = s.pets[0];
    s.grab(a, 0);
    s.drag(a, base.x, base.h - 5);
    expect(s.target(a)).toBe(base);
    s.drop(a, .01, .01, 50);
    expect(a.under).toBe(base);
    s.grab(a, 80);
    s.drop(a, -4, 1.4, 100);
    expect(a.under).toBeUndefined();
    expect(a.flying).toBe(true);
    for (let i = 1; i <= 20; i++) {
      s.step(100 + i * 65, 65);
      sane(s);
    }
    rest(s);
  });
  it('a spontaneous mini-stack never consumes a double-tap', () => {
    const { s, base } = scene();
    const a = s.pets[0], b = s.pets[1];
    s.grab(a, 10);
    s.drag(a, b.x, b.h - 3);
    s.drop(a, 0, 0, 20);
    expect(s.tap(base, 50)).toBe('scatter');
    expect(s.tap(base, 130)).toBe('tower');
    expect(s.pets.filter(p => p.under)).toHaveLength(6);
  });
  it('caps the height, reflows removed supports and preserves walking across resizes', () => {
    const { s } = scene(119);
    s.tower(10);
    sane(s);
    s.resize(380, 94, sizes.slice(3));
    sane(s);
    s.reset();
    const p = s.pets[0];
    p.dest = p.home - 120;
    s.resize(405, 100, sizes.slice(3));
    expect(p.dest).toBe(p.home - 120);
    rest(s);
    sane(s);
  });
  it('respects reduced motion without losing direct placement and reset', () => {
    const { s, base } = scene();
    s.quiet = true;
    s.play(300, () => { throw Error('unexpected autonomous play'); });
    const p = s.pets[1];
    s.grab(p, 310);
    s.drag(p, base.x, base.h - 5);
    s.drop(p, 1, 1, 320);
    expect(p.under).toBe(base);
    s.scatter(500);
    expect(s.pets.every(q => q.x === q.home && !moving(q))).toBe(true);
  });
});
