// One picker for a single frame or a recording. The source remains local until the user sends the draft.
import { useEffect, useRef, useState } from 'react';
import { desktop } from '@/desktop';
import { tr } from '@/i18n';
import { imeComposing } from '@/ui/ime';
import { guestOf, useBrowser } from '@/features/browser/state';
import { Segmented } from '@/ui/Segmented';
import { trapTab } from '@/ui/focus-trap';
import { Icon } from '@/ui/icons';
import { cancelRecording, closePicker, startCapture, useRecording, type CaptureMode, type CapturePick } from './recorder';

type Source = { id: string; name: string; kind: 'screen' | 'window'; thumb: string };

export function SourcePicker() {
  const phase = useRecording((s) => s.phase);
  const target = useRecording((s) => s.target);
  const left = useRecording((s) => s.left);
  const mode = useRecording((s) => s.mode);
  if (phase === 'countdown') return <Countdown left={left ?? 3} still={mode === 'still'} />;
  if (phase !== 'picking' || !target) return null;
  return <PickerDialog target={target} />;
}

function Countdown({ left, still }: { left: number; still: boolean }) {
  useEffect(() => {
    const k = (e: KeyboardEvent) => { if (e.key === 'Escape' && !imeComposing(e)) { e.stopPropagation(); e.preventDefault(); cancelRecording(); } };
    window.addEventListener('keydown', k, true);
    return () => window.removeEventListener('keydown', k, true);
  }, []);
  return <div className="rec-countdown">
    <div role="status" aria-live="assertive" aria-label={still ? tr('{n} 秒后截屏', { n: left }) : tr('{n} 秒后开始录屏', { n: left })}>{left}</div>
    <button type="button" className="btn" onClick={cancelRecording}>{tr('取消')} · Esc</button>
  </div>;
}

function PickerDialog({ target }: { target: string }) {
  const [sources, setSources] = useState<Source[] | null>(null);
  const [mode, setMode] = useState<CaptureMode>('still');
  const [timer, setTimer] = useState({ still: false, video: true });
  const [query, setQuery] = useState('');
  const [refresh, setRefresh] = useState(0);
  const [loading, setLoading] = useState(true);
  const tabs = useBrowser((s) => s.tabs);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let live = true;
    // Keep the layout stable during refresh. A tab is a separate, already available capture source.
    setLoading(true);
    const update = (next: Source[]) => { if (live) { setSources(next); setLoading(false); } };
    void Promise.resolve().then(() => desktop?.captureSources?.() ?? []).then(update, () => update([]));
    return () => { live = false; };
  }, [refresh]);
  useEffect(() => {
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    box.current?.querySelector<HTMLElement>('[aria-checked=true]')?.focus();
    return () => { if (opener?.isConnected) opener.focus(); };
  }, []);
  const choose = (pick: CapturePick) => startCapture(target, pick, mode, timer[mode]);
  const q = query.trim().toLowerCase();
  const matches = (name: string) => name.toLowerCase().includes(q);
  const available = tabs.flatMap((t) => {
    const el = guestOf(t.id);
    if (!el) return [];
    try { return [{ tab: t, wc: el.getWebContentsId() }]; } catch { return []; }
  });
  const guests = available.filter(({ tab }) => matches(tab.title || tab.url));
  const screens = (sources ?? []).filter((s) => s.kind === 'screen' && matches(s.name));
  const windows = (sources ?? []).filter((s) => s.kind === 'window' && matches(s.name));
  const compact = sources && sources.length <= 3 && !available.length;
  const grid = (list: Source[]) => (
    <div className="rec-grid">
      {list.map((s) => (
        <button type="button" key={s.id} className="rec-src" title={s.name} disabled={loading} data-src={s.id} onClick={() => void choose({ kind: 'source', id: s.id })}>
          {s.thumb && s.thumb !== 'data:,' ? <img src={s.thumb} alt="" /> : <i className="rec-missing" aria-hidden><Icon name="monitor" size={23} /></i>}
          <span>{s.name}</span>
        </button>
      ))}
    </div>
  );
  return (
    <div className="modal-bg dialog-bg" onMouseDown={(e) => e.target === e.currentTarget && closePicker()} onKeyDown={(e) => {
      if (imeComposing(e.nativeEvent)) return;
      trapTab(e, box.current);
      if (e.key === 'Escape') { e.stopPropagation(); e.preventDefault(); closePicker(); }
    }}>
      <div ref={box} className="modal rec-picker" role="dialog" aria-modal="true" aria-label={tr('截屏与录屏')} data-act="rec-picker" data-compact={compact ? sources.length : undefined}>
        <div className="rec-head">
          <Segmented<CaptureMode> arrows label={tr('截屏与录屏')} value={mode} onChange={setMode}
            options={[{ value: 'still', label: tr('截屏') }, { value: 'video', label: tr('录屏') }]} />
          <span className="grow" />
          <label><input type="checkbox" checked={timer[mode]} onChange={(e) => setTimer({ ...timer, [mode]: e.target.checked })} />{tr('倒计时 3 秒')}</label>
          <button type="button" className="icon-btn" title={tr('刷新')} aria-label={tr('刷新')} disabled={loading} onClick={() => setRefresh((n) => n + 1)}>{loading ? <span className="spinner" /> : <Icon name="refresh" size={15} />}</button>
        </div>
        <p className="rec-help">{mode === 'still'
          ? tr('点选后截一张图放到输入框，发送前可预览和移除。')
          : tr('录屏不含声音，最长 10 分钟。点顶部的「停止」，在输入框预览关键帧。')}</p>
        {(query || available.length > 0 || (sources?.length ?? 0) > 6) && <input type="search" className="field" value={query} onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key !== 'ArrowDown' || imeComposing(e.nativeEvent)) return;
            e.preventDefault();
            box.current?.querySelector<HTMLButtonElement>('.rec-results button:enabled')?.focus();
          }}
          aria-label={tr('搜索窗口或标签')} placeholder={tr('搜索窗口或标签')} />}
        <div className="rec-results" key={q}>
          {guests.length > 0 && (
            <>
              <div className="rec-h">{tr('内置浏览器的标签')}</div>
              <div className="rec-tabs">
                {guests.map(({ tab, wc }) => (
                  <button key={tab.id} className="rec-tab" onClick={() => void choose({ kind: 'guest', webContentsId: wc })} title={tab.title || tab.url}><Icon name="web" size={15} /><span>{tab.title || tab.url}</span></button>
                ))}
              </div>
            </>
          )}
          {!loading && !screens.length && !windows.length && !guests.length && <div className="rec-empty" role="status">{q
            ? tr('没有匹配的窗口或标签') : tr('没有可用的画面。请检查系统屏幕录制权限，然后刷新。')}</div>}
          {sources === null && <div className="sub">{tr('加载中…')}</div>}
          <div className="rec-sections">
            {screens.length > 0 && <div style={{ flex: screens.length }}>
              <div className="rec-h">{tr('整个屏幕')}</div>{grid(screens)}
            </div>}
            {windows.length > 0 && <div style={{ flex: windows.length }}>
              <div className="rec-h">{tr('窗口')}</div>{grid(windows)}
            </div>}
          </div>
        </div>
        <div className="row-btns">
          <span className="grow" />
          <button type="button" className="btn ghost" onClick={closePicker}>{tr('取消')}</button>
        </div>
      </div>
    </div>
  );
}
