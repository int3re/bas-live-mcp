import {randomUUID,randomInt} from 'node:crypto';
import {writeFile,readdir,readFile,lstat,link,unlink} from 'node:fs/promises';
import {setTimeout as delay} from 'node:timers/promises';
import {join} from 'node:path';
import {context,getTemplate,compile,visible,workerSchema,features} from './worker-project.mjs';
import {resolveNativeName} from './native-aliases.mjs';
import {compileTemplate,projectCalls} from './worker-templates.mjs';
import {exportWorkerXml,parseWorkerXml} from './worker-xml.mjs';
import {nativeDraft,maxWorkerChanges} from './worker-drafts.mjs';
import {checkEndPlacement} from './worker-endforms.mjs';

export const workerPattern=/^[1-9]\d{0,9}-\d{1,10}-\d{13}-\d{1,10}$/;
const version=(w,n)=>w+':'+n;
const conflict=()=>Error('Версия потока изменилась. Перечитайте bas_worker_read с точным worker.');
const revisionPath=(root,w,n)=>join(root,'plan-'+w+'-'+n+'.json');
const positive=n=>Number.isSafeInteger(n)&&n>0;
const maxBytes=1024*1024;

async function json(path,limit) {
  const stat=await lstat(path);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size>limit) throw Error('Неверный файл состояния потока.');
  return JSON.parse(await readFile(path,'utf8'));
}
function alive(pid) {
  try { process.kill(pid,0); return true; } catch { return false; }
}
async function statusRow(root,worker,rev,superseded) {
  if (!workerPattern.test(worker)) throw Error('Укажите worker из bas_worker_status.');
  let s;
  for (let n=0;n<5;n++) {
    try { s=await json(join(root,'worker-'+worker+'.json'),65536); break; }
    catch (e) {
      if (e.code==='ENOENT') throw Error('Такого worker нет в этом проекте.');
      if (n===4) throw Error('Не удалось прочитать состояние потока.');
      await delay(12);
    }
  }
  if (s.worker!==worker || !worker.startsWith(s.pid+'-'+s.thread+'-') ||
      ![s.pid,s.thread,s.time,s.blockId,s.received].every(v=>Number.isSafeInteger(v)&&v>=0) ||
      !['ready','before','after','complete'].includes(s.phase) || !Array.isArray(s.applied))
    throw Error('Поток не подтвердил идентификатор.');
  const latest=Math.max(rev || 0,s.received);
  return {worker,pid:s.pid,thread:s.thread,revision:version(worker,latest),queued:latest,
    received:s.received,receivedAt:s.receivedAt,phase:s.phase,blockId:s.blockId,lastSeen:s.time,
    active:s.phase!=='complete' && !superseded?.has(worker) && alive(s.pid),pending:latest>s.received,
    ...(positive(s.browserPid) && s.browserPid<=2147483647?{browserPid:s.browserPid}:{}),
    ...(s.controlVersion===2?{controlVersion:2,paused:s.paused===true,controlId:s.controlId,
      trace:(Array.isArray(s.trace)?s.trace:[]).slice(-40).filter(x=>positive(x.id)&&positive(x.time))
        .map(x=>({id:x.id,time:x.time,after:!!x.after})),
      observed:Object.fromEntries(Object.entries(s.observed||{}).filter(([k,v])=>/^[A-Z][A-Z_0-9]{0,62}$/.test(k) &&
        !/PASS|TOKEN|COOKIE|SECRET|KEY|CREDENTIAL|AUTH|SESSION|LOGIN|EMAIL|PHONE/.test(k) &&
        ['number','string','boolean'].includes(typeof v)).slice(0,16))}:{}),
    ...(Number.isInteger(s.draftCount)?{draftCount:s.draftCount}:{}),
    ...(Array.isArray(s.domReads)?{domReads:s.domReads.slice(-32).filter(id=>Number.isSafeInteger(id) && id>0)}:{}),
    applied:s.applied.slice(-32).map(({id,anchor,version,time})=>({id,anchor,version,time})),
    fault:s.fault ? {kind:['plan','dom'].includes(s.fault.kind)?s.fault.kind:'block',id:s.fault.id,version:s.fault.version} : null};
}
async function inventory(root) {
  const workers=[], versions=new Map();
  for (const name of await readdir(root)) {
    const w=/^worker-([\d-]+)\.json$/.exec(name)?.[1];
    if (w && workerPattern.test(w)) workers.push(w);
    const p=/^plan-([\d-]+)-(\d{1,12})\.json$/.exec(name);
    if (p && workerPattern.test(p[1])) versions.set(p[1],Math.max(+p[2],versions.get(p[1]) || 0));
  }
  const newest=new Map(),superseded=new Set();
  for (const w of workers) {
    const [pid,t,start]=w.split('-'),key=pid+'-'+t;
    newest.set(key,Math.max(newest.get(key)||0,+start));
  }
  for (const w of workers) {
    const [pid,t,start]=w.split('-');
    if (+start<newest.get(pid+'-'+t)) superseded.add(w);
  }
  return {workers,versions,superseded};
}
export async function workerStatus({project,worker,thread,pid,offset=0,limit=100,waitMs=0},signal) {
  const ctx=await context(project,false);
  const end=Date.now()+waitMs;
  for (;;) {
    const {workers,versions,superseded}=await inventory(ctx.root);
    const matches=workers.filter(w=>{
      const [p,t]=w.split('-').map(Number);
      return (!worker || worker===w) && (thread===undefined || thread===t) && (!pid || pid===p);
    }).sort((a,b)=>Number(b.split('-')[2])-Number(a.split('-')[2]));
    const out=await Promise.all(matches.slice(offset,offset+limit).map(w=>statusRow(ctx.root,w,versions.get(w),superseded)));
    if (Date.now()>=end || out.some(w=>worker ? !w.pending || !w.active : w.active)) {
      return {project:ctx.project,total:matches.length,workers:out,
        nextOffset:offset+limit<matches.length?offset+limit:null};
    }
    await delay(85,undefined,{signal});
  }
}

function originalTemplate(ctx,id) {
  return ctx.meta.templates?.find(t=>t.key==='p'+id);
}
function build(ctx,action,template,fields,base,body) {
  const form=getTemplate(ctx.meta,action,template);
  if (body!==undefined && !form?.body) throw Error('Для body нужен встроенный вариант контейнера.');
  if (!form) return compile(action,fields,base?.dat);
  if (form.endAction && base && form.sourceId!==base.id)
    throw Error('Для сообщения результата нужен шаблон исходного блока.');
  if (form.updateOnly && (!base || base.id!==form.sourceId))
    throw Error('Этот вариант меняется только на исходном месте. Для вставки выберите в bas_worker_schema вариант без updateOnly.');
  const result=compileTemplate(form,fields,body);
  if (action==='return' && form.updateOnly) result.op.action='__return';
  if (base && (base.container || form.container)) {
    if (!base.container || form.key!=='p'+base.id) throw Error('Для контейнера меняйте поля исходного шаблона.');
    result.op.action='__container';
  }
  return result;
}
async function snapshot(ctx,worker,revision) {
  const {versions,superseded}=await inventory(ctx.root);
  const state=await statusRow(ctx.root,worker,versions.get(worker),superseded);
  if (revision && state.revision!==revision) throw conflict();
  if (!state.queued) return {state,changes:[]};
  const msg=await json(revisionPath(ctx.root,worker,state.queued),maxBytes);
  if (msg.worker!==worker || msg.version!==state.queued || msg.format!==1 || !Array.isArray(msg.changes) ||
      msg.changes.length>ctx.meta.maxChanges) throw Error('Повреждён план изменений потока.');
  const seen=new Set();
  const changes=msg.changes.map(c=>{
    const base=ctx.byId.get(c.anchor);
    const update=c.mode==='update';
    if (!base || !positive(c.id) || seen.has(c.id) || !positive(c.version) || c.version>msg.version ||
        (!update && (!['before','after'].includes(c.mode) || ctx.byId.has(c.id))) ||
        (update && (c.id!==base.id || !(base.draft?c.draft:ctx.editable.has(c.id)) || c.action!==base.action)))
      throw Error('Повреждена адресация блока в потоке.');
    seen.add(c.id);
    if (c.draft!==undefined) {
      if ((update && !base.draft) || c.template || c.body || c.fields!==undefined || typeof c.comment!=='string' || c.comment.length>512)
        throw Error('Неверные данные макета.');
      const {id,action,anchor,mode,comment,version}=c;
      if(!ctx.layouts.has(action))throw Error('Макет отсутствует в каталоге этой сборки.');
      return {id,action,anchor,mode,comment,version,...nativeDraft(action,c.draft)};
    }
    // Rebuild from typed controls. Never import source or callbacks from disk.
    return {...c,...build(ctx,c.action,c.template,c.fields,update ? base : null,c.body)};
  });
  checkEndPlacement(ctx,changes);
  return {state,changes};
}
function summary(ctx,row,change,details) {
  const base=change ? ctx.byId.get(change.anchor) : row;
  const action=row.action;
  const form=change ? (change.template && getTemplate(ctx.meta,action,change.template)) : originalTemplate(ctx,row.id);
  const out={id:row.id,parentId:base.parentId,functionName:base.functionName,action,
    container:!!row.container,editable:!!change || ctx.editable.has(row.id),
    comment:visible(row.comment ?? (row.id===base.id ? base.comment : ''))};
  if (form) Object.assign(out,{template:form.key,updateOnly:!!form.updateOnly,templateChildren:form.children?.length});
  if (change) Object.assign(out,{mode:change.mode,anchor:change.anchor,version:change.version});
  if (row.draft) return {...out,editable:true,draft:row.draft,executable:false,fields:[]};
  if (details && out.editable) {
    if (form?.body && change?.body) out.body=change.body.map(({action,fields})=>({action,
      fields:Object.fromEntries(Object.entries(fields || {}).map(([id,v])=>[id,
        typeof v==='object'?{class:v.class,data:visible(v.data)}:visible(v)]))}));
    out.fields=(form || workerSchema({action})).fields.map(f=>{
      if (form?.selectorId===f.id) return {...f,data:visible(row.dat.p.css)};
      const value=row.dat.d.find(x=>x.id===f.id);
      return {...f,...(value?.class?{class:value.class}:{}),data:visible(value?.data??f.data)};
    });
  }
  return out;
}
export async function workerRead({project,worker,id,offset=0,limit=40}) {
  const ctx=await context(project);
  const {state,changes}=worker ? await snapshot(ctx,worker) : {state:{},changes:[]};
  const head={project:ctx.project,...state};
  if (id) {
    const change=changes.find(c=>c.id===id);
    const row=change || ctx.byId.get(id);
    if (!row) throw Error('Нет блока с таким ID в выбранном потоке.');
    return {...head,action:summary(ctx,row,change,true)};
  }
  const byAnchor=new Map();
  for (const c of changes) {
    if (!byAnchor.has(c.anchor)) byAnchor.set(c.anchor,{before:[],after:[],update:[]});
    byAnchor.get(c.anchor)[c.mode].push(c);
  }
  const rows=[], stack=[];
  const append=cs=>{for(const c of cs || []) rows.push(summary(ctx,c,c));};
  for (const row of ctx.rows) {
    while (stack.length && stack.at(-1).id!==row.parentId) append(stack.pop().after);
    const group=byAnchor.get(row.id);
    append(group?.before);
    const replacement=group?.update[0];
    rows.push(summary(ctx,replacement || row,replacement));
    if (row.container) stack.push({id:row.id,after:group?.after});
    else append(group?.after);
  }
  while (stack.length) append(stack.pop().after);
  return {...head,total:rows.length,rows:rows.slice(offset,offset+limit),
    nextOffset:offset+limit<rows.length?offset+limit:null};
}

function editPlan(ctx,changes,p,n) {
  const existing=changes.find(c=>c.id===p.id);
  const base=ctx.byId.get(p.id);
  if (!base && !existing) throw Error('Не найден ID в выбранном потоке.');
  const update=p.mode==='update';
  if (p.mode==='reset') {
    if (!existing) throw Error('Правок для этого ID нет.');
    changes.splice(changes.indexOf(existing),1);
    return p.id;
  }
  const old=existing || base;
  if (update && !existing && !base.draft && !ctx.editable.has(p.id))
    throw Error('Этот блок допускает вставку до и после. Для изменения полей нужна поддерживаемая нативная форма.');
  const layout=update?old.draft:p.draft;
  if (update && p.draft && !layout) throw Error('Исполняемый блок нельзя заменить макетом.');
  let change;
  if (layout) {
    if (p.fields!==undefined || p.body || p.template) throw Error('Макет BAS не принимает параметры выполнения.');
    const action=p.action ?? (update?old.action:undefined);
    if(!ctx.layouts.has(action))throw Error('Макет отсутствует в каталоге этой сборки.');
    if (update && action!==old.action) throw Error('Для update нужно сохранить тип блока.');
    change={action,version:n,comment:p.comment ?? (update?old.comment:''),
      ...nativeDraft(action,{...layout,...p.draft})};
  } else {
    const action=p.action ? resolveNativeName(p.action,ctx.meta.forms) : update ? old.action : undefined;
    if (!action || !ctx.meta.forms.includes(action)) throw Error('Выберите action из bas_worker_schema для этой сборки.');
    if (update && action!==old.action) throw Error('Для update нужно сохранить тип блока.');
    if (projectCalls.includes(action) && ctx.byId.get(existing?.anchor ?? p.id)?.functionId)
      throw Error('Вызов проверенной функции разрешён только из Main.');
    const prior=existing ? existing.template : originalTemplate(ctx,p.id)?.key;
    const template=p.template ?? (update ? prior : undefined);
    const fields={...(update && prior===template ? existing?.fields : {}),...p.fields};
    if (update && existing && prior===template) {
      for (const f of existing.dat.d) if (f.type==='constr' && f.class && Object.hasOwn(p.fields || {},f.id) &&
          typeof fields[f.id]!=='object') fields[f.id]={class:f.class,data:fields[f.id]};
    }
    const original=update && (!existing || existing.mode==='update') ? base : null;
    const body=p.body ?? (update && prior===template ? existing?.body : undefined);
    const built=build(ctx,action,template,fields,original,body);
    change={action,fields,...built,
      version:n,comment:p.comment ?? (update ? old.comment : '')};
    if (update) {
      // Preserve the actual class when a partial edit follows an earlier class change.
      const normalized={};
      if (built.selector) normalized[built.selector]=built.dat.p.css;
      for (const f of built.dat.d) if (Object.hasOwn(change.fields,f.id))
        normalized[f.id]=f.class ? {class:f.class,data:f.data} : f.data;
      change.fields=normalized;
    }
  }
  if (update) {
    Object.assign(change,{id:p.id,anchor:existing?.anchor ?? p.id,mode:existing?.mode ?? 'update'});
    if (existing) changes.splice(changes.indexOf(existing),1,change);
    else changes.push(change);
  } else {
    let id;
    do {id=randomInt(100000000,1000000000);} while (ctx.byId.has(id) || ctx.rows.some(r=>r.functionId===id) || changes.some(c=>c.id===id));
    const relative=existing && existing.mode!=='update';
    Object.assign(change,{id,anchor:relative ? existing.anchor : p.id,mode:relative ? existing.mode : p.mode});
    const group=changes.filter(c=>c.anchor===p.id && c.mode===p.mode);
    const index=relative ? changes.indexOf(existing)+(p.mode==='after'?1:0) :
      p.mode==='after' && group.length ? changes.indexOf(group[0]) : changes.length;
    changes.splice(index,0,change);
  }
  return change.id;
}
async function publish(root,w,version,changes) {
  const snapshot={format:1,worker:w,version,
    changes:changes.map(({id,action,anchor,mode,fields,comment,version,template,body,draft})=>({id,action,anchor,mode,fields,comment,version,template,body,draft})),
    ops:changes.filter(c=>!c.draft).map(({id,anchor,mode,op,version})=>({id,anchor,mode,op,version}))};
  const raw=JSON.stringify(snapshot);
  if (Buffer.byteLength(raw)>maxBytes) throw Error('План потока превышает 1 МиБ.');
  const tmp=join(root,randomUUID()+'.tmp');
  await writeFile(tmp,raw,{flag:'wx'});
  // Exclusive hard link: readers see a whole revision, competing writers get EEXIST.
  try { await link(tmp,revisionPath(root,w,version)); }
  catch(e) { if (e.code==='EEXIST') throw conflict(); throw e; }
  finally {await unlink(tmp).catch(()=>{});}
}
async function commit(p,edits) {
  const ctx=await context(p.project);
  const {state,changes}=await snapshot(ctx,p.worker,p.revision);
  if (!p.revision || !state.active) throw Error('Выполнение потока завершено. Выберите новый worker.');
  const n=state.queued+1;
  if (!Array.isArray(edits) || !edits.length || edits.length>maxWorkerChanges)
    throw Error('Нужно от 1 до '+maxWorkerChanges+' правок.');
  const ids=edits.map((edit,i)=>{
    try {
      if (edit.mode==='reset' && (edit.action || edit.fields || edit.body || edit.template || edit.draft || edit.comment!==undefined))
        throw Error('Для reset укажите только ID и версию потока.');
      return editPlan(ctx,changes,edit,n);
    } catch (e) {
      if (edits.length>1) throw Error('Правка №'+(i+1)+'. '+e.message);
      throw e;
    }
  });
  checkEndPlacement(ctx,changes);
  if (changes.length>ctx.meta.maxChanges)
    throw Error('В этой сборке допустимо до '+ctx.meta.maxChanges+' одновременных правок потока.');
  const check=await statusRow(ctx.root,p.worker,state.queued,(await inventory(ctx.root)).superseded);
  if (!check.active) throw Error('Поток завершил выполнение во время подготовки правки.');
  await publish(ctx.root,p.worker,n,changes);
  return {ctx,state,n,ids,layout:!!changes.find(c=>c.id===ids[0])?.draft,changes:changes.length,draftCount:changes.filter(c=>c.draft).length};
}
export async function workerBatch(p) {
  const {ctx,state,n,ids,changes,draftCount}=await commit(p,p.edits);
  return {project:ctx.project,worker:p.worker,thread:state.thread,pid:state.pid,revision:version(p.worker,n),
    version:n,ids,changes,draftCount,state:'queued',maxChanges:ctx.meta.maxChanges};
}
export async function workerAction(p,signal) {
  const {ctx,state,n,ids:[id],draftCount,layout}=await commit(p,[p]);
  const deadline=Date.now()+(p.waitMs || 0);
  let live;
  for (;;) {
    live=await statusRow(ctx.root,p.worker,n,(await inventory(ctx.root)).superseded);
    const applied=live.applied.some(x=>x.id===id && x.version===n);
    const failed=live.fault?.version===n;
    const outcome=failed?'failed':applied?'applied':live.received>=n ? (p.mode==='reset'?'reset':'received'):
      live.active?'queued':'ended';
    if ((layout && outcome==='received') || Date.now()>=deadline || !live.active || ['applied','failed','reset'].includes(outcome))
      return {project:ctx.project,worker:p.worker,thread:state.thread,pid:state.pid,revision:version(p.worker,n),
        version:n,id,mode:p.mode,draftCount,...(layout?{executable:false}:{}),state:outcome,received:live.received,blockId:live.blockId,phase:live.phase};
    await delay(75,undefined,{signal});
  }
}
export async function exportWorker({project,worker,revision}) {
  const ctx=await context(project);
  const {state,changes}=await snapshot(ctx,worker,revision);
  const text=exportWorkerXml(ctx.source.text,changes);
  const templates=ctx.meta.templates || [],used=new Set();
  for (const c of changes) if (c.template) {
    used.add(c.template);
    if (!c.body) for (const child of c.children || []) used.add(c.template[0]+child);
  }
  const xml=changes.length?features(text,templates.filter(t=>used.has(t.key))):text;
  const rows=parseWorkerXml(xml);
  const path=ctx.source.path.slice(0,-4)+'.worker-'+state.thread+'-'+randomUUID().slice(0,8)+'.xml';
  await writeFile(path,xml,{flag:'wx'});
  return {project:path.replaceAll('\\','/'),worker,revision:state.revision,thread:state.thread,
    changes:changes.length,draftCount:changes.filter(c=>c.draft).length,blocks:rows.length,received:state.received,pending:state.pending};
}
