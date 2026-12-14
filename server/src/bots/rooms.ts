import { randomBytes } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { atomicWrite } from '../agent-config/backup.js';
import { tr } from '../i18n/index.js';
import type { Bot, BotRoom, BotRoomDraft, BotRoomMessage, BotRoomSend, BotRoomSummary } from '../protocol.js';
import { MAX_MESSAGES, MAX_SPEAKERS, MAX_WAVES, parseSpeech, planRound, publicTranscript, roomDraft, roomPrompt } from './room-model.js';
import { localSpeech } from './room-speech.js';
import type { RoomAnswer, RoomTask } from './room-turn.js';

interface RoomsDeps {
  root: string; bot: (id: string) => Bot | undefined;
  acting(): Promise<void>; holding(): boolean;
  speak(task: RoomTask, signal: AbortSignal): Promise<RoomAnswer>;
  changed(id: string, room: BotRoomSummary | null, added?: BotRoomMessage[]): void;
}
interface Stored extends BotRoomDraft {
  id: string; revision: number; updatedAt: number; messages: BotRoomMessage[];
  // Never spread this record onto the wire. Notes are private to a member in this room.
  notes: Record<string, string>; openRound?: string;
}
type Status = NonNullable<BotRoomSummary['active']>;
interface Live {
  data: Stored; ctl: AbortController; status: Status; done: Promise<void>;
}
const unique = () => randomBytes(12).toString('hex');
const valid = (id: string) => typeof id === 'string' && /^[a-f0-9]{24}$/.test(id);
const normalize = (text: string) => text.trim().replace(/\s+/gu, ' ');
const missing = () => new Error(tr('没有这个群聊'));
const busy = () => new Error(tr('讨论还没结束，可以先停止本轮'));
const line = (round: string, kind: BotRoomMessage['kind'], text: string): BotRoomMessage => ({ id: unique(), at: Date.now(), round, kind, text });

/** Each room has a small durable shared log and per-member notes. Work never resumes automatically after a crash.
 * Serialize short file operations only; a model call doesn't hold the storage queue or block a stop. */
export class BotRooms {
  private live = new Map<string, Live>();
  private tail: Promise<unknown> = Promise.resolve();
  private root: string;
  constructor(private d: RoomsDeps) { this.root = path.join(d.root, '.rooms'); }

  private serial<T>(fn: () => Promise<T>) {
    const p = this.tail.then(fn);
    this.tail = p.catch(() => {});
    return p;
  }
  private file(id: string) {
    if (!valid(id)) throw missing();
    return path.join(this.root, id + '.json');
  }
  private async read(id: string): Promise<Stored> {
    const running = this.live.get(id);
    if (running) return running.data;
    const data = await fs.readFile(this.file(id), 'utf8').catch((e) => { if (e.code === 'ENOENT') throw missing(); throw e; });
    const room = JSON.parse(data) as Stored;
    if (room.id !== id || !Array.isArray(room.messages) || !Array.isArray(room.members)) throw missing();
    return room;
  }
  private summary(r: Stored): BotRoomSummary {
    const { id, name, brief, lead, members, updatedAt, revision } = r;
    const active = this.live.get(id)?.status;
    const notesEnabled = r.notesEnabled !== false;
    const noteOwners = notesEnabled ? members.filter((id) => !!r.notes[id]) : [];
    return { id, name, brief, lead, members, updatedAt, revision, notesEnabled, noteOwners, ...(r.apiOnly === true ? { apiOnly: true } : {}), last: r.messages.at(-1)?.text.slice(0, 100),
      ...(active ? { active: { ...active, speaking: [...active.speaking], waiting: [...active.waiting] } }
        : r.openRound ? { interrupted: true } : {}) };
  }
  private snapshot(r: Stored): BotRoom { return { ...this.summary(r), messages: [...r.messages] }; }
  private async persist(r: Stored, added: BotRoomMessage[] = []) {
    if (!this.d.holding()) throw new Error(tr('另一个 claude-web 正在值班，请在那边操作'));
    // The scheduler can announce a new speaker mid-write. Keep the previous revision visible until
    // the delta for this one is durable, or clients may accept a status first and skip its message.
    const next = { ...r, messages: [...r.messages, ...added].slice(-MAX_MESSAGES), revision: r.revision + 1, updatedAt: Date.now() };
    await atomicWrite(this.file(r.id), JSON.stringify(next), { mode: 0o600 });
    Object.assign(r, next);
    this.d.changed(r.id, this.summary(r), added);
  }

  list(): Promise<BotRoomSummary[]> {
    return this.serial(async () => {
      const names = await fs.readdir(this.root).catch((e) => { if (e.code === 'ENOENT') return []; throw e; });
      const out: BotRoomSummary[] = [];
      for (const name of names) {
        if (!name.endsWith('.json') || !valid(name.slice(0, -5))) continue;
        try { out.push(this.summary(await this.read(name.slice(0, -5)))); }
        catch (e) { console.warn('[bots] cannot read a room:', e); }
      }
      return out.sort((a, b) => b.updatedAt - a.updatedAt);
    });
  }
  get(id: string) { return this.serial(async () => this.snapshot(await this.read(id))); }

  save(draft: BotRoomDraft, id?: string, expectedRevision?: number, forgetNotes: string[] = []): Promise<BotRoom> {
    return this.serial(async () => {
      await this.d.acting();
      if (id !== undefined && this.live.has(id)) throw busy();
      const prev = id === undefined ? null : await this.read(id);
      if (!Array.isArray(forgetNotes) || forgetNotes.length > MAX_SPEAKERS ||
        forgetNotes.some((k) => typeof k !== 'string' || !prev?.members.includes(k))) throw new Error(tr('请检查群内笔记设置'));
      const clearing = forgetNotes.length > 0 || (draft?.notesEnabled === false && prev?.notesEnabled !== false);
      if (prev && (clearing || (draft?.apiOnly != null && !!prev.apiOnly !== draft.apiOnly) || expectedRevision !== undefined) && prev.revision !== expectedRevision) {
        throw new Error(tr('群聊已在别处更新。请重新打开群聊后再编辑。'));
      }
      const data = roomDraft(draft, this.d.bot);
      const notesEnabled = data.notesEnabled ?? prev?.notesEnabled ?? true;
      const notes = notesEnabled ? Object.fromEntries(Object.entries(prev?.notes ?? {})
        .filter(([k]) => data.members.includes(k) && !forgetNotes.includes(k))) : {};
      const r: Stored = { ...(prev ?? { id: unique(), updatedAt: 0, revision: 0, messages: [] }), ...data, notesEnabled, notes };
      await this.persist(r);
      return this.snapshot(r);
    });
  }
  remove(id: string) {
    return this.serial(async () => {
      await this.d.acting();
      if (this.live.has(id)) throw busy();
      await fs.unlink(this.file(id));
      this.d.changed(id, null);
    });
  }

  send(id: string, input: BotRoomSend): Promise<BotRoom> {
    return this.serial(async () => {
      await this.d.acting();
      if (this.live.has(id)) throw busy();
      const r = await this.read(id);
      const { mode, text, first, limit, replyTo } = planRound(r, input);
      const members = r.members.map(this.d.bot);
      if (members.some((m) => !m || m.hidden)) throw new Error(tr('有成员已退出，请先编辑群聊成员'));
      const round = unique();
      const user = { ...line(round, 'user', text), mode, to: first, replyTo: replyTo ? [replyTo] : undefined };
      const added = r.openRound ? [line(r.openRound, 'notice', tr('上一次讨论已中断')), user] : [user];
      const l: Live = { ctl: new AbortController(), data: r, done: Promise.resolve(),
        status: { round, mode, limit, count: 0, speaking: [], waiting: first } };
      r.openRound = round;
      this.live.set(id, l);
      try { await this.persist(r, added); }
      catch (e) { this.live.delete(id); throw e; }
      const next = this.snapshot(r);
      l.done = this.coordinate(l, members as Bot[], user).catch((e) => {
        console.warn('[bots] cannot finish discussion:', e);
        l.ctl.abort();
        this.live.delete(id);
        this.d.changed(id, this.summary(r));
      });
      return next;
    });
  }

  async stop(id: string) {
    const live = await this.serial(async () => this.live.get(id));
    if (live) { this.abort(live); await live.done; }
  }
  private abort(l: Live) {
    if (l.ctl.signal.aborted) return;
    l.status.stopping = true;
    l.ctl.abort();
    this.d.changed(l.data.id, this.summary(l.data));
  }
  stopFor(botId?: string) {
    for (const l of this.live.values()) if (!botId || l.data.members.includes(botId)) this.abort(l);
  }
  async settled() {
    await this.tail;
    await Promise.all([...this.live.values()].map((l) => l.done));
  }

  private async coordinate(l: Live, members: Bot[], user: BotRoomMessage) {
    const { data: r, status: s, ctl } = l;
    const { round, mode } = s;
    const notify = () => this.d.changed(r.id, this.summary(r));
    const speakers = new Set<string>();
    const failed = new Set<string>();
    const attempts = new Map<string, number>();
    const edges = new Set<string>();
    let limited = false;
    // Breadth-first over the actual handoffs. Each invitation carries the message that requested it. If two
    // peers ask the same member in one wave, one turn sees both requests. The chair has one reserved closing turn.
    const wave = async (targets: Map<string, BotRoomMessage[]>, depth: number, summary: boolean) => {
      const transcript = publicTranscript(r.messages, round, mode === 'roundtable' && !summary);
      const next = new Map<string, BotRoomMessage[]>();
      const canInvite = !summary && mode === 'relay' && depth + 1 < MAX_WAVES && s.count + targets.size < MAX_SPEAKERS;
      s.waiting = [...targets.keys()];
      s.count += targets.size;
      notify();
      for (const id of targets.keys()) attempts.set(id, (attempts.get(id) ?? 0) + 1);
      await Promise.all([...targets].map(async ([id, refs]) => {
        if (ctl.signal.aborted) return;
        const tag = 'cw-team-' + unique();
        const member = members.find((m) => m.id === id)!;
        const referrers = summary ? [] : refs.map((m) => m.name).filter((v): v is string => !!v);
        const speaker = (bot: Bot) => ({ bot, room: r, members, note: r.notesEnabled === false ? undefined : r.notes[id], tag, transcript, question: user.text, referrers, summary, canInvite, roundtable: mode === 'roundtable' });
        const result = await this.d.speak({
          roomId: r.id, botId: id, apiOnly: r.apiOnly === true,
          started() {
            s.waiting = s.waiting.filter((k) => k !== id);
            s.speaking.push(id);
            notify();
          },
          prompt: (bot) => roomPrompt(speaker(bot)),
          local: (bot) => localSpeech(speaker(bot)),
        }, ctl.signal);
        await this.serial(async () => {
          s.waiting = s.waiting.filter((k) => k !== id);
          s.speaking = s.speaking.filter((k) => k !== id);
          if (ctl.signal.aborted) return;
          const reply = parseSpeech(result.text ?? '', tag, members, id);
          // A closing call can echo the original assignment. Keep the real turn and its cost,
          // but never pin a repeated line as a decision or let it overwrite the chair's notes.
          const closing = summary && reply.text ? normalize(reply.text) : '';
          const repeat = closing ? [...refs, user].find((m) => normalize(m.text) === closing) : undefined;
          const answer: BotRoomMessage = {
            ...line(round, reply.text ? summary && !repeat ? 'summary' : 'reply' : 'error',
              reply.text || result.error || tr('没有收到有效回复，请检查模型来源和额度')),
            repeatOf: repeat?.id, from: id, name: member.name, replyTo: refs.map((m) => m.id), usage: result.usage,
          };
          if (!reply.text) failed.add(id);
          else {
            speakers.add(id);
            if (r.notesEnabled !== false && reply.note && !repeat) r.notes[id] = reply.note;
            if (canInvite) for (const to of reply.to) {
              const key = id + '>' + to;
              if (failed.has(to) || edges.has(key) || (attempts.get(to) ?? 0) >= 2 || (!next.has(to) && s.count + next.size >= MAX_SPEAKERS)) {
                limited = true; answer.skipped = true; continue;
              }
              edges.add(key);
              next.set(to, [...(next.get(to) ?? []), answer]);
              (answer.to ??= []).push(to);
            }
          }
          await this.persist(r, [answer]);
        });
      }));
      // A peer may have failed while an earlier reply in this same wave was being persisted.
      for (const id of failed) if (next.delete(id)) limited = true;
      return next;
    };
    let requests = new Map(s.waiting.map((id) => [id, [user]]));
    for (let depth = 0; depth < MAX_WAVES && requests.size && !ctl.signal.aborted; depth++) {
      requests = await wave(requests, depth, false);
    }
    if (!ctl.signal.aborted && mode !== 'direct' && !failed.has(r.lead) && speakers.size > 1 && s.count < s.limit) {
      const replies = r.messages.filter((m) => m.round === round && m.kind === 'reply');
      await wave(new Map([[r.lead, replies]]), MAX_WAVES, true);
    }
    await this.serial(async () => {
      this.live.delete(r.id);
      if (!this.d.holding()) return;
      delete r.openRound;
      const note = ctl.signal.aborted ? tr('讨论已停止') : limited ? tr('已跳过重复或超出本轮上限的邀请') : undefined;
      await this.persist(r, note ? [line(round, 'notice', note)] : []);
    });
  }
}
