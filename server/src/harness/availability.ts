import { setTimeout as sleep } from 'node:timers/promises';
import { HostFault } from './common.js';
import { ExecutionSlots } from './slots.js';
import { tr } from '../i18n/index.js';

/** A pause is safe only for a model call. Never replay a write or verification
 * to recover a model connection. No provider diagnostics are kept. */
export class ModelUnavailable extends HostFault {
  constructor(
    message: string,
    transient = false,
    readonly waitMs?: number,
  ) {
    super(message, undefined, transient);
  }
}

/** Retry-After can be delta-seconds or an HTTP date. An unreasonably distant
 * deadline should yield a resumable error, not a long-lived timer. */
export function retryAfter(value: string | null, now = Date.now()) {
  const raw = value?.trim();
  if (!raw) return;
  if (/^\d+$/.test(raw)) return Math.min(2 ** 31, Number(raw) * 1000);
  if (!/^[A-Za-z]/.test(raw)) return;
  const time = Date.parse(raw);
  return Number.isFinite(time) ? Math.max(0, time - now) : undefined;
}

class Lane {
  limit = 2;
  streak = 0;
  coolUntil = 0;
  failures = 0;
  slots = new ExecutionSlots(() => this.limit);
}

/** Sessions and room speakers share feedback for one configured provider.
 * No credentials, prompts, timers or tasks survive an idle period here.
 * Healthy providers run in parallel. An overload temporarily serializes
 * this provider, with no change to permissions, pins or other providers. */
export class ModelAvailability {
  private lanes = new Map<string, Lane>();
  private lane(id: string) {
    const active = this.lanes.get(id);
    if (active) {
      this.lanes.delete(id);
      this.lanes.set(id, active);
      return active;
    }
    if (this.lanes.size >= 128) {
      for (const [old, lane] of this.lanes) {
        const s = lane.slots.stats();
        if (!s.active && !s.queued && lane.coolUntil <= Date.now()) {
          this.lanes.delete(old);
          break;
        }
      }
    }
    const lane = new Lane();
    this.lanes.set(id, lane);
    return lane;
  }
  async run<T>(providerId: string, owner: string, signal: AbortSignal, work: () => Promise<T>) {
    signal.throwIfAborted();
    const lane = this.lane(providerId);
    return lane.slots.run(owner, signal, async () => {
      for (;;) {
        const wait = lane.coolUntil - Date.now();
        if (wait <= 0) break;
        if (wait > 30_000) throw new ModelUnavailable(tr('模型正在限流，请稍后继续'));
        await sleep(wait, undefined, { signal });
      }
      signal.throwIfAborted();
      const start = Date.now();
      try {
        const result = await work();
        if (lane.coolUntil <= Date.now()) {
          lane.failures = 0;
          if (Date.now() - start > 30_000) {
            lane.limit = 1;
            lane.streak = 0;
          } else if (++lane.streak === 4) {
            lane.limit = Math.min(4, lane.limit + 1);
            lane.streak = 0;
          }
        }
        return result;
      } catch (e) {
        if (e instanceof ModelUnavailable && !signal.aborted) {
          lane.limit = 1;
          lane.streak = 0;
          const fallback = 1000 * 2 ** Math.min(lane.failures++, 4);
          lane.coolUntil = Math.max(lane.coolUntil, Date.now() + Math.max(800, e.waitMs ?? fallback));
        }
        throw e;
      }
    });
  }
}
