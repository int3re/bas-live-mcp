import {randomUUID} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';
import {recordConnection} from './bas-dialog.mjs';
import {workerStatus} from './worker-store.mjs';
import {readBrowser} from './browser-reader.mjs';
import {browserStatus} from './browser-health.mjs';
import {interaction} from './v2-browser.mjs';
import {maskText} from './browser-output.mjs';
import {sensitive} from './traffic-format.mjs';
import {analyzeHttp} from './http-analysis.mjs';
import {digest} from './v2-project.mjs';

const feeds=new Map(),logs=new Map(),points=new Map(),lastIncident=new Map();
const privateName=k=>sensitive(k)||/PASS|TOKEN|COOKIE|SECRET|KEY|CREDENTIAL|AUTH|SESSION|LOGIN|EMAIL|PHONE|^__/.test(k);
export function entries(project) {return logs.get(project)||[];}
export function note(project,kind,data={}) {
  if(!logs.has(project)) {
    if(logs.size>=32)logs.delete(logs.keys().next().value);
    logs.set(project,[]);
  }
  const rows=logs.get(project);
  const event={...data,time:Date.now(),kind,seq:(rows.at(-1)?.seq||0)+1};
  rows.push(event);
  if(rows.length>500)rows.shift();
  return event;
}
export function activity(target) {
  return [...logs].filter(([project])=>project===target).map(([project,events])=>({name:project.split(/[\\/]/).at(-1),count:events.length,
    last:events.slice(-12).map(({time,kind,action,worker})=>({time,kind,action,worker}))}));
}
export const subscriptions=()=>[...feeds.values()].map(x=>x.p);
export function cancelAll() {
  for(const f of feeds.values())clearTimeout(f.timer);
  feeds.clear();lastIncident.clear();
}
export async function variables(c,project,names) {
  if(!names?.length)return {};
  if(names.some(privateName))throw Error('Закрытые и системные переменные исключены.');
  const r=await c.request('variables',{project,names,maxLength:500},18000);
  return Object.fromEntries(names.map(name=>{
    const v=r.variables?.[name];
    return [name,v?.value===undefined||v.defined===false?null:v.truncated?'[truncated]':maskText(analyzeHttp({status:200,body:String(v.value)},{previewChars:500}).preview)];
  }));
}
const compactLog=lines=>(lines||[]).map(r=>({n:r.n,line:maskText(r.line).slice(0,320)}));
const current=async(c,project)=>{
  const s=await c.request('status');
  if(s.project!==project)throw Error('Открыт другой проект.');
  return s;
};
async function snapshot(c,p,traffic,signal,op='snapshot'){
  return readBrowser(op,c,{project:p.project,worker:p.worker,pageId:p.pageId,index:0,
    level:'error',format:op==='screenshot'?'png':undefined,limit:30,waitMs:0},traffic,signal);
}
export async function diagnose(c,p,traffic,signal) {
  const issues=[],data={project:p.project,time:Date.now(),worker:p.worker};
  const get=async(k,fn)=>{try{return await fn();}catch{issues.push(k);}};
  if(p.worker){
    data.execution=(await workerStatus(p,signal)).workers[0];
    if(!data.execution)throw Error('Указанное исполнение не найдено.');
  }
  else {
    const s=await current(c,p.project);
    Object.assign(data,{nextActionId:s.nextActionId,activeFunction:s.activeFunction,running:s.running,
      autoSave:s.autoSave?.state,revision:s.revision});
    const log=await get('log',()=>c.request('log',{project:p.project,limit:12,offset:0},18000));
    data.lines=compactLog(log?.lines).sort((a,b)=>a.n-b.n);
    const bad=data.lines.findLast(r=>/error|fail|ошиб|не найден|обязател/i.test(r.line));
    const id=bad?.line.match(/\[(\d+)\]/)?.[1];
    if(id) data.problemAction=Number(id);
    data.variables=await get('variables',()=>variables(c,p.project,p.names));
  }
  const net=traffic.status(p.project);
  if (net.active)data.responses=(await get('traffic',()=>traffic.read({project:p.project,worker:p.worker,
    phase:'completed',after:Math.max(0,net.lastSeq-50),limit:25},signal)))?.events.slice(-8);
  if (p.browser) {
    if(c)data.browserHealth=await get('browserHealth',()=>browserStatus(c));
    if(p.selector)data.element=await get('selector',()=>interaction('test',c,p,traffic,signal));
    data.snapshot=await get('snapshot',()=>snapshot(c,p,traffic,signal));
    data.console=await get('console',()=>snapshot(c,p,traffic,signal,'console'));
    const shot=await get('screenshot',()=>snapshot(c,p,traffic,signal,'screenshot'));
    if(shot)data.image=shot.image;
  }
  const httpErrors=data.responses?.filter(r=>r.status>=400||r.phase==='failed');
  data.hints=[];
  if(data.browserHealth?.crashed)data.hints.push('Chromium сообщил о сбое вкладки. Сверьте browserHealth и состояние BAS до повтора действия.');
  if(data.element?.matches===0)data.hints.push('Элемент не найден. Проверьте вкладку, фрейм и кандидатов bas_selector_repair.');
  if(data.element?.matches>1)data.hints.push('Селектор неоднозначен. Выберите уникальный вариант через bas_selector_rank.');
  if(httpErrors?.length)data.hints.push('Сопоставьте блок с сетевыми ошибками через bas_network_correlate.');
  if(data.problemAction)data.hints.push('Посмотрите входные данные блока '+data.problemAction+' и bas_variable_origin.');
  if(data.execution?.fault)data.hints.push('Посмотрите bas_worker_read с точным worker и id сбоя.');
  return {...data,unavailable:issues,recent:entries(p.project).filter(e=>e.worker===p.worker).slice(-8)};
}

export function breakpoint(op,p) {
  const saved=points.get(p.project)||[];
  let list=saved;
  if(op==='remove')list=saved.filter(x=>x.id!==p.id);
  if(op==='add'||op==='condition') {
    if(p.name&&privateName(p.name))throw Error('Закрытое имя.');
    if(p.name&&String(p.equals).length>500)throw Error('Условие должно помещаться в наблюдаемое значение.');
    list=[...saved.filter(x=>x.id!==p.id),{id:p.id,kind:p.kind,hits:p.hits,...(p.name?{name:p.name,equals:p.equals}:{})}];
    if(list.length>100)throw Error('Слишком много точек.');
  }
  points.set(p.project,list);
  return {project:p.project,scope:'MCP debug commands',points:list};
}
export async function debug(op,c,p,signal) {
  const base={project:p.project,revision:p.revision};
  const call=(command,fields={})=>c.request('v2',{...base,command,requestId:randomUUID(),...fields},p.timeoutMs+30000);
  if(op==='stack')return call('stack');
  const end=Date.now()+p.timeoutMs;
  const list=points.get(p.project)||[];
  const active=op==='until'?[...list.filter(x=>x.id!==p.id),{id:p.id,kind:'before',hits:1}]:list;
  if(op==='continue'&&!active.length)throw Error('Сначала задайте точки останова.');
  if(op==='until'){
    const here=await call('stack');
    if(here.execution_point_action_id===p.id)return {...here,stop:'already_at_target',executed:0};
  }
  for(let n=0;n<100;n++){
    signal?.throwIfAborted();
    if(end-Date.now()<1000)throw Error('Истёк бюджет ожидания условия.');
    const result=await call('debug',{kind:op,timeoutMs:end-Date.now(),steps:op==='into'?1:undefined,
      breakpoints:active.map(b=>({[b.kind]:b.id,hits:n?1:b.hits}))});
    result.detail=maskText(result.detail).slice(0,300);
    note(p.project,'debug',{action:result.start,stop:result.stop,at:result.stoppedAt});
    const fired=Number(/^Breakpoint before action (\d+)\b/.exec(result.detail)?.[1]);
    const condition=active.find(x=>x.name&&x.id===fired&&x.id===result.stoppedAt);
    if (!condition || result.stop!=='breakpoint'||!['continue','until'].includes(op))return result;
    const values=await variables(c,p.project,[condition.name]);
    if(values[condition.name]===null || /\[(?:redacted|truncated|hidden)\]/i.test(values[condition.name]))
      return {...result,condition:null,reason:'value_unavailable'};
    if (values[condition.name]===String(condition.equals))return {...result,condition:true};
    if(active.some(b=>b!==condition&&b.hits>1))return {...result,condition:false,reason:'other_hit_counters_unknown'};
  }
  throw Error('Достигнут предел остановок для условия.');
}

export function subscribe(p,traffic) {
  if(p.names?.some(privateName))throw Error('Исключите закрытые переменные из наблюдения.');
  if(p.selector&&!p.browser)throw Error('Для наблюдения за элементом требуется browser=true.');
  if(feeds.size>=12)throw Error('Слишком много подписок в одном MCP.');
  const subscription=randomUUID(),start=entries(p.project).at(-1)?.seq||0;
  const until=Date.now()+p.durationMs;
  const f={p,until,start,last:new Map(),busy:false};
  feeds.set(subscription,f);
  const push=(kind,data={})=>{
    if(feeds.get(subscription)===f)note(p.project,kind,{...data,worker:p.worker,subscription});
  };
  function changed(kind,value,details,first=false) {
    const token=digest(JSON.stringify(value??null));
    const before=f.last.get(kind);
    f.last.set(kind,token);
    if(before===token || (!before&&!first))return false;
    push(kind,details);
    return true;
  }
  async function poll() {
    if(Date.now()>until||feeds.get(subscription)!==f)return;
    let c;
    let fault=false;
    try {
      if(p.worker) {
        const w=(await workerStatus({project:p.project,worker:p.worker})).workers[0];
        if(!w)throw Error();
        changed('action',[w.blockId,w.phase],{action:w.blockId,phase:w.phase},true);
        changed('thread',[w.active,w.paused],{active:w.active,paused:w.paused});
        const values=Object.fromEntries((p.names||[]).filter(n=>Object.hasOwn(w.observed||{},n)).map(n=>[n,w.observed[n]]));
        if(p.names?.length)changed('variable',values,{values},true);
        if(p.errors&&w.fault)fault=changed('error',w.fault,{action:w.fault.id},true);
      }else{
        const r=await recordConnection();
        c=r.client;
        if(!c) { changed('dialog',r.gate?.dialog?.kind,{dialog:r.gate?.dialog?.kind},true);return; }
        const s=await current(c,p.project);
        changed('revision',s.revision,{revision:s.revision});
        changed('autosave',s.autoSave,{state:s.autoSave?.state,verified:s.autoSave?.verified});
        changed('action',s.nextActionId,{action:s.nextActionId},true);
        changed('function',s.activeFunction,{name:s.activeFunction});
        changed('running',s.running,{running:s.running});
        if(p.names?.length) {
          const values=await variables(c,p.project,p.names);
          changed('variable',values,{values},true);
        }
        if(p.errors){
          const log=await c.request('log',{project:p.project,limit:8,offset:0},18000);
          const error=compactLog(log.lines).sort((a,b)=>a.n-b.n).findLast(x=>/error|fail|ошиб|не найден/i.test(x.line));
          if(error)fault=changed('error',error,error,true);
        }
      }
      const net=traffic.status(p.project);
      if(net.active) {
        if(f.session!==net.session){f.session=net.session;f.after=net.lastSeq;}
        const r=await traffic.read({project:p.project,worker:p.worker,after:f.after,limit:50});
        f.after=r.nextCursor;
        for(const row of r.events)push('network',{id:row.id,status:row.status,phase:row.phase,pageId:row.pageId});
      }
      if(p.browser){
        if(c){
          const health=await browserStatus(c);
          if(health.crashed===true)fault=changed('crash',health.lastCrashCode,{exitCode:health.lastCrashCode},true)||fault;
          else f.last.delete('crash');
        }
        try {
          const tabs=await snapshot(c,p,traffic,undefined,'frames');
          changed('tabs',tabs.tabs,{tabs:tabs.tabs});
          if(!tabs.selectPage) {
            if(p.selector){
              const {matches,visible}=await interaction('test',c,p,traffic);
              changed('element',[matches,visible],{matches,visible},true);
            }
            const snap=await snapshot(c,{...p,selector:undefined},traffic);
            changed('url',snap.url,{url:snap.url});
            changed('dom',[snap.text,snap.rows],{pageId:snap.pageId});
          }
          changed('browser','available',{available:true});
        }catch {changed('browser','unavailable',{available:false},true);}
      }
      if(fault && p.captureOnError){
        const incident=await diagnose(c,p,traffic);
        if(feeds.get(subscription)!==f)return;
        if(lastIncident.size>=3&&!lastIncident.has(subscription))lastIncident.delete(lastIncident.keys().next().value);
        lastIncident.set(subscription,incident);
        push('incident',{available:true});
      }
      f.last.delete('unavailable');
    } catch {changed('unavailable',true,{},true);}
    finally {
      c?.close();
      if(feeds.get(subscription)===f && Date.now()<until) {
        f.timer=setTimeout(poll,p.intervalMs);f.timer.unref();
      }
    }
  }
  f.timer=setTimeout(poll,0);f.timer.unref();
  const expiry=setTimeout(()=>{if(feeds.get(subscription)===f){feeds.delete(subscription);lastIncident.delete(subscription);}},p.durationMs+60000);
  expiry.unref();
  return {subscription,after:start,until};
}
export async function readEvents(op,p,signal){
  const f=feeds.get(p.subscription);
  if(f?.p.project!==p.project)throw Error('Подписка отсутствует или истекла.');
  if(op==='unsubscribe'){clearTimeout(f.timer);feeds.delete(p.subscription);lastIncident.delete(p.subscription);return {active:false};}
  if(op==='incident')return lastIncident.get(p.subscription)||{available:false};
  const end=Date.now()+(p.waitMs||0);
  for(;;) {
    const all=entries(p.project),after=p.after??f.start;
    const rows=all.filter(x=>x.seq>after && (x.subscription===p.subscription || (!x.subscription && x.worker===f.p.worker))
      && (!p.kinds?.length||p.kinds.includes(x.kind))).slice(0,p.limit||50);
    const active=f.until>Date.now()&&feeds.has(p.subscription);
    if(rows.length || Date.now()>=end || !active)return {active,events:rows,missed:Math.max(0,(all[0]?.seq||1)-1-after),
      nextCursor:rows.at(-1)?.seq??all.at(-1)?.seq??after};
    await delay(150,undefined,{signal});
  }
}
