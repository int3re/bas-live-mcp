import {fork} from 'node:child_process';
import {createInterface} from 'node:readline';
import {watch} from 'node:fs';
import {randomUUID} from 'node:crypto';

// Keep a single client-side stdio transport. Only the initialize handshake is
// duplicated. Never retry a tools/call, even if a child exits unexpectedly.
export function supervise(){
  const children=new Set(),pending=new Set(),queue=[];
  const auto=process.env.BAS_MCP_AUTO_RELOAD==='1';
  let active,init,initialized,closing=false,swapping=false,queued=false,changed=false;
  let watcher,debounce,retry,generation=0,result='initial',blockers=[];
  const send=(w,obj)=>{if(w?.child.connected)w.child.send(obj,()=>{});};
  const publish=()=>send(active,{state:{queued,changed,generation,result,blockers}});
  const forward=(w,line)=>w.child.stdin.write(line+'\n');
  const output=line=>process.stdout.write(line+'\n');
  function retire(w){
    if(!w||w.retired)return;
    w.retired=true;
    w.child.stdin.end();
    setTimeout(()=>{if(children.has(w))w.child.kill();},5000).unref();
  }
  function stop(failed){
    if(closing)return;
    closing=true;
    if(failed)process.exitCode=1;
    watcher?.close();clearTimeout(debounce);clearTimeout(retry);
    process.stdin.destroy();
    for(const w of children)retire(w);
  }
  function spawn(staging){
    const child=fork(new URL('./server.mjs',import.meta.url),[],{
      env:{...process.env,BAS_MCP_CHILD:'1',BAS_MCP_STAGING:staging?'1':'0'},
      execArgv:[],stdio:['pipe','pipe','inherit','ipc'],windowsHide:true
    });
    const w={child};children.add(w);
    const lost=()=>{
      children.delete(w);
      w.dead=true;
      w.failure?.(Error('child disconnected'));
      if(active===w&&!closing)stop(true);
    };
    child.once('error',lost);child.once('exit',lost);
    child.stdin.on('error',()=>{if(!w.retired)lost();});
    child.on('message',m=>{
      if(w!==active||closing)return;
      if(m.basReload){queued=true;publish();schedule();}
      if(m.blockers)w.answer?.(m.blockers);
    });
    createInterface({input:child.stdout,crlfDelay:Infinity}).on('line',line=>{
      if(w.retired||closing)return;
      let r;
      try{r=JSON.parse(line);}catch{return;}
      if(w!==active){
        if(w.id!==undefined&&r.id===w.id)w.answer?.(r.result);
        return;
      }
      if(!r.method&&r.id!==undefined)pending.delete(r.id);
      output(line);
      if(queued&&!pending.size)schedule();
    });
    return w;
  }
  function ask(w,method,params){
    return new Promise((resolve,reject)=>{
      if(!w||w.dead)return reject(Error('child unavailable'));
      const timer=setTimeout(()=>w.failure?.(Error('timeout')),12000);
      const done=()=>{clearTimeout(timer);w.answer=w.failure=w.id=undefined;};
      w.answer=value=>{done();resolve(value);};
      w.failure=e=>{done();reject(e);};
      if(!method)return send(w,{prepareSwap:true});
      w.id=randomUUID();
      forward(w,JSON.stringify({jsonrpc:'2.0',id:w.id,method,params}));
    });
  }
  function handle(line){
    if(closing)return;
    if(swapping){queue.push(line);return;}
    let m;
    try{m=JSON.parse(line);}catch{return forward(active,line);}
    if(m.method==='initialize')init=m.params;
    if(m.method==='notifications/initialized'){initialized=line;if(queued)schedule();}
    if(m.method&&m.id!==undefined)pending.add(m.id);
    forward(active,line);
  }
  function schedule(ms=50){
    clearTimeout(retry);
    if(!closing&&queued)retry=setTimeout(swap,ms);
  }
  async function swap(){
    if(closing||!queued||swapping||pending.size||!initialized||!init)return;
    swapping=true;
    const old=active;
    let next;
    try{
      blockers=await ask(old);
      if(blockers.length){result='deferred';schedule(3000);return;}
      queued=false;
      next=spawn(true);
      const hello=await ask(next,'initialize',init);
      if(!hello?.serverInfo?.version||!hello.capabilities?.tools)throw Error('handshake');
      forward(next,initialized);
      const list=await ask(next,'tools/list',{});
      if(!['bas_status','bas_mcp_update','bas_browser_snapshot'].every(n=>list?.tools?.some(t=>t.name===n))||
         next.dead||closing)throw Error('incomplete');
      active=next;generation++;result='reloaded';changed=false;
      send(active,{activate:true});
      retire(old);
      output(JSON.stringify({jsonrpc:'2.0',method:'notifications/tools/list_changed'}));
    }catch{
      if(next!==active)retire(next);
      result='rejected';queued=false;
    }finally{
      swapping=false;
      publish();
      for(const line of queue.splice(0))handle(line);
      if(queued&&result!=='deferred')schedule();
    }
  }
  active=spawn(false);publish();
  try{
    watcher=watch(new URL('.',import.meta.url),{persistent:false},(_,file)=>{
      if(!file||!/(?:\.(?:mjs|ps1|html)|^package\.json)$/.test(file))return;
      clearTimeout(debounce);
      debounce=setTimeout(()=>{changed=true;if(auto)queued=true;publish();schedule();},2500);
    });
    watcher.on('error',()=>{watcher.close();result='watch_unavailable';publish();});
  }catch{result='watch_unavailable';publish();}
  createInterface({input:process.stdin,crlfDelay:Infinity}).on('line',handle).once('close',()=>stop(false));
  process.stdout.on('error',()=>stop(true));
  for(const signal of ['SIGINT','SIGTERM'])process.once(signal,()=>stop(false));
}
