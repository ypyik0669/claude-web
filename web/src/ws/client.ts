import type { ClientRequest, DisplayFrame, ServerEvent, WireDown, WireUp } from '@shared';
import { tunnelHost } from './tunnel';

type Listener = (e: ServerEvent) => void;

/**
 * The part of a WebSocket the client uses; the phone shell's TunnelSocket (./tunnel) fits it too.
 * `readyState` is a plain number here (the DOM types it 0 | 1 | 2 | 3, a TunnelSocket says number).
 */
export type WebSocketLike = Pick<WebSocket, 'send' | 'close' | 'onopen' | 'onclose' | 'onmessage'> & { readonly readyState: number };

/** WebSocket.OPEN, written out: a TunnelSocket and the node tests have no global WebSocket */
const OPEN = 1;

/** The computer's /ws on this page's own host, with the access token when there is one. */
function openWebSocket(): WebSocketLike {
  const proto = location.protocol === 'https:' ? 'wss' : 'ws';
  const token = authToken();
  return new WebSocket(`${proto}://${location.host}/ws?stream=display-v1&frames=1${token ? `&token=${encodeURIComponent(token)}` : ''}`);
}

export class WsClient {
  private ws: WebSocketLike | null = null;
  private seq = 0;
  private pending = new Map<string, { res: (v: unknown) => void; rej: (e: Error) => void }>();
  private listeners = new Set<Listener>();
  private backoff = 500;
  /** requests made while the socket was down; sent on (re)open. Their promises stay pending until then. */
  private queue: { id: string; raw: string }[] = [];
  connected = false;
  onStatus: ((c: boolean) => void) | null = null;

  /** `open` makes one socket per (re)connect: a WebSocket to this host by default, a tunnel stream in the phone shell */
  constructor(private readonly open: () => WebSocketLike = openWebSocket) {}

  connect() {
    // one socket at a time: a second connect() would orphan the current one (its close would no longer count)
    if (this.ws) return;
    let ws: WebSocketLike;
    try {
      ws = this.open();
    } catch {
      // a tunnel whose link is down may refuse at once: try again like after a close, don't end the loop
      this.retry();
      return;
    }
    this.ws = ws;
    let opened = false;
    const onOpen = () => {
      // once per socket, and only while it is the current one
      if (opened || this.ws !== ws) return;
      opened = true;
      this.connected = true;
      this.backoff = 500;
      this.onStatus?.(true);
      this.flush(ws);
    };
    const onClose = () => {
      // once per socket: a second close report must not start a second connection next to the new one
      if (this.ws !== ws) return;
      this.ws = null;
      this.connected = false;
      this.onStatus?.(false);
      // only fail what actually went out on this socket: a queued request was never sent, it is flushed on the
      // next open — rejecting it here as well would report a failure for a request the server then executes
      const queued = new Set(this.queue.map((q) => q.id));
      for (const [id, p] of this.pending) {
        if (queued.has(id)) continue;
        p.rej(new Error('connection closed'));
        this.pending.delete(id);
      }
      this.retry();
    };
    ws.onopen = onOpen;
    ws.onclose = onClose;
    ws.onmessage = (ev) => {
      if (this.ws !== ws) return; // a socket that is no longer current: its replies and events are stale
      const d: WireDown | DisplayFrame = JSON.parse(ev.data);
      if (d.type === 'reply') {
        const p = this.pending.get(d.reply.id);
        if (!p) return;
        this.pending.delete(d.reply.id);
        d.reply.ok ? p.res(d.reply.data) : p.rej(new Error(d.reply.error));
      } else if (d.type === 'display') {
        for (const event of d.events) {
          if (this.ws !== ws) return;
          // A bad listener must not discard another session's frame.
          try { for (const l of this.listeners) l(event); }
          catch (error) { queueMicrotask(() => { throw error; }); }
        }
      } else {
        for (const l of this.listeners) l(d.event);
      }
    };
    // a socket must report its open / close asynchronously (tunnel.ts); one that did so from inside open(),
    // before the handlers above existed, would otherwise sit here dead: never connected, or never reconnected
    if (ws.readyState === OPEN) onOpen();
    else if (ws.readyState > OPEN) onClose();
  }

  private retry() {
    setTimeout(() => this.connect(), this.backoff);
    this.backoff = Math.min(this.backoff * 2, 8000);
  }

  /**
   * Sends the queue in order on `ws` while it is the current, open socket. Each request leaves the queue before
   * its send(), so a close reported from inside send() treats it as sent and keeps the rest queued. A send() that
   * throws puts its request back at the front (unless that close has failed it already) and stops.
   */
  private flush(ws: WebSocketLike) {
    while (this.queue.length && this.ws === ws && ws.readyState === OPEN) {
      const item = this.queue.shift()!;
      try {
        ws.send(item.raw);
      } catch {
        if (this.pending.has(item.id)) this.queue.unshift(item);
        return;
      }
    }
  }

  request<T = unknown>(req: ClientRequest): Promise<T> {
    const id = String(++this.seq);
    const up: WireUp = { type: 'request', request: { id, req } };
    const raw = JSON.stringify(up);
    return new Promise<T>((res, rej) => {
      this.pending.set(id, { res: res as (v: unknown) => void, rej });
      // through the queue even when open: behind anything a failed send left there, never ahead of it
      this.queue.push({ id, raw });
      if (this.connected && this.ws) this.flush(this.ws);
    });
  }

  on(l: Listener) {
    this.listeners.add(l);
    return () => this.listeners.delete(l);
  }
}

/**
 * Access token: `?token=` on the page URL (desktop shell / dev) or the device token saved by the /pair page (phones).
 * Not used for the socket inside the phone shell: there the shell holds the device token and sends it when it opens
 * the stream (`CwTunnel.connect()` takes none).
 */
export function authToken(): string | null {
  // rendered outside a page (the markdown tests render to a string): no page URL, no token
  if (typeof location === 'undefined') return null;
  const q = new URLSearchParams(location.search).get('token');
  if (q) { try { localStorage.setItem('cw.token', q); } catch { /* private mode */ } return q; }
  try { return localStorage.getItem('cw.token'); } catch { return null; }
}

// inside the phone shell's iframe every (re)connect is a stream over the shell's tunnel; otherwise a WebSocket
const tunnel = tunnelHost();
export const ws = new WsClient(tunnel ? () => tunnel.connect() : undefined);
