import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs/promises';
import { EventEmitter } from 'node:events';
import { ExecutionSlots } from '../harness/slots.js';
import { directModels, type ModelPort } from '../harness/model.js';
import { BotService } from './service.js';
import { parseSpeech } from './room-model.js';
import { localSpeaker, type LocalLookup } from './room-local.js';
import { threadPrompt } from './thread.js';
import { buildPrompt } from './pipeline.js';
import type { BotRoom, BotStatus, OpenSessionParams } from '../protocol.js';

describe('team chats with a real scheduler and a local, deterministic driver', () => {
  let root: string, svc: BotService, bots: BotStatus[], room: BotRoom, concurrency = 2;
  let prompts: { botId: string; text: string; params: OpenSessionParams }[];
  let live = 0, peak = 0;
  let local: LocalLookup | undefined;
  let api: ModelPort | undefined;
  const capacity = new ExecutionSlots(() => 1);
  const pushed: any[] = [];
  const interrupt = vi.fn();
  let respond: (id: string, text: string) => { text?: string; to?: string[]; note?: string; hang?: boolean };
  function makeService() {
    const s = new BotService({
      dataDir: root, meta: { settings: () => ({ 'bots.concurrency': concurrency }) },
      memory: { search: () => { throw new Error('no access to private memory'); } } as any,
      localSpeaker: (id, model) => local?.(id, model),
      discussionModels: api, discussionSlots: capacity,
      ledger: { rowsFor: async () => [{ costUsd: .15 }] } as any,
      pool: {
        get: () => undefined,
        open(params) {
          const runner: any = new EventEmitter();
          const id = params.botId!;
          live++; peak = Math.max(live, peak);
          runner.sessionId = 's' + prompts.length; runner.state = 'idle'; runner.info = { agent: 'claude' };
          runner.gated = params.gated; runner.botRole = params.botRole;
          runner.send = (text: string) => {
            prompts.push({ botId: id, text, params });
            const r = respond(id, text);
            if (r.hang) return;
            const tag = text.match(/Format: <(cw-team-[a-f0-9]+)>/)?.[1];
            const result = (r.text ?? (text.includes('Now chair') ? 'Decision by ' : 'from ') + id) + '\n<' + tag + '>' + JSON.stringify({ to: r.to ?? [], note: r.note ?? '' }) + '</' + tag + '>';
            // Include a short async reply to exercise the concurrency limit.
            setTimeout(() => runner.emit('message', { type: 'result', result }), 5);
          };
          runner.interrupt = async () => interrupt();
          runner.close = async () => { live--; runner.state = 'closed'; };
          return runner;
        },
      },
    });
    s.on('room', (e) => pushed.push(e));
    return s;
  }
  beforeEach(async () => {
    api = undefined; local = undefined; prompts = []; live = 0; peak = 0; concurrency = 2; pushed.length = 0; interrupt.mockClear();
    respond = () => ({});
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'cw-teams-'));
    svc = makeService();
    await svc.start();
    bots = [];
    for (const name of ['North', 'East', 'West']) {
      bots.push(await svc.create({ name, persona: 'voice-' + name, charter: { role: 'job-' + name, sources: [] }, tier: 'cheap', model: 'model-' + name,
        providerId: 'api-' + name, cwd: root, budget: {}, policy: { rules: [] }, routines: [], outputs: [] }));
    }
    room = await svc.rooms.save({ name: 'Bench', lead: bots[0].id, members: bots.map((b) => b.id) });
  });
  afterEach(async () => {
    await svc.shutdown();
    await fs.rm(root, { recursive: true, force: true });
  });
  const finished = async () => { await svc.rooms.settled(); return svc.rooms.get(room.id); };

  it('cancels a discussion queued behind another graph without a model request or stuck slot',async()=>{
    const release=await capacity.acquire('graph-1',new AbortController().signal);
    try {
      await svc.rooms.save({...room,apiOnly:true},room.id,room.revision);
      await svc.rooms.send(room.id,{mode:'roundtable',to:[],text:'Wait for the graph.'});
      await vi.waitFor(()=>expect(capacity.stats().queued).toBe(2));
      await svc.rooms.stop(room.id);
      await finished();
      expect(prompts).toHaveLength(0);
      expect(capacity.stats()).toMatchObject({active:1,queued:0});
    }finally{release();}
  });

  it('runs API-only speakers with isolated identities and measured usage without any account or CLI fallback',async()=>{
    const [a,b,c]=room.members;
    const endpoints=bots.slice(0,2).map((bot,i)=>({id:bot.providerId!,type:'openai' as const,name:'remote',
      baseUrl:'https://example.org',apiKey:'test-only-'+i,createdAt:42,defaultModel:bot.model!}));
    const sent:{model:string;key:string;prompt:string}[]=[];
    const bills:string[]=[];
    api=directModels({list:()=>endpoints,member:id=>endpoints.find(p=>p.id===id)??null},r=>bills.push(r.sessionId),async(_,options)=>{
      const body=JSON.parse(String(options?.body));
      expect(body.tools).toBeUndefined();
      const prompt=body.messages[1].content;
      const tag=prompt.match(/<((?:cw-team-)[a-f0-9]+)>/)[1];
      const model=body.model;
      sent.push({model,key:body.prompt_cache_key,prompt});
      const text='Public '+model+' '+sent.length+'\n<'+tag+'>'+JSON.stringify({note:'private-'+model,to:sent.length===1?['P2']:[]})+'</'+tag+'>';
      return Response.json({choices:[{message:{content:text},finish_reason:'stop'}],usage:{prompt_tokens:150,prompt_tokens_details:{cached_tokens:96},completion_tokens:8}});
    });
    await expect(svc.rooms.save({...room,apiOnly:'yes' as any},room.id,room.revision)).rejects.toThrow();
    await expect(svc.rooms.save({...room,apiOnly:true},room.id)).rejects.toThrow();
    const saved=await svc.rooms.save({...room,apiOnly:true},room.id,room.revision);
    const {apiOnly,...rest}=saved;
    expect(apiOnly).toBe(true);
    expect((await svc.rooms.save(rest,room.id,saved.revision)).apiOnly).toBe(true);
    await svc.shutdown();
    svc = makeService(); await svc.start();
    expect((await svc.rooms.get(room.id)).apiOnly).toBe(true);
    await svc.rooms.send(room.id,{mode:'relay',to:[a],text:'Check the proposed change together.'});
    const first=await finished();
    expect(first.messages[1].to).toEqual([b]);
    expect(first.messages[1].usage).toMatchObject({tokens:158,inputTokens:150,cacheRead:96,model:'model-North'});
    expect(sent.map(s=>s.model)).toEqual(['model-North','model-East','model-North']);
    expect(sent[0].key).toEqual(sent[2].key);
    expect(sent[1].key).not.toEqual(sent[0].key);
    expect(sent[1].prompt).toContain('voice-East');
    expect(sent[1].prompt).not.toMatch(/voice-North|private-model-North/);
    expect(sent[2].prompt).toContain('private-model-North');
    expect(sent[2].prompt).not.toMatch(/private-model-East/);
    expect(new Set(bills).size).toBe(3);
    expect(JSON.stringify([first,pushed])).not.toMatch(/private-model-|voice-|test-only-|cw-team-/);
    await svc.rooms.send(room.id,{mode:'direct',to:[c],text:'Unconfigured member'});
    const last=await finished();
    expect(last.messages.some(m=>m.kind==='error'&&m.from===c)).toBe(true);
    expect(sent).toHaveLength(3);
    expect(prompts).toHaveLength(0);
    expect(peak).toBe(0);
    await svc.rooms.save({...last,apiOnly:false},room.id,last.revision);
    await svc.rooms.send(room.id,{mode:'direct',to:[b],text:'Back to regular mode'});
    await finished();
    expect(prompts).toHaveLength(1);
  });

  it('hands a task to peers, preserves parallel independent results and closes once as the chair', async () => {
    const [a, b, c] = room.members;
    respond = (id, text) => id === a && !text.includes('Now chair') ? { text: 'Please compare.', to: ['P2', 'P3'] } : { note: 'private-' + id };
    await svc.rooms.send(room.id, { mode: 'relay', text: 'Tradeoffs?', to: [] });
    const first = await finished();
    expect(first.messages.map((m) => m.kind)).toEqual(['user', 'reply', 'reply', 'reply', 'summary']);
    expect(first.messages[1].to).toEqual([b, c]);
    expect(first.messages[1].usage).toMatchObject({ model: 'model-North', costUsd: .15 });
    expect(first.messages[1].usage?.durationMs).toBeGreaterThan(0);
    expect(first.messages[2].replyTo).toEqual([first.messages[1].id]);
    const east = prompts.find((p) => p.botId === b)!;
    const west = prompts.find((p) => p.botId === c)!;
    expect(east.text).toContain('Please compare.');
    expect(west.text).not.toContain('from ' + b);
    expect(prompts.at(-1)?.text).toContain('from ' + c);
    expect(prompts.at(-1)?.botId).toBe(a);
    expect(peak).toBe(2);
    expect(live).toBe(0);
    expect(svc.get(a).todayUsd).toBeCloseTo(.30);
    expect(svc.inboxList()).toEqual([]);
    expect(JSON.stringify([first, pushed])).not.toMatch(/private-|cw-team-/);
    expect(east.text).toContain('voice-East');
    expect(east.text).not.toContain('voice-North');
    expect(east.params).toMatchObject({ model: 'model-East', providerId: 'api-East', gated: true, botRole: 'room', features: { chatOnly: true } });
    expect(east.params.sessionId).toBeUndefined();
    expect(east.params.cwd).not.toBe(root);
    await svc.shutdown();
    svc = makeService(); await svc.start();
    expect((await svc.rooms.list())[0].name).toBe('Bench');
    await svc.rooms.send(room.id, { mode: 'direct', text: 'Follow-up', to: [b] });
    const latest = await finished();
    expect(latest.messages).toHaveLength(first.messages.length + 2);
    expect(prompts[4].text).toContain('private-' + b);
    expect(prompts[4].text).not.toContain('private-' + c);
    expect(prompts[4].text).toContain('from ' + c);
  });

  it('keeps a local voice and its notes in its own room while sharing one relay with CLI peers', async () => {
    const [a, b, c] = room.members;
    const record = vi.fn();
    const turns: string[] = [];
    local = (id, model) => id === 'api-North' ? localSpeaker({
      id, type: 'openai', name: 'Local speaker', baseUrl: 'http://localhost:8223', apiKey: 'key', createdAt: 0,
    }, model, () => 'fixture', record, async (_url, init) => {
      const { messages } = JSON.parse(String(init?.body));
      const key = /"key":"(cw-team-[a-f0-9]+)"/.exec(messages[0].content)?.[1];
      turns.push(messages.map((m: { content: string }) => m.content).join('\n'));
      const say = turns.length === 1 ? 'Please review.' : 'A local answer.';
      return Response.json({ choices: [{ message: { content: JSON.stringify({ key, say, to: ['P2', 'P3'], note: 'local-note-North' }) } }] });
    }) : undefined;
    respond = (id) => ({ text: 'Observations: ' + id, note: 'cli-only' });
    await svc.rooms.send(room.id, { mode: 'relay', text: 'CPU from 8.2% to 2.4%. Please review.', to: [] });
    const first = await finished();
    expect(first.messages[1]).toMatchObject({ from: a, to: [b, c], text: 'Please review.' });
    expect(first.messages.at(-1)).toMatchObject({ from: a, kind: 'summary', text: 'A local answer.' });
    expect(turns[1]).toContain('local-note-North');
    expect(turns[1]).not.toContain('Please review."],[');
    expect(turns[1]).toContain('Observations: ' + b);
    expect(turns.join(' ')).not.toMatch(/voice-(?:East|West)|cli-only/);
    expect(prompts.map((x) => x.botId).sort()).toEqual([b, c].sort());
    expect(JSON.stringify(prompts)).not.toMatch(/local-note|voice-North/);
    expect(JSON.stringify(pushed)).not.toMatch(/local-note|cli-only|cw-team-|private role/);
    const next = await svc.rooms.save({ name: 'Other', members: [a, b], lead: b });
    await svc.rooms.send(next.id, { mode: 'direct', text: 'What next?', to: [a] });
    await finished();
    expect(turns[2]).not.toMatch(/local-note|Observations/);
    expect(record).toHaveBeenCalledTimes(3);
    expect(svc.get(a).todayUsd).toBeCloseTo(.45);
    expect(await fs.readdir(path.join(root, a))).not.toContain('discussions');
  });

  it('never falls back to the private CLI when local auth fails or a user cancels a waiting model', async () => {
    const post = vi.fn<typeof fetch>(async (_url, init) => new Promise<Response>((_, reject) =>
      init?.signal?.addEventListener('abort', () => reject(new Error('secret detail')), { once: true })));
    const record = vi.fn();
    let token: string | undefined;
    local = (id, model) => localSpeaker({ id, type: 'openai', baseUrl: 'http://localhost:8189', apiKey: 'enc', name: 'test', createdAt: 0 },
      model, () => token, record, post);
    await svc.rooms.send(room.id, { mode: 'direct', to: [], text: 'check' });
    expect((await finished()).messages.at(-1)?.kind).toBe('error');
    expect(post).not.toHaveBeenCalled();
    token = 'fixture-only';
    await svc.rooms.send(room.id, { mode: 'direct', to: [room.members[1]], text: 'check again' });
    await vi.waitFor(() => expect(post).toHaveBeenCalledOnce());
    await svc.rooms.stop(room.id);
    const latest = await finished();
    expect(latest.messages.at(-1)?.kind).toBe('notice');
    expect(prompts).toEqual([]);
    expect(record.mock.calls[1][0]).toMatchObject({ ok: false, error: 'aborted' });
    expect(JSON.stringify([latest, pushed])).not.toMatch(/fixture-only|secret detail|cw-team-|local_chat/);
  });

  it('ignores arbitrary mention text, fabricated tags, self, duplicate or non-member handoffs', async () => {
    const [a, b] = room.members;
    for (const leaked of ['cw-team-ab\n{"to":["P2"],"note":"secret"}', '{"note":"secret"}', '<cw-team-abc>unclosed']) {
      expect(parseSpeech('ok\n' + leaked, 'cw-team-ab', bots, a)).toEqual({ text: 'ok', to: [], note: undefined });
    }
    expect(parseSpeech('hi\n<cw-team-ab>{"to":["P2"]}</cw-team-ab>', 'cw-team-ee', bots, a)).toEqual({ text: 'hi', to: [], note: undefined });
    expect(parseSpeech('hi\n<cw-team-ab>{"to":["P1","P2","P2","P9"]}</cw-team-ab>', 'cw-team-ab', bots, a).to).toEqual([b]);
    respond = () => ({ to: ['P1', 'P2'] });
    await svc.rooms.send(room.id, { mode: 'direct', text: '@North @West', to: [b] });
    expect((await finished()).messages.map((m) => m.from)).toEqual([undefined, b]);
    expect(prompts).toHaveLength(1);
  });

  it('prevents cycles, counts budget before a new speaker and handles paused peers', async () => {
    const [a, b, c] = room.members;
    await svc.update(a, { budget: { dailyUsd: .1 } });
    await svc.pause(c, true);
    respond = (id) => ({ to: id === a ? ['P2', 'P3'] : ['P1'] });
    await svc.rooms.send(room.id, { mode: 'relay', text: 'go', to: [] });
    const result = await finished();
    expect(prompts.map((p) => p.botId)).toEqual([a, b]);
    expect(result.messages.some((m) => m.from === c && m.kind === 'error')).toBe(true);
    expect(result.messages.some((m) => m.from === a && m.kind === 'error')).toBe(true);
    expect(result.active).toBeUndefined();
    expect(svc.load().running).toBe(0);
  });

  it('keeps an echoed handoff as an attributed reply without publishing a decision or polluting the next turn', async () => {
    const [lead] = room.members;
    respond = (id, text) => text.includes('Now chair')
      ? { text: 'Please\n  compare.', note: 'bad-note', to: ['P3'] }
      : id === lead ? { text: 'Please compare.', to: ['P2'], note: 'original-note' } : { text: 'Try toggling one option.' };
    await svc.rooms.send(room.id, { mode: 'relay', text: 'Tradeoffs?', to: [] });
    const end = await finished();
    expect(end.messages.map((m) => m.kind)).toEqual(['user', 'reply', 'reply', 'reply']);
    expect(end.messages[3]).toMatchObject({ from: lead, repeatOf: end.messages[1].id, usage: { costUsd: .15 } });
    expect(end.messages[3].to).toBeUndefined();
    expect(prompts).toHaveLength(3);
    await svc.rooms.send(room.id, { mode: 'direct', text: 'What next?', to: [lead] });
    await finished();
    expect(prompts[3].text).toContain('original-note');
    expect(prompts[3].text).not.toMatch(/bad-note|Please\\n/);
  });

  it('keeps matching independent votes, but distinguishes a closing echo of the human question', async () => {
    respond = (_id, text) => ({ text: text.includes('Now chair') ? 'Ship?' : 'No' });
    await svc.rooms.send(room.id, { mode: 'roundtable', text: 'Ship?', to: [] });
    const end = await finished();
    expect(end.messages.slice(1, 4).every((m) => m.kind === 'reply' && m.text === 'No' && !m.repeatOf)).toBe(true);
    expect(end.messages.at(-1)).toMatchObject({ kind: 'reply', repeatOf: end.messages[0].id });
  });

  it('caps recursive invitations and adds at most one chair summary', async () => {
    respond = (id) => ({ to: id === room.lead ? ['P2', 'P3'] : ['P1', id === bots[1].id ? 'P3' : 'P2'] });
    await svc.rooms.send(room.id, { mode: 'relay', text: 'debate', to: [] });
    const result = await finished();
    expect(prompts.length).toBeLessThanOrEqual(6);
    expect(result.messages.filter((m) => m.kind === 'summary')).toHaveLength(1);
    expect(result.messages.length).toBeLessThanOrEqual(8);
    expect(result.active).toBeUndefined();
  });

  it.each(['room', 'all', 'bot'])('cancels active and queued speakers on a %s stop', async (kind) => {
    concurrency = 1;
    respond = () => ({ hang: true });
    await svc.rooms.send(room.id, { mode: 'roundtable', text: 'go', to: [] });
    await vi.waitFor(() => expect(prompts.length).toBe(1));
    expect(svc.load().queued).toBe(2);
    await expect(svc.rooms.send(room.id, { mode: 'relay', text: 'second', to: [] })).rejects.toThrow();
    await expect(svc.rooms.remove(room.id)).rejects.toThrow();
    if (kind === 'room') await svc.rooms.stop(room.id);
    if (kind === 'all') await svc.stopAll();
    if (kind === 'bot') await svc.stopBot(room.lead);
    const result = await finished();
    expect(result.messages.map((m) => m.kind)).toEqual(['user', 'notice']);
    expect(prompts.length).toBe(1);
    expect(svc.load()).toMatchObject({ running: 0, queued: 0 });
    expect(interrupt).toHaveBeenCalledOnce();
    expect(svc.get(prompts[0].botId).error).toBeUndefined();
    expect(svc.get(prompts[0].botId).todayUsd).toBeCloseTo(.15);
    expect(live).toBe(0);
  });

  it('keeps an agreed goal beyond the recent transcript and rejects an overwrite from an old editor', async () => {
    const changed = await svc.rooms.save({ ...room, brief: 'Record peak RSS.' }, room.id, room.revision);
    await expect(svc.rooms.save({ ...room, brief: 'stale' }, room.id, room.revision)).rejects.toThrow();
    expect(changed.brief).toBe('Record peak RSS.');
    await svc.rooms.send(room.id, { mode: 'direct', text: 'What next?', to: [] });
    expect((await finished()).brief).toEqual(changed.brief);
    expect(prompts.at(-1)?.text).toContain(changed.brief);
  });

  it('keeps raw driver diagnostics out of the public conversation', async () => {
    respond = () => { throw new Error('private-debug-info-do-not-expose'); };
    await svc.rooms.send(room.id, { mode: 'direct', text: 'Question', to: [] });
    const end = await finished();
    expect(end.messages.at(-1)?.kind).toBe('error');
    expect(JSON.stringify([end, pushed])).not.toContain('private-debug-info');
  });

  it('only quotes a public message from the same room and clears notes upon removal', async () => {
    const [a, b, c] = room.members;
    respond = () => ({ text: 'The baseline comes first.', note: 'old private note' });
    await svc.rooms.send(room.id, { mode: 'direct', text: 'What?', to: [b] });
    const ref = (await finished()).messages[1].id;
    await expect(svc.rooms.send(room.id, { mode: 'direct', text: 'follow-up', to: [a], replyTo: 'other' })).rejects.toThrow();
    await svc.rooms.save({ ...room, members: [a, c] }, room.id);
    await svc.rooms.save(room, room.id);
    await svc.rooms.send(room.id, { mode: 'direct', text: 'Why?', to: [b], replyTo: ref });
    const result = await finished();
    expect(result.messages[2].replyTo).toEqual([ref]);
    expect(prompts[1].text).toContain('"replyTo":{"author":"East","text":"The baseline comes first."}');
    expect(prompts[1].text).not.toContain('old private note');
  });

  it('clears only selected notes at the edited revision and never leaks note contents', async () => {
    const [a, b, c] = room.members;
    respond = (id) => ({ text: 'Public ' + id, note: 'secret-' + id });
    await svc.rooms.send(room.id, { mode: 'direct', text: 'First', to: [b, c] });
    const before = await finished();
    expect(before.noteOwners).toEqual([b, c]);
    await svc.rooms.send(room.id, { mode: 'direct', text: 'Second', to: [b] });
    const fresh = await finished();
    await expect(svc.rooms.save(room, room.id, before.revision, [b])).rejects.toThrow();
    await expect(svc.rooms.save(room, room.id, undefined, [b])).rejects.toThrow();
    await expect(svc.rooms.save(room, room.id, fresh.revision, ['another-room'])).rejects.toThrow();
    await expect(svc.rooms.save({ ...room, notesEnabled: false }, room.id, before.revision)).rejects.toThrow();
    const change = await svc.rooms.save({ ...room, brief: 'Keep this.' }, room.id, fresh.revision, [b]);
    expect(change.messages).toEqual(fresh.messages);
    expect(change.noteOwners).toEqual([c]);
    respond = () => ({ text: 'Public reply' });
    await svc.rooms.send(room.id, { mode: 'direct', text: 'Next', to: [a, b, c] });
    const end = await finished();
    for (const p of prompts.slice(-3)) {
      expect(p.text).not.toContain('secret-' + b);
      expect(p.text.includes('secret-' + c)).toBe(p.botId === c);
    }
    expect(JSON.stringify([before, change, end, pushed, await svc.rooms.list()])).not.toContain('secret-');
  });

  it('remembers an opt-out after pinning a goal and restarting, even when a model ignores it', async () => {
    const [a] = room.members;
    respond = () => ({ note: 'never restore me' });
    await svc.rooms.send(room.id, { mode: 'direct', text: 'First', to: [a] });
    const before = await finished();
    expect(before.noteOwners).toEqual([a]);
    const off = await svc.rooms.save({ ...room, notesEnabled: false }, room.id, before.revision);
    expect(off.noteOwners).toEqual([]);
    const { name, lead, members } = off;
    const pinned = await svc.rooms.save({ name, lead, members, brief: 'Pinned.' }, room.id, off.revision);
    expect(pinned.notesEnabled).toBe(false);
    await svc.rooms.send(room.id, { mode: 'direct', text: 'Second', to: [a] });
    expect((await finished()).noteOwners).toEqual([]);
    expect(prompts[1].text).toContain('Notes are disabled');
    expect(prompts[1].text).not.toContain('never restore me');
    await svc.shutdown();
    svc = makeService(); await svc.start();
    const restored = await svc.rooms.get(room.id);
    expect(restored).toMatchObject({ notesEnabled: false, noteOwners: [], brief: 'Pinned.' });
    const file = await fs.readFile(path.join(root, '.rooms', room.id + '.json'), 'utf8');
    expect(file).not.toContain('never restore me');
    await svc.rooms.save({ ...restored, notesEnabled: true }, room.id, restored.revision);
    await svc.rooms.send(room.id, { mode: 'direct', text: 'Third', to: [a] });
    expect((await finished()).noteOwners).toEqual([a]);
    expect(prompts[2].text).not.toContain('never restore me');
  });

  it('does not retry a failed chair or introduce a revision in a status-only event', async () => {
    await svc.pause(room.lead, true);
    await svc.rooms.send(room.id, { mode: 'roundtable', text: 'Review', to: [] });
    const result = await finished();
    expect(result.messages.map((m) => m.kind).sort()).toEqual(['error', 'reply', 'reply', 'user']);
    let rev = 0;
    for (const e of pushed) {
      if (e.room.revision > rev) expect(Array.isArray(e.added)).toBe(true);
      rev = e.room.revision;
    }
  });

  it('validates room membership, path and length, and removes only the room', async () => {
    const a = room.lead;
    await expect(svc.rooms.get('../../secret')).rejects.toThrow();
    await expect(svc.rooms.save({ ...room, members: [a, a] })).rejects.toThrow();
    await expect(svc.rooms.send(room.id, { mode: 'direct', text: 'go', to: ['manager'] })).rejects.toThrow();
    await expect(svc.rooms.send(room.id, { mode: 'relay', text: 'x'.repeat(12001), to: [] })).rejects.toThrow();
    await expect(svc.update(a, { persona: 'x'.repeat(1601) })).rejects.toThrow();
    expect(threadPrompt(bots[0])).toContain('voice-North');
    expect(buildPrompt(bots[0], { name: 'r', prompt: 'p' } as any, {}, [], 'test')).toContain('voice-North');
    await svc.rooms.remove(room.id);
    expect(await svc.rooms.list()).toEqual([]);
    expect(svc.get(a).persona).toBe('voice-North');
  });
});
