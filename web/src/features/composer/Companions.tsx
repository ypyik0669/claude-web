import { memo, useLayoutEffect, useRef, useState, type CSSProperties } from 'react';
import type { RunnerState } from '@shared';
import { tr } from '@/i18n';
import { useStore } from '@/store';
import { Popover } from './Popover';
import { mountStage } from './companions/theatre';
import { company, type Friend, type Mood } from './companions/stage';
import { paint, drawToy, flank, headroom, sizeOf, toys, type Toy } from './companions/sprites';
import './companions/companions.css';

const names: Record<Friend, string> = {
  chan: tr('Claude Web 娘'), cat: tr('芋圆'), dragon: tr('白龙'), whale: tr('蓝鲸'),
  ember: tr('小焰'), sprout: tr('薄荷芽'), pixel: tr('点点'), chick: tr('蛋黄'),
  cowboy: tr('牛仔蟹'), shades: tr('墨镜蟹'), wizard: tr('巫师蟹'),
};
const props: Record<Toy, string> = {
  plant: tr('仙人掌'), lamp: tr('台灯'), candle: tr('蜡烛'), crystal: tr('水晶'), campfire: tr('篝火'),
  lantern: tr('灯笼'), stars: tr('星星罐'), coffee: tr('咖啡'), clock: tr('沙漏'), books: tr('书堆'), vinyl: tr('唱片'),
};
function ToyIcon({ toy }: { toy: Toy }) {
  return <canvas aria-hidden width={14} height={16} ref={canvas => drawToy(canvas, toy)} />;
}
function Portrait({ id }: { id: Friend }) {
  const { width, height } = sizeOf(id);
  return <canvas aria-hidden className="cw-mini" width={width + flank * 2} height={height + headroom} ref={el => {
    if (el) paint(el, { id, pose:'idle', start:0, end:0, face:-1, held:false, flying:false }, 0, 'idle', true);
  }} />;
}
const commands = {
  tower: tr('叠罗汉'), reset: tr('回到原位'), sleep: tr('打个盹'), snack: tr('甜甜圈'), coffee: tr('咖啡'),
};

function Company({ compact, solo, mood, tuning }: { compact: boolean; solo: boolean; mood: Mood; tuning: string }) {
  const root = useRef<HTMLDivElement>(null);
  const team = useRef<ReturnType<typeof mountStage> | null>(null);
  const menu = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const hidden = useStore(s => s.settings['ui.companions.hidden']);
  const scene = useStore(s => s.settings['ui.companions.toy']);
  const toy = toys.find(item => item === scene) ?? 'plant';
  const crew = useStore(s => s.settings['ui.companions.crew']);
  const { classic, roster, off, cast } = company(crew, hidden, solo);
  const key = cast.join('.');
  const lastTuning = useRef(tuning);

  useLayoutEffect(() => {
    const troupe = mountStage(root.current!, mood);
    team.current = troupe;
    return () => { troupe.dispose(); team.current = null; };
  }, [key]);
  useLayoutEffect(() => { team.current?.mood(mood); }, [mood]);
  useLayoutEffect(() => {
    if (lastTuning.current !== tuning) { lastTuning.current = tuning; team.current?.show('tune'); }
  }, [tuning]);
  const set = (k: string, v: unknown) => {
    const store = useStore.getState();
    void store.setSetting(k, v).catch(e => store.toast(e.message));
  };
  const close = (focus: boolean) => { setOpen(false); if (focus) menu.current?.focus({ preventScroll: true }); };
  const label = tr('输入框小伙伴');
  const help = tr('拖到伙伴头上叠起，甩开可以抛出。长按摸头，右键喂甜甜圈，按住 Alt 点击喂咖啡。');
  return <>
    <div ref={root} className="cw-friends" data-crew={classic ? 'classic' : 'studio'} data-mood={mood} data-compact={compact || undefined} data-solo={solo || undefined} role="group" aria-label={label}>
      {cast.map(id => {
        const { width, height } = sizeOf(id);
        const name = tr('和{name}打招呼', { name: names[id] });
        return <button key={id} type="button" className="cw-friend" data-friend={id} title={names[id] + ' · ' + help} aria-label={name}
          style={{ '--sprite-w': width, '--sprite-h': height } as CSSProperties}
          onPointerDown={e => team.current?.down(e.nativeEvent, e.currentTarget)}
          onPointerMove={e => team.current?.move(e.nativeEvent, e.currentTarget)}
          onPointerUp={e => team.current?.up(e.nativeEvent, e.currentTarget)}
          onLostPointerCapture={() => team.current?.cancel()} onPointerCancel={() => team.current?.cancel()}
          onPointerEnter={e => e.pointerType === 'mouse' && team.current?.look(e.currentTarget, e.clientX)}
          onClick={e => { e.stopPropagation(); team.current?.click(e.currentTarget, e.detail > 0); }}
          onContextMenu={e => { e.preventDefault(); e.stopPropagation(); team.current?.feed(e.currentTarget); }}
          onKeyDown={e => {
            if (e.key === 'Escape') team.current?.command('reset');
            else if (e.key === 'ArrowUp') team.current?.command('tower');
            else if (e.key === 'ArrowDown') team.current?.command('reset');
            else if (e.altKey && e.key === 'Enter') team.current?.feed(e.currentTarget, true);
            else return;
            e.preventDefault(); e.stopPropagation();
          }}>
          <span className="cw-body">
            <canvas width={width + 2 * flank} height={height + headroom} aria-hidden />
          </span>
        </button>;
      })}
    </div>
    {!solo && <button className="cw-shelf" type="button" aria-label={label} aria-expanded={open} aria-haspopup="dialog"
      title={label} ref={menu} onPointerDown={e => e.preventDefault()} onClick={e => { e.stopPropagation(); setOpen(v => !v); }}>
      <ToyIcon toy={toy} />
    </button>}
    {open && !solo && <Popover anchor={menu} onClose={close} className="cw-gallery" role="dialog" label={label} align="right">
      <div className="cw-lineup">
        <b>{label}</b>
        <div role="group" aria-label={tr('切换小队')}>
          <button type="button" data-mi aria-pressed={!classic} onClick={() => set('ui.companions.crew', 'studio')}>{tr('星火小队')}</button>
          <button type="button" data-mi aria-pressed={classic} onClick={() => set('ui.companions.crew', 'classic')}>{tr('螃蟹小队')}</button>
        </div>
      </div>
      <div className="cw-games">
        {Object.entries(commands).map(([cmd, text]) => <button key={cmd} type="button" data-mi
          disabled={cmd === 'tower' && cast.length < 2} onClick={() => {
            close(true);
            team.current?.command(cmd as keyof typeof commands);
          }}>{text}</button>)}
      </div>
      <div className="cw-roster" role="group" aria-label={tr('上场伙伴')}>
        {roster.filter(id => id !== 'chan').map(id => <button key={id} type="button" data-mi aria-pressed={!off.includes(id)}
          onClick={() => {
            if (crew == null) set('ui.companions.crew', classic ? 'classic' : 'studio');
            set('ui.companions.hidden', off.includes(id) ? off.filter(v => v !== id) : [...off, id]);
          }}>
          <Portrait id={id} />{names[id]}
        </button>)}
      </div>
      <div className="cw-props" role="group" aria-label={tr('桌面摆件')}>
        {toys.map(t => <button key={t} type="button" data-mi aria-pressed={t === toy} aria-label={props[t]} title={props[t]}
          onClick={() => { set('ui.companions.toy', t); team.current?.show('star'); }}><ToyIcon toy={t} /></button>)}
      </div>
      <p>{help}</p>
    </Popover>}
  </>;
}

export const Companions = memo(function Companions({ state, tuning }: { state?: RunnerState | 'history'; tuning: string }) {
  const setting = useStore(s => s.settings['ui.companions']);
  const mobile = useStore(s => s.mobile);
  if (setting === 'off') return null;
  const compact = setting !== 'team' && !!state;
  const mood = state === 'running' || state === 'starting' ? 'working' : state === 'waiting' || state === 'error' ? state : 'idle';
  return <Company compact={compact} solo={(compact && mobile) || setting === 'solo'} mood={mood} tuning={tuning} />;
});
