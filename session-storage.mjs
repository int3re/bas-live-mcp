// Owned, short-lived BAS workspaces only. Never glob and delete .lab or .runtime.
import {execFile} from 'node:child_process';
import {createHash,randomUUID} from 'node:crypto';
import {constants} from 'node:fs';
import {copyFile,link,lstat,mkdir,readFile,readdir,realpath,rename,rmdir,symlink,unlink,writeFile} from 'node:fs/promises';
import {basename,dirname,join,relative,resolve,sep} from 'node:path';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';
import {setTimeout as delay} from 'node:timers/promises';

export const workspace=resolve(fileURLToPath(new URL('.',import.meta.url)));
const uuid=/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
const version=/^\d+\.\d+\.\d+$/;
const marker='.bas-mcp-session.json';
const shared=/^(?:html|modules|Worker\.\d+|custom|config|bearer|platforms|translations|iconengines|imageformats)$/i;
const cache=/^(?:prof|cache|GPUCache|cache_helper|external|t|x|helperipc|s|e)$/i;
const engineFile=/^(?:[\w.+-]+\.dll|FastExecuteScript\.exe|mongod(?:ump)?\.exe|mongorestore\.exe|RemoteExecuteScript\.exe|Scheduler\.exe)$/i;
const copies=/^(?:MongoWrapper\.dll|browser_versions\.json|browser_code\.txt|chrome_command_line\.txt|settings_(?:interface|worker|multilogin)\.ini)$/i;
const disposable=/^(?:modules_transfered\.txt|remote_debugging_port\.txt|not_first_run\.txt)$/i;
const safeName=/^(?:projectbackups?|backups?|logs?|results?|output|downloads?|\.git|\.codex|\.env|mcp\.json|settings\.json|.*\.xml(?:\..*)?|.*\.(?:bak|backup|mjs|ps1|har|pcap|sqlite|db)|(?:result|report|evidence|output)[-_.].*|(?:debug|panic)\.txt)$/i;
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
const same=(a,b)=>process.platform==='win32'?a.toLowerCase()===b.toLowerCase():a===b;
const missing=e=>{if(e.code!=='ENOENT') throw e;};
const stat=path=>lstat(path).catch(missing);
const entries=async path=>(await readdir(path,{withFileTypes:true}).catch(missing))||[];
const empty=async dir=>rmdir(dir).catch(e=>{if(!['ENOENT','ENOTEMPTY','EEXIST'].includes(e.code)) throw e;});
const validPid=n=>Number.isSafeInteger(n) && n>0 && n<=0x7fffffff;
function active(pid) {
  if(!validPid(pid)) return true;
  try { process.kill(pid,0);return true; } catch(e) {return e.code!=='ESRCH';}
}

// Check every ancestor, including .runtime and .lab, before any mutation.
// Junctions to BAS are detached at their own directory entry, never traversed.
export async function plain(base,path,create=false) {
  base=resolve(base);path=resolve(path);
  const parts=relative(base,path).split(sep);
  if(!parts[0] || parts.some(p=>!p || p==='..' || p.includes(':'))) throw Error('Invalid storage boundary');
  let dir=base;
  for(const name of parts) {
    dir=join(dir,name);
    if(create) await mkdir(dir).catch(e=>{if(e.code!=='EEXIST') throw e;});
    const info=await stat(dir);
    if(!info) return false;
    if(!info.isDirectory() || info.isSymbolicLink() || !same(await realpath(dir),dir))
      throw Error('Unsafe storage directory: '+name);
  }
  return true;
}

async function json(path) {
  const info=await stat(path);
  if(!info) return;
  if(!info.isFile() || info.size>65536) throw Error('Unsafe session metadata');
  return JSON.parse(await readFile(path,'utf8'));
}

async function replaceJson(root,file,data) {
  const tmp=join(root,randomUUID()+'.tmp');
  await writeFile(tmp,JSON.stringify(data),{flag:'wx',mode:0o600});
  await rename(tmp,join(root,file));
}

export async function startSession(root,kind,base=workspace) {
  await plain(base,dirname(root),true);
  await mkdir(root);
  const lease={format:1,kind,id:basename(root),owner:process.pid};
  await writeFile(join(root,marker),JSON.stringify(lease),{flag:'wx',mode:0o600});
  return root;
}

export async function setOwner(root,pid,base=workspace) {
  if(!validPid(pid) || !await plain(base,root)) throw Error('Invalid workspace owner');
  const current=await json(join(root,marker));
  if(!current) return; // A live session from before lifecycle management.
  if(current.id!==basename(root)) throw Error('Invalid session identity');
  await replaceJson(root,marker,{...current,owner:pid});
}

export async function rememberCopy(root,file,original,base=workspace) {
  if(!await plain(base,root)) throw Error('Missing workspace');
  const current=await json(join(root,marker));
  const digest=sha(await readFile(file));
  await replaceJson(root,marker,{...current,copy:basename(file),digest,original});
}

// A live Worker can outlive its parent or an MCP client. Also cover the gap
// between CreateProcess, the PID acknowledgement and a database restart.
export async function enginesIdle() {
  if(process.platform!=='win32') return true;
  const command=String.raw`
    $ErrorActionPreference='Stop'
    $p=Get-CimInstance Win32_Process | Where-Object {
      $_.ProcessId -ne $PID -and (
        $_.Name -match '^(BrowserAutomationStudio|Worker|FastExecuteScript|McpLab[0-9a-f]{8}|RemoteExecuteScript(Silent)?)\.exe$' -or
        ($_.Name -eq 'chrome.exe' -and $_.CommandLine -match 'bas-mcp[\\/]\.(runtime|lab)') -or
        ($_.Name -eq 'powershell.exe' -and $_.CommandLine -match 'background-desktop\.ps1.+-Kind (record|studio|run|demo|runtime) ') -or
        ($_.Name -eq 'node.exe' -and $_.CommandLine -match 'worker-(exe|release)-check\.mjs"? +verify')
      )
    }
    if (!$p) { 'idle' }`;
  const shell=join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe');
  const {stdout}=await promisify(execFile)(shell,['-NoProfile','-NonInteractive','-Command',command],
    {windowsHide:true,timeout:12000});
  return stdout.trim()==='idle';
}


// Strict allow-list at the workspace level. Even a generated profile may
// contain an exported project, backup or test output. Keep those in place.
async function pruneTree(path,dependencies=false) {
  for(const item of await entries(path)) {
    const cacheFile=item.isFile() && /^(?:LOG|(?:heavy_ad_intervention_opt_out|declarative_performance_observer|cache|first_party_sets)\.db)$/.test(item.name);
    if(!cacheFile && !dependencies && (safeName.test(item.name) ||
       (/\.log$/i.test(item.name) && !/^\d+\.log$/i.test(item.name)))) continue;
    if(dependencies && /^(?:projectbackups?|backups?|.*\.xml(?:\..*)?|.*\.bak|mcp\.json)$/i.test(item.name)) continue;
    const child=join(path,item.name);
    const info=await lstat(child);
    if(info.isSymbolicLink()) continue;
    if(info.isDirectory()) {
      if(!same(await realpath(child),child)) throw Error('Unexpected redirected cache');
      await pruneTree(child,dependencies || item.name==='node_modules');
    } else if(info.isFile()) await unlink(child);
  }
  await empty(path);
}

async function cleanEngine(base,cwd,unpacked=false) {
  if(!await plain(base,cwd)) return;
  for(const item of await entries(cwd)) {
    const path=join(cwd,item.name);
    if(item.isSymbolicLink()) {
      if(shared.test(item.name)) await unlink(path);
      continue;
    }
    if(item.isDirectory() && (cache.test(item.name) ||
        unpacked && (shared.test(item.name) || /^(c|ex|old|examples)$/.test(item.name)))) {
      if(await plain(base,path)) await pruneTree(path);
    } else if(item.isFile() && (copies.test(item.name) || disposable.test(item.name) ||
             unpacked && engineFile.test(item.name))) await unlink(path);
  }
  await empty(cwd);
}

async function unchanged(base,root,kind,lease) {
  const {copy,digest,original}=lease;
  if(typeof copy!=='string' || !/^[^\\/:*?"<>|]+\.xml$/i.test(copy) || !/^[a-f0-9]{64}$/.test(digest)) return;
  const folder=kind==='record'?join(root,'xml'):join(root,'apps','work');
  if(!await plain(base,folder)) return;
  const path=join(folder,copy);
  const info=await stat(path);
  if(!info?.isFile() || info.nlink!==1 || sha(await readFile(path))!==digest) return;
  if(kind==='record') {
    // Never discard the only copy, or an edited/replaced project. No network paths.
    if(!/^[a-z]:[\\/][^:*?"<>|]+\.xml$/i.test(original) || same(resolve(original),path)) return;
    const source=await stat(original);
    if(!source?.isFile() || source.size!==info.size || !same(await realpath(original),resolve(original)) ||
        sha(await readFile(original))!==digest) return;
  } else if(copy!=='project.xml') return;
  await unlink(path);
  await empty(folder);
}

async function release(base,root,kind,lease) {
  await unchanged(base,root,kind,lease);
  if(kind==='record') {
    const apps=join(root,'apps');
    if(await plain(base,apps)) {
      for(const row of await entries(apps))
        if(row.isDirectory() && version.test(row.name)) await cleanEngine(base,join(apps,row.name));
      await empty(apps);
    }
    if(await plain(base,join(root,'xml'))) await empty(join(root,'xml'));
  } else {
    await cleanEngine(base,join(root,'apps','work'),true);
    if(await plain(base,join(root,'apps'))) await empty(join(root,'apps'));
  }
  // Preserve all unrecognised files, including edits, logs, projectbackups
  // and custom outputs. The archive is not a candidate for future sweeps.
  const scratch=join(root,'not_first_run.txt');
  if((await stat(scratch))?.isFile()) await unlink(scratch);
  const archive=join(base,'.runtime','retained',kind);
  await plain(base,archive,true);
  const dest=join(archive,lease.id);
  if(await stat(dest)) throw Error('Conflicting retained session');
  await rename(root,dest);
  await unlink(join(dest,marker));
  await empty(dest);
}

async function subdirs(base,path,re) {
  if(!await plain(base,path)) return [];
  return (await entries(path)).filter(d=>d.isDirectory() && re.test(d.name)).map(d=>join(path,d.name));
}

async function launchBusy(base) {
  // Ignore a stale launch guard for storage recovery only. Other lock
  // formats and unreadable guards still block all cleanup.
  try {
    const lock=await json(join(base,'.opening'));
    return lock!==undefined && (lock?.format!==1 || active(lock.owner));
  } catch {return true;}
}

export async function sweep({base=workspace,idle=enginesIdle,apply=true}={}) {
  const report={ready:0,cleaned:0,active:0,unmanaged:0,deferred:0,errors:[]};
  const runtime=join(base,'.runtime');
  const candidates=[];
  for(const dir of await subdirs(base,join(runtime,'record'),/^[a-f0-9]{20}$/))
    for(const root of await subdirs(base,dir,uuid)) candidates.push([root,'record']);
  for(const root of await subdirs(base,join(runtime,'fast'),uuid)) candidates.push([root,'fast']);
  for(const root of await subdirs(base,join(base,'.lab'),fixturePattern)) candidates.push([root,'fixture']);
  let ready;
  for(const [root,kind] of candidates) {
    try {
      if(!await plain(base,root)) continue;
      const lease=await json(join(root,marker));
      if(!lease || lease.format!==1 || lease.kind!==kind || lease.id!==basename(root) || !validPid(lease.owner)) {
        report.unmanaged++;continue;
      }
      const bound=kind==='record' && await json(join(dirname(root),'session.json'));
      if((lease.finished!==true && active(lease.owner)) || (bound?.id===lease.id && active(bound.pid)) ||
         (lease.enginePid!==undefined && active(lease.enginePid))) {report.active++;continue;}
      ready??=await idle();
      if(!ready || await launchBusy(base)) {report.deferred++;continue;}
      report.ready++;
      if(!apply) continue;
      // Another MCP server may have completed cleanup, or taken over on restart.
      const current=await json(join(root,marker));
      if(current?.owner!==lease.owner || current.enginePid!==lease.enginePid ||
         (current.finished!==true && active(current.owner))) continue;
      if(kind==='fixture') await releaseFixture(base,root,current);
      else await release(base,root,kind,current);
      report.cleaned++;
    } catch(e) {if(e.code!=='ENOENT') report.errors.push({id:basename(root),code:e.code||'unsafe'});}
  }
  await sweepDemos(base,apply,report,async()=>ready??=await idle());
  return report;
}

export async function maintain({settle=false}={}) {
  try {
    let result=await sweep();
    // On Windows Worker.exe can outlive FastExecuteScript by several seconds.
    // Never force an exit. Retry only after a launch and leave long-lived
    // or locked sessions to the next periodic or startup sweep.
    if(settle) for(const ms of [750,1500,3000,5000]) {
      if(!(result.deferred || result.errors.some(e=>['EBUSY','EPERM','EACCES'].includes(e.code))) ||
         await launchBusy(workspace)) break;
      await delay(ms);
      result=await sweep();
    }
    if(result.errors.length) console.error('BAS storage cleanup deferred:',result.errors);
  } catch(e) { console.error('BAS storage unavailable:',e.code||'unsafe'); }
}

export async function finishSession(root,base=workspace) {
  if(!await plain(base,root)) return;
  const lease=await json(join(root,marker));
  if(lease?.owner!==process.pid) return;
  // Only release our own lease. A live or unacknowledged engine still blocks sweep.
  await replaceJson(root,marker,{...lease,finished:true});
  if(base===workspace) await maintain({settle:lease.kind==='fast'});
  else await sweep({base});
}

// The launcher reads project.xml relative to its own EXE. Share the immutable
// executables, modules and Worker trees, never project.xml, s, e or profiles.
export async function fastWorkspace(source,base=workspace) {
  source=await realpath(source || join(base,'.runtime','autopilot-engine'));
  const exe=join(source,'FastExecuteScript.exe');
  if(!(await lstat(exe)).isFile() || !same(await realpath(exe),exe)) throw Error('Expected FastExecuteScript.exe');
  const root=await startSession(join(base,'.runtime','fast',randomUUID()),'fast',base);
  // BAS also writes logs and project backups two levels above cwd.
  const dir=join(root,'apps','work');
  const close=()=>finishSession(root,base);
  try {
    await mkdir(dir,{recursive:true});
    await mkdir(join(dir,'s'));
    for(const item of await readdir(source,{withFileTypes:true})) {
      const from=join(source,item.name),to=join(dir,item.name);
      if(shared.test(item.name) && (item.isDirectory() || item.isSymbolicLink())) {
        await symlink(await realpath(from),to,'junction');
      } else if(item.isFile() && engineFile.test(item.name)) {
        try {await link(from,to);}
        catch(e) {
          if(e.code!=='EXDEV') throw e;
          await copyFile(from,to,constants.COPYFILE_EXCL);
        }
      } else if(item.isFile() && copies.test(item.name)) await copyFile(from,to,constants.COPYFILE_EXCL);
    }
    const entry=join(dir,'project.xml');
    const bind=async enginePid=>{
      if(!validPid(enginePid) || !await plain(base,root)) throw Error('Invalid engine PID');
      const current=await json(join(root,marker));
      if(current?.owner!==process.pid || current.finished) throw Error('Inactive test workspace');
      await replaceJson(root,marker,{...current,enginePid});
    };
    return {root,dir,entry,close,bind,track:()=>rememberCopy(root,entry,undefined,base)};
  } catch(e) {await close();throw e;}
}

export function testEngine() {
  const dir=process.env.BAS_RUNTIME;
  return process.env.BAS_TEST_ENGINE || (dir && /[\\/]\.lab[\\/]/i.test(dir)?dir:undefined);
}

const fixturePattern=/^(?:(?:worker|worker-dom|runtime|test-pilot)-[a-f0-9-]{36}|vidu-[a-f0-9]{8}|record-[a-zA-Z0-9]{6})$/;
const generatedXml=/^(?:source(?:\.mcp-workers-[a-f0-9]{10}|\.mcp-[a-f0-9]{8})?|palette|native|Проект 6|stale|example)\.xml$/;

// Register only XML that the standalone test itself created with flag wx.
// A normal bas_worker_prepare or bas_traffic_prepare is never disposable.
export async function trackFixture(file,base=workspace) {
  const root=dirname(resolve(file)),name=basename(file);
  if(!same(dirname(root),join(base,'.lab')) || !fixturePattern.test(basename(root)) ||
      !generatedXml.test(name) || !await plain(base,root)) throw Error('Not a generated fixture');
  const data=await json(join(root,marker));
  if(data.kind!=='fixture' || data.owner!==process.pid) throw Error('Not our test');
  const bytes=await readFile(file);
  const key=/\/\*BAS_MCP_RUNTIME_V1:([a-f0-9]{32})\*\//.exec(bytes.toString())?.[1];
  const row={name,digest:sha(bytes)};
  if(key && name==='source.mcp-workers-'+key.slice(0,10)+'.xml') {
    const dir=join(base,'.runtime',key);
    if(await plain(base,dir)) {
      const metadata=await readFile(join(dir,'project.json'));
      if(JSON.parse(metadata).output===row.digest) Object.assign(row,{key,meta:sha(metadata)});
    }
  }
  data.files=[...(data.files||[]).filter(f=>f.name!==name),row];
  await replaceJson(root,marker,data);
}

async function releaseFixture(base,root,lease) {
  for(const {name,digest,key,meta} of lease.files||[]) {
    if(typeof name!=='string' || !generatedXml.test(name)) continue;
    const file=join(root,name);
    const info=await stat(file);
    if(!info?.isFile() || info.nlink!==1 || sha(await readFile(file))!==digest) continue;
    if(typeof key==='string' && /^[a-f0-9]{32}$/.test(key) && name==='source.mcp-workers-'+key.slice(0,10)+'.xml') {
      const dir=join(base,'.runtime',key),path=join(dir,'project.json');
      if(await plain(base,dir) && (await stat(path))?.isFile()) {
        const bytes=await readFile(path);
        const data=JSON.parse(bytes);
        if(sha(bytes)===meta && data.output===digest && same(resolve(data.source),join(root,'source.xml'))) {
          await unlink(path);
          await empty(dir);
        }
      }
    }
    await unlink(file);
  }
  await unlink(join(root,marker));
  await empty(root);
}

// Preserve the last verified package while its replacement is being tested.
const demoMarker='.bas-mcp-build.json';
const demoPattern=/^exe-[a-f0-9]{8}$/;
export async function markDemo(folder,state,base=workspace) {
  folder=resolve(folder);
  if(!same(dirname(folder),join(base,'.lab')) || !demoPattern.test(basename(folder)) ||
     !await plain(base,folder)) return;
  const previous=await json(join(folder,demoMarker));
  if(!previous && state!=='packing') return;
  if(previous && (previous.id!==basename(folder) || previous.format!==1)) throw Error('Invalid demo marker');
  const data=previous || {id:basename(folder),format:1,created:Date.now()};
  if(state==='verified') {data.verified=Date.now();data.dirty=true;}
  if(state==='packed') data.packed=true;
  if(state==='started' || state==='closed') {data.dirty=true;data.attempted=true;}
  if(state!=='verified') data.owner=state==='packing' || state==='started'?process.pid:null;
  await replaceJson(folder,demoMarker,data);
}

export async function cleanLocalBuilds(ids,{base=workspace,idle=enginesIdle}={}) {
  const report={ready:0,active:0,cleaned:0,deferred:0,errors:[]};
  if(ids.some(id=>typeof id!=='string'||!/^[a-f0-9]{8}$/.test(id)))throw Error('Invalid local build ID.');
  await sweepDemos(base,true,report,idle,new Set(ids.map(id=>'exe-'+id)));
  return report;
}
async function sweepDemos(base,apply,report,idle,only) {
  const builds=[];
  for(const folder of await subdirs(base,join(base,'.lab'),demoPattern)) {
    const data=await json(join(folder,demoMarker));
    if(data?.format===1 && data.id===basename(folder) && Number.isSafeInteger(data.created))
      builds.push({folder,...data});
  }
  const last=builds.filter(x=>x.verified).sort((a,b)=>b.verified-a.verified)[0];
  const pending=builds.filter(x=>x.packed && !x.verified && !x.attempted && (!last || x.created>last.verified))
    .sort((a,b)=>b.created-a.created)[0];
  for(const build of builds) {
    const {folder,owner,id}=build;
    if(only && !only.has(id))continue;
    const keep=build===last || build===pending;
    if(keep && !build.dirty) continue;
    if(owner!==null && active(owner)) {report.active++;continue;}
    if(!await idle() || await launchBusy(base)) {report.deferred++;continue;}
    report.ready++;
    if(!apply) continue;
    try {
      const latest=await json(join(folder,demoMarker));
      if(!latest || latest.owner!==owner || latest.verified!==build.verified) {report.deferred++;continue;}
      const name='McpLab'+id.slice(4),dist=join(folder,name);
      if(await plain(base,dist)) {
        for(const user of await subdirs(base,join(dist,'appslocal'),/^[a-f0-9]{8}$/i))
          for(const sid of await subdirs(base,user,/^SID[a-f0-9]{8}$/i)) {
            const engine=join(sid,'engine');
            await cleanEngine(base,engine,true);
            if(await plain(base,engine)) {
              // Leave no half-unpacked engine for the next launcher. Preserve
              // data/output and diagnostics separately from the fresh engine.
              const results=join(folder,'results');
              await plain(base,results,true);
              await rename(engine,join(results,'engine-'+randomUUID()));
            }
          }
        if(!keep) {
          for(const v of await subdirs(base,join(dist,'engines'),version)) {
            const zip=join(v,'engine.zip');
            if((await stat(zip))?.isFile()) await unlink(zip);
            await empty(v);
          }
          // Preserve data/project.xml, outputs, reports and all non-launcher files.
          for(const item of await entries(dist)) {
            const path=join(dist,item.name);
            if(item.isFile() && (item.name===name+'.exe' || engineFile.test(item.name))) await unlink(path);
            if(item.isDirectory() && /^(bearer|iconengines|imageformats|platforms|translations)$/.test(item.name)
                && await plain(base,path)) await pruneTree(path);
          }
        }
      }
      if(keep) await replaceJson(folder,demoMarker,{...await json(join(folder,demoMarker)),owner:null,dirty:false});
      else await unlink(join(folder,demoMarker));
      report.cleaned++;
    } catch(e) {report.errors.push({id,code:e.code||'unsafe'});}
  }
}

if(process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  const apply=process.argv[2]==='--apply';
  const report=await sweep({apply});
  console.log(JSON.stringify({apply,...report},null,2));
  if(report.errors.length) process.exitCode=1;
}
