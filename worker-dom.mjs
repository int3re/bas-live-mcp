// Read-only DOM provider for an opt-in BAS project. Each query is bound to
// a verified BAS host, its own browser child, a build and one worker. There
// is no public WebSocket, protocol-method or script argument.
import {randomUUID} from 'node:crypto';
import {join,resolve} from 'node:path';
import {lstat,realpath,readdir,readFile,open,rename,unlink,mkdir,link} from 'node:fs/promises';
import {setTimeout as delay} from 'node:timers/promises';
import {createLocator} from './runtime-browser.mjs';
import {channel} from './devtools.mjs';

export const domActions=['html','text','xml','linkurl','attr','style','exist','length','waitelement','loopelement'];
const askPattern=/^ask-(([1-9]\d{0,9})-\d{1,10}-\d{13}-\d{1,10})-(\d{13})-(\d{1,12})\.json$/;
const maxBytes=2*1024*1024;
const invalid=()=>Error('Invalid DOM request');
const route=s=>String(s).split(/[?#]/,1)[0];

export function validateDomRequest(req,form) {
  if (!form || !domActions.includes(form.action) || req.action!==form.action ||
      !Number.isSafeInteger(req.browserPid) || req.browserPid<1 ||
      typeof req.route!=='string' || req.route.length>8192 || !/^https?:\/\/[^/?#@\s]+(?:\/[^?#]*)?$/i.test(req.route))
    throw invalid();
  if (req.action!=='html' && (!form.selectorId || typeof req.selector!=='string' || req.selector.length>4096 ||
      !req.selector.startsWith('>CSS>') || !req.selector.slice(5).trim() || /[\0\r\n]|\[\[|\{\{/.test(req.selector))) throw invalid();
  if (req.action==='attr' || req.action==='style') {
    if (typeof req.property!=='string' || !/^[a-zA-Z_:-][\w:.-]{0,127}$/.test(req.property) ||
        /token|password|passwd|secret|credential|cookie|authorization|^value$|^nonce$|^on/i.test(req.property)) throw invalid();
  }
}

export function textContent(node) {
  const block=/^(?:BR|P|DIV|LI|TR|H[1-6]|SECTION|ARTICLE|HEADER|FOOTER|ASIDE|PRE|UL|OL|TABLE|MAIN)$/;
  const stack=[node],values=[];
  while (stack.length) {
    const n=stack.pop();
    if (n===null) {values.push('\n');continue;}
    if (n.nodeType===3) {values.push(n.nodeValue.replace(/\s+/g,' '));continue;}
    if (/^(?:SCRIPT|STYLE|NOSCRIPT|TEMPLATE|INPUT|TEXTAREA)$/.test(n.nodeName)) continue;
    let hidden=false;
    for (let i=0;i<n.attributes?.length;i+=2) {
      const key=n.attributes[i].toLowerCase();
      if (key==='hidden' || (key==='style' && /(?:^|;)\s*(?:display\s*:\s*none|visibility\s*:\s*(?:hidden|collapse))\s*(!important\s*)?(?:;|$)/i.test(n.attributes[i+1]))) {
        hidden=true;
        break;
      }
    }
    if (hidden) continue;
    if (block.test(n.nodeName)) {values.push('\n');stack.push(null);}
    for (let i=(n.children?.length || 0)-1;i>=0;i--) stack.push(n.children[i]);
  }
  return values.join('').replace(/[ \t]*\n[\s\n]*/g,'\n').trim();
}

async function visible(c,nodeId) {
  try {
    const {model}=await c.call('DOM.getBoxModel',{nodeId});
    if (!model || !model.width || !model.height) return false;
    const {computedStyle}=await c.call('CSS.getComputedStyleForNode',{nodeId});
    return !computedStyle.some(p=>p.name==='visibility' && ['hidden','collapse'].includes(p.value));
  } catch {return false;}
}
export async function domValue(c,req,end) {
  const action=req.action;
  await c.call('DOM.enable');
  if (req.check || action==='style') await c.call('CSS.enable');
  while (Date.now()<end) {
    const {root}=await c.call('DOM.getDocument',{depth:0});
    if (route(root.documentURL)!==req.route || !root.nodeId) throw invalid();
    const {nodeIds}=await c.call('DOM.querySelectorAll',{nodeId:root.nodeId,
      selector:action==='html'?'html':req.selector.slice(5)});
    if (action==='length' || action==='loopelement') return nodeIds.length;
    let nodeId=nodeIds[0];
    if (req.check) {
      nodeId=undefined;
      for (const id of nodeIds) {
        if (Date.now()>=end) throw Error('DOM wait timed out');
        if (await visible(c,id)) {nodeId=id;break;}
      }
    }
    if (action==='exist') return !!nodeId;
    if (!nodeId) {await delay(80);continue;}
    if (action==='waitelement') return true;
    if (action==='html' || action==='xml') {
      const {outerHTML}=await c.call('DOM.getOuterHTML',{nodeId});
      if (typeof outerHTML!=='string' || (action==='html' && !outerHTML)) throw invalid();
      return outerHTML;
    }
    if (action==='style') {
      const {computedStyle}=await c.call('CSS.getComputedStyleForNode',{nodeId});
      return computedStyle.find(p=>p.name===req.property)?.value || '';
    }
    const {node}=await c.call('DOM.describeNode',{nodeId,depth:action==='text'?-1:0});
    if (action==='text') return textContent(node);
    const attrs=new Map();
    for(let i=0;i<node.attributes?.length;i+=2) attrs.set(node.attributes[i].toLowerCase(),node.attributes[i+1]);
    if (action==='attr') return attrs.get(req.property.toLowerCase()) ?? '';
    if (action==='linkurl') {
      const href=attrs.get('href') || attrs.get('src');
      if (!href) return '';
      const url=new URL(href,root.baseURL || root.documentURL);
      return /^https?:$/.test(url.protocol) && !url.username && !url.password ? url.href : '';
    }
    throw invalid();
  }
  throw Error('DOM wait timed out');
}

async function readTarget(locator,req,end,browsers) {
  const key=req.worker+'-'+req.browserPid;
  const prior=browsers.get(key);
  const {port}=prior || await locator.locate(req.pid,req.browserPid);
  const base='127.0.0.1:'+port;
  const resp=await fetch('http://'+base+'/json/list',{redirect:'error',signal:AbortSignal.timeout(2000)});
  if (!resp.ok) throw invalid();
  const tabs=(await resp.json()).filter(t=>t.type==='page' && route(t.url)===req.route);
  if (tabs.length!==1 || !/^[a-f0-9-]{12,64}$/i.test(tabs[0].id)) throw invalid();
  const socket='ws://'+base+'/devtools/page/'+tabs[0].id;
  if (tabs[0].webSocketDebuggerUrl!==socket) throw invalid();
  // Keep the verified connection while processing adjacent reads. Never
  // reconnect to a cached port without a fresh browser ownership check.
  let live=prior;
  if (prior && prior.socket!==socket) {
    prior.close();
    return readTarget(locator,req,end,browsers);
  }
  if (!live) {
    live={socket,port};
    live.close=()=>{
      if (browsers.get(key)!==live) return;
      browsers.delete(key);
      clearTimeout(live.timer);
      live.c.close();
    };
    live.c=await channel(socket,undefined,live.close);
    browsers.set(key,live);
  }
  clearTimeout(live.timer);
  try {
    const until=req.timeoutMs?Math.min(end,Date.now()+req.timeoutMs):end;
    return await domValue(live.c,req,until);
  }
  catch(e) {live.close();throw e;}
  finally {
    if (browsers.has(key)) live.timer=setTimeout(live.close,5500).unref();
  }
}

async function put(dir,name,obj,exclusive=false) {
  const tmp=join(dir,randomUUID()+'.tmp'),dest=join(dir,name);
  const body=JSON.stringify(obj)+'\n';
  if (Buffer.byteLength(body)>maxBytes) throw invalid();
  const handle=await open(tmp,'wx',0o600);
  try {
    try {await handle.writeFile(body);} finally {await handle.close();}
    if (!exclusive) return await rename(tmp,dest);
    await link(tmp,dest);
  } finally {await unlink(tmp).catch(()=>{});}
}

export function domResponse(id,value) {
  const answer={id,ok:true,value};
  if (!['string','number','boolean'].includes(typeof value) ||
      (typeof value==='string' && (value.length>maxBytes || Buffer.byteLength(JSON.stringify(answer))+1>maxBytes)))
    return {id,ok:false};
  return answer;
}

const active=new Map();
let locator;
export async function monitorDom(ctx) {
  if (!ctx.meta.dom) return;
  if (active.has(ctx.root)) {active.get(ctx.root).last=Date.now();return;}
  const dir=join(ctx.root,'dom');
  await mkdir(dir,{recursive:true});
  if ((await realpath(dir)).toLowerCase()!==resolve(dir).toLowerCase() || active.has(ctx.root)) return;
  const pending=new Set(),byKey=new Map(ctx.meta.templates.filter(f=>f.dom).map(f=>[f.key,f]));
  const state={last:Date.now(),closed:false},browsers=new Map();
  active.set(ctx.root,state);
  // Each server owns its lease. A clean disconnect immediately removes
  // only its own marker, even when other clients are monitoring this build.
  const owner='online-'+randomUUID();
  const marker=join(dir,owner+'.json');
  const retire=()=>unlink(marker).catch(()=>{});
  async function lease() {
    const until=Date.now()+9500;
    await put(dir,owner+'.json',{until});
    if (state.closed) return retire();
    const servers=[owner];
    for (const file of await readdir(dir)) {
      if (!/^online-[a-f0-9-]{36}\.json$/.test(file) || file===owner+'.json') continue;
      const path=join(dir,file);
      const stat=await lstat(path).catch(()=>null);
      if (!stat?.isFile()) continue;
      if (Date.now()-stat.mtimeMs>30000) await unlink(path).catch(()=>{});
      else servers.push(file.slice(0,-5));
    }
    if (!state.closed) await put(dir,'ready.json',{until,servers});
  }
  async function respond(name,m) {
    const file=join(dir,name);
    const info=await lstat(file);
    if (!info.isFile() || info.isSymbolicLink() || info.size>32768) return;
    const raw=await readFile(file,'utf8');
    if (!raw.endsWith('\n')) return;
    const req=JSON.parse(raw);
    const [_,worker,pid,start]=m;
    if (req.timeoutMs!==undefined && (!Number.isInteger(req.timeoutMs) || req.timeoutMs<1 || req.timeoutMs>30000)) return;
    const id=name.slice(4,-5),end=Number(start)+Math.max(12500,(req.timeoutMs||0)+4500);
    if (req.id!==id || req.worker!==worker || req.pid!==Number(pid) || end<Date.now() || +start>Date.now()+500) return;
    const reply='reply-'+id+'.json';
    // Exactly one MCP process claims the request. Otherwise a slower client
    // can recreate a response after the BAS worker has consumed and removed it.
    const claim=join(dir,'claim-'+id+'.json');
    await link(file,claim);
    await unlink(file).catch(()=>{});
    let answer;
    try {
      validateDomRequest(req,byKey.get(req.key));
      const status=join(ctx.root,'worker-'+worker+'.json');
      const stat=await lstat(status);
      if (!stat.isFile() || stat.size>65536) throw invalid();
      const workerState=JSON.parse(await readFile(status,'utf8'));
      if (workerState.worker!==worker || workerState.pid!==req.pid || workerState.dom!==id ||
          workerState.browserPid!==req.browserPid || workerState.phase==='complete') throw invalid();
      if (state.closed) throw invalid();
      locator ??= createLocator();
      const value=await readTarget(locator,req,end,browsers);
      answer=domResponse(id,value);
    } catch {answer={id,ok:false};}
    if (Date.now()<end+1800) await put(dir,reply,answer,true).catch(()=>{});
    await unlink(claim).catch(()=>{});
  }
  const close=()=>{
    state.closed=true;
    clearInterval(state.timer);
    clearInterval(state.pulse);
    for (const live of browsers.values()) live.close();
    active.delete(ctx.root);
    void retire();
    if (!active.size) {locator?.close();locator=undefined;}
  };
  state.close=close;
  let polling=false;
  async function poll() {
    if (polling || state.closed) return;
    polling=true;
    try {
      for (const entry of await readdir(dir,{withFileTypes:true})) {
        if (!entry.isFile() || pending.has(entry.name)) continue;
        const m=askPattern.exec(entry.name.replace(/^(?:reply|claim)-/,'ask-'));
        if (!m) continue;
        if (+m[3]+39500<Date.now()) {await unlink(join(dir,entry.name)).catch(()=>{});continue;}
        if (!entry.name.startsWith('ask-') || pending.size>=8) continue;
        state.last=Date.now();
        pending.add(entry.name);
        void respond(entry.name,m).catch(()=>{}).finally(()=>pending.delete(entry.name));
      }
    } finally { polling=false; }
  }
  try {await lease();}
  catch(e) {close();throw e;}
  state.timer=setInterval(()=>void poll().catch(()=>{}),60);
  state.timer.unref();
  state.pulse=setInterval(()=>{
    if (Date.now()-state.last>3600000) close();
    else void lease().catch(()=>{});
  },3000);
  state.pulse.unref();
}
export function stopDom() {
  for (const s of active.values()) s.close();
  locator?.close();
  locator=undefined;
}
