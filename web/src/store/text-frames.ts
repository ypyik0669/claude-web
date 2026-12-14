import type { Conversation, TextBlock, ThinkingBlock } from '@/model/conversation';

type Content = TextBlock | ThinkingBlock;
type Notify = () => void;
const listeners = new WeakMap<Content, Set<Notify>>();
const views = new WeakMap<Conversation, { visible: number; hidden: number }>();
const last = new WeakMap<Conversation, number>();

/** Each visible copy of one streaming block subscribes independently. A
 * conversation can be mounted in several tiles. No global object owns it. */
export function subscribeBlock(block: Content, listener: Notify) {
  let group = listeners.get(block);
  if (!group) listeners.set(block, (group = new Set()));
  group.add(listener);
  return () => {
    group.delete(listener);
  };
}

export function watchConversation(conv: Conversation, shown: boolean) {
  const state = views.get(conv) ?? { visible: 0, hidden: 0 };
  const field = shown ? 'visible' : 'hidden';
  state[field]++;
  views.set(conv, state);
  return () => {
    state[field]--;
  };
}

/** Return whether the entire store needs the frame too. Non-text events
 * and stream boundaries always propagate. Counters and other readers of
 * open[sessionId] catch up within a quarter second during pure text.
 * An explicit visible view takes priority over a background layout hint. */
export function drawFrame(conv: Conversation, block: Content | null, now?: number, background = false) {
  const state = views.get(conv);
  const group = block ? listeners.get(block) : undefined;
  const canSkip = block && (group?.size || ((background || state?.hidden) && !state?.visible));
  if (!canSkip || now === undefined || now - (last.get(conv) ?? -Infinity) >= 240 || now < (last.get(conv) ?? 0)) {
    if (now !== undefined) last.set(conv, now);
    return true;
  }
  if (group) for (const notify of group) notify();
  return false;
}
