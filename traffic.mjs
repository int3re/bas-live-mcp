import {randomUUID} from 'node:crypto';
import {connect} from './connection.mjs';
import {observeBrowser,listBrowserTargets} from './traffic-browser.mjs';
import {TrafficJournal} from './traffic-journal.mjs';
import {formatTraffic} from './traffic-format.mjs';
import {observeRuntime,totals} from './runtime-feed.mjs';

export class Traffic {
  #feed;
  #starting=false;
  get observing(){return this.#starting || !!this.#feed?.active;}

  async start(c,{project,mode='record',sources='both',previewChars=1200,capacity=2000}) {
    if (this.#starting) throw Error('Наблюдение уже запускается.');
    if (this.#feed?.active) {
      this.#match(project,c);
      const f=this.#feed;
      if (f.mode!==mode || f.sources!==sources || f.previewChars!==previewChars || f.capacity!==capacity)
        throw Error('Сначала завершите текущее наблюдение через bas_traffic_stop.');
      return this.status(project);
    }
    this.#starting=true;
    const name='basFeed'+randomUUID().replaceAll('-','');
    const f={project,mode,identity:c?.identity,session:randomUUID(),name,sources,previewChars,capacity,
      journal:new TrafficJournal({capacity}),active:true,startedAt:Date.now(),client:false,errors:0,
      totals:totals()};
    const requests=new Map();
    const emit=event=>{
      if (!f.active) return;
      const row=f.journal.append(mode==='record'?{thread:1,...event}:event);
      f.totals[event.source][event.phase]++;
      if (event.source==='client' && event.phase!=='request') f.latest=row;
      return row;
    };
    const receive=({method,params})=>{
      if (!f.active || method!=='Runtime.bindingCalled' || params.name!==name) return;
      try {
        const raw=JSON.parse(params.payload);
        if (!/^client-\d+-\d+$/.test(raw.id) || !['request','response','failed'].includes(raw.phase) ||
            !Number.isSafeInteger(raw.time)) return;
        const event={id:raw.id,clientIndex:1,phase:raw.phase,time:raw.time,...formatTraffic({...raw,source:'client'},previewChars)};
        if (raw.phase==='request') {
          if (requests.size>=128) requests.delete(requests.keys().next().value);
          requests.set(raw.id,event.request);
        } else {
          if (requests.has(raw.id)) event.request=requests.get(raw.id);
          requests.delete(raw.id);
        }
        emit(event);
      } catch { f.errors++; }
    };
    const end=reason=>{ void this.#finish(f,reason); };
    try {
      if (mode==='runtime') {
        f.runtime=await observeRuntime(f,emit);
        this.#feed=f;
        return this.status(project);
      }
      f.editor=await connect({onEvent:receive,onClose:()=>end('editor_disconnected')});
      const verify=async()=>{
        if (f.editor.identity!==f.identity || (await f.editor.request('status')).project!==project)
          throw Error('Проект BAS изменился. Проверьте bas_status.');
      };
      f.verify=verify;
      await verify();
      if (sources!=='browser') {
        f.client=true;
        const result=await f.editor.observer('start',project,name);
        if (!result.active) throw Error('Регистрация наблюдателя HTTP-клиента BAS не подтверждена.');
      }
      if (sources!=='client') f.browser=await observeBrowser(f.editor,{emit,previewChars,
        onClose:()=>end('browser_disconnected')});
      await verify();
      if (!f.active) throw Error('Окно BAS закрылось во время подключения.');
      this.#feed=f;
      let checking=false,lastRenew=Date.now();
      f.timer=setInterval(async()=>{
        if (!f.active || checking) return;
        checking=true;
        try {
          await verify();
          if (f.client && f.active && Date.now()-lastRenew>6000) {
            const result=await f.editor.observer('touch',project,name);
            if (!result.active) end('client_context_changed');
            lastRenew=Date.now();
          }
        } catch { end('project_changed_or_disconnected'); }
        finally { checking=false; }
      },1500);
      return this.status(project);
    } catch (e) { await this.#finish(f,'start_failed'); throw e; }
    finally { this.#starting=false; }
  }

  #match(project,c) {
    const f=this.#feed;
    if (!f || f.project!==project || (c && f.identity!==c.identity))
      throw Error('Для этого проекта в данной MCP-сессии нет журнала. Вызовите bas_traffic_start.');
    return f;
  }

  async #finish(f,reason) {
    if (!f?.active) return;
    f.active=false;
    f.reason=reason;
    f.stoppedAt=Date.now();
    clearInterval(f.timer);
    f.journal.close();
    f.browser?.close();
    if (f.runtime) await f.runtime.close();
    if (f.client && f.editor) {
      try { await f.editor.observer('stop',f.project,f.name); }
      catch { f.cleanupPending=true; }
    }
    f.editor?.close();
  }

  async devtools(c,{project,operation,pageId,offset,limit}) {
    const verify=async()=>{
      if ((await c.request('status')).project!==project) throw Error('Проект BAS изменился. Сверьте bas_status.');
    };
    await verify();
    if (operation==='targets') {
      const targets=await listBrowserTargets(c);
      await verify();
      return {project,targets};
    }
    if (!this.#feed?.active) await this.start(c,{project,sources:'browser'});
    const f=this.#match(project,c);
    if (!f.browser) throw Error('Подписка работает только с HTTP-клиентом. Перезапустите её с sources=both.');
    const {attachedTargets:targets}=f.browser.stats();
    const result={project,session:f.session,active:f.active,targets};
    if (operation==='resources') {
      const pages=targets.filter(t=>t.type==='page');
      const selected=pageId || (pages.length===1 && pages[0].targetId);
      if (!selected) throw Error('Укажите pageId вкладки из bas_devtools с operation=targets.');
      const rows=await f.browser.resources(selected);
      await verify();
      return {...result,pageId:selected,resources:rows.slice(offset,offset+limit),count:rows.length,
        capped:rows.length===2000,nextOffset:offset+limit<rows.length?offset+limit:undefined};
    }
    return {...result,after:0,lastSeq:f.journal.stats().lastSeq,
      next:'bas_traffic_read с source=browser. Для отдельной вкладки укажите pageId, для тела ответа detail=true.'};
  }

  isRuntime(project) { return this.#feed?.project===project && this.#feed.mode==='runtime'; }

  // The protocol session which observed a request is the only one that can
  // retrieve its response. Never resolve a worker using the thread number alone.
  browserBinding(c,input) {
    const f=this.#match(input.project,c);
    const select=()=>{
      if (f!==this.#feed || !f.active || (input.session && input.session!==f.session))
        throw Error('Подписка изменилась. Сверьте bas_traffic_status.');
      if (input.worker && f.runtime) return f.runtime.liveBrowser(input);
      if (!input.worker && c && f.browser) return {browser:f.browser};
      throw Error('Для этого браузера нет подписки. Сверьте проект, worker и sources в bas_traffic_status.');
    };
    const {browser,...execution}=select();
    return {browser,execution,session:f.session,verify:async()=>{
      if (select().browser!==browser) throw Error('Браузер потока изменился.');
      if (c) await f.verify();
    }};
  }

  async runtimeLatest(input) {
    const f=this.#match(input.project);
    if (!f.runtime) throw Error('Для фильтров потоков требуется mode=runtime.');
    return {session:f.session,active:f.active,event:await f.runtime.latest(input)};
  }

  status(project,options) {
    if (!this.#feed || this.#feed.project!==project) return {active:false,project};
    const f=this.#feed;
    return {project,mode:f.mode,active:f.active,session:f.session,sources:f.sources,previewChars:f.previewChars,
      ...f.runtime?.stats(options),
      startedAt:f.startedAt,stoppedAt:f.stoppedAt,reason:f.reason,cleanupPending:f.cleanupPending,
      browser:f.browser?.stats(),clientErrors:f.errors,totals:f.totals,...f.journal.stats()};
  }

  // Capture intent before a version switch. Only restore this exact observer
  // after the new project and browser have been independently confirmed.
  onRestart(c,project) {
    const f=this.#feed;
    if (!f?.active || f.mode!=='record' || f.project!==project || f.identity!==c.identity) return;
    return async client=>{
      if (f!==this.#feed || f.cancelled) return {active:false,restored:false};
      if (f.active) await this.#finish(f,'browser_restarted');
      if (f!==this.#feed || f.cancelled) return {active:false,restored:false};
      const {sources,previewChars,capacity}=f;
      const result=await this.start(client,{project,sources,previewChars,capacity});
      return {active:result.active,restored:true,session:result.session,resetCursor:true};
    };
  }

  async stop(project) {
    const f=this.#match(project);
    f.cancelled=true;
    await this.#finish(f,'stopped');
    return this.status(project);
  }

  async read({project,session,...opts},signal) {
    const f=this.#match(project);
    if (session && session!==f.session) throw Error('Наблюдение перезапущено. Сбросьте курсор и проверьте bas_traffic_status.');
    if (opts.after>f.journal.stats().lastSeq) throw Error('Курсор вне журнала. Проверьте session или начните с after=0.');
    const page=await f.journal.read(opts,signal);
    if (f.active && f.verify) {
      try { await f.verify(); }
      catch(e) { await this.#finish(f,'project_changed_or_disconnected'); throw e; }
    }
    if (f.reason==='project_changed_or_disconnected') throw Error('Проект BAS изменился. Откройте новую сессию наблюдения.');
    return {session:f.session,active:f.active,...page};
  }

  latest(c,project) {
    const f=this.#feed;
    if (!f?.active || f.project!==project || f.identity!==c.identity || !f.client) return;
    return {session:f.session,event:f.latest};
  }

  shutdown() {return this.#finish(this.#feed,'shutdown');}
}
