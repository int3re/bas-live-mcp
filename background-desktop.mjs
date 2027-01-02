import {spawn} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {join,relative} from 'node:path';
import {fileURLToPath} from 'node:url';
import {ensureWorkerSettings} from './worker-settings.mjs';

const helper=fileURLToPath(new URL('./background-desktop.ps1',import.meta.url));
const desktopId=/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/;
const failed=()=>Error('Фоновый запуск BAS не подтверждён. Запуск на основном рабочем столе запрещён. Проверьте bas_status, не повторяйте команду автоматически.');

export function desktopCommand(kind,id,pid) {
  if (!['studio','run','record','runtime','demo','dialog','fields','check'].includes(kind) ||
      typeof id!=='string' || !desktopId.test(id)) throw failed();
  if (['fields','check'].includes(kind) && !(Number.isSafeInteger(pid) && pid>0)) throw failed();
  return ['-NoLogo','-NoProfile','-NonInteractive','-File',helper,'-Kind',kind,'-SessionId',id,
    ...(['fields','check'].includes(kind)?['-StudioPid',String(pid)]:[])];
}

export function desktopShell() {
  if (process.platform!=='win32' || !process.env.SystemRoot) throw failed();
  return join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe');
}

// An existing session never passes through this path. Only our known test
// copies qualify for cleanup when the standalone test runner exits.
export function fixtureOwner(project,owner) {
  if (!project || !/^[1-9]\d{0,8}$/.test(owner||'')) return;
  const file=relative(fileURLToPath(new URL('.',import.meta.url)),project).replaceAll('\\','/');
  if (/^\.lab\/exe-[a-f0-9]{8}\/demo\.mcp-workers-[a-f0-9]{10}\.xml$/.test(file))return owner;
  if (/^(?:\.lab\/(?:demo|traffic)\.xml|\.lab\/vidu-[0-9a-f]{8}\/(?:native|source\.mcp-workers-[0-9a-f]{10})\.xml|\.lab\/record-[a-zA-Z0-9]{6}\/Проект 6\.xml|examples\/test_vidu_browser(?:_fixed)?\.xml)$/.test(file))
    return owner;
}

// The helper returns the real BAS PID on its first line and mirrors its exit
// status. The PID belongs to BAS, not to the hidden PowerShell supervisor.
export async function launchBackground(kind,{cwd,dir,id=randomUUID(),project}) {
  if (!['studio','run','record','runtime','demo'].includes(kind) || !cwd ||
      (!dir && kind!=='runtime' && kind!=='demo')) throw failed();
  // FastExecuteScript runs in its own engine directory, outside prepareRecord.
  if (kind==='runtime') await ensureWorkerSettings(cwd);
  const env=Object.fromEntries(Object.entries(process.env).filter(([key])=>
    !/^BAS_(?:RESOURCE_|MCP_TEST_OWNER$|STUDIO_ROOT$)/i.test(key)));
  if (dir) env.BAS_STUDIO_ROOT=dir;
  const owner=fixtureOwner(project,process.env.BAS_MCP_TEST_OWNER);
  if (owner) env.BAS_MCP_TEST_OWNER=owner;
  // A smoke test can reconnect with a new MCP client midway through a run.
  // Keep the fixture supervisor outside the first server's Windows job.
  // The demo launcher returns immediately so the verifier can attach to
  // the running threads. Its detached relay waits for exit and reaps caches.
  const relay=!!owner || kind==='demo';
  const exe=relay?process.execPath:desktopShell();
  const args=relay?[fileURLToPath(new URL('./fixture-supervisor.mjs',import.meta.url)),kind,id]
    :desktopCommand(kind,id);
  const host=spawn(exe,args,{
    cwd,env,windowsHide:true,detached:relay,shell:false,stdio:['ignore','pipe','ignore']
  });
  const done=new Promise(resolve=>{
    host.once('close',(code,signal)=>resolve({code,signal}));
  });
  const pid=await new Promise((resolve,reject)=>{
    let output='';
    const fail=()=>{clearTimeout(timer);reject(failed());};
    const timer=setTimeout(()=>{
      // Never start a second copy if the launch acknowledgement was lost.
      host.unref();
      host.stdout.unref?.();
      fail();
    },15000);
    host.once('error',fail);
    host.stdout.once('error',fail);
    host.stdout.once('end',fail);
    host.stdout.setEncoding('ascii');
    host.stdout.on('data',chunk=>{
      output+=chunk;
      if (output.length>24) return fail();
      if (!output.includes('\n')) return;
      clearTimeout(timer);
      if (!/^[1-9]\d{0,9}\r?\n$/.test(output) || Number(output)>0xffffffff) return fail();
      resolve(Number(output));
    });
  });
  return {pid,done,
    get exitCode(){return host.exitCode;},
    get signalCode(){return host.signalCode;},
    unref(){host.unref();host.stdout.unref?.();},
    kill(){
      if (host.exitCode!==null || host.signalCode!==null) return;
      try {process.kill(pid);} catch(e) {if (e.code!=='ESRCH') throw e;}
    }
  };
}
