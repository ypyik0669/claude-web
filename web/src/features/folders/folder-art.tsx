// Shared between the sidebar, its menu and the full-size gallery. The supplied component's seeded
// painter runs offline in scripts/make-folder-art.ts. The five covers reuse decoded browser images.
import aurora from './art/aurora.webp';
import ember from './art/ember.webp';
import glacier from './art/glacier.webp';
import dusk from './art/dusk.webp';
import verdant from './art/verdant.webp';

const artworks = { aurora, ember, glacier, dusk, verdant };
export type ArtPreset = keyof typeof artworks;

export function CoverArt({ art, className }: { art: ArtPreset | 'none'; className: string }) {
  if (art === 'none') return null;
  return <img src={artworks[art]} className={className} aria-hidden="true" alt="" draggable={false} decoding="async" />;
}

/** A small, fast, seedable PRNG (mulberry32). */
export function rng(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** A stable small integer for a string, so a file's art follows its name. */
export function hashString(s: string): number {
  let h = 2166136261
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619)
  return h >>> 0
}

/** Where a file sits in the fan: -1 … 1 across the visible stack, 0 for one file. */
export function fanSlot(index: number, count: number): number {
  return count <= 1 ? 0 : (index / (count - 1)) * 2 - 1
}
