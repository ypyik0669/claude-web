/** A single non-polling admission queue. One ticket is one active unit of work,
 * never a whole fan-out. Waiting parents and human approvals take no ticket.
 * The owner that just ran goes to the back on contention. */
export type Release = () => void;
interface Request {
  start: (release: Release) => void;
  signal: AbortSignal;
  onAbort(): void;
}

export class ExecutionSlots {
  private readonly queues = new Map<string, Request[]>();
  private last?: string;
  private active = 0;
  private draining = false;
  constructor(private readonly limit: () => number) {}

  stats() {
    const n = this.limit();
    return {
      limit: Number.isFinite(n) ? Math.max(1, Math.floor(n)) : 1,
      active: this.active,
      queued: [...this.queues.values()].reduce((sum, q) => sum + q.length, 0),
    };
  }

  enqueue(owner: string, signal: AbortSignal, start: Request['start']) {
    if (signal.aborted) return;
    const q = this.queues.get(owner) ?? [];
    const request: Request = {
      start,
      signal,
      onAbort: () => {
        const i = q.indexOf(request);
        if (i < 0) return;
        q.splice(i, 1);
        if (!q.length) this.queues.delete(owner);
      },
    };
    signal.addEventListener('abort', request.onAbort, { once: true });
    q.push(request);
    this.queues.set(owner, q);
    this.drain();
  }

  /** Cancelled waiters are removed synchronously. A running job retains its
   * ticket until cleanup finishes, including a child process exiting. */
  acquire(owner: string, signal: AbortSignal): Promise<Release> {
    signal.throwIfAborted();
    return new Promise<Release>((resolve, reject) => {
      const onAbort = () => reject(signal.reason);
      signal.addEventListener('abort', onAbort, { once: true });
      this.enqueue(owner, signal, (leave) => {
        signal.removeEventListener('abort', onAbort);
        resolve(leave);
      });
    });
  }

  async run<T>(owner: string, signal: AbortSignal, work: () => Promise<T>): Promise<T> {
    const release = await this.acquire(owner, signal);
    try {
      signal.throwIfAborted();
      return await work();
    } finally {
      release();
    }
  }

  drain() {
    if (this.draining) return;
    this.draining = true;
    try {
      while (this.queues.size && this.active < this.stats().limit) {
        const keys = this.queues.keys();
        const first = keys.next().value!;
        const owner = first === this.last && this.queues.size > 1 ? keys.next().value! : first;
        const q = this.queues.get(owner)!;
        const next = q.shift()!;
        this.queues.delete(owner);
        if (q.length) this.queues.set(owner, q);
        next.signal.removeEventListener('abort', next.onAbort);
        if (next.signal.aborted) continue;
        this.active++;
        this.last = owner;
        let held = true;
        const leave = () => {
          if (!held) return;
          held = false;
          this.active--;
          this.drain();
        };
        try {
          next.start(leave);
        } catch (err) {
          leave();
          throw err;
        }
      }
    } finally {
      this.draining = false;
    }
  }
}
