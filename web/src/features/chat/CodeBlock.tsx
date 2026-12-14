import { lazy, memo, Suspense, useEffect, useMemo, useRef, useState } from 'react';
import { clsx } from '@/util';
import { highlight, normalizeLang } from './highlight';
import { Icon } from '@/ui/icons';
import { ws } from '@/ws/client';
import { desktop } from '@/desktop';
import { dlg } from '@/ui/dialog';
import { BLANK_CHECK_MS, BLANK_REPORTS_MAX, blankMessage, blankProblem, browserOf, nextStep, type BlankFix, type BlankInfo, type BlankProblem, type CodeProbe } from './code-blank';
import { tr } from '@/i18n';

const MermaidBlock = lazy(() => import('./MermaidBlock'));
const NodegraphBlock = lazy(() => import('./NodegraphBlock'));   // spec 2026-10-24 D4

/** Where a code block may run: only the conversation's own view passes this (a tool card or side chat does not). */
export interface CodeRunContext { sessionId?: string; cwd?: string }

/** The languages the server's code.run knows how to start (tools/run-code.ts). */
const RUNNABLE = new Set(['bash', 'sh', 'zsh', 'shell', 'cmd', 'bat', 'powershell', 'ps1', 'pwsh', 'python', 'python3', 'py', 'javascript', 'js', 'node']);

interface CodeRunResult {
  ok: boolean;
  code: number | null;
  stdout: string;
  stderr: string;
  durationMs: number;
  truncated: boolean;
  timedOut: boolean;
}

// ---- blank-block guard (see code-blank.ts) ----
const OWN_TAGS = new Set(['CODE', 'SPAN', 'TABLE', 'TBODY', 'TR', 'TD']);
let blankReports = 0;

/** first background behind the block that is (nearly) opaque: the text colour is judged against it */
function backgroundOf(el: Element | null): string {
  for (let e = el; e; e = e.parentElement) {
    const bg = getComputedStyle(e).backgroundColor;
    const a = /rgba\([^)]*[,/]\s*([\d.]+)\s*\)/.exec(bg);
    if (bg !== 'transparent' && (!a || parseFloat(a[1]) >= 0.95)) return bg;
  }
  return 'transparent';
}

function probe(pre: HTMLPreElement): CodeProbe {
  const box = (pre.firstElementChild as HTMLElement | null) ?? pre;
  const ps = getComputedStyle(pre);
  const lh = parseFloat(ps.lineHeight);
  return {
    textLen: (pre.textContent ?? '').replace(/\s+/g, '').length,
    rendered: pre.getClientRects().length > 0,
    height: box.getBoundingClientRect().height,
    lineHeight: Number.isFinite(lh) ? lh : parseFloat(ps.fontSize) * 1.2,
    color: getComputedStyle(box).color,
    background: backgroundOf(pre),
  };
}

/** what else has been in the block's DOM: read before the redraw replaces it */
function intruders(pre: HTMLPreElement): Pick<BlankInfo, 'translated' | 'foreignTags' | 'foreignAttrs'> {
  const tags = new Set<string>();
  const attrs = new Set<string>();
  const els = [pre, ...Array.from(pre.querySelectorAll('*')).slice(0, 2000)];
  for (const el of els) {
    if (el !== pre && !OWN_TAGS.has(el.tagName)) tags.add(el.tagName.toLowerCase());
    for (const a of Array.from(el.attributes)) if (a.name !== 'class') attrs.add(a.name);
  }
  const html = document.documentElement;
  const translated = /\btranslated-(?:ltr|rtl)\b/.test(html.className) ? tr('Google 翻译')
    : html.hasAttribute('_msthash') || attrs.has('_msthash') || attrs.has('_msttexthash') ? tr('微软翻译')
    : null;
  return { translated, foreignTags: [...tags], foreignAttrs: [...attrs] };
}

function reportBlank(info: BlankInfo) {
  if (blankReports >= BLANK_REPORTS_MAX) return;
  blankReports++;
  const message = blankMessage(info);
  // eslint-disable-next-line no-console
  console.warn(`[code block] ${message}`);
  ws.request({ kind: 'client.log', level: 'warn', area: tr('代码块'), message, url: location.pathname }).catch(() => {});
}

export interface CodeBlockProps {
  code: string;
  lang?: string;
  /** file path shown in the header (also used to guess the language) */
  title?: string;
  /** 1-based number of the first line (Read with offset) */
  startLine?: number;
  lineNumbers?: boolean;
  /** streaming: skip mermaid rendering until the block is complete */
  streaming?: boolean;
  /** wrap long lines by default */
  wrap?: boolean;
  /** collapse beyond this many lines with a "show all" toggle; 0 = never */
  maxLines?: number;
  className?: string;
  footer?: React.ReactNode;
  /** offered by the conversation view: run this block here (the server runs it in the conversation's folder) */
  run?: CodeRunContext;
}

/** How long the copy button shows its check (UI refresh §6). */
const COPIED_MS = 1400;

export function useCopy() {
  const [ok, setOk] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  return {
    ok,
    copy(text: string) {
      void navigator.clipboard.writeText(text).then(() => {
        setOk(true);
        clearTimeout(timer.current); // copied again while the check shows: it stays for its full time
        timer.current = setTimeout(() => setOk(false), COPIED_MS);
      });
    },
  };
}

/** The whole code of each drawn block (its `.code` root), for the selection menu's 复制代码块 (SelectionMenu.tsx). */
const CODE_OF = new WeakMap<Element, string>();
export function codeOf(block: Element): string | undefined {
  return CODE_OF.get(block);
}

/** Count lines without allocating millions of strings for a collapsed block. */
export function codePreview(text: string, maxLines: number) {
  let lineCount = 1, end = text.length;
  for (let i = text.indexOf('\n'); i !== -1; i = text.indexOf('\n', i + 1)) {
    if (lineCount === maxLines) end = i;
    lineCount++;
  }
  return { lineCount, preview: text.slice(0, end) };
}

/** Highlighted code with a header (language, size, copy, wrap) — used by markdown fences and tool cards. */
export const CodeBlock = memo(function CodeBlock({ code, lang, title, startLine = 1, lineNumbers, streaming, wrap: wrap0, maxLines = 0, className, footer, run: runAt }: CodeBlockProps) {
  const rootRef = useRef<HTMLDivElement>(null);
  const [wrap, setWrap] = useState(!!wrap0);
  const [all, setAll] = useState(false);
  const [running, setRunning] = useState(false);
  const [ran, setRan] = useState<CodeRunResult | null>(null);
  const { ok, copy } = useCopy();
  const l = normalizeLang(lang);
  const canRun = !!runAt && !streaming && RUNNABLE.has((lang ?? '').trim().toLowerCase());
  const text = code.endsWith('\n') ? code.slice(0, -1) : code;
  useEffect(() => { if (rootRef.current) CODE_OF.set(rootRef.current, text); }, [text]);
  const doRun = async () => {
    const confirmed = await dlg.confirm(tr('运行这段代码？'), {
      message: tr('代码会以你的身份在这台电脑上执行。输出最多 64 KB，30 秒后停止。'),
      okLabel: tr('运行'),
    });
    if (!confirmed) return;
    setRunning(true);
    setRan(null);
    try {
      setRan(await ws.request<CodeRunResult>({ kind: 'code.run', lang: (lang ?? '').trim().toLowerCase(), code: text, cwd: runAt!.cwd, sessionId: runAt!.sessionId }));
    } catch (e: any) {
      setRan({ ok: false, code: null, stdout: '', stderr: e?.message ?? String(e), durationMs: 0, truncated: false, timedOut: false });
    } finally {
      setRunning(false);
    }
  };
  const { lineCount, preview } = useMemo(() => codePreview(text, maxLines), [text, maxLines]);
  const truncated = maxLines > 0 && !all && lineCount > maxLines;
  const shown = truncated ? preview : text;
  const body = useMemo(() => highlight(shown, l), [shown, l]);
  const isMermaid = lang === 'mermaid';
  const isGraph = lang === 'nodegraph';
  const label = title ?? (l && l !== 'plaintext' ? l : lang || '');
  // a block with text that shows none: redraw once, then plain text, then say so in server.log (code-blank.ts)
  const preRef = useRef<HTMLPreElement>(null);
  const [fix, setFix] = useState<BlankFix>(0);
  const seen = useRef<(Pick<BlankInfo, 'translated' | 'foreignTags' | 'foreignAttrs'> & { problem: BlankProblem }) | null>(null);
  const settled = useRef(false);
  const guarded = !((isMermaid || isGraph) && !streaming);
  const shownLines = truncated ? maxLines : lineCount;
  useEffect(() => {
    const pre = preRef.current;
    if (!guarded || settled.current || !pre) return;
    let t: ReturnType<typeof setTimeout> | undefined;
    const check = () => {
      const problem = blankProblem(shown, probe(pre), shownLines);
      if (problem && !seen.current) seen.current = { problem, ...intruders(pre) };
      const step = nextStep(fix, problem);
      if (!step) return;
      if ('fix' in step) { setFix(step.fix); return; }
      settled.current = true;
      reportBlank({
        ...seen.current!, outcome: step.report, lang, lines: lineCount, chars: text.length, streaming: !!streaming,
        forcedColors: matchMedia('(forced-colors: active)').matches, desktop: !!desktop, browser: browserOf(navigator.userAgent),
      });
    };
    const schedule = () => { clearTimeout(t); t = setTimeout(check, BLANK_CHECK_MS); };
    schedule();
    // something outside React (a page translator, an extension) can empty the block long after it was drawn
    const watch = new MutationObserver(schedule);
    watch.observe(pre, { childList: true, subtree: true, characterData: true, attributes: true });
    return () => { clearTimeout(t); watch.disconnect(); };
  }, [guarded, shown, shownLines, l, lineNumbers, wrap, fix, streaming, lang, lineCount, text.length]);
  // a finished ```nodegraph block is drawn (streaming: the code as usual, like Mermaid); its own footer has copy / source
  if (isGraph && !streaming) return (
    <div ref={rootRef} className={clsx('code', 'ng-block', className)}>
      <Suspense fallback={<pre className="code-body">{text}</pre>}><NodegraphBlock key={text} source={text} /></Suspense>
    </div>
  );
  return (
    <div ref={rootRef} className={clsx('code', wrap && 'wrap', className)}>
      <div className="code-head">
        <span className="code-lang" title={title}>{label}</span>
        <span className="code-meta">{tr('{linesCount} 行{v}', { linesCount: lineCount, v: text.length > 2000 ? ` · ${(text.length / 1024).toFixed(1)} KB` : '' })}</span>
        <span className="grow" />
        {canRun && (
          <button className="code-btn" disabled={running} title={running ? tr('运行中…') : tr('运行')} aria-label={running ? tr('运行中…') : tr('运行')} onClick={() => void doRun()}>
            {running ? <span className="spinner" /> : <Icon name="play" size={14} />}
          </button>
        )}
        {!isMermaid && <button className={clsx('code-btn', wrap && 'on')} title={tr('自动换行')} onClick={() => setWrap(!wrap)} aria-label={tr('自动换行')} aria-pressed={wrap}><Icon name="refresh" size={14} /></button>}
        {/* the icon turns into a check for a moment (keyed: the check is a new node, so it pops in) */}
        <button className={clsx('code-btn', ok && 'ok')} title={ok ? tr('已复制') : tr('复制')} aria-label={ok ? tr('已复制') : tr('复制')} onClick={() => copy(text)}><Icon key={ok ? 'ok' : 'copy'} name={ok ? 'check' : 'copy'} size={14} className={ok ? 'pop' : undefined} /></button>
      </div>
      {isMermaid && !streaming ? (
        <Suspense fallback={<pre className="code-body">{text}</pre>}>
          <MermaidBlock source={text} />
        </Suspense>
      ) : (
        <pre className="code-body" key={fix} ref={preRef}>
          {fix === 2 ? (
            <code className="code-plain">{shown}</code>
          ) : lineNumbers ? (
            <table className="code-table">
              <tbody>
                {shown.split('\n').map((ln, i) => (
                  <tr key={i}>
                    <td className="ln">{startLine + i}</td>
                    <td className="lc">{highlight(ln, l)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <code className={l ? `language-${l}` : undefined}>{body}</code>
          )}
        </pre>
      )}
      {ran && (
        <div className="code-run" data-ok={ran.ok}>
          <div className="code-run-h">
            <span>{ran.timedOut ? tr('超时，已停止') : ran.truncated ? tr('输出太多，已停止') : ran.ok ? tr('完成') : tr('退出码 {code}', { code: String(ran.code ?? '?') })}</span>
            <span className="sub">{ran.durationMs} ms</span>
            <button className="link" onClick={() => setRan(null)}>{tr('收起')}</button>
          </div>
          {ran.stdout && <pre>{ran.stdout}</pre>}
          {ran.stderr && <pre className="err">{ran.stderr}</pre>}
        </div>
      )}
      {(truncated || footer) && (
        <div className="code-foot">
          {truncated && <button className="link" onClick={() => setAll(true)}>{tr('全部显示（{textCount} 字符，{linesCount} 行）', { textCount: text.length, linesCount: lineCount })}</button>}
          {footer}
        </div>
      )}
    </div>
  );
});
