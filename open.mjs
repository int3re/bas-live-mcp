import { spawn } from 'node:child_process';
import { constants } from 'node:fs';
import { open, copyFile, mkdir, realpath, stat, unlink } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { once } from 'node:events';
import { runtime } from './connection.mjs';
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
    const status=await c.request('status',{},3000);
    const after=await editorGate(options);
    if (after.blocked) return blockedStatus(after,{connected:true});
    if (initializing(status)) return;
    return {...status,...after,editorReady:true};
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
  try { return await run(); }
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

export async function recordStatus(dir) {
  dir??=await runtime();
  // The Studio toolbar is available before the scenario DevTools socket exists.
  // Its Record "close editor" button is deliberately excluded from Run/Stop.
  const gate=await editorGate({dir,probe:probeStudio});
  if (gate.blocked) return blockedStatus(gate);
  if (gate.studioConnected) return gate;
  if (gate.dialogCheck==='clear' && !gate.basPid) return waitingState(gate);
  let active;
  try { active=await current({dir}); }
  catch(e) {
    const gate=await editorGate({dir});
    if (gate.dialogCheck==='clear' && !gate.basPid) return waitingState(gate);
    if (!gate.blocked && gate.basPid && !/ещё загружается|Таймаут|Связь с BAS|Канал BAS|определить окно BAS/.test(e.message)) throw e;
    return waitingState(gate,await recordSession(dir));
  }
  if (active?.blocked) return active;
  if (active?.project && active.revision) {
    return {...active,state:'ready',mode:'record',connected:true,editorReady:true,reconnectState:'ready'};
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
      const s=await recordStatus(dir);
      if (s.editorReady || (s.dialog && s.dialog.kind!=='resource_input')) return watching.delete(session.id);
      if (s.state!=='starting' && s.state!=='resource_input') return watching.delete(session.id);
      if (s.blocked) deadline=Date.now()+45000;
      if (Date.now()>=deadline) return watching.delete(session.id);
      setTimeout(check,s.blocked?1500:700).unref();
    } catch { watching.delete(session.id); }
  };
  setTimeout(check,900).unref();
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
    if (action==='run' && state.state==='studio_ready') continue;
    if (action==='stop' && state.running) continue;
    return result(state);
  } while (now()<until);
  return {...result(state),transitionPending:true,next:'check_bas_status'};
}

export async function controlStudio(input) {
  const dir=await runtime();
  return withLaunchLock(async()=>{
    const result=await dispatchStudio(dir,input);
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

export async function openProject(file,{mode='record',resources,confirmResources=false,waitForEditor=false}={}) {
  if (!['record','studio','run'].includes(mode)) throw Error('Недопустимый режим BAS.');
  if (mode!=='record' && waitForEditor) throw Error('waitForEditor применяется только в режиме record.');
  if (mode==='studio' && confirmResources) throw Error('Режим studio только открывает проект.');
  if (mode==='run' && !file) throw Error('Для запуска укажите полный путь к XML.');
  const dir=await runtime();
  const project=await selectProject(dir,file);
  return withLaunchLock(async()=>{
    let status=await recordStatus(dir),session=await recordSession(dir);
    let launched=false,confirmation,runAction;
    const finish=state=>{
      const match=samePath(project,state.project);
      if (mode==='record' && !state.editorReady && match && session?.mode==='record') watchRecord(dir,session);
      return {...state,opened:launched && match && (state.editorReady || state.studioConnected===true && state.state!=='resource_input'),
        launchRequested:launched,projectMatches:match,
        ...(resources?{resourcesApplied:launched}:{}),
        ...(runAction?{runAction}:{}),
        ...(confirmation?{resourceConfirmation:confirmation}:{})};
    };
    if (status.editorReady && !samePath(project,status.project))
      throw Error('Уже открыт другой редактор. Сохраните изменения и завершите запись в BAS перед переключением.');
    if (status.state==='disconnected') {
      const prepared={...await prepareRecord(dir,project,resources),mode};
      // A manual launch might have raced the file copy. Do not start a second Studio.
      const gate=await editorGate({dir});
      if (gate.dialogCheck!=='clear' || gate.basPid) return finish(await recordStatus(dir));
      const env=Object.fromEntries(Object.entries(process.env).filter(([key])=>!/^BAS_RESOURCE_/i.test(key)));
      const args=mode==='record'?['--autostart-record','--notasksingleinstance']:['--notasksingleinstance'];
      const child=spawn(join(dir,'BrowserAutomationStudio.exe'),args,
        {cwd:prepared.cwd,stdio:'ignore',detached:true,shell:false,env});
      await once(child,'spawn');
      child.unref();
      session={...prepared,pid:child.pid};
      await bindRecord(dir,prepared,child.pid);
      launched=true;
    } else if (!session || !samePath(project,session.source) || status.editorReady || resources ||
               mode==='studio' || mode!==session.mode) return finish(status);

    const until=Date.now()+30000;
    let poll=launched;
    do {
      if (poll) {
        await delay(350);
        status=await recordStatus(dir);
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
