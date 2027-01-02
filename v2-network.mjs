import {setTimeout as delay} from 'node:timers/promises';
import {maskText} from './browser-output.mjs';
import {sensitive} from './traffic-format.mjs';

export function jsonPath(value,path) {
  if(!/^\$(?:(?:\.[\w-]{1,80})|(?:\[(?:\d{1,7}|\*)\])){0,16}$/.test(path))
    throw Error('Допустимы $.field, [0] и [*].');
  let nodes=[value];
  for(const [,key,index] of path.matchAll(/\.([\w-]+)|\[(\d+|\*)\]/g)){
    const k=key??index;
    if(sensitive(k)||['prototype','__proto__','constructor'].includes(k))throw Error('Закрытое поле.');
    const next=[];
    for(const node of nodes) {
      if(k==='*'&&Array.isArray(node))next.push(...node.slice(0,201));
      else if(node && typeof node==='object'&&Object.hasOwn(node,k))next.push(node[k]);
      if(next.length>200)throw Error('Слишком много совпадений. Сузьте путь.');
    }
    nodes=next;
  }
  if(JSON.stringify(nodes).length>60000)throw Error('Слишком большой результат JSONPath.');
  return nodes;
}
function schema(v,root='$',out=new Map(),depth=0){
  if(depth>12 || out.size>=2000)return out;
  out.set(root,v===null?'null':Array.isArray(v)?'array':typeof v);
  if(Array.isArray(v)) {for (const x of v.slice(0,3))schema(x,root+'[*]',out,depth+1);}
  else if (v && typeof v==='object') for(const k of Object.keys(v).slice(0,120))schema(v[k],root+'.'+maskText(k).slice(0,80),out,depth+1);
  return out;
}
const headers=h=>Object.entries(h||{}).map(([name,value])=>({name,value}));
function toHar(r){
  return {startedDateTime:new Date(r.time-(r.durationMs||0)).toISOString(),time:r.durationMs||0,
    request:{method:r.method,url:r.url,httpVersion:'',cookies:[],headers:headers(r.request?.headers),
      queryString:[],headersSize:-1,bodySize:-1},
    response:{status:r.status||0,statusText:'',httpVersion:'',cookies:[],headers:headers(r.response?.headers),
      redirectURL:'',headersSize:-1,bodySize:r.response?.receivedBytes??-1,
      content:{size:r.response?.receivedBytes||0,mimeType:r.response?.headers?.['content-type']||''}},
    cache:{},timings:{send:0,wait:r.durationMs||0,receive:0},_bas:{id:r.id,worker:r.worker,thread:r.thread}};
}
export async function network(op,p,c,traffic,signal,history) {
  if(['websocket','downloads','jsonpath','compare'].includes(op)){
    const bound=traffic.browserBinding(c,p);
    await bound.verify();
    if(op==='downloads'||op==='websocket'){
      const end=Date.now()+p.waitMs;
      for(;;){
        const result=bound.browser.extra(op==='downloads'?'download':'websocket',p);
        if(result.events.length||Date.now()>=end){
          await bound.verify();
          return {...result,session:bound.session,nextCursor:result.events.at(-1)?.seq??result.lastSeq};
        }
        await delay(150,undefined,{signal});
      }
    }
    const parse=async id=>{
      const r=await bound.browser.response({...p,id});
      try{return JSON.parse(r.content);}catch{throw Error('Ожидался полный доступный JSON-ответ.');}
    };
    const a=await parse(p.id);
    if(op==='jsonpath') {await bound.verify();return {matches:jsonPath(a,p.path)};}
    const b=await parse(p.otherId);
    await bound.verify();
    const left=schema(a),right=schema(b);
    const changed=[...new Set([...left.keys(),...right.keys()])].filter(k=>left.get(k)!==right.get(k))
      .map(path=>({path,from:left.get(path),to:right.get(path)}));
    return {equal:JSON.stringify(a)===JSON.stringify(b),schemaSample:true,changed:changed.slice(0,200),total:changed.length};
  }
  const opts={project:p.project,source:p.source||'all',worker:p.worker,thread:p.thread,pid:p.pid,
    pageId:p.pageId,session:p.session,phase:p.phase||'completed',status:p.status,urlContains:p.urlContains,
    after:p.after||0,limit:p.limit||50,waitMs:op==='wait'?p.waitMs:0,detail:true};
  const page=await traffic.read(opts,signal);
  if (op==='wait')return page;
  const {events,...meta}=page;
  if (op==='har')return {...meta,log:{version:'1.2',creator:{name:'bas-live',version:'2.0'},entries:events.map(toHar)}};
  if (op==='search')return {...meta,events:events.filter(e=>JSON.stringify(e).toLowerCase().includes(p.query.toLowerCase()))};
  if (op==='correlate') {
    const trace=history.filter(e=>['action','click','debug'].includes(e.kind)&&e.worker===p.worker);
    return {...meta,method:'time_window',events:events.map(e=>{
      const start=e.time-(e.durationMs||0);
      const near=trace.findLast(x=>x.time<=start && start-x.time<=p.windowMs &&
        (!x.pageId || !e.pageId || x.pageId===e.pageId));
      return {id:e.id,worker:e.worker,url:e.url,status:e.status,action:near?.action,deltaMs:near?start-near.time:undefined};
    })};
  }
  const duration=events.map(x=>x.durationMs||0).sort((a,b)=>a-b);
  return {...meta,count:events.length,p95Ms:duration[Math.max(0,Math.ceil(duration.length*0.95)-1)],
    failures:events.filter(e=>e.phase==='failed'||e.status>=400).map(e=>({id:e.id,url:e.url,status:e.status,reason:e.response?.error})),
    redirects:events.filter(e=>e.status>=300&&e.status<400&&e.status!==304).map(e=>({url:e.url,id:e.id,status:e.status,time:e.time})),
    slowest:events.sort((a,b)=>b.durationMs-a.durationMs).slice(0,10).map(e=>({url:e.url,id:e.id,ms:e.durationMs}))};
}
