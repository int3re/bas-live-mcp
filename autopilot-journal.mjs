import {createReadStream} from 'node:fs';
import {appendFile,mkdir,readFile,rename,writeFile} from 'node:fs/promises';
import {createInterface} from 'node:readline';
import {randomUUID} from 'node:crypto';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';

export const home=fileURLToPath(new URL('./.runtime/autopilot/',import.meta.url));
export const jobId=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
export function folder(id) {
  if (!jobId.test(id)) throw Error('Проверьте job.');
  return join(home,id);
}
export const readJson=async path=>JSON.parse(await readFile(path,'utf8'));
export async function save(path,data) {
  const temp=path+'.'+randomUUID()+'.tmp';
  await writeFile(temp,typeof data==='string'?data:JSON.stringify(data),{flag:'wx',mode:0o600});
  await rename(temp,path);
}

export async function newJob(project,config,status) {
  const job=randomUUID(),dir=folder(job);
  await mkdir(dir,{recursive:true});
  const state={job,project,config,status,run:0,seq:0,report:join(dir,'report.html'),recent:[]};
  await record(state,status,status==='scheduled'?'Ночная проверка запланирована.':'Задача создана.');
  return state;
}
export async function stateOf(job) {
  return readJson(join(folder(job),'state.json')).catch(()=>{throw Error('Задача не найдена.');});
}

export async function traceEvents(state,steps) {
  const events=steps.map(({at,id,action})=>({seq:++state.seq,run:state.run,phase:'action',at,id,action,
    message:'Вход в блок '+id+' · '+action}));
  if (events.length) {
    await appendFile(join(folder(state.job),'timeline.jsonl'),events.map(e=>JSON.stringify(e)+'\n').join(''));
    state.recent=[...state.recent,...events].slice(-40);
  }
}

const escape=s=>String(s).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
const labels={created:'Очередь',scheduled:'По расписанию',scanning:'Анализ',review:'Нужно решение',
  applying:'Правки',checking:'Независимая проверка',verified:'Проверено',cancelled:'Остановлено',
  failed:'Ошибка',rejected:'Отклонено',runtime:'Выполнение',action:'Блок BAS'};
function render(state) {
  const progress=state.recent.at(-1)?.progress;
  const auto=!['verified','cancelled','failed','rejected'].includes(state.status);
  const line=ev=>'<li><time>'+escape(new Date(ev.at).toLocaleTimeString('ru'))+'</time><strong>'+
    escape(labels[ev.phase]||ev.phase)+'</strong><span>'+escape(ev.message)+'</span></li>';
  return `<!doctype html><html lang="ru"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
${auto?'<meta http-equiv="refresh" content="6">':''}<title>BAS · Автопилот</title>
<style>body{margin:0;color:#e5efef;background:#0b141a;font:16px/1.6 system-ui}main{max-width:950px;margin:6vh auto;padding:24px}header{color:#75dac8;font:bold 13px monospace;letter-spacing:2px}
h1{font-size:clamp(28px,5vw,46px);margin:18px 0 0}code,time{font:14px monospace;color:#9eb8c4;overflow-wrap:anywhere}
section{margin:26px 0;display:flex;flex-wrap:wrap;gap:12px}section div{flex:1;background:#13252e;padding:16px;border:1px solid #26404b;border-radius:12px;min-width:120px}
b{display:block;color:#86e1cc;font-size:26px}ol{list-style:none;padding:0}li{display:grid;grid-template-columns:85px 190px 1fr;gap:12px;align-items:baseline;padding:14px 0;border-top:1px solid #253d47}strong{color:#73cbdc}
progress{width:100%;accent-color:#86e1cc} @media(max-width:650px){li{grid-template-columns:80px 1fr}li span{grid-column:1/-1}}</style>
<main><header>BAS LIVE MCP &nbsp; / &nbsp; АВТОПИЛОТ</header><h1>${escape(labels[state.status]||state.status)}</h1>
<code>${escape(state.project)}</code><section><div>Запуск<b>${state.run}</b></div><div>Действий<b>${state.actions??'—'}</b></div>
<div>Предложений<b>${state.ideas??'—'}</b></div><div>Проверено правок<b>${state.verification?.changes??'—'}</b></div></section>
${progress?'<progress value="'+progress.processed+'" max="'+progress.total+'"></progress>':''}
${state.nextRun?'<p>Следующий запуск · '+escape(new Date(state.nextRun).toLocaleString('ru'))+'</p>':''}
${state.output?'<p>Копия проекта</p><code>'+escape(state.output)+'</code>':''}
<h2>Последние события</h2><ol>${[...state.recent].reverse().map(line).join('')}</ol><code>job ${escape(state.job)}</code></main></html>`;
}

export async function record(state,phase,message,fields={}) {
  const dir=folder(state.job),at=new Date().toISOString();
  const event={seq:++state.seq,at,run:state.run,phase,message,...fields};
  state.status=phase;
  state.updated=at;
  state.recent=[...state.recent.slice(-39),event];
  await appendFile(join(dir,'timeline.jsonl'),JSON.stringify(event)+'\n',{mode:0o600});
  await save(join(dir,'report.html'),render(state));
  await save(join(dir,'state.json'),state);
}

export async function timeline({job,view='events',query='',offset=0,limit=40,phase,run}) {
  const state=await stateOf(job), dir=folder(job),rows=[];
  const match=entry=>JSON.stringify(entry).toLowerCase().includes(query.toLowerCase());
  let found=0;
  function collect(entry) {
    if (!match(entry)) return;
    if (found++>=offset) rows.push(entry);
  }
  if (view==='ideas') {
    if (state.planId) {
      const plan=await readJson(join(dir,state.planId+'.json'));
      for (const idea of plan.proposals) {
        collect(idea);
        if (rows.length>limit) break;
      }
    }
  } else {
    const input=createReadStream(join(dir,'timeline.jsonl'),{encoding:'utf8'});
    try {
      for await (const line of createInterface({input,crlfDelay:Infinity})) {
        if (!line) continue;
        const event=JSON.parse(line);
        if ((!phase || event.phase===phase) && (!run || event.run===run)) collect(event);
        if (rows.length>limit) break;
      }
    } finally { input.destroy(); }
  }
  const nextOffset=rows.length>limit?offset+limit:null;
  rows.length=Math.min(limit,rows.length);
  const data={job,view,status:state.status,run:state.run,report:state.report,planId:state.planId,lastSeq:state.seq,nextOffset};
  if (view==='narration') return {...data,lines:rows.map(e=>e.at+' · '+(labels[e.phase]||e.phase)+' · '+e.message)};
  return {...data,rows};
}
