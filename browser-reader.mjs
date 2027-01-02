import {setTimeout as delay} from 'node:timers/promises';
import {channel} from './devtools.mjs';
import {browserInstance,addressAt,targetSummaries} from './traffic-browser.mjs';
import {createLocator} from './runtime-browser.mjs';
import {workerStatus} from './worker-store.mjs';
import {safeAddress} from './traffic-format.mjs';
import {BrowserPages,cleanAttributes,maskMarkup,maskText} from './browser-output.mjs';
import {captureImage} from './browser-image.mjs';
import {readBrowserDocument} from './browser-document.mjs';

const pages=new BrowserPages();
const changed=()=>Error('Вкладка, документ или проект BAS изменились во время чтения. Получите актуальные идентификаторы.');
const publicUrl=url=>url==='about:blank'?url:safeAddress(url);
const protocolError=()=>Error('Chromium не предоставил данные этой вкладки или фрейма. Сверьте bas_browser_frames.');

export async function binding(c,p,traffic,signal) {
  if (p.worker) {
    const feed=traffic.isRuntime(p.project) && traffic.status(p.project,{worker:p.worker});
    if (feed?.active && feed.connectedBrowsers) {
      const live=traffic.browserBinding(null,p);
      return {...live,address:live.browser.address()};
    }
    const state=async()=>{
      const {workers}=await workerStatus({project:p.project,worker:p.worker,pid:p.pid,thread:p.thread},signal);
      const w=workers[0];
      if (!w?.active || !w.browserPid)
        throw Error('Нет привязки браузера к активному worker. Для прежних сборок нужна подписка bas_traffic_start в режиме runtime.');
      return w;
    };
    const w=await state();
    const locator=createLocator();
    try {
      const {port}=await locator.locate(w.pid,w.browserPid);
      const address=await addressAt(port);
      return {address,execution:{worker:w.worker,pid:w.pid,thread:w.thread},verify:async()=>{
        const now=await state();
        if (now.browserPid!==w.browserPid || now.pid!==w.pid || now.thread!==w.thread) throw changed();
      }};
    } finally {locator.close();}
  }
  const verify=async()=>{
    if (!c || (await c.request('status')).project!==p.project) throw changed();
  };
  await verify();
  return {verify,address:(await browserInstance(c)).address,execution:{}};
}

export function browserTabs(infos,pageId,allowList=false) {
  const tabs=targetSummaries(infos).filter(t=>t.type==='page');
  if (!pageId && tabs.length>1 && allowList) return {tabs};
  if (!pageId && tabs.length>1) throw Error('Открыто несколько вкладок. Выберите pageId через bas_browser_frames.');
  const page=pageId?tabs.find(t=>t.pageId===pageId):tabs[0];
  if (!page) throw Error('Вкладка не найдена в браузере этого проекта. Сверьте bas_browser_frames.');
  return {tabs,page};
}

function consoleEntry(method,event) {
  let time,type,level,message;
  if (method==='Runtime.consoleAPICalled') {
    time=event.timestamp;
    type=event.type;
    level=['error','assert'].includes(type)?'error':type==='warning'?'warning':type==='debug'?'debug':'info';
    const args=event.args.slice(0,20).map(a=>['number','string','boolean'].includes(a.type)?
      String(a.value).slice(0,4000):a.subtype==='null'?'null':'['+a.type+']');
    message=args.join(' ');
  } else if (method==='Runtime.exceptionThrown') {
    time=event.timestamp;
    type='exception'; level='error';
    message=event.exceptionDetails.exception?.description || event.exceptionDetails.text;
  } else if (method==='Log.entryAdded') {
    const e=event.entry;
    time=e.timestamp;type=e.source;level=e.level==='verbose'?'debug':e.level;
    message=e.text;
  } else return;
  if (/(?:password|passwd|secret|bearer|token|authorization|cookie|api[-_ ]?key|session|пароль|токен)\b/i.test(message))
    message='[redacted]';
  return {time,type,level,message:maskText(message).slice(0,1600)};
}

function filterDocument(op,p,r) {
  const result={};
  if (r.content!==undefined)
    result.content=(op==='text'||p.format==='text')?maskText(r.content):maskMarkup(r.content);
  if (op==='element') Object.assign(result,{selector:maskText(r.selector),matches:r.matches,
    tag:r.tag,index:r.index,rect:r.rect,visible:r.visible,attributes:cleanAttributes(r.attributes),text:maskText(r.text)});
  if (op==='dom') result.rows=r.rows.map(row=>({...row,attributes:cleanAttributes(row.attributes),text:maskText(row.text)}));
  if (op==='snapshot') Object.assign(result,{title:maskText(r.title),text:maskText(r.text),
    rows:r.rows.map(row=>({...row,label:maskText(row.label),selector:maskText(row.selector),
      role:row.role?maskText(row.role):null,...(row.href?{href:safeAddress(row.href)}:{})}))});
  return result;
}

// Each read uses its own short-lived session. No page activation, input,
// debugger pause, navigation, browser resizing or arbitrary Runtime expression.
export async function inspectTab(op,p,address,signal,connect=channel,operate) {
  const logs=[],children=new Map();
  let session,closed=false,dropped=0;
  const events=({method,params,sessionId})=>{
    if (!session || (sessionId!==session && !children.has(sessionId))) return;
    if (method==='Target.attachedToTarget' && params.targetInfo?.type==='iframe')
      children.set(params.sessionId,{target:params.targetInfo.targetId,parent:sessionId,owner:params.targetInfo.parentFrameId});
    if (method==='Target.detachedFromTarget') {
      children.delete(params.sessionId);
      for (const [id,child] of children) if (child.parent!==session && !children.has(child.parent)) children.delete(id);
    }
    if (op!=='console') return;
    const entry=consoleEntry(method,params);
    if (entry && (p.level==='all' || p.level===entry.level)) {
      if (logs.length>=500) {logs.shift();dropped++;}
      logs.push(entry);
    }
  };
  const socket=await connect(address,events,()=>{closed=true;});
  const cancel=()=>socket.close();
  signal?.addEventListener('abort',cancel,{once:true});
  async function send(method,params={},sid) {
    if (signal?.aborted || closed) throw changed();
    try {return await socket.call(method,params,sid,method==='Page.captureScreenshot'?12000:6000);}
    catch {throw protocolError();}
  }
  try {
    const {targetInfos}=await send('Target.getTargets',{filter:[{type:'page'},{exclude:true}]});
    const {tabs,page}=browserTabs(targetInfos,p.pageId,op==='frames' || op==='tabs');
    if (op==='tabs' && operate) return await operate({tabs,page,send});
    if (!page) return {tabs,rows:[],selectPage:true};
    const {pageId}=page;
    session=(await send('Target.attachToTarget',{targetId:pageId,flatten:true})).sessionId;
    if (!session) throw protocolError();
    const call=(method,params)=>send(method,params,session);
    const frames=new Map();
    function collect(tree,sid) {
      const {frame}=tree;
      if (!frame?.id) throw protocolError();
      frames.set(frame.id,{sid,frame});
      for (const child of tree.childFrames||[]) collect(child,sid);
    }
    const tree=async sid=>(await send('Page.getFrameTree',{},sid)).frameTree;
    const initial=await tree(session);
    const top=initial.frame;
    collect(initial,session);
    if (op==='frames' || p.frameId && p.frameId!==top.id) {
      // Include out-of-process children only when attached by this exact
      // page session. Never follow a matching URL into another tab.
      const watch=sid=>send('Target.setAutoAttach',{autoAttach:true,flatten:true,waitForDebuggerOnStart:false,
        filter:[{type:'iframe'},{exclude:true}]},sid);
      await watch(session).catch(()=>{});
      const visited=new Set();
      for (;;) {
        const batch=[...children].filter(([id])=>!visited.has(id)).slice(0,8);
        if (!batch.length) break;
        if (visited.size>=128) throw Error('Слишком много отдельных фреймов в выбранной вкладке.');
        await Promise.all(batch.map(async ([id,{target,owner}])=>{
          visited.add(id);
          const child=await tree(id).catch(()=>null);
          if (child?.frame?.id!==target || !children.has(id)) return;
          if (!child.frame.parentId && owner) child.frame.parentId=owner;
          collect(child,id);
          await watch(id).catch(()=>{});
        }));
      }
    }
    const frameId=p.frameId||top.id;
    const chosen=frames.get(frameId);
    if (!chosen) throw Error('Нет доступного frameId в этой вкладке. Сверьте bas_browser_frames.');
    const {sid,frame}=chosen;
    const meta={pageId,frameId,url:publicUrl(frame.url)};
    if (operate) return await operate({call,meta,send,frame,top,sid,logs});
    const assertFrame=(tree,old)=>{
      const pending=[tree];
      while (pending.length) {
        const current=pending.pop();
        const f=current.frame;
        if (f.id===old.id && f.loaderId===old.loaderId && f.url===old.url) return;
        pending.push(...current.childFrames||[]);
      }
      throw changed();
    };
    let data;
    if (op==='frames') {
      data={tabs,rows:[...frames.values()].map(({frame:f})=>({frameId:f.id,
        parentId:f.parentId||null,main:f.id===top.id,url:publicUrl(f.url),name:maskText(f.name).slice(0,100)}))};
    } else if (op==='console') {
      await call('Runtime.enable');
      await call('Log.enable');
      if (p.waitMs) await delay(p.waitMs,undefined,{signal});
      data={rows:logs.slice(),dropped};
    } else {
      const {executionContextId}=await send('Page.createIsolatedWorld',{frameId,worldName:'bas-mcp-read-only'},sid);
      if (!Number.isSafeInteger(executionContextId)) throw protocolError();
      const read=async()=>{
        const args={op,selector:p.selector,index:p.index,format:p.format,maskSelectors:p.maskSelectors};
        const {result}=await send('Runtime.callFunctionOn',{executionContextId,returnByValue:true,
          functionDeclaration:readBrowserDocument.toString(),arguments:[{value:args}],
          userGesture:false,silent:true},sid);
        const value=result?.value;
        if (!value || value.error) {
          const errors={selector:'Некорректный CSS-селектор.',missing:'Элемент не найден. Проверьте selector и index.',
            size:'Слишком много узлов. Ограничьте дерево параметром selector.',
            masks:'Слишком много областей для маскирования. Снимок не выдан.'};
          throw Error(errors[value?.error]||'Документ ещё не готов.');
        }
        return value;
      };
      data=op==='screenshot'?await captureImage(p,call,read,signal):filterDocument(op,p,await read());
    }
    const latest=await tree(session);
    assertFrame(latest,top);
    assertFrame(sid===session?latest:await tree(sid),frame);
    if (sid!==session && !children.has(sid)) throw changed();
    return {...meta,...data};
  } finally {
    signal?.removeEventListener('abort',cancel);
    socket.close();
  }
}

export async function readBrowser(op,c,p,traffic,signal) {
  if (p.mode==='runtime' && !p.worker || !p.worker && (p.pid!==undefined || p.thread!==undefined))
    throw Error('Для Run или EXE нужен точный worker. Получите его через bas_traffic_status или bas_worker_status.');
  if (p.mode==='record' && p.worker) throw Error('Worker доступен только в режиме runtime.');
  if (p.index && !p.selector || p.fullPage && p.selector) throw Error('Проверьте сочетание selector, index и fullPage.');
  if (p.quality!==undefined && p.format!=='jpeg') throw Error('quality применим только к JPEG.');
  if (p.captureId) return pages.read(op,p);
  if (p.offset) throw Error('Для следующей части укажите captureId предыдущего ответа.');
  const live=op==='response'?traffic.browserBinding(c,p):await binding(c,p,traffic,signal);
  if (op==='response') await live.verify();
  const capturedAt=Date.now();
  const result=op==='response'?await live.browser.response(p):await inspectTab(op,p,live.address,signal);
  await live.verify();
  if (signal?.aborted) throw changed();
  const data={project:p.project,mode:p.worker?'runtime':'record',...live.execution,
    ...(live.session?{session:live.session}:{}),capturedAt,masked:true,...result};
  return op==='screenshot'?data:pages.read(op,p,data);
}
