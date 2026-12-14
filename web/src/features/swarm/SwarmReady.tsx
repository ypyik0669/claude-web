import { lazy, Suspense, useRef, useState } from 'react';
import { ULTRACODE } from '@/ui/terms';
import { Icon } from '@/ui/icons';
import { tr } from '@/i18n';
import { Popover } from '../composer/Popover';
import { reviewPlan, startHostTask, useOrch } from '../orchestra/state';
import './ready.css';

const SwarmPlan = lazy(() => import('./SwarmPlan'));

// An explanation of the mode before dispatch, never a synthetic run or a fixed number of workers.
export function SwarmReady({ delegate, choose, off, chatOnly, seed, cwd }: {
  seed:string; cwd?:string; delegate?: string; choose: () => void; off?: () => void; chatOnly: boolean;
}) {
  const anchor = useRef<HTMLButtonElement>(null);
  const [sketch, draw] = useState(false);
  const [open, show] = useState(false);
  const close = (focus: boolean) => { show(false); if (focus) anchor.current?.focus(); };
  const name = tr('Swarm 分工方式');
  return <div className="sw-ready">
    <button type="button" className="sw-name" ref={anchor} aria-label={name} aria-description={ULTRACODE.on} aria-haspopup="dialog"
      aria-expanded={open} onClick={() => show(!open)}>
      <svg width="36" height="22" viewBox="0 0 36 22" fill="none" aria-hidden="true">
        <path d="M5 11h22M5 11C17 11 16 3 27 3M5 11c12 0 11 8 22 8" stroke="currentColor" strokeWidth="1.35"/>
        <circle cx="5" cy="11" r="3.5" fill="currentColor"/>
        {[3, 11, 19].map((y, i) => <circle key={y} cx={29} cy={y} r="2.6" fill={`var(--agent-${i + 2})`}/>)}
      </svg>
      {tr('Swarm')}<Icon name="chevronDown" size={12}/>
    </button>
    {chatOnly ? <span className="sw-notice">{tr('只聊天时无法派发工具任务')}</span> :
      delegate ? <button type="button" className="sw-model" title={delegate} onClick={choose}>
        <span>{tr('子代理')}</span>{delegate}<Icon name="chevronRight" size={12}/>
      </button> : <span className="sw-notice">{tr('按需分工')}</span>}
    {!chatOnly && cwd != null && <button type="button" className="sw-plan" aria-haspopup="dialog" onClick={() => draw(true)}>
      <Icon name="orchestra" size={14}/>{tr('绘制分工图')}
    </button>}
    {sketch && <Suspense fallback={null}>
      <SwarmPlan seed={seed} cwd={cwd ?? ''} close={() => draw(false)}
        native={async ({objective,team})=>{if(await startHostTask(cwd??'',objective,undefined,team))draw(false);}}
        review={async draft => { if (await reviewPlan(draft)) draw(false); }}/>
    </Suspense>}
    {off && <button className="sw-off" type="button" title={tr('关闭深度编排')} aria-label={tr('关闭深度编排')} onClick={off}><Icon name="close" size={13}/></button>}
    {open && <Popover anchor={anchor} className="sw-pop" label={name} role="dialog" onClose={close}>
      <strong>{name}</strong>
      <div className="sw-route">
        <span><Icon name="agent" size={16}/>{tr('拆解目标')}</span>
        <Icon name="arrowRight" size={13}/>
        <span><Icon name="orchestra" size={16}/>{tr('并行处理')}</span>
        <Icon name="arrowRight" size={13}/>
        <span><Icon name="checkCircle" size={16}/>{tr('汇总结果')}</span>
      </div>
      <p>{tr('主代理根据任务决定是否分工。派出子代理后，可以在对话里看分工图和每条分支的执行记录。并行处理可能消耗更多额度。')}</p>
      {!chatOnly && cwd!=null && <button type="button" className="cm-it one" data-mi onClick={() => {close(false);startHostTask(cwd,seed);}}>
        <Icon name="sparkle" size={15}/><span className="cm-l">{tr('自主任务')}</span><Icon name="arrowRight" size={13}/>
      </button>}
      {delegate && !chatOnly && <button className="cm-it one" data-mi onClick={() => { close(false); choose(); }}>
        <Icon name="agent" size={15}/><span className="cm-l">{tr('选择子代理模型')}</span><Icon name="chevronRight" size={13}/>
      </button>}
      <button className="cm-it one" data-mi onClick={() => { close(false); useOrch.getState().ask('new'); }}>
        <Icon name="workflow" size={15}/><span className="cm-l">{tr('手动编排工作流')}</span><Icon name="arrowRight" size={13}/>
      </button>
    </Popover>}
  </div>;
}
