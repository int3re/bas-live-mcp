import { setTimeout as sleep } from 'node:timers/promises';
import { createLocator } from './runtime-browser.mjs';
import { observeWorker } from './traffic-browser.mjs';
import { subscribe } from './runtime-transport.mjs';
import { formatTraffic } from './traffic-format.mjs';

export const totals = () => ({browser:{request:0,response:0,failed:0},client:{request:0,response:0,failed:0}});

export async function observeRuntime(f,emit) {
  const workers=new Map(), latest=new Map();
  const locator=f.sources==='client'?null:createLocator();
  const errors=()=>{f.errors++;};
  let evicted=0;

  async function attach(w,pid) {
    w.browser?.close();
    w.browser=null;
    w.browserPid=pid;
    const generation=++w.generation;
    w.state='connecting';
    const current=()=>f.active && workers.get(w.worker)===w && w.generation===generation;
    for (let i=0;i<12 && current();i++) {
      try {
        const {port}=await locator.locate(w.pid,pid);
        if (!current()) return;
        const browser=await observeWorker(port,{previewChars:f.previewChars,
          emit:event=>{ if (current()) push(w,event); },
          onClose:()=>{if (current()) { w.state='disconnected'; w.browser=null; }}
        });
        if (!current()) { browser.close(); return; }
        w.browser=browser;
        w.state='connected';
        w.attachedAt=Date.now();
        await unsubscribe.ready(w.worker,pid).catch(errors);
        return;
      } catch {
        if (current()) await sleep(Math.min(700,80+i*60));
      }
    }
    if (current()) { w.state='unavailable'; errors(); }
  }

  function push(w,event) {
    const {pid,thread,worker}=w;
    const row=emit({...event,pid,thread,worker});
    if (!row) return;
    w.totals[event.source][event.phase]++;
    w.lastAt=Date.now();
    if (event.source==='client' && event.phase!=='request') {
      latest.set(worker,row.seq);
    }
  }

  function receive({pid,thread,worker,browserPid,time,data}) {
    if (!f.active) return;
    let w=workers.get(worker);
    if (!w) {
      // Retire old, disconnected executions first. Reused thread numbers are
      // not identifiers: multiple BAS instances may simultaneously have #1.
      if (workers.size>=Math.max(1000,f.capacity)) {
        for (const [key,old] of workers) {
          if (old.browser || old.state==='connecting') continue;
          workers.delete(key); latest.delete(key); evicted++; break;
        }
      }
      w={pid,thread,worker,startedAt:time,lastAt:time,totals:totals(),generation:0,
        state:locator?'waiting':'disabled'};
      workers.set(worker,w);
    }
    if (locator && browserPid && (w.browserPid!==browserPid || ['disconnected','unavailable'].includes(w.state)))
      void attach(w,browserPid).catch(errors);
    if (!data || f.sources==='browser') return;
    if (!/^client-\d+-\d+$/.test(data.id) || !['request','response','failed'].includes(data.phase) ||
        data.clientIndex!==1 || !Number.isSafeInteger(data.time)) return errors();
    const id=worker+'-'+data.id;
    const event={id,clientIndex:data.clientIndex,phase:data.phase,time:data.time,
      ...formatTraffic({...data,source:'client'},f.previewChars)};
    if (event.phase==='request') w.pending={id,request:event.request};
    else if (w.pending?.id===id) { event.request=w.pending.request; delete w.pending; }
    push(w,event);
  }

  let unsubscribe;
  try { unsubscribe=await subscribe({project:f.project,sources:f.sources,receive,error:errors}); }
  catch(e) { locator?.close(); throw e; }
  return {
    liveBrowser({worker,pid,thread}) {
      const w=workers.get(worker);
      if (!w || !f.active || w.state!=='connected' || !w.browser ||
          (pid!==undefined && pid!==w.pid) || (thread!==undefined && thread!==w.thread))
        throw Error('Нет подключённого браузера у этого worker. Сверьте bas_traffic_status.');
      return {browser:w.browser,worker:w.worker,pid:w.pid,thread:w.thread};
    },
    stats({pid,thread,worker,offset=0,limit=100}={}) {
      const entries=[...workers.values()].filter(w=>
        (pid===undefined || pid===w.pid) && (thread===undefined || thread===w.thread) && (!worker || w.worker===worker));
      entries.sort((a,b)=>b.lastAt-a.lastAt);
      return {executions:entries.length,evictedExecutions:evicted,
        connectedBrowsers:entries.filter(w=>w.state==='connected').length,
        threads:entries.slice(offset,offset+limit).map(({browser,pending,generation,...w})=>({...w,browser:browser?.stats()})),
        nextOffset:offset+limit<entries.length?offset+limit:undefined};
    },
    async latest({thread,pid,worker}) {
      let seq=0;
      for (const [id,n] of latest) {
        const w=workers.get(id);
        if (n>seq && (thread===undefined || thread===w.thread) && (pid===undefined || pid===w.pid) &&
            (!worker || worker===id)) seq=n;
      }
      if (!seq || seq<f.journal.stats().firstSeq) return;
      return (await f.journal.read({after:seq-1,limit:1,detail:true})).events[0];
    },
    async close() {
      locator?.close();
      for (const w of workers.values()) {
        w.browser?.close(); w.browser=null;
        w.state='stopped'; delete w.pending;
      }
      await unsubscribe.close();
    }
  };
}
