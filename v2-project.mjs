import {createHash,randomUUID} from 'node:crypto';
import {join,normalize} from 'node:path';
import {lstat,readFile,writeFile,rename,unlink} from 'node:fs/promises';
import {gzipSync,gunzipSync} from 'node:zlib';
import {selectProject} from './open.mjs';
import {plain,workspace} from './session-storage.mjs';
import {inspectWorkerXml,patchWorkerScript} from './worker-xml.mjs';
import {maskText} from './browser-output.mjs';
import {sensitive} from './traffic-format.mjs';
import {runRuntime} from './autopilot-runtime.mjs';
import {literal} from './autopilot-plan.mjs';

export const digest=x=>createHash('sha256').update(x).digest('hex');
const posix=s=>s.replaceAll('\\','/');
const missing=e=>{if(e.code!=='ENOENT')throw e;};
export async function locked(dir,callback) {
  const path=join(dir,'.writer'),id=randomUUID(),token=process.pid+' '+id;
  try {await writeFile(path,token,{flag:'wx'});}
  catch(e) {
    if(e.code!=='EEXIST') throw e;
    const owner=await readFile(path,'utf8');
    let gone=false;
    try{process.kill(Number(owner.split(' ')[0]),0);}catch(err){gone=err.code==='ESRCH';}
    if (!gone || (await readFile(path,'utf8'))!==owner) throw Error('Проект уже изменяет другой клиент.');
    await unlink(path);
    await writeFile(path,token,{flag:'wx'});
  }
  try{return await callback();}
  finally{if(await readFile(path,'utf8')===token) await unlink(path);}
}
export async function writeAtomic(file,data) {
  const temp=file+'.'+randomUUID()+'.tmp';
  await writeFile(temp,data,{flag:'wx',mode:0o600});
  try {await rename(temp,file);}finally{await unlink(temp).catch(missing);}
}
export async function projectData(project,parse=true) {
  const file=await selectProject(null,project);
  if ((await lstat(file)).size>96*1024*1024) throw Error('XML больше 96 МиБ.');
  const bytes=await readFile(file);
  const dir=join(workspace,'.bas-mcp',digest(normalize(file).toLowerCase()).slice(0,32));
  const xml=bytes.toString('utf8');
  return {file,dir,xml,bytes,stamp:digest(bytes),part:parse?inspectWorkerXml(xml,{includeFunctions:true}):null};
}
export async function versionFile(ctx,xml,kind='revision') {
  inspectWorkerXml(xml,{includeFunctions:true});
  await plain(workspace,ctx.dir,true);
  const stamp=digest(xml);
  const path=join(ctx.dir,kind+'-'+stamp.slice(0,24)+'.xml');
  if (digest(await readFile(ctx.file))!==ctx.stamp) throw Error('Исходный XML изменился.');
  try {await writeFile(path,xml,{flag:'wx',mode:0o600});}
  catch(e) {
    if (e.code!=='EEXIST'||!(await lstat(path)).isFile()||digest(await readFile(path))!==stamp) throw e;
  }
  return {project:posix(path),source:posix(ctx.file),stamp,sourceUnchanged:true};
}
export function indexRows(part) {
  const graph=new Map(),vars=new Map(),resources=new Map(),byId=new Map(),functions=new Map();
  const add=(map,k,id)=>{ if(!map.has(k))map.set(k,new Set());map.get(k).add(id); };
  for (const r of part.rows) {
    byId.set(r.id,r);
    const fn=r.functionName;
    if(!functions.has(fn))functions.set(fn,{name:fn,id:r.functionId,actions:0});
    if (r.action==='function') continue;
    functions.get(fn).actions++;
    // A container's generated code includes child blocks. Index each child once.
    const code=part.script.slice(r.bodyAt,r.container?part.script.indexOf('section_insert',r.bodyAt):r.close);
    const args=JSON.stringify(r.dat?.d||[]);
    for (const m of (code+'\n'+args).matchAll(/\bVAR_([A-Z_][A-Z_0-9]*)\b|\[\[([A-Z_][A-Z_0-9]*)\]\]/g)) {
      const name=m[1]||m[2];
      if (!vars.has(name))vars.set(name,{name,reads:new Set(),writes:new Set()});
      const write=!!m[1] && /^\s*=(?!=)/.test(code.slice(m.index+m[0].length));
      vars.get(name)[write?'writes':'reads'].add(r.id);
    }
    for(const f of r.dat?.d||[]) if (f.type==='var' && typeof f.data==='string') {
      if (!vars.has(f.data))vars.set(f.data,{name:f.data,reads:new Set(),writes:new Set()});
      vars.get(f.data).writes.add(r.id);
    }
    for(const m of (code+'\n'+args).matchAll(/\{\{([^{}\r\n]{1,120})\}\}|\b(?:RS|GetResour?ceLocation|Resource\w*)\(\s*["']([^"']+)["']/g))
      add(resources,m[1]||m[2],r.id);
    for(const m of code.matchAll(/\b_call_function\(\s*([\w$а-яё]+)/gi))add(graph,fn,m[1]);
    for(const f of r.dat?.d||[]) if(f.id==='FunctionName' && typeof f.data==='string')add(graph,fn,f.data);
  }
  const variables=[...vars.values()].map(v=>({name:v.name,reads:[...v.reads],writes:[...v.writes]}));
  return {variables,resources:[...resources].map(([name,ids])=>({name,ids:[...ids]})),
    functions:[...functions.values()].map(f=>({...f,calls:[...graph.get(f.name)||[]]})),byId};
}
const brief=r=>({id:r.id,parentId:r.parentId,function:r.functionName,action:r.action,comment:maskText(r.comment).slice(0,160)});
function fingerprint(r) {return digest(JSON.stringify([r.parentId,r.action,r.comment,r.dat,r.container?null:r.code,r.metadata]));}
export function compareRows(a,b) {
  const rows=new Map(a.rows.map((r,i)=>[r.id,{r,i}]));
  // Keep the longest subsequence of existing IDs in their original order.
  // An insertion at the top should not produce thousands of false moves.
  const tail=[],previous=new Map(),stable=new Set();
  for(const {id} of b.rows){
    if(!rows.has(id))continue;
    let l=0,h=tail.length;
    while(l<h){
      const m=(l+h)>>>1;
      if(rows.get(tail[m]).i<rows.get(id).i)l=m+1;
      else h=m;
    }
    previous.set(id,tail[l-1]);tail[l]=id;
  }
  for(let id=tail.at(-1);id!==undefined;id=previous.get(id))stable.add(id);
  const changes=[];
  for(const [i,r] of b.rows.entries()){
    const prev=rows.get(r.id);
    if (!prev) changes.push({kind:'added',...brief(r)});
    else if(fingerprint(prev.r)!==fingerprint(r)) changes.push({kind:'changed',before:brief(prev.r),...brief(r)});
    else if (!stable.has(r.id)) changes.push({kind:'moved',from:prev.i,to:i,...brief(r)});
    rows.delete(r.id);
  }
  for(const {r} of rows.values())changes.push({kind:'removed',...brief(r)});
  return changes;
}
export function page(rows,p) {
  const start=p.offset||0,end=start+(p.limit||50);
  return {total:rows.length,rows:rows.slice(start,end),nextOffset:end<rows.length?end:null};
}
export async function analyzeProject(op,p) {
  const ctx=await projectData(p.project);
  const {part,stamp}=ctx;
  const {functions,resources,variables,byId}=indexRows(part);
  const result={project:p.project,source:'xml',stamp};
  const rows=part.rows;
  const summary={blocks:rows.length,functions:functions.length,variables:variables.length,resources:resources.length};
  if(op==='project_summary'||op==='project_index') return {...result,...summary,...page(functions,p)};
  if(op==='dependency_graph') return {...result,...page(functions,p)};
  if(op==='variable_map') return {...result,...page(variables,p)};
  if(op==='function_summary') {
    const fn=functions.find(f=>f.name===p.name);
    if(!fn)throw Error('Функция не найдена.');
    return {...result,...fn,calledBy:functions.filter(x=>x.calls.includes(p.name)).map(x=>x.name),
      ...page(rows.filter(x=>x.functionName===p.name).map(brief),p)};
  }
  if(op==='resource_dependencies')return {...result,...page(resources.filter(x=>!p.name||x.name===p.name),p)};
  if(op==='variable_origin'||op==='find_references'){
    const v=variables.find(v=>v.name===p.name);
    const ids=new Set([...(v?.writes||[]),...(v?.reads||[]),...(resources.find(r=>r.name===p.name)?.ids||[])]);
    if(op==='find_references') for(const r of rows)
      if(r.dat?.d?.some(f=>f.id==='FunctionName'&&f.data===p.name) || r.action==='function'&&r.functionName===p.name) ids.add(r.id);
    return {...result,static:true,...page([...(op==='variable_origin'?v?.writes||[]:ids)].map(id=>brief(byId.get(id))),p)};
  }
  if(op==='context'){
    const at=rows.findIndex(r=>r.id===p.id);
    if(at<0)throw Error('Действие не найдено.');
    const related=new Set(rows.slice(Math.max(0,at-p.radius),at+p.radius+1).map(r=>r.id));
    for (let r=rows[at];r;r=byId.get(r.parentId))related.add(r.id);
    for(const v of variables) if(v.reads.includes(p.id))v.writes.forEach(id=>related.add(id));
    return {...result,...page(rows.filter(r=>related.has(r.id)).map(brief),p)};
  }
  const query=p.query.toLowerCase();
  return {...result,...page(rows.filter(r=>[r.comment,r.functionName,r.action,JSON.stringify(r.dat),r.container?'':r.code]
    .some(x=>x?.toLowerCase().includes(query))).map(brief),p)};
}
async function localJson(path,defaults) {
  const info=await lstat(path).catch(missing);
  if (!info) return defaults;
  if (!info.isFile()||info.size>4*1024*1024) throw Error('Неожиданный файл истории.');
  return JSON.parse(await readFile(path,'utf8'));
}
export async function history(op,p) {
  const ctx=await projectData(p.project);
  const {dir,stamp}=ctx;
  await plain(workspace,dir,true);
  return locked(dir,async()=>{
    const file=join(dir,'history.json');
    const list=await localJson(file,[]);
    const load=async id=>{
      const record=list.find(r=>r.id===id);
      if(!record || !/^[0-9a-f]{64}$/.test(record.stamp))throw Error('Контрольная точка не найдена.');
      const path=join(dir,record.stamp+'.gz');
      const info=await lstat(path);
      if (!info.isFile()||info.size>128*1024*1024)throw Error('Некорректная копия.');
      const bytes=gunzipSync(await readFile(path),{maxOutputLength:96*1024*1024});
      if (digest(bytes)!==record.stamp)throw Error('Копия повреждена.');
      return bytes.toString('utf8');
    };
    if (op==='checkpoint_create'){
      const id=randomUUID();
      const data=gzipSync(ctx.bytes);
      const path=join(dir,stamp+'.gz');
      const total=[...new Map(list.map(r=>[r.stamp,r.bytes])).values()].reduce((s,n)=>s+n,0);
      if(list.length>=128 || total+(list.some(r=>r.stamp===stamp)?0:data.length)>256*1024*1024)
        throw Error('Достигнут лимит истории проекта (128 точек, 256 МиБ). Экспортируйте и архивируйте историю.');
      await writeFile(path,data,{flag:'wx',mode:0o600}).catch(e=>{if(e.code!=='EEXIST')throw e;});
      const record={id,name:maskText(p.name),time:Date.now(),stamp,bytes:data.length};
      list.unshift(record);
      await load(id);
      await writeAtomic(file,JSON.stringify(list));
      return record;
    }
    if (op==='checkpoint_list'||op==='history')return {stamp,...page(list,p)};
    if (op==='project_memory') {
      const path=join(dir,'memory.json');
      const memory=await localJson(path,[]);
      if(p.action==='put'){
        const entry={key:p.key,kind:p.kind,value:maskText(p.value),stamp,time:Date.now()};
        const other=memory.filter(x=>x.key!==p.key);
        if(other.length>=256)throw Error('Достигнут лимит памяти проекта.');
        await writeAtomic(path,JSON.stringify([entry,...other]));
        return entry;
      }
      return {stamp,...page(memory.filter(x=>!p.key||x.key===p.key).map(x=>({...x,outdated:x.stamp!==stamp})),p)};
    }
    const before=p.other?(await projectData(p.other)).xml:await load(p.checkpoint);
    const prev=inspectWorkerXml(before,{includeFunctions:true});
    if(op==='checkpoint_restore'||op==='rollback'){
      if(!p.apply)return {preview:true,stamp,metadataChanged:prev.prefix!==ctx.part.prefix||prev.suffix!==ctx.part.suffix,...page(compareRows(ctx.part,prev),p)};
      if(p.stamp!==stamp)throw Error('Нужен актуальный stamp.');
      return versionFile(ctx,before,'restore');
    }
    return {stamp,metadataChanged:prev.prefix!==ctx.part.prefix||prev.suffix!==ctx.part.suffix,...page(compareRows(prev,ctx.part),p)};
  });
}

// Keep function definitions and the project's native initialization. Replace
// Main on the in-memory fixture only. No fallback to running all of Main.
export async function testCase(p) {
  const ctx=await projectData(p.project);
  const {part}=ctx;
  const main=part.rows.filter(r=>r.parentId===0 && r.action!=='function');
  if(!main.length)throw Error('Нет действий Main для подготовки изолированной проверки.');
  const patches=main.map(r=>({start:r.at,end:r.end,value:''}));
  const vars=Object.entries(p.variables||{}).map(([k,v])=>{
    if(sensitive(k)||k.startsWith('__'))throw Error('Нужны обычные переменные.');
    return 'VAR_'+k+' = '+literal(v)+';';
  });
  const fixtures=new Map((p.mocks||[]).map(x=>[x.id,x]));
  if(fixtures.size!==(p.mocks||[]).length)throw Error('Повторяется ID подмены.');
  let id=100000000;
  while(part.ids.has(id))id++;
  let body;
  if(p.function){
    if (!part.rows.some(r=>r.action==='function'&&r.functionName===p.function)) throw Error('Функция отсутствует.');
    body='section_start("",'+id+')!\n_call_function('+p.function+',{})!\nsection_end()!';
  }else{
    const a=main.findIndex(r=>r.id===p.start),b=main.findIndex(r=>r.id===p.end);
    if(a<0||b<a)throw Error('Нужен непрерывный диапазон верхнего уровня Main.');
    body=main.slice(a,b+1).map(r=>part.script.slice(r.at,r.end)).join('\n');
  }
  // HTTP substitution is limited to explicit native HTTP actions at their
  // original IDs. Supply a fixture result variable, never a JS program.
  const replaceMock=r=>{
    const f=fixtures.get(r.id);
    if(!f)return;
    if(!/^httpclient/i.test(r.action)||r.container||sensitive(f.name))throw Error('Подмена допустима только для указанного одиночного HTTP-блока.');
    fixtures.delete(r.id);
    return 'section_start("",'+r.id+')!\nVAR_'+f.name+' = '+literal(f.body)+';\nsection_end()!';
  };
  if(!p.function) {
    const selected=main.slice(main.findIndex(r=>r.id===p.start),main.findIndex(r=>r.id===p.end)+1);
    body=selected.map(r=>replaceMock(r)??part.script.slice(r.at,r.end)).join('\n');
  }
  for(const r of part.rows.filter(r=>r.functionId && fixtures.has(r.id)))
    patches.push({start:r.at,end:r.end,value:replaceMock(r)});
  if(fixtures.size) throw Error('Часть HTTP-подмен не сопоставлена.');
  patches[0].value=vars.join('\n')+'\n'+body+'\n';
  const xml=patchWorkerScript(part,patches);
  return runRuntime(xml,{resources:p.resources,expect:p.expected,timeoutMs:p.timeoutMs,confirmRuntime:p.confirmRuntime,trace:true});
}
