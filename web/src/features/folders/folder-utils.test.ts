import { describe, it, expect } from 'vitest';
import { coverIndex, coverSlots, setCover, COVERS } from './covers';
import { childPath, conflicts, fanPages, sizeLabel, SHELF_PAGE, shelfOrder } from './folder-utils';

describe('project folders', () => {
  it('opens a late project on page one without losing an item or moving it in the sidebar', () => {
    const rows = Array.from({length:75}, (_, i) => ({id:String(i + 1)}));
    const ordered = shelfOrder(rows, '75');
    expect(ordered.slice(0, SHELF_PAGE)).toEqual([rows[74], ...rows.slice(0, 11)]);
    expect(ordered.slice(1)).toEqual(rows.slice(0, 74));
    expect(new Set(ordered).size).toBe(rows.length);
    expect(rows[74].id).toBe('75');
    for (const direct of [undefined, 'gone', '12']) expect(shelfOrder(rows, direct)).toBe(rows);
  });
  it('shares the same choices in both views and across a manual reorder', () => {
    const items = [{ id: 'blog', addedAt: 32 }, { id: 'notes', addedAt: 31 }, { id: 'shop', addedAt: 25 }];
    const slots = coverSlots(items);
    expect([...slots]).toEqual([['shop', 0], ['notes', 1], ['blog', 2]]);
    expect(coverSlots(items.reverse())).toEqual(slots);
    const added = coverSlots([{ id: 'next', addedAt: 33 }, ...items]);
    for (const [id, index] of slots) expect(added.get(id)).toBe(index);
    expect(added.get('next')).toBe(3);
    const saved = setCover(undefined, 'notes', 4);
    const updated = setCover(saved, 'shop', 0);
    expect(saved).toEqual({ notes: 4 });
    expect(coverIndex(updated, 'notes', 1)).toBe(4);
    expect(coverIndex(updated, 'shop', 2)).toBe(0);
    expect(coverIndex(setCover(updated, 'shop', null), 'shop', 2)).toBe(2);
    for (const value of [6, -1, 4.1, '3', null, NaN]) {
      expect(coverIndex({ a: value }, 'a', COVERS.length + 2)).toBe(2);
    }
  });
  it('opens a usable fan with the waiting chat first and at least one document', () => {
    const chats = [6, 5, 4, 3].map(time => ({ id: 's' + time, time }));
    const files = [2, 1].map(time => ({ id: 'f' + time, time }));
    expect(fanPages(chats, files, 's3').map(p => p.id)).toEqual(['s3', 's6', 'f2']);
    expect(fanPages(chats, files).map(p => p.id)).toEqual(['s6', 's5', 'f2']);
    expect(fanPages(chats, [], 'gone')).toEqual(chats.slice(0, 3));
    expect(fanPages([], files)).toEqual(files);
    expect(fanPages([], [])).toEqual([]);
  });
  it('trims a single valid direct child, preserving parent separators', () => {
    expect(childPath('/', ' 新文件 ')).toBe('/新文件');
    expect(childPath('/work', 'a:b')).toBe('/work/a:b');
    expect(childPath('C:\\Users', 'note.md')).toBe('C:\\Users\\note.md');
    for (const bad of ['', ' .. ', '.', 'x/y', '.\\a', 'a\0b', 'a\nb']) expect(childPath('/work', bad)).toBeNull();
    for (const bad of ['CON', 'prn.txt', 'a:b', 'file.', 'a?', 'LPT5']) expect(childPath('Z:\\work', bad)).toBeNull();
  });
  it('confirms macOS normalization, capitalisation and duplicates in a single drop', () => {
    expect(conflicts(['re\u0301sume\u0301.md', 'new', 'NEW', 'IMG.JPG'], ['résumé.md', 'img.jpg'])).toEqual(['re\u0301sume\u0301.md', 'NEW', 'IMG.JPG']);
    expect(sizeLabel(0)).toBe('0 B');
    expect(sizeLabel(1024)).toBe('1.0 KB');
    expect(sizeLabel(20 * 1024 * 1024)).toBe('20.0 MB');
  });
});
