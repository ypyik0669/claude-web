import { ExecutionSlots, type Release } from './slots.js';

type Unit = { queued?: boolean };
interface Lease {
  owner: string;
  stop: AbortController;
  pending?: Promise<void>;
  release?: Release;
  unwatch?: () => void;
}

/** Bridge event-driven legacy sessions to the same executor used by the host loop.
 * A job is held through startup and its terminal event, never by its fan-out parent. */
export class SessionTickets {
  private entries = new Map<Unit, Lease>();
  constructor(private slots: ExecutionSlots) {}
  submit(owner: string, unit: Unit, open: () => Promise<void>) {
    const l: Lease = { owner, stop: new AbortController() };
    this.entries.set(unit, l);
    unit.queued = true;
    this.slots.enqueue(owner, l.stop.signal, (leave) => {
      delete unit.queued;
      l.release = leave;
      l.pending = open();
    });
  }
  watch(unit: Unit, off: () => void) {
    const l = this.entries.get(unit);
    if (l) l.unwatch = off;
    else off();
  }
  finish(unit: Unit) {
    const l = this.entries.get(unit);
    if (!l) return;
    this.entries.delete(unit);
    delete unit.queued;
    l.stop.abort();
    l.unwatch?.();
    l.release?.();
  }
  /** Withdraw every waiter before returning *any* permit. A still-opening
   * session must have finished abandoning itself before its slot is reusable. */
  withdraw(owner?: string, stopped?: Promise<unknown>, only?: Unit) {
    const selected = [...this.entries].filter(([u, l]) => (!owner || l.owner === owner) && (!only || only === u));
    for (const [unit, l] of selected) {
      this.entries.delete(unit);
      delete unit.queued;
      l.stop.abort();
      l.unwatch?.();
    }
    for (const [, l] of selected)
      if (l.release) {
        void Promise.allSettled([l.pending, stopped]).then(l.release);
      }
  }
}
