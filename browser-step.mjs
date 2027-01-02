import {setTimeout as delay} from 'node:timers/promises';
import {randomUUID} from 'node:crypto';
import {recordConnection} from './bas-dialog.mjs';
import {browserFailure,browserStatus,watchBrowser} from './browser-health.mjs';

export function versionRequest(action) {
  if (action.type!=='browsersettings') return;
  return /^\s*BrowserVersion:\s*\("(\d{1,4}(?:\.\d+\.\d+\.\d+)?)"\),?\s*$/m.exec(action.code)?.[1];
}

export function matchesRestart(before,after,requested) {
  if (!before || !after || !requested || before.instance.browserPid===after.instance.browserPid ||
      before.instance.address===after.instance.address || !after.version) return false;
  return after.version===requested || after.version.split('.')[0]===requested ||
    String(after.instance.workerVersion)===requested;
}

const unknown=()=>({success:false,operationState:'result_unknown',replayed:false,
  error:{type:'BROWSER_RESTART_UNVERIFIED',message:'Смена браузера не подтверждена. Сверьте bas_status и bas_read. Действие не повторялось.'}});

// A new Worker replaces the editor socket AND creates a new revision. Bind
// recovery to Studio, working copy, project, action and browser, never replay.
async function reconcile(c,p,gate,action,before,{watch,attach,sleep,now,signal,restore}) {
  const request=versionRequest(action);
  const until=now()+16000;
  if (!gate?.basPid || !request || !before) return unknown();
  let first=true;
  do {
    if (!first) await sleep(350);
    first=false;
    if (now()>=until || signal?.aborted) break;
    let client,after;
    try {
      const current=await attach({dir:c.dir});
      client=current.client;
      if (current.gate.blocked || current.gate.basPid && current.gate.basPid!==gate.basPid) return unknown();
      if (!client || !current.gate.basPid) continue;
      if (client.session?.id!==c.session?.id) return unknown();
      const state=await client.request('read',{project:p.project,id:p.id},2500);
      if (state.project!==p.project || state.action?.type!==action.type ||
          state.action.code!==action.code || action.nextOffset!=null) return unknown();
      after=await watch(client);
      if (!matchesRestart(before,after,request)) {
        if (now()<until) continue;
        return unknown();
      }
      const browser=await after.snapshot();
      const final=await client.request('status',{},2200);
      if (final.project!==p.project || state.revision!==final.revision || !browser.browserResponsive) return unknown();
      if (browser.crashed) return browserFailure(browser,true,'result_unknown');
      if (p.steps!==1) return {...unknown(),...final,browser,editorConnected:true};
      const monitoring=restore?await restore(client).catch(()=>({active:false,restored:false})):undefined;
      return {...final,browser,monitoring,success:true,editorConnected:true,operationState:'verified_after_restart',
        stop:'browser_restarted',replayed:false,detail:'Подтверждена смена версии Chromium. Последующие действия не запускались MCP.'};
    } catch { /* The new editor may not have published its endpoint yet. */ }
    finally {
      after?.close();
      client?.close();
    }
  } while (now()<until && !signal?.aborted);
  return unknown();
}

export async function browserStep(c,p,gate,{signal,restore,watch=watchBrowser,attach=recordConnection,
    sleep=delay,now=Date.now,inspect=browserStatus}={}) {
  const {action}=await c.request('read',{project:p.project,revision:p.revision,id:p.id});
  const settings=action.type==='browsersettings';
  const load=action.type==='load';
  const dom=/^(?:waitelement|waitvisible|exist|text|html|url|script|browserscript)$/.test(action.type) ||
    /\b(?:wait_element\w*|get_element_selector)\s*\(/.test(action.code);
  const dispatch=()=>c.request('step',{...p,requestId:randomUUID()},p.timeoutMs+25000);
  if (!load && !dom && !settings && p.steps===1) return dispatch();
  const watcher=await watch(c).catch(()=>null);
  const snapshot=async()=>watcher?watcher.snapshot().catch(()=>inspect(c)):inspect(c);
  try {
    if (dom && !load) {
      const before=await snapshot();
      if (before.crashed) return browserFailure(before,true,'not_started');
    }
    let result;
    try {
      // The editor may still be waiting inside a native action. Release the
      // caller on a confirmed renderer exit without stopping or replaying BAS.
      result=watcher&&!settings?await Promise.race([dispatch(),watcher.event.then(()=>null)]):await dispatch();
    } catch(e) {
      if (settings && e.code==='BAS_DISCONNECTED')
        return reconcile(c,p,gate,action,watcher,{watch,attach,sleep,now,signal,restore});
      const browser=await snapshot();
      if (browser.crashed) return browserFailure(browser,e.code!=='BAS_DISCONNECTED','result_unknown');
      throw e;
    }
    if (settings) return {...result,browser:await inspect(c)};
    if (load && result && watcher) await Promise.race([sleep(1100),watcher.event]);
    const browser=await snapshot();
    if (!result || browser.crashed || (load && browser.domAvailable!==true)) {
      const editor=await c.request('status',{},1200).catch(()=>null);
      const connected=editor?.project===p.project;
      return {...browserFailure(browser,connected,result?'completed':'result_unknown'),
        ...(connected?{busy:editor.busy,running:editor.running}:{}),editorStop:result?.stop};
    }
    return {...result,browser};
  } finally { watcher?.close(); }
}
