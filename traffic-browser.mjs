import { execFile } from 'node:child_process';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { channel } from './devtools.mjs';
import { BrowserEvents, resourceType } from './browser-events.mjs';
import { formatTraffic } from './traffic-format.mjs';
import {maskResponse,maskText} from './browser-output.mjs';

// Pin both loopback endpoints to the same installed BAS worker. Never search
// for other browsers or accept caller-supplied hosts, ports or target ids.
const locate = String.raw`
$ErrorActionPreference = 'Stop'
$root = [IO.Path]::GetFullPath($env:BAS_TRAFFIC_DIR)
$editor = @(Get-NetTCPConnection -LocalAddress '127.0.0.1' -LocalPort ([int]$env:BAS_TRAFFIC_PORT) -State Listen)
if ($editor.Count -ne 1) {throw 'No editor'}
$worker = Get-Process -Id $editor[0].OwningProcess
$dir = Split-Path -Parent $worker.Path
if ($worker.Name -ne 'Worker' -or (Split-Path -Parent $dir) -notin @($root,$env:BAS_TRAFFIC_SESSION) -or (Split-Path -Leaf $dir) -notmatch '^Worker\.\d+$') {throw 'Unexpected worker'}
$browser = @(Get-CimInstance Win32_Process -Filter ('ParentProcessId = ' + $worker.Id) | Where-Object { $_.ExecutablePath -eq (Join-Path $dir 'chrome\worker.exe') })
if ($browser.Count -ne 1 -or $browser[0].CommandLine -notmatch '--remote-debugging-port[= ](\d+)(?:\s|$)') {throw 'No BAS browser'}
$port = [int]$Matches[1]
$listener = @(Get-NetTCPConnection -LocalAddress '127.0.0.1' -LocalPort $port -State Listen)
if ($listener.Count -ne 1 -or $listener[0].OwningProcess -ne $browser[0].ProcessId) {throw 'Wrong owner'}
[PSCustomObject]@{port=$port;workerVersion=[int]((Split-Path -Leaf $dir).Split('.')[1]);workerPid=$worker.Id;browserPid=$browser[0].ProcessId}|ConvertTo-Json -Compress
`;
export function browserEndpoint(address,port) {
  const prefix = 'ws://127.0.0.1:'+port+'/devtools/browser/';
  if (typeof address !== 'string' || !address.startsWith(prefix) ||
      !/^[a-f0-9-]{32,40}$/i.test(address.slice(prefix.length))) throw Error('BAS вернул неожиданный адрес браузера.');
  return address;
}

export async function browserInstance(editor) {
  let info;
  try {
    const executable=join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe');
    const {stdout}=await promisify(execFile)(executable,['-NoProfile','-NonInteractive','-Command',locate],{
      env:{...process.env,BAS_TRAFFIC_DIR:editor.dir,BAS_TRAFFIC_SESSION:editor.session?.cwd||editor.dir,BAS_TRAFFIC_PORT:String(editor.port)},
      windowsHide:true,timeout:6000,maxBuffer:16384
    });
    info=JSON.parse(stdout);
    if (![info.port,info.workerVersion,info.workerPid,info.browserPid].every(n=>Number.isSafeInteger(n)&&n>0) ||
        info.port<1024 || info.port>65535) throw Error();
  } catch { throw Error('Не найден отдельный браузер этого проекта BAS. Откройте браузер BAS в режиме записи.'); }
  return {...info,address:await addressAt(info.port)};
}

export async function browserAddress(editor) {
  return (await browserInstance(editor)).address;
}

export async function addressAt(port) {
  const r=await fetch('http://127.0.0.1:'+port+'/json/version',{redirect:'error',signal:AbortSignal.timeout(2500)});
  if (!r.ok) throw Error('Нет ответа браузера BAS.');
  return browserEndpoint((await r.json()).webSocketDebuggerUrl,port);
}

const types = ['page','iframe','worker','shared_worker','service_worker'];
const filter = types.map(type=>({type})).concat({exclude:true});
const validId = id => typeof id === 'string' && /^[a-zA-Z0-9._-]{1,128}$/.test(id);

// Keep only the public target identity, link and projected URL. Browser contexts,
// protocol sessions, page titles and raw URLs are never part of target metadata.
function project(info,parentId) {
  if (!info || !validId(info.targetId) || !types.includes(info.type)) return;
  const url=info.url || '';
  if (typeof url!=='string' || !/^(?:about:blank|https?:|file:|data:|blob:|$)/i.test(url)) return;
  const parent=[parentId,info.parentId,info.parentFrameId,info.type==='worker' && info.openerId]
    .find(id=>validId(id) && id!==info.targetId);
  return {targetId:info.targetId,type:info.type,parent,
    url:url==='about:blank' ? url : formatTraffic({source:'browser',url},0).url};
}

function describe(target,index) {
  let node=target;
  // Shared and service workers do not always have one owning page. Never
  // associate them with a page by URL or simply choose the first open tab.
  for (let depth=0; node && depth<64; depth++) {
    if (node.type==='page') break;
    node=index.get(node.parent);
  }
  return {targetId:target.targetId,type:target.type,url:target.url,pageId:node?.type==='page' ? node.targetId : null};
}

export function targetSummaries(infos) {
  const index=new Map();
  for (const info of infos) {
    const target=project(info);
    if (target) index.set(target.targetId,target);
  }
  return [...index.values()].map(target=>describe(target,index));
}

export async function listBrowserTargets(editor) {
  const socket=await channel(await browserAddress(editor));
  try {
    const {targetInfos}=await socket.call('Target.getTargets',{filter});
    return targetSummaries(targetInfos);
  } finally { socket.close(); }
}

function resourceSummaries(frameTree) {
  const items=[], frames=[frameTree];
  const limit=2000;
  function add(url,type,info) {
    if (typeof url!=='string' || !/^https?:\/\//i.test(url)) return;
    const safe=formatTraffic({source:'browser',url},0).url;
    if (!safe) return;
    const item={url:safe,resourceType:resourceType(type)};
    if (Number.isSafeInteger(info?.contentSize) && info.contentSize>=0) item.bytes=info.contentSize;
    if (typeof info?.failed==='boolean' || typeof info?.canceled==='boolean')
      item.failed=info.failed===true || info.canceled===true;
    items.push(item);
  }
  while (frames.length && items.length<limit) {
    const tree=frames.pop();
    add(tree?.frame?.url,'Document');
    for (const resource of tree?.resources || []) {
      if (items.length>=limit) break;
      add(resource.url,resource.type,resource);
    }
    const children=tree?.childFrames || [];
    for (let i=children.length-1;i>=0;i--) frames.push(children[i]);
  }
  return items;
}

export async function observeBrowser(editor,{emit,previewChars,onClose}) {
  const url=await browserAddress(editor);
  return attachBrowser(url,{emit,previewChars,onClose});
}

// Only called after the runtime locator validates the BAS parent and both child PIDs.
export async function observeWorker(port,options) {
  return attachBrowser(await addressAt(port),options,true);
}

async function attachBrowser(url,{emit,previewChars,onClose},waitForWorker=false) {
  const supplemental=[];
  let serial=0;
  function extra(record) {
    supplemental.push({...record,seq:++serial,time:Date.now()});
    if (supplemental.length>300) supplemental.shift();
  }
  const sessions=new Map(), targets=new Map(), opening=new Set();
  let errors=0, closing=false;
  let ready;
  const firstAttached=new Promise(resolve=>{ ready=resolve; });
  const traffic=new BrowserEvents({emit,previewChars,
    getBody:(session,id)=>socket.call('Network.getResponseBody',{requestId:id},session,2500)});
  const autoAttach={autoAttach:true,waitForDebuggerOnStart:false,flatten:true,filter};
  function detach(sessionId) {
    const target=sessions.get(sessionId);
    if (!target) return;
    sessions.delete(sessionId);
    if (![...sessions.values()].includes(target)) targets.delete(target.targetId);
    traffic.detach(sessionId);
  }
  async function attach({targetInfo,sessionId},parentSession) {
    const target=project(targetInfo,sessions.get(parentSession)?.targetId);
    if (!target || !sessionId || sessions.has(sessionId)) return;
    const known=targets.get(target.targetId);
    if (known && !known.parent) known.parent=target.parent;
    targets.set(target.targetId,known || target);
    sessions.set(sessionId,known || target);
    try {
      await socket.call('Network.enable',{maxPostDataSize:131072,maxResourceBufferSize:8388608,
        maxTotalBufferSize:16777216},sessionId);
      if (!sessions.has(sessionId)) return;
      if (target.type==='page') void socket.call('Page.enable',{},sessionId).catch(()=>{});
      ready();
      if (['iframe','page'].includes(target.type))
        await socket.call('Target.setAutoAttach',autoAttach,sessionId).catch(()=>{});
    } catch { detach(sessionId); errors++; }
  }
  function handle({method,params,sessionId}) {
    if (closing) return;
    if (method === 'Target.attachedToTarget') {
      const job=attach(params,sessionId);
      opening.add(job);
      job.finally(()=>opening.delete(job));
    } else if (method === 'Target.detachedFromTarget') {
      detach(params.sessionId);
    } else if (method === 'Target.targetInfoChanged') {
      const current=targets.get(params.targetInfo?.targetId);
      if (current) {
        const next=project(params.targetInfo,current.parent);
        current.url=next?.url || '';
        if (next) current.parent=next.parent;
      }
    } else if (sessions.has(sessionId) && (method==='Page.downloadWillBegin' || method==='Page.downloadProgress')) {
      extra({kind:'download',pageId:describe(sessions.get(sessionId),targets).pageId,id:params.guid,
        state:params.state||'started',received:params.receivedBytes,total:params.totalBytes});
    } else if (sessions.has(sessionId) && /^Network\.webSocketFrame(Sent|Received)$/.test(method)) {
      const {opcode,payloadData}=params.response||{};
      let preview;
      if (opcode===1 && previewChars && typeof payloadData==='string' && payloadData.length<=32768) {
        try {preview=maskResponse(payloadData,'text/plain').slice(0,Math.min(previewChars,1000));}
        catch {preview='[redacted]';}
      }
      extra({kind:'websocket',pageId:describe(sessions.get(sessionId),targets).pageId,
        direction:method.endsWith('Sent')?'sent':'received',opcode,length:payloadData?.length,preview});
    } else if (sessions.has(sessionId) && method.startsWith('Network.')) {
      const target=method==='Network.requestWillBeSent' ? describe(sessions.get(sessionId),targets) : undefined;
      try { traffic.handle(sessionId,method,params,target)?.catch(()=>errors++); } catch { errors++; }
    }
  }
  const socket=await channel(url,handle,()=>{ if (!closing) onClose(); });
  const close=()=>{ closing=true; traffic.close(); sessions.clear(); targets.clear(); socket.close(); };
  async function resources(pageId) {
    const page=targets.get(pageId);
    if (!page || page.type!=='page') throw Error('Вкладка BAS не подключена.');
    const sessionId=[...sessions].find(([,target])=>target===page)?.[0];
    if (!sessionId) throw Error('Вкладка BAS не подключена.');
    let result;
    try { result=await socket.call('Page.getResourceTree',{},sessionId); }
    catch { throw Error('Не удалось получить список ресурсов вкладки BAS.'); }
    if (sessions.get(sessionId)!==page) throw Error('Вкладка BAS отключена.');
    return resourceSummaries(result.frameTree);
  }
  try {
    await socket.call('Target.setAutoAttach',autoAttach);
    // At startup a BAS worker may publish its browser endpoint before its first tab.
    if (waitForWorker && !sessions.size) {
      let timer;
      try { await Promise.race([firstAttached,new Promise(resolve=>{timer=setTimeout(resolve,1000);})]); }
      finally { clearTimeout(timer); }
    }
    await Promise.all([...opening]);
    if (!sessions.size) throw Error('Браузер BAS не предоставил вкладку для наблюдения.');
    void socket.call('Target.setDiscoverTargets',{discover:true,filter}).catch(()=>{});
    return { close, resources, address:()=>url, response:input=>traffic.response(input),
      extra:(kind,p)=>({lastSeq:serial,firstSeq:supplemental[0]?.seq,events:supplemental.filter(x=>
        x.seq>(p.after||0) && x.kind===kind && (!p.pageId||x.pageId===p.pageId)).slice(0,p.limit||50)}),
      stats:()=>({targets:targets.size,errors,
      attachedTargets:[...targets.values()].map(target=>describe(target,targets))}) };
  } catch(e) { close(); throw e; }
}
