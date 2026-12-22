import { randomUUID } from 'node:crypto';
import { mkdir, readFile, readdir, rename, rmdir, stat, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { runtimeHome, runtimeKey } from './runtime-project.mjs';

const subscription = /^[a-f0-9]{32}$/;
const eventFile = /^\d{1,10}-\d{1,10}-\d{13}-\d{1,10}-\d{1,15}\.json$/;
const nonce = () => randomUUID().replaceAll('-','');
async function publish(path,data) {
  const temp=path+'.'+nonce()+'.tmp';
  await writeFile(temp,JSON.stringify(data),{flag:'wx'});
  try { await rename(temp,path); } catch (e) { await unlink(temp).catch(()=>{}); throw e; }
}

// FileSystem is the synchronous, built-in BAS bridge available in both hosts.
// Each subscriber consumes its own short-lived files. Never read arbitrary paths
// from the script, and never write raw network data to the spool.
async function removeInbox(dir) {
  for (const e of await readdir(dir,{withFileTypes:true})) {
    if (e.isFile() && (eventFile.test(e.name) || /^[0-9-]+\.ready$/.test(e.name) || e.name==='lease.json'))
      await unlink(join(dir,e.name)).catch(()=>{});
  }
  await rmdir(dir).catch(()=>{});
}

async function refresh(root) {
  const rows=[];
  for (const entry of await readdir(root,{withFileTypes:true})) {
    if (!entry.isDirectory() || !subscription.test(entry.name)) continue;
    const dir=join(root,entry.name);
    try {
      const row=JSON.parse(await readFile(join(dir,'lease.json'),'utf8'));
      if (row.id!==entry.name || !['client','browser','both'].includes(row.source)) continue;
      if (row.until>Date.now() && row.until<=Date.now()+20000) rows.push(row);
      else if (row.until<Date.now()-60000) await removeInbox(dir);
    } catch { /* subscription just opened or closed */ }
  }
  await publish(join(root,'listeners.json'),rows);
}

export async function subscribe({project,sources,receive,error}) {
  const root=join(runtimeHome,await runtimeKey(project)), id=nonce();
  const dir=join(root,id);
  await mkdir(root,{recursive:true});
  await mkdir(dir);
  const lease=async()=>{
    await publish(join(dir,'lease.json'),{id,source:sources,until:Date.now()+12000});
    await refresh(root);
  };
  let closed=false, reading, renewing;
  async function poll() {
    const entries=await readdir(dir,{withFileTypes:true});
    const rows=[];
    for (const file of entries) {
      if (closed) return;
      if (!file.isFile() || !eventFile.test(file.name)) continue;
      const path=join(dir,file.name);
      try {
        const meta=await stat(path);
        if (meta.size>65536) throw Error();
        const text=await readFile(path,'utf8');
        if (!text.endsWith('\n') && Date.now()-meta.mtimeMs<3000) continue;
        const row=JSON.parse(text);
        if (file.name!==row.worker+'-'+row.n+'.json' ||
            !row.worker.startsWith(row.pid+'-'+row.thread+'-') ||
            ![row.pid,row.thread,row.browserPid,row.n,row.time].every(v=>Number.isSafeInteger(v) && v>=0) ||
            !row.pid || Math.abs(Date.now()-row.time)>120000) throw Error();
        await unlink(path);
        rows.push(row);
      } catch (e) {
        if (['EBUSY','EPERM','ENOENT'].includes(e.code)) continue;
        error(); await unlink(path).catch(()=>{});
      }
    }
    rows.sort((a,b)=>a.time-b.time || a.n-b.n);
    for (const row of rows) if (!closed) {
      try { receive(row); } catch { error(); }
    }
  }
  try { await lease(); } catch(e) { await removeInbox(dir); throw e; }
  const timer=setInterval(()=>{
    if (!reading) reading=poll().catch(error).finally(()=>{reading=null;});
  },45);
  const pulse=setInterval(()=>{
    if (!renewing) renewing=lease().catch(error).finally(()=>{renewing=null;});
  },3000);
  const ready=async(worker,pid)=>{
    if (!closed && /^[0-9-]+$/.test(worker) && Number.isSafeInteger(pid))
      await writeFile(join(dir,worker+'-'+pid+'.ready'),'1');
  };
  const close=async()=>{
    closed=true;
    clearInterval(timer); clearInterval(pulse);
    await Promise.all([reading,renewing]);
    await unlink(join(dir,'lease.json')).catch(()=>{});
    await refresh(root).catch(error);
    await removeInbox(dir);
  };
  return {ready,close};
}
