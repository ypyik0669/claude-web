import { createHash } from 'node:crypto';
import type { HostUsage } from './types.js';

export class HostFault extends Error {
  constructor(
    message: string,
    readonly usage?: HostUsage,
    readonly transient = false,
  ) {
    super(message);
  }
}
/** An explicit output limit, never a timeout or inferred provider refusal.
 * No part of a truncated result is eligible for decoding or execution. */
export class OutputLimit extends HostFault {}
/** Completed text request where the entire measured output was reasoning
 * and the provider produced no visible content. Never contains that reasoning. */
export class ReasoningOnly extends HostFault {}
export const tokenCount = (u: HostUsage) => u.input + u.output + u.cacheRead + u.cacheWrite;
export const blankUsage = (unknown = false): HostUsage => ({
  input: 0,
  output: 0,
  cacheRead: 0,
  cacheWrite: 0,
  unknown,
  costUsd: 0,
  costUnknown: unknown,
});
export const digest = (text: string | Buffer) => createHash('sha256').update(text).digest('hex');
