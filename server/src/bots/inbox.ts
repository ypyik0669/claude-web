import { EventEmitter } from 'node:events';
import { randomBytes } from 'node:crypto';
import type { InboxAnswer, InboxItem } from '../protocol.js';
import type { BotStore } from './store.js';
import { tr } from '../i18n/index.js';

/**
 * 收件箱: approvals, findings, drafts, proposals from every bot. Nothing here expires.
 * One instance per BotStore: it reads inbox.json once and then owns it, so a second Inbox on the same store
 * would overwrite the first one's items.
 */
export class Inbox extends EventEmitter {
  private items: InboxItem[];
  /** every update is check → write → commit on this chain, so two concurrent add() / answer() never lose an item */
  private chain: Promise<unknown> = Promise.resolve();
  constructor(private store: BotStore) { super(); this.items = store.inbox(); }

  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.chain.then(fn, fn);
    this.chain = run.catch(() => {});
    return run;
  }

  /** re-reads inbox.json after this instance's own updates (another server on this dir may have written it) */
  reload(): Promise<void> {
    return this.serial(async () => { this.items = this.store.inbox(); });
  }

  list(botId?: string, includeDone = false): InboxItem[] {
    // Disk order is append order. Stable sort should prefer later additions
    // even when two concurrent bots finish within the same millisecond.
    const rows = this.items.filter((i) => (!botId || i.botId === botId) && (includeDone || !i.done));
    return rows.reverse().sort((a, b) => b.at - a.at);
  }
  pendingCount(botId?: string) {
    let count = 0;
    for (const item of this.items) if (!item.done && (!botId || item.botId === botId)) count++;
    return count;
  }
  get(id: string) { return this.items.find((i) => i.id === id); }

  add(item: Omit<InboxItem, 'id' | 'at'>): Promise<InboxItem> {
    return this.serial(async () => {
      const full: InboxItem = { id: `i_${randomBytes(4).toString('hex')}`, at: Date.now(), ...item };
      const next = [...this.items, full];
      await this.store.setInbox(next);
      this.items = next;
      this.tell(full);
      return full;
    });
  }

  /** listeners (the windows, IM pushes) never break a write that already landed */
  private tell(item: InboxItem) {
    try { this.emit('item', item); } catch (e) { console.warn('[bots] inbox listener failed:', e); }
  }

  /** a deleted bot's items go with it; each is told once more as done (archived) so the windows drop it */
  removeBot(botId: string): Promise<void> {
    return this.serial(async () => {
      const gone = this.items.filter((i) => i.botId === botId);
      if (!gone.length) return;
      const next = this.items.filter((i) => i.botId !== botId);
      await this.store.setInbox(next);
      this.items = next;
      const at = Date.now();
      for (const i of gone) if (!i.done) this.tell({ ...i, done: { at, answer: 'archive' } });
    });
  }

  /** takes an answer back (what it should have started failed): the item is pending again */
  reopen(id: string): Promise<InboxItem | undefined> {
    return this.serial(async () => {
      const i = this.get(id);
      if (!i?.done) return i;
      const { done: _d, ...open } = i;
      const next = this.items.map((x) => (x === i ? open : x));
      await this.store.setInbox(next);
      this.items = next;
      this.tell(open);
      return open;
    });
  }

  /** closes the open approvals that match (their run was stopped): done, archived, with a note — no later approve resumes them */
  closeApprovals(match: (i: InboxItem) => boolean, note: string): Promise<InboxItem[]> {
    return this.serial(async () => {
      const at = Date.now();
      const closed: InboxItem[] = [];
      const next = this.items.map((i) => {
        if (i.kind !== 'approval' || i.done || !match(i)) return i;
        const c: InboxItem = { ...i, done: { at, answer: 'archive', note } };
        closed.push(c);
        return c;
      });
      if (!closed.length) return closed;
      await this.store.setInbox(next);
      this.items = next;
      for (const c of closed) this.tell(c);
      return closed;
    });
  }

  /** marks the item done; throws when it is unknown or already answered */
  answer(a: InboxAnswer): Promise<InboxItem> {
    return this.serial(async () => {
      const i = this.get(a.id);
      if (!i) throw new Error(tr('收件箱里没有这一条'));
      if (i.done) throw new Error(tr('这一条已经处理过了'));
      const updated: InboxItem = { ...i, done: { at: Date.now(), answer: a.answer } };
      const next = this.items.map((x) => (x === i ? updated : x));
      await this.store.setInbox(next);
      this.items = next;
      this.tell(updated);
      return updated;
    });
  }
}
