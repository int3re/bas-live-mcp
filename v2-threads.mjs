import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {randomUUID} from 'node:crypto';
import {join} from 'node:path';
import {lstat,readFile} from 'node:fs/promises';
import {setTimeout as delay} from 'node:timers/promises';
import {workerStatus} from './worker-store.mjs';
import {context} from './worker-project.mjs';
import {locked,writeAtomic} from './v2-project.mjs';

async function metrics(rows) {
  const ids=[...new Set(rows.flatMap(r=>[r.pid,r.browserPid]).filter(n=>Number.isSafeInteger(n)&&n>0))];
  if (!ids.length)return [];
  const script='$ids=@($env:BAS_WORKER_IDS.Split(",")|ForEach-Object {[int]$_}); '+
    '$items=@(Get-CimInstance Win32_PerfFormattedData_PerfProc_Process | Where-Object { $_.IDProcess -in $ids } | '+
    'ForEach-Object { @{pid=$_.IDProcess;cpu=$_.PercentProcessorTime;workingSetBytes=$_.WorkingSet} }); '+
    '[Console]::Write((ConvertTo-Json -InputObject $items -Compress))';
  const {stdout}=await promisify(execFile)(join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe'),
    ['-NoProfile','-NonInteractive','-Command',script],{windowsHide:true,timeout:6000,env:{...process.env,BAS_WORKER_IDS:ids.join(',')}});
  return JSON.parse(stdout);
}

export async function threads(p,signal) {
  const result=await workerStatus(p,signal);
  let sources;
  try {sources=(await context(p.project)).rows;}catch{}
  const now=Date.now();
  const rows=result.workers.map(w=>({...w,function:sources?.find(r=>r.id===w.blockId)?.functionName,
    lastProgressMs:now-w.lastSeen,possiblyIdle:w.active&&!w.paused&&now-w.lastSeen>=p.idleMs}));
  return {...result,workers:rows,processes:p.metrics?await metrics(rows).catch(()=>null):undefined,
    scope:'returned page',active:rows.filter(r=>r.active).length,complete:rows.filter(r=>r.phase==='complete').length,
    withFault:rows.filter(r=>r.fault).length,paused:rows.filter(r=>r.paused).length};
}

export async function threadCommand(p,signal) {
  if((p.action==='observe')!==!!p.names || p.names?.some(n=>/PASS|TOKEN|COOKIE|SECRET|KEY|CREDENTIAL|AUTH|SESSION|LOGIN|EMAIL|PHONE/.test(n)))
    throw Error('Только для observe задайте names с обычными переменными.');
  const {root}=await context(p.project,false);
  const state=async()=> (await workerStatus({project:p.project,worker:p.worker},signal)).workers[0];
  const cmd={id:randomUUID(),worker:p.worker,action:p.action,until:Date.now()+p.leaseMs,names:p.names};
  await locked(root,async()=>{
    const w=await state();
    if (!w?.active || w.controlVersion!==2 || w.revision!==p.revision)
      throw Error('Требуется активный worker из копии 2.0 и его актуальная revision.');
    if (w.paused && p.action==='observe')throw Error('Сначала завершите паузу.');
    const file=join(root,'control-'+p.worker+'.json');
    const info=await lstat(file).catch(e=>{if(e.code!=='ENOENT')throw e;});
    if(info){
      if(!info.isFile()||info.size>4096)throw Error('Неожиданный файл управления.');
      const prev=JSON.parse(await readFile(file,'utf8'));
      if(prev.until>Date.now() && prev.id!==w.controlId && !(prev.action==='pause'&&p.action==='resume'))
        throw Error('Предыдущая команда ещё не получена. Сверьте bas_worker_status.');
    }
    await writeAtomic(file,JSON.stringify(cmd));
  });
  const until=Date.now()+p.waitMs;
  do {
    const row=await state();
    if (row?.controlId===cmd.id)return {state:'received',action:cmd.action,worker:row,
      ...(cmd.action==='restart'?{retryDependsOnBasLimits:true}:{})};
    if(Date.now()>=until)break;
    await delay(175,undefined,{signal});
  } while (true);
  return {state:'queued',commandId:cmd.id,until:cmd.until,worker:p.worker};
}
