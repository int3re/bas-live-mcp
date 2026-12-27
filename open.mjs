import { spawn } from 'node:child_process';
import { constants } from 'node:fs';
import { open, copyFile, mkdir, realpath, stat, unlink } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { once } from 'node:events';
import { runtime } from './connection.mjs';
import {recordConnection,editorGate,blockedStatus,confirmResourceInput} from './bas-dialog.mjs';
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
    return {...active,state:'ready',connected:true,editorReady:true,reconnectState:'ready'};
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

export async function openProject(file,{resources,confirmResources=false,waitForEditor=false}={}) {
  const dir=await runtime();
  const project=await selectProject(dir,file);
  return withLaunchLock(async()=>{
    let status=await recordStatus(dir),session=await recordSession(dir);
    let launched=false,confirmation;
    const finish=state=>{
      const match=samePath(project,state.project);
      if (!state.editorReady && match) watchRecord(dir,session);
      return {...state,opened:launched && state.editorReady,launchRequested:launched,
        ...(state.project?{projectMatches:match}:{}),
        ...(resources?{resourcesApplied:launched}:{}),
        ...(confirmation?{resourceConfirmation:confirmation}:{})};
    };
    if (status.editorReady && !samePath(project,status.project))
      throw Error('Уже открыт другой редактор. Сохраните изменения и завершите запись в BAS перед переключением.');
    if (status.state==='disconnected') {
      const prepared=await prepareRecord(dir,project,resources);
      // A manual launch might have raced the file copy. Do not start a second Studio.
      const gate=await editorGate({dir});
      if (gate.dialogCheck!=='clear' || gate.basPid) return finish(await recordStatus(dir));
      const env=Object.fromEntries(Object.entries(process.env).filter(([key])=>!/^BAS_RESOURCE_/i.test(key)));
      const child=spawn(join(dir,'BrowserAutomationStudio.exe'),['--autostart-record','--notasksingleinstance'],
        {cwd:prepared.cwd,stdio:'ignore',detached:true,shell:false,env});
      await once(child,'spawn');
      child.unref();
      session={...prepared,pid:child.pid};
      await bindRecord(dir,prepared,child.pid);
      launched=true;
    } else if (!session || !samePath(project,session.source) || status.editorReady || resources) return finish(status);

    const until=Date.now()+30000;
    do {
      if (launched || confirmation || status.state==='starting') {
        await delay(400);
        status=await recordStatus(dir);
      }
      if (status.editorReady) {
        if (!samePath(status.workingProject,session.working) || !samePath(status.project,project))
          throw Error('Открыт другой проект. Сверьте bas_status.');
        return finish(status);
      }
      if (status.dialog?.kind==='resource_input') {
        if (!confirmation && confirmResources && samePath(status.workingProject,session.working)) {
          confirmation=await confirmResourceInput(dir,status.dialog);
          if (confirmation!=='invoked') return finish(status);
          continue;
        }
        if (!waitForEditor && !confirmation) return finish(status);
      } else if (status.blocked || status.state==='unknown' || status.state==='disconnected') return finish(status);
      if (!launched && !waitForEditor && !confirmation) return finish(status);
      if (!launched && !confirmation && status.state==='resource_input') {
        await delay(500);
        status=await recordStatus(dir);
      }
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
