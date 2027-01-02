// Explicit, single-block compatibility read in Record. No page evaluation,
// alternative project code, automatic retry or synthetic native step.
import {validCss} from './autopilot-plan.mjs';
import {domValue,validateDomRequest} from './worker-dom.mjs';
import {browserInstance} from './traffic-browser.mjs';
import {channel} from './devtools.mjs';
import {selectorOptions} from './studio-dom.mjs';

const outputs=new Map([['waitelement',null],['exist','Save'],['text','SaveText'],['length','Save']]);
const invalid=()=>Error('Для чтения DOM укажите один блок waitelement, exist, length или text с простым CSS и обычной переменной BAS.');
const changed=()=>Error('Изменились вкладка, документ или состояние редактора BAS. Проверьте bas_status.');
const secret=/password|passwd|secret|token|cookie|session|api_?key|auth|credential|private_?key|^__|^VAR_|^(?:prototype|constructor|hasOwnProperty)$/i;

export function recordDomPlan(dat) {
  const action=dat?.s, fields=dat?.d, p=dat?.p;
  if (!outputs.has(action) || !Array.isArray(fields) || dat.role || dat.f?.length ||
      !p || p.is_image || p.current!=='css' || !validCss(p.css) ||
      !['uw','ut','um','ue','usp'].every(k=>dat[k]==null || String(dat[k])==='0')) throw invalid();
  const output=outputs.get(action);
  const vars=fields.filter(f=>f.type==='var');
  const name=vars[0]?.data;
  if (output && (vars.length!==1 || vars[0].id!==output || typeof name!=='string' ||
      !/^[A-Z_][A-Z_0-9]{0,127}$/.test(name) || secret.test(name))) throw invalid();
  if (!output && vars.length) throw invalid();
  const checks=fields.filter(f=>f.id==='Check');
  if (checks.length>1 || checks.some(f=>f.type!=='check' || typeof f.data!=='boolean') ||
      fields.length!==checks.length+vars.length) throw invalid();
  const {timeoutMs}=selectorOptions(dat);
  return {action,selector:p.css,check:checks[0]?.data??false,name,timeoutMs:Math.min(timeoutMs??30000,30000)};
}

export async function recordDomStep(c,p,{signal,locate=browserInstance,open=channel}={}) {
  if (p.steps!==1 || !p.id || !p.revision || !p.project) throw invalid();
  const target={project:p.project,revision:p.revision,id:p.id};
  const before=await c.request('nativeInfo',target);
  if (before.busy || before.project!==p.project || before.revision!==p.revision) throw changed();
  const plan=recordDomPlan(before.dat);
  const instance=await locate(c);
  let dead=false,session,tab;
  const socket=await open(instance.address,({method,params,sessionId})=>{
    if ((method==='Target.targetCrashed' && params.targetId===tab) ||
        (session && sessionId===session && method==='Inspector.targetCrashed')) dead=true;
  },()=>{dead=true;});
  try {
    const ensure=()=>{signal?.throwIfAborted();if (dead) throw changed();};
    const page=async()=>{
      ensure();
      const {targetInfos}=await socket.call('Target.getTargets',{},undefined,1800);
      const pages=targetInfos.filter(t=>t.type==='page');
      if (pages.length!==1 || !/^https?:\/\//.test(pages[0].url)) throw changed();
      const url=new URL(pages[0].url);
      if (url.username || url.password) throw changed();
      return pages[0];
    };
    const first=await page();
    tab=first.targetId;
    session=(await socket.call('Target.attachToTarget',{targetId:tab,flatten:true},undefined,1800)).sessionId;
    const call=async(method,args={})=>{
      ensure();
      const data=await socket.call(method,args,session,2200);
      ensure();
      return data;
    };
    await call('Inspector.enable');
    const frame=async()=>{
      const f=(await call('Page.getFrameTree')).frameTree.frame;
      if (!f.loaderId || first.url.split('#')[0]!==f.url.split('#')[0]) throw changed();
      return f.loaderId;
    };
    const loader=await frame();
    const req={...plan,route:first.url.split(/[?#]/)[0],browserPid:instance.browserPid};
    validateDomRequest(req,{action:plan.action,selectorId:'Selector'});
    const value=await domValue({call},req,Date.now()+Math.min(plan.timeoutMs,p.timeoutMs));
    if (typeof value==='string' && (value.length>32000 || /[\u2028\u2029]|-BAS-EXECUTESYNC-ID-/.test(value)))
      throw Error('Текст не подходит для безопасной передачи целиком в BAS.');
    const current=await page();
    if (current.targetId!==tab || current.url!==first.url || await frame()!==loader) throw changed();
    ensure();
    const result=await c.request('domOutput',{...target,dat:before.dat,name:plan.name,value,
      nextActionId:before.nextActionId},22000);
    return {...result,stop:'dom_read',domSource:'cdp',nativeExecuted:false,action:plan.action,
      id:p.id,variable:plan.name,variableWritten:!!plan.name,executionPointMoved:false};
  } finally {socket.close();}
}
