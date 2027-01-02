import {channel} from './devtools.mjs';
import {browserInstance} from './traffic-browser.mjs';
import {safeAddress} from './traffic-format.mjs';

export const unavailable = Object.freeze({running:null,version:null,browserResponsive:null,
  rendererAlive:null,domAvailable:null,crashed:null,lastCrashCode:null,crashCount:null,state:'unavailable'});

// Chromium records the magnitude in this sparse histogram. It covers the whole
// browser lifetime, so it cannot identify a crashed tab or order different codes.
export function crashStats(histograms) {
  const h=histograms?.find(x=>x.name==='CrashExitCodes.Renderer');
  if (!h) return {count:histograms?0:null,code:null};
  const b=h.buckets?.length===1?h.buckets[0]:null;
  return {count:h.count,code:b && b.count===h.count && b.low===36861 && b.high===36862 ? -36861 : null};
}

// A short-lived, read-only browser connection. No Network, Fetch, Runtime or
// auto-attach. Never select one of several tabs by ordering or URL.
export async function watchBrowser(editor,{locate=browserInstance,open=channel}={}) {
  const instance=await locate(editor);
  const pages=new Map(), crashed=new Map();
  let notify,session,observed,lastCode=null,events=0;
  const event=new Promise(resolve=>{notify=resolve;});
  function receive({method,params:p,sessionId}) {
    if (method==='Target.targetCreated'||method==='Target.targetInfoChanged') {
      if (p.targetInfo.type==='page') pages.set(p.targetInfo.targetId,p.targetInfo);
    } else if (method==='Target.targetDestroyed') {
      pages.delete(p.targetId);
      crashed.delete(p.targetId);
    } else if (method==='Target.targetCrashed' && pages.has(p.targetId)) {
      lastCode=Number.isInteger(p.errorCode)?p.errorCode:null;
      events++;
      crashed.set(p.targetId,lastCode);
      if (pages.size===1) notify(p.targetId);
    } else if (session && sessionId===session) {
      if (method==='Inspector.targetCrashed' && !crashed.has(observed)) crashed.set(observed,null);
      if (method==='Inspector.targetReloadedAfterCrash') crashed.delete(observed);
    }
  }
  const socket=await open(instance.address,receive);
  const call=(method,params={},id)=>socket.call(method,params,id,1200);
  let version;
  try {
    const [info]=await Promise.all([call('Browser.getVersion'),
      call('Target.setDiscoverTargets',{discover:true,filter:[{type:'page'},{exclude:true}]})]);
    version=/^(?:Headless)?Chrome\/([\d.]+)$/.exec(info.product)?.[1]??null;
  } catch(e) { socket.close(); throw e; }

  async function snapshot() {
    const {targetInfos}=await call('Target.getTargets');
    const tabs=targetInfos.filter(t=>t.type==='page');
    const page=tabs.length===1?tabs[0]:null;
    const state={...unavailable,running:true,browserResponsive:true,domSource:'cdp',workerVersion:instance.workerVersion,
      version,pages:tabs.length,state:tabs.length?'multiple_pages':'no_page'};
    if (page) {
      observed=page.targetId;
      state.url=page.url==='about:blank'?page.url:safeAddress(page.url);
      state.state='unresponsive';
      try {
        session=(await call('Target.attachToTarget',{targetId:observed,flatten:true})).sessionId;
        // Inspector re-emits targetCrashed when connecting *after* a crash.
        await call('Inspector.enable',{},session);
        if (!crashed.has(observed)) {
          const {root}=await call('DOM.getDocument',{depth:0},session);
          const {nodeId}=await call('DOM.querySelector',{nodeId:root.nodeId,selector:'body'},session);
          const failed=/^chrome-error:/i.test(root.documentURL);
          Object.assign(state,{rendererAlive:true,domAvailable:!!nodeId&&!failed,crashed:false,
            state:failed?'error_page':nodeId?'ready':'no_body'});
        }
      } catch {
        // Timeouts, navigations and renderer exits are distinct states.
      } finally {
        if (session) await call('Target.detachFromTarget',{sessionId:session}).catch(()=>{});
        session=undefined;
      }
    }
    const hist=await call('Browser.getHistograms',{query:'CrashExitCodes.Renderer'}).catch(()=>null);
    const {count,code}=crashStats(hist?.histograms);
    if (page && crashed.has(page.targetId)) {
      Object.assign(state,{rendererAlive:false,domAvailable:false,crashed:true,state:'crashed',
        exitCode:crashed.get(page.targetId)??code});
    }
    state.lastCrashCode=lastCode??code;
    state.crashCount=count===null&&!events&&!state.crashed?null:Math.max(count||0,events,state.crashed?1:0);
    return state;
  }
  return {instance,version,event,snapshot,close:socket.close};
}

export async function browserStatus(editor) {
  let watcher;
  try { watcher=await watchBrowser(editor); return await watcher.snapshot(); }
  catch { return unavailable; }
  finally { watcher?.close(); }
}

export function browserFailure(browser,editorConnected,operationState) {
  const dead=browser.crashed===true;
  const exitCode=dead?browser.exitCode:null;
  return {success:false,operationState,browser,error:{
    type:dead?'BROWSER_RENDERER_CRASHED':'BROWSER_DOM_UNAVAILABLE',
    message:dead?'Процесс вкладки Chromium аварийно завершился':'Доступ к DOM загружаемой страницы не подтверждён',
    browserVersion:browser.version,workerVersion:browser.workerVersion,url:browser.url,
    exitCode,exitCodeHex:exitCode==null?null:'0x'+(exitCode>>>0).toString(16).padStart(8,'0').toUpperCase(),
    rendererResponsive:browser.rendererAlive,browserResponsive:browser.browserResponsive,
    editorConnected,recoverable:!!editorConnected && !!browser.browserResponsive}};
}
