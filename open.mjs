import { spawn } from 'node:child_process';
import { constants } from 'node:fs';
import { open, copyFile, mkdir, realpath, stat, unlink } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { once } from 'node:events';
import { runtime } from './connection.mjs';
import {recordConnection,editorGate,blockedStatus} from './bas-dialog.mjs';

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

export async function current(options) {
  let c;
  try {
    const {client,gate}=await recordConnection(options);
    c=client;
    if (gate.blocked) return blockedStatus(gate);
    if (!client && gate.dialogCheck==='ambiguous') throw Error('Несколько окон BAS. Запуск отменён. Сверьте bas_status.');
    const status=await c.request('status',{},3000);
    const after=await editorGate(options);
    return after.blocked?blockedStatus(after,{connected:true}):{...status,...after,editorReady:true};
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

export async function withLaunchLock(run) {
  const lockPath = join(home,'.opening');
  const lock = await open(lockPath,'wx').catch(() => { throw Error('BAS уже запускается или переподключается. Проверьте bas_status.'); });
  try { return await run(); }
  finally {
    await lock.close();
    await unlink(lockPath);
  }
}

export async function openProject(file) {
  const dir = await runtime();
  return withLaunchLock(async()=>{
    const project = await selectProject(dir,file);
    const active = await current({dir});
    if (active?.blocked) return {...active,opened:false,launchRequested:false};
    if (active) {
      if (same(project,active.project)) return {...active,opened:false};
      throw Error('Уже открыт другой редактор. Сохраните изменения и завершите запись в BAS перед переключением.');
    }
    const child = spawn(join(dir,'BrowserAutomationStudio.exe'),['--testing',project,'--notasksingleinstance'],
      {cwd:dir,stdio:'ignore',detached:true,shell:false});
    await once(child,'spawn');
    child.unref();
    const until = Date.now()+30000;
    while (Date.now() < until) {
      await delay(500);
      let session;
      try { session = await current({dir,pid:child.pid}); } catch { continue; }
      if (session?.blocked) return {...session,opened:false,launchRequested:true,expectedProject:project};
      if (!session || (session.busy && Date.now()+1500 < until)) continue;
      if (!same(project,session.project)) throw Error('Открыт другой проект. Сверьте bas_status.');
      return {...session,opened:true};
    }
    throw Error('BAS запущен, но готовность не подтверждена. Проверьте окно приложения и bas_status перед повтором.');
  });
}

if (process.argv[1] && same(process.argv[1],fileURLToPath(import.meta.url))) {
  try {
    const result=await openProject(process.argv[2]);
    console.log(result);
    if (result.blocked) process.exitCode=2;
  }
  catch(e) { console.error(e.message); process.exitCode = 1; }
}
