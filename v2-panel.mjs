import {createServer} from 'node:http';
import {randomBytes,createHash} from 'node:crypto';
import {basename,join} from 'node:path';
import {lstat,readFile,readdir,statfs,unlink} from 'node:fs/promises';
import {plain,workspace} from './session-storage.mjs';
import {recordConnection} from './bas-dialog.mjs';
import {readBrowser} from './browser-reader.mjs';
import {workerStatus} from './worker-store.mjs';
import {digest,writeAtomic} from './v2-project.mjs';
import {home,jobId} from './autopilot-journal.mjs';
import {maskText} from './browser-output.mjs';

let running,expires;
const clients=join(workspace,'.bas-mcp','clients');
const self=join(clients,process.pid+'.json');
let who,writing=Promise.resolve();
async function announce() {
  if(!who)return;
  await plain(workspace,clients,true);
  await writeAtomic(self,JSON.stringify({...who,pid:process.pid,at:Date.now()}));
}
export function identify(server,project,version){
  const client=server.server?.getClientVersion?.()?.name||'MCP';
  const key=digest(project.toLowerCase().replaceAll('\\','/'));
  const changed=who?.project!==key;
  who={client:maskText(client).slice(0,60),version,project:key};
  if(changed||Date.now()-(identify.written||0)>10000){
    identify.written=Date.now();
    writing=writing.then(announce).catch(()=>{});
  }
}
export async function forgetClient(){
  if(!who)return;
  await writing;
  if(await plain(workspace,clients) && (await lstat(self)).isFile()){
    const data=JSON.parse(await readFile(self,'utf8'));
    if(data.pid===process.pid && data.project===who.project)await unlink(self);
  }
}
async function agents(project){
  if(!await plain(workspace,clients))return [];
  const out=[];
  for(const name of await readdir(clients)){
    if(!/^\d+\.json$/.test(name))continue;
    const file=join(clients,name);
    try {
      const info=await lstat(file);
      if(!info.isFile()||info.size>4096)continue;
      const row=JSON.parse(await readFile(file,'utf8'));
      if(!Number.isSafeInteger(row.pid)||row.pid<1||name!==row.pid+'.json')continue;
      try{process.kill(row.pid,0);}catch(e){if(e.code==='ESRCH')await unlink(file);continue;}
      if(row.project===digest(project.toLowerCase().replaceAll('\\','/')))out.push({client:row.client,pid:row.pid,version:row.version});
    }catch{}
  }
  return out;
}
async function pilot(project){
  const rows=[];
  for(const id of (await readdir(home).catch(()=>[])).filter(id=>jobId.test(id)).slice(-100)){
    try{
      const data=JSON.parse(await readFile(join(home,id,'state.json'),'utf8'));
      if (data.project===project)rows.push({status:data.status,run:data.run,actions:data.actions});
    }catch{}
  }
  return rows;
}
async function payload(p,env,image) {
  let c;
  try {
    let editor,workers=[];
    if(!p.worker) {
      const connection=await recordConnection().catch(()=>null);
      c=connection?.client;
      if(c){
        const s=await c.request('status');
        if(s.project!==p.project){c.close();c=undefined;}
        else editor={running:s.running,actions:s.actions,next:s.nextActionId,fn:s.activeFunction,saved:s.autoSave?.verified};
      }
    }
    if(image){
      if(!p.images||!p.worker&&!c)throw Error('disabled');
      const r=await readBrowser('screenshot',c,{project:p.project,worker:p.worker,pageId:p.pageId,format:'jpeg',quality:70},env.traffic);
      return Buffer.from(r.image.data,'base64');
    }
    const net=env.traffic.status(p.project);
    const events=net.active?(await env.traffic.read({project:p.project,worker:p.worker,after:Math.max(0,net.lastSeq-14),limit:14})).events:[];
    const volume=await statfs(workspace);
    const path=join(workspace,'.bas-mcp',digest(p.project.replaceAll('/','\\').toLowerCase()).slice(0,32));
    let checkpoints=[];
    if(await plain(workspace,path))checkpoints=await readFile(join(path,'history.json'),'utf8')
      .then(x=>JSON.parse(x).slice(0,10).map(r=>({name:r.name,time:r.time}))).catch(()=>[]);
    if (p.worker || net.mode==='runtime'||/\.mcp-workers-[a-f0-9]{10}\.xml$/i.test(p.project))workers=await workerStatus({project:p.project,limit:100})
      .then(r=>r.workers.map(w=>({worker:w.worker,phase:w.phase,block:w.blockId,paused:w.paused,active:w.active,error:w.fault?.kind}))).catch(()=>[]);
    return {project:basename(p.project),version:env.version,agents:await agents(p.project),editor,workers,
      events:events.map(({time,url,method,status,phase})=>({time,url,method,status,phase})),
      timeline:env.activity(p.project)[0]?.last||[],pilot:await pilot(p.project),checkpoints,
      memoryMB:Math.round(process.memoryUsage().rss/1048576),freeGB:Math.floor(volume.bavail*volume.bsize/1073741824),
      images:p.images,subscriptions:env.subscriptions().filter(x=>x.project===p.project).length};
  }finally{c?.close();}
}
export const panelActive=()=>!!running;
export function closePanel(){clearTimeout(expires);running?.server.close();running?.server.closeAllConnections();running=undefined;}
export async function panel(p,env) {
  if(running&&running.project!==p.project)throw Error('Панель открыта для другого проекта.');
  if(p.action==='close'){closePanel();return {active:false};}
  if(p.action==='status')return {active:!!running,project:running?.project};
  if(running)throw Error('Панель уже открыта. Сначала закройте её через bas_dashboard.');
  const html=await readFile(new URL('./v2-panel.html',import.meta.url),'utf8');
  const js=html.match(/<script>([\s\S]+?)<\/script>/)[1].replace(/\r\n/g,'\n');
  const hash=createHash('sha256').update(js).digest('base64');
  const token=randomBytes(24).toString('hex');
  let busy=false;
  const server=createServer(async(req,res)=>{
    const origin='127.0.0.1:'+server.address().port;
    res.setHeader('Cache-Control','no-store');
    res.setHeader('Referrer-Policy','no-referrer');
    res.setHeader('Content-Security-Policy',"default-src 'none'; script-src 'sha256-"+hash+"'; style-src 'unsafe-inline'; connect-src 'self'; img-src blob:; frame-ancestors 'none'");
    if(req.method!=='GET'||req.headers.host!==origin||req.headers.origin && req.headers.origin!=='http://'+origin) return res.writeHead(403).end();
    if(req.url==='/')return res.writeHead(200,{'Content-Type':'text/html; charset=utf-8'}).end(html);
    if(req.headers.authorization!=='Bearer '+token || !['/state','/image'].includes(req.url))return res.writeHead(403).end();
    if(busy)return res.writeHead(429).end();
    busy=true;
    try{
      const image=req.url==='/image',value=await payload(p,env,image);
      res.writeHead(200,{'Content-Type':image?'image/jpeg':'application/json'}).end(image?value:JSON.stringify(value));
    }catch{res.writeHead(503).end();}finally{busy=false;}
  });
  await new Promise((ok,fail)=>{server.once('error',fail);server.listen(0,'127.0.0.1',ok);});
  running={server,project:p.project};
  expires=setTimeout(closePanel,3600000);
  expires.unref();
  server.unref();
  return {active:true,url:'http://127.0.0.1:'+server.address().port+'/#'+token,expiresInSeconds:3600,private:true};
}
