import {launchBackground} from './background-desktop.mjs';
import {finishSession,maintain} from './session-storage.mjs';
import { constants } from 'node:fs';
import { open, copyFile, mkdir, realpath, stat, unlink } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { runtime } from './connection.mjs';
import { startUpgrade } from './editor-maintenance.mjs';
import {recordConnection,editorGate,blockedStatus,probeStudio,invokeStudio,studioActions,dialogIdPattern} from './bas-dialog.mjs';
import {bindRecord,prepareRecord,recordSession,samePath} from './record-session.mjs';

const home = fileURLToPath(new URL('.',import.meta.url));
const same = (a,b) => resolve(a).toLowerCase() === resolve(b).toLowerCase();

export async function selectProject(dir, file) {
  if (!file) {
    const examples = join(home,'examples');
    await mkdir(examples,{recursive:true});
    file = join(examples,'BAS-MCP-Demo.xml');
    try {
      await copyFile(join(dir,'html/scenario/testing/tests/native/fixture.xml'),file,constants.COPYFILE_EXCL);
    } catch (e) { if (e.code !== 'EEXIST') throw e; }
  }
  if (!/^[a-z]:[\\/][^:*?"<>|\0]+\.xml$/i.test(file)) throw Error('Нужен полный путь к локальному XML BAS.');
  const path = await realpath(file);
  if (!/^[a-z]:[\\/].+\.xml$/i.test(path) || !(await stat(path)).isFile()) throw Error('Ожидался файл XML BAS.');
  const handle = await open(path,'r');
  try {
    const data = Buffer.alloc(2048);
    await handle.read(data,0,data.length,0);
    if (!/^\s*(?:<\?xml[^>]+>\s*)?<BrowserAutomationStudioProject(?:\s|>)/.test(data.toString('utf8')))
      throw Error('Не найден заголовок проекта BAS.');
  } finally { await handle.close(); }
  return path;
}

// In 31.3.4 the scenario shell publishes the filename before loading the XML.
// Its initial revision has zero edits and numeric default thread settings.
// Loading the project replaces them with the values parsed from the script.
export function initializing(state) {
  return !!state?.workingProject && /:0:0:\[1,1,1\]$/.test(state.revision);
}

export async function current(options) {
  let c;
  try {
    const {client,gate}=await recordConnection(options);
    c=client;
    if (gate.blocked) return blockedStatus(gate);
    if (!client && gate.dialogCheck==='ambiguous') throw Error('Несколько окон BAS. Запуск отменён. Сверьте bas_status.');
    let status=await c.request('status',{},3000);
    const after=await editorGate(options);
    if (after.blocked) return blockedStatus(after,{connected:true});
    if (initializing(status)) return;
    if (options?.autoUpdate && status?.project && status.revision && !after.blocked &&
        c.session?.pid===after.basPid) status=await startUpgrade(c,status,{automatic:true});
    return {...status,...after,editorReady:true,...(options?.inspect?{browser:await options.inspect(client)}:{})};
  }
  catch(e) {
    if (c) {
      const after=await editorGate(options);
      if (after.blocked) return blockedStatus(after,{connected:true});
    }
    if (!e.message.startsWith('Нет соединения с редактором BAS')) throw e;
  }
  finally { c?.close(); }
}

export async function withLaunchLock(run,onBusy) {
  const lockPath = join(home,'.opening');
  let lock;
  try { lock=await open(lockPath,'wx'); }
  catch(e) {
    if (e.code!=='EEXIST') throw e;
    if (onBusy) return onBusy();
    throw Error('BAS уже запускается или переподключается. Проверьте bas_status.');
  }
  try {
    await lock.writeFile(JSON.stringify({format:1,owner:process.pid}));
    return await run();
  }
  finally {
    await lock.close();
    await unlink(lockPath);
  }
}

export function waitingState(gate,session) {
  if (gate.blocked) return blockedStatus(gate);
  const known=gate.basPid && session?.pid===gate.basPid;
  const state=gate.dialogCheck!=='clear'?'unknown':gate.basPid?'starting':'disconnected';
  return {...gate,state,connected:false,editorReady:false,running:false,busy:state==='starting',canEditNative:false,
    ...(known?{project:session.source,expectedProject:session.source,workingProject:session.working,reconnectState:'waiting'}:{}),
    next:state==='disconnected'?'open_record_editor':state==='starting'?'wait_for_editor':'check_bas_windows'};
}

export function readyRecordState(active,gate) {
  const file=(active.workingProject || active.project).split(/[\\/]/).pop();
  const sameTitle=active.basPid && active.basPid===gate.basPid &&
    (!gate.recordName || gate.recordName.toLowerCase()===file.toLowerCase());
  return {...active,state:'ready',mode:'record',connected:true,editorReady:true,reconnectState:'ready',
    autoSaveEnabled:active.autoSaveEnabled!==false,
    recordModified:sameTitle && typeof gate.recordModified==='boolean'?gate.recordModified:null,
    autoSave:active.autoSave || {state:active.autoSaveEnabled===false?'disabled':'no_receipt',verified:false,
      bas:{state:active.workingProject?'not_confirmed':'snapshot_only',verified:false}}};
}

export async function recordStatus(dir,inspect,autoUpdate=false) {
  dir??=await runtime();
  // The Studio toolbar is available before the scenario DevTools socket exists.
  // Its Record "close editor" button is deliberately excluded from Run/Stop.
  const gate=await editorGate({dir,probe:probeStudio});
  if (gate.blocked) return blockedStatus(gate);
  if (gate.studioConnected) return gate;
  if (gate.dialogCheck==='clear' && !gate.basPid) return waitingState(gate);
  let active;
  try { active=await current({dir,inspect,autoUpdate}); }
  catch(e) {
    const gate=await editorGate({dir});
    if (gate.dialogCheck==='clear' && !gate.basPid) return waitingState(gate);
    if (!gate.blocked && gate.basPid && !/ещё загружается|Таймаут|Связь с BAS|Канал BAS|определить окно BAS/.test(e.message)) throw e;
    return waitingState(gate,await recordSession(dir));
  }
  if (active?.blocked) return active;
  if (active?.project && active.revision) {
    return readyRecordState(active,gate);
  }
  return waitingState(await editorGate({dir}),await recordSession(dir));
}

// Connections are short-lived. Poll only while a launched editor is coming up.
// A new MCP client can rediscover the same launch from its private manifest.
const watching=new Set();
function watchRecord(dir,session) {
  if (!session || watching.has(session.id)) return;
  watching.add(session.id);
  let deadline=Date.now()+45000;
  const check=async()=>{
    try {
      if ((await recordSession(dir))?.id!==session.id) return watching.delete(session.id);
      const s=await recordStatus(dir,undefined,true);
      const waitIdle=s.editorReady && session.autoUpdateActions && s.busy && !s.running && s.actionUpdate?.phase==='pending';
      if ((s.editorReady && !waitIdle) || (s.dialog && s.dialog.kind!=='resource_input')) return watching.delete(session.id);
      if (!waitIdle && s.state!=='starting' && s.state!=='resource_input') return watching.delete(session.id);
      if (s.blocked) deadline=Date.now()+45000;
      if (Date.now()>=deadline) return watching.delete(session.id);
      setTimeout(check,s.blocked?1500:700).unref();
    } catch { watching.delete(session.id); }
  };
  setTimeout(check,900).unref();
}

// Resume only the opt-in recorded at the original MCP launch. Old sessions
// without that flag and user-opened Studio windows are never modified here.
export async function resumeRecordUpdates() {
  const dir=await runtime(), session=await recordSession(dir);
  if (session?.mode==='record' && session.autoUpdateActions) watchRecord(dir,session);
}

// Require the control advertised by the latest read. No coordinate, key,
// user-supplied caption or executable path is accepted by the Windows helper.
export async function dispatchStudio(dir,{controlId,action},
  {read=recordStatus,invoke=invokeStudio,sleep=delay,now=Date.now,timeout=12000}={}) {
  if (!studioActions.includes(action) || !dialogIdPattern.test(controlId))
    throw Error('Неверная команда BAS или controlId.');
  const before=await read(dir);
  if (!before.basPid || before.controlId!==controlId || !before.availableActions?.includes(action))
    throw Error('Состояние BAS изменилось. Команда не отправлена. Сверьте bas_status и availableActions.');
  const operationState=await invoke(dir,before,action);
  const result=state=>({...state,operation:action,operationState});
  if (operationState!=='invoked') return result(before);
  const until=now()+timeout;
  let state=before;
  do {
    await sleep(220);
    try { state=await read(dir); } catch { continue; }
    if (!state.basPid || state.basPid!==before.basPid || state.state==='unknown') break;
    if (state.controlId===controlId || state.state==='starting') continue;
    if ((action==='run'||action==='record') && state.state==='studio_ready') continue;
    if (action==='stop' && state.running) continue;
    return result(state);
  } while (now()<until);
  return {...result(state),transitionPending:true,next:'check_bas_status'};
}

// The toolbar command does not create a process. Only rebind the manifest
// after delivery to the same PID and the same working XML.
async function enterRecord(dir,before,options={}) {
  const session=await recordSession(dir);
  const result=await dispatchStudio(dir,{controlId:before.controlId,action:'record'});
  if(result.operationState!=='invoked'||result.basPid!==before.basPid)return result;
  if(session && session.pid===before.basPid && samePath(before.workingProject,session.working) &&
      samePath(result.workingProject,session.working) && (await recordSession(dir))?.id===session.id) {
    const updated={...session,mode:'record',autoSave:options.autoSave??session.autoSave,
      autoUpdateActions:options.autoUpdateActions??session.autoUpdateActions};
    await bindRecord(dir,updated,session.pid);
    if(updated.autoUpdateActions)watchRecord(dir,updated);
  }
  return result.state==='resource_input'?{...result,mode:'record'}:result;
}

export async function controlStudio(input) {
  const dir=await runtime();
  return withLaunchLock(async()=>{
    if(input.action==='record'){
      const before=await recordStatus(dir);
      if(before.state!=='studio_ready'||before.controlId!==input.controlId||!before.availableActions?.includes('record'))
        throw Error('Для записи нужна доступная команда record и актуальный controlId окна Studio.');
      return enterRecord(dir,before);
    }
    const result=await dispatchStudio(dir,input);
    if (input.action==='confirm_resources' && result.operationState==='invoked') {
      const session=await recordSession(dir);
      if (session?.mode==='record' && session.pid===result.basPid && session.autoUpdateActions) {
        if (result.editorReady) return {...result,...await recordStatus(dir,undefined,true)};
        watchRecord(dir,session);
      }
    }
    if (result.state==='resource_input' && result.operationState==='invoked' && input.action==='run') {
      const session=await recordSession(dir);
      if (session?.pid===result.basPid && samePath(result.workingProject,session.working)) {
        await bindRecord(dir,{...session,mode:'run'},session.pid);
      }
      result.mode='run';
    }
    return result;
  });
}

export async function openProject(file,{mode='record',resources,confirmResources=false,waitForEditor=false,
    autoUpdateActions=true,autoSave=true}={}) {
  if (!['record','studio','run'].includes(mode)) throw Error('Недопустимый режим BAS.');
  if (mode!=='record' && waitForEditor) throw Error('waitForEditor применяется только в режиме record.');
  if (mode==='studio' && confirmResources) throw Error('Режим studio только открывает проект.');
  if (mode==='run' && !file) throw Error('Для запуска укажите полный путь к XML.');
  const dir=await runtime();
  const project=await selectProject(dir,file);
  return withLaunchLock(async()=>{
    let status=await recordStatus(dir),session=await recordSession(dir);
    let launched=false,confirmation,runAction,recordAction;
    const finish=state=>{
      const match=samePath(project,state.project);
      if (mode==='record' && (!state.editorReady || (state.busy && state.actionUpdate?.phase==='pending')) &&
          match && session?.mode==='record') watchRecord(dir,session);
      return {...state,opened:match && (recordAction==='invoked'?state.editorReady===true:launched && (state.editorReady || state.studioConnected===true && state.state!=='resource_input')),
        launchRequested:launched,projectMatches:match,
        ...(recordAction?{recordAction}:{}),
        background:state.background??(launched?true:null),
        ...(resources?{resourcesApplied:launched}:{}),
        ...(runAction?{runAction}:{}),
        ...(confirmation?{resourceConfirmation:confirmation}:{})};
    };
    if (status.editorReady && !samePath(project,status.project))
      throw Error('Уже открыт другой редактор. Сохраните изменения и завершите запись в BAS перед переключением.');
    if (status.state==='disconnected') {
      const prepared={...await prepareRecord(dir,project,resources,{autoUpdateActions:mode==='record'&&autoUpdateActions,autoSave}),mode,background:true};
      // A manual launch might have raced the file copy. Do not start a second Studio.
      try {
        const gate=await editorGate({dir});
        if (gate.dialogCheck!=='clear' || gate.basPid) return finish(await recordStatus(dir));
        const child=await launchBackground(mode,{dir,cwd:prepared.cwd,id:prepared.id,project:prepared.source});
        child.unref();
        void child.done.then(()=>maintain({settle:true}));
        session={...prepared,pid:child.pid};
        await bindRecord(dir,prepared,child.pid);
        launched=true;
      } finally {
        if(!launched) await finishSession(prepared.root).catch(()=>{});
      }
    } else if(mode==='record' && status.state==='studio_ready' && file && !resources &&
              status.toolbarPathVerified && samePath(project,status.project) && status.availableActions?.includes('record')){
      status=await enterRecord(dir,status,{autoSave,autoUpdateActions});
      recordAction=status.operationState;
      session=await recordSession(dir);
      if(recordAction!=='invoked'||status.transitionPending||!session||session.pid!==status.basPid||
          !samePath(session.working,status.workingProject)||session.mode!=='record')return finish(status);
    } else if (!session || !samePath(project,session.source) || status.editorReady || resources ||
               mode==='studio' || mode!==session.mode) return finish(status);

    const until=Date.now()+30000;
    let poll=launched;
    do {
      if (poll) {
        await delay(350);
        status=await recordStatus(dir,undefined,mode==='record' && session?.autoUpdateActions===true);
      }
      poll=true;
      if (status.basPid && status.basPid!==session.pid) return finish(status);
      if (status.editorReady || status.studioConnected) {
        if (!samePath(status.workingProject,session.working) || !samePath(status.project,project))
          throw Error('Открыт другой проект. Сверьте bas_status.');
      }
      if (status.state==='studio_ready') {
        if (mode==='record' && launched && !confirmation) continue;
        // bas_open never replays Run on an already-open window. Use bas_studio
        // with that window's fresh controlId for an intentional new run.
        if (mode!=='run' || !launched || runAction) return finish(status);
        status=await dispatchStudio(dir,{controlId:status.controlId,action:'run'});
        runAction=status.operationState;
        if (runAction!=='invoked' || status.transitionPending || status.basPid!==session.pid ||
            !samePath(status.workingProject,session.working)) return finish(status);
      }
      if (status.state==='resource_input') {
        if (confirmResources && !confirmation && mode!=='studio' && (mode==='record' || runAction==='invoked' || !launched)) {
          status=await dispatchStudio(dir,{controlId:status.controlId,action:'confirm_resources'});
          confirmation=status.operationState;
          if (confirmation!=='invoked' || status.transitionPending) return finish(status);
          if (mode==='record' && status.state==='starting') continue;
          return finish(status);
        }
        if (!waitForEditor || mode!=='record') return finish(status);
      } else if (status.state!=='starting') return finish(status);
      if (!launched && !waitForEditor && !confirmation) return finish(status);
    } while (Date.now()<until);
    return finish(status);
  },async()=>{
    const status=await recordStatus(dir);
    if (!status.basPid && !status.dialog && !status.editorReady)
      throw Error('BAS уже запускается или переподключается. Проверьте bas_status.');
    return {...status,opened:false,launchRequested:false,projectMatches:samePath(project,status.project),
      ...(resources?{resourcesApplied:false}:{})};
  });
}

if (process.argv[1] && same(process.argv[1],fileURLToPath(import.meta.url))) {
  try {
    const result=await openProject(process.argv[2]);
    console.log(result);
    if (result.blocked && result.state!=='resource_input') process.exitCode=2;
  }
  catch(e) { console.error(e.message); process.exitCode = 1; }
}
