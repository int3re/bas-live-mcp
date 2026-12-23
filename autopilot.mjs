import {spawn,execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {once} from 'node:events';
import {basename,join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {randomUUID} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';
import {access,readFile,writeFile,rename,unlink,readdir,stat} from 'node:fs/promises';
import {selectProject} from './open.mjs';
import {digest,applyPlan,planProject} from './autopilot-plan.mjs';
import {liveCounts} from './autopilot-dom.mjs';
import {runRuntime} from './autopilot-runtime.mjs';
import {folder,home,jobId,stateOf,newJob,readJson,record,save,traceEvents} from './autopilot-journal.mjs';

const worker=fileURLToPath(import.meta.url);
const verifier=fileURLToPath(new URL('./autopilot-verify.mjs',import.meta.url));
const exists=path=>access(path).then(()=>true,()=>false);
const mustStop=async dir=>{
  if (await exists(join(dir,'cancel'))) throw Error('Задача остановлена.');
};
const writeOnce=(path,value)=>writeFile(path,value,{flag:'wx',mode:0o600});
const terminal=['verified','failed','rejected','cancelled'];
const summary=({recent,config,...state})=>({...state,goals:config.goals,mode:config.mode,nightly:config.nightly,last:recent.at(-1)});
async function projectPath(file) {
  if (!file) throw Error('Укажите полный путь к исходному XML BAS.');
  const project=await selectProject('',file);
  if ((await stat(project)).size>128*1024*1024) throw Error('Слишком большой XML BAS, предел 128 МБ.');
  return project;
}
export function nextNight(clock,now=new Date()) {
  const [h,m]=clock.split(':').map(Number),next=new Date(now);
  next.setHours(h,m,0,0);
  if (next<=now) next.setDate(next.getDate()+1);
  return next.toISOString();
}
function loadPlan(dir,id) {
  if (!/^[a-f0-9]{64}$/.test(id)) throw Error('Нужен актуальный planId.');
  return readFile(join(dir,id+'.json'),'utf8').then(json=>{
    if (digest(json)!==id) throw Error('План изменён.');
    return JSON.parse(json);
  });
}

export async function independentCheck(project,candidate,proof) {
  try {
    const {stdout}=await promisify(execFile)(process.execPath,[verifier,project,candidate,proof],
      {windowsHide:true,timeout:120000,maxBuffer:16384});
    const result=JSON.parse(stdout);
    if (!result.verified || !result.pid || result.pid===process.pid) throw Error();
    return result;
  } catch { throw Error('Отдельная проверка отклонила результат. Копия не выпущена.'); }
}

async function cycle(state,decision) {
  const {job,project,config}=state,dir=folder(job);
  await mustStop(dir);
  const text=await readFile(project,'utf8');
  const sourceHash=digest(text);
  let plan;
  if (decision) {
    if (decision.planId!==state.planId || decision.action==='reject') {
      if (decision.planId!==state.planId) throw Error('План устарел.');
      return record(state,'rejected','План отклонён. Исходный проект не изменён.');
    }
    plan=await loadPlan(dir,state.planId);
    if (sourceHash!==plan.sourceHash) throw Error('Исходный XML изменился. Создайте новый план.');
  } else {
    state.run++;
    for (const key of ['nextRun','planId','output','actions','ideas','verification','changes','reviewRequired']) delete state[key];
    await record(state,'scanning','Читаю XML и проверяю структуру блоков.');
    const counts=await liveCounts(text,{...config,project});
    if (config.page) await record(state,'scanning','Вкладка BAS проверена. Признаки страницы проверки Cloudflare не обнаружены.');
    const data=await planProject(text,config,{counts,step:async progress=>{
      await mustStop(dir);
      await record(state,'scanning','Проверено '+progress.processed+' из '+progress.total+' действий.',{progress});
    }});
    plan={...data,run:state.run,sourceHash};
    const json=JSON.stringify(plan);
    state.planId=digest(json);
    await save(join(dir,state.planId+'.json'),json);
    state.actions=plan.actions;
    state.ideas=plan.proposals.length;
    state.changes=plan.proposals.filter(p=>p.enabled).length;
    state.reviewRequired=plan.proposals.filter(p=>p.enabled &&
      (config.mode==='review' || (config.mode==='important' && p.kind==='selector'))).length;
    await record(state,'scanning','Найдено точек входа — '+plan.functions+', предложений — '+state.ideas+', доступных правок — '+state.changes+'.');
    if (state.reviewRequired) return record(state,'review','Изучите предложения в bas_timeline и подтвердите нужные изменения по planId.');
  }
  const ids=decision?.accept && new Set(decision.accept);
  const items=plan.proposals.filter(p=>p.enabled && (!ids || ids.has(p.key)));
  if (ids && ids.size!==items.length) throw Error('Неизвестный пункт плана.');
  const {xml,proof}=await applyPlan(text,items,async progress=>{
    await mustStop(dir);
    await record(state,'applying','Подготовлено '+progress.processed+' из '+progress.total+' правок.',{progress});
  },config.batchSize);
  await mustStop(dir);
  const pending=join(dir,randomUUID()+'.tmp'), proofFile=join(dir,state.planId+'.proof.json');
  const output=join(dir,'run-'+state.run+'-'+basename(project));
  try {
    await writeOnce(pending,xml);
    await save(proofFile,proof);
    await record(state,'checking','Отдельный процесс сверяет нативные блоки, их порядок и весь остальной код.');
    const result=await independentCheck(project,pending,proofFile);
    if (result.sourceHash!==sourceHash || result.outputHash!==digest(xml) || result.changes!==items.length)
      throw Error('Результат не совпал с планом.');
    if (items.some(p=>p.kind==='selector')) {
      const current=await liveCounts(text,{...config,project});
      for (const p of items.filter(x=>x.kind==='selector')) {
        const rule=config.rules.find(r=>r.id===p.anchor);
        if (current[p.from]!==0 || current[p.to]!==1 || rule.alternatives.some(s=>s!==p.to && current[s]!==0))
          throw Error('Страница изменилась во время проверки.');
      }
    }
    await mustStop(dir);
    if (digest(await readFile(project))!==sourceHash || digest(await readFile(pending))!==result.outputHash)
      throw Error('XML изменился во время проверки.');
    if (items.length) {
      if (await exists(output)) throw Error('Файл результата уже существует.');
      await rename(pending,output);
      state.output=output;
    }
    state.verification=result;
    await record(state,'verified',items.length?'Проверена отдельная копия. Применено правок — '+items.length+'.':'Структура проверена. Правок нет.');
  } finally { await unlink(pending).catch(()=>{}); }
}

async function alive(lock) {
  try {
    const pid=Number(await readFile(lock,'utf8'));
    if (!Number.isSafeInteger(pid) || pid<=0) return true;
    process.kill(pid,0);
    return true;
  } catch (e) { return !['ESRCH','ENOENT'].includes(e.code); }
}

async function launch(job) {
  const child=spawn(process.execPath,[worker,job],{windowsHide:true,detached:true,shell:false,stdio:'ignore'});
  await once(child,'spawn');
  child.unref();
}
export async function work(job) {
  const dir=folder(job), lock=join(dir,'runner.pid');
  if (await exists(lock) && !await alive(lock)) await unlink(lock).catch(()=>{});
  try { await writeOnce(lock,String(process.pid)); }
  catch(e) { if(e.code==='EEXIST')return;throw e; }
  try {
    const state=await stateOf(job);
    state.runnerPid=process.pid;
    while (!terminal.includes(state.status)) {
      if (await exists(join(dir,'cancel'))) {
        delete state.nextRun;
        return record(state,'cancelled','Остановлено по запросу.');
      }
      if (state.nextRun && Date.parse(state.nextRun)>Date.now()) {
        await delay(Math.min(5000,Date.parse(state.nextRun)-Date.now()));
        continue;
      }
      let decision;
      if (state.status==='review') {
        const file=join(dir,state.planId+'.decision.json');
        if (!await exists(file)) return;
        decision=await readJson(file);
      }
      try { await cycle(state,decision); }
      catch(e) {
        if (await exists(join(dir,'cancel'))) return record(state,'cancelled','Остановлено по запросу.');
        const safe=/^[А-ЯЁ]/.test(e.message) && e.message.length<180;
        await record(state,'failed',safe?e.message:'Проверка не прошла. Проверьте проект, параметры и доступность редактора.');
      }
      if (state.status==='review') continue;
      if (state.config.nightly) {
        state.lastOutcome=state.status;
        state.nextRun=nextNight(state.config.nightly);
        await record(state,'scheduled','Следующая проверка назначена по местному времени.');
      }
    }
  } finally { await unlink(lock).catch(()=>{}); }
}
export async function autopilot(input) {
  const {action,job,project,planId,accept,...config}=input;
  if (action==='list') {
    const ids=(await readdir(home).catch(()=>[])).filter(id=>jobId.test(id));
    const states=await Promise.all(ids.map(id=>stateOf(id).catch(()=>null)));
    return {jobs:states.filter(Boolean).sort((a,b)=>b.updated.localeCompare(a.updated)).slice(0,100)
      .map(s=>({job:s.job,status:s.status,updated:s.updated,run:s.run,project:s.project,nextRun:s.nextRun}))};
  }
  if (action==='create') {
    const path=await projectPath(project);
    const state=await newJob(path,config,'created');
    if (config.nightly) {
      state.nextRun=nextNight(config.nightly);
      await record(state,'scheduled','Ожидаю ночную проверку по местному времени.');
    }
    await launch(state.job);
    return summary(state);
  }
  const state=await stateOf(job), dir=folder(job), lock=join(dir,'runner.pid');
  if (action==='status') return {...summary(state),workerAlive:await alive(lock)};
  if (terminal.includes(state.status) || state.config.runtime) throw Error('Задача завершена или выполняется разовая runtime-проверка.');
  if (action==='cancel') await save(join(dir,'cancel'),'stop');
  if (action==='approve' || action==='reject') {
    if (state.status!=='review' || planId!==state.planId) throw Error('Сверьте planId и статус review.');
    const plan=await loadPlan(dir,planId);
    const allowed=new Set(plan.proposals.filter(p=>p.enabled).map(p=>p.key));
    if (accept && (action!=='approve' || !accept.length || accept.some(k=>!allowed.has(k))))
      throw Error('Можно принять только доступные правки из текущего плана.');
    if (accept) {
      const selected=new Set(accept);
      if (plan.proposals.some(p=>selected.has(p.key) && p.requires && !selected.has(p.requires)))
        throw Error('Выберите также связанные правки из поля requires.');
    }
    await writeOnce(join(dir,planId+'.decision.json'),JSON.stringify({action,planId,accept}));
  }
  if (state.status==='review') for (let i=0;i<20 && await alive(lock);i++) await delay(50);
  if (!await alive(lock)) await launch(job);
  return {job,requested:action,next:'Проверьте bas_autopilot с action=status.'};
}

export async function runtimeCheck(options) {
  const project=await projectPath(options.project);
  const state=await newJob(project,{runtime:true},'created');
  state.run=1;
  await record(state,'runtime','Запускаю отдельный FastExecuteScript с тестовыми данными.');
  try {
    const text=await readFile(project,'utf8');
    const {steps,...result}=await runRuntime(text,options);
    if (steps) {
      result.tracedActions=steps.length;
      await traceEvents(state,steps);
    }
    if (digest(await readFile(project))!==digest(text)) throw Error('Исходный XML изменился.');
    await record(state,result.passed?'verified':'failed','Итог runtime-проверки · '+result.outcome,{result});
    return {...result,job:state.job,report:state.report};
  } catch(e) {
    await record(state,'failed','Движок не подтвердил завершение проверки.');
    throw e;
  }
}
if (process.argv[1] && resolve(process.argv[1])===worker) {
  if (process.argv[2]==='--resume') {
    for (const id of (await readdir(home).catch(()=>[])).filter(id=>jobId.test(id))) {
      const state=await stateOf(id);
      if (!terminal.includes(state.status) && !state.config.runtime && !await alive(join(folder(id),'runner.pid'))) await launch(id);
    }
  } else await work(process.argv[2]);
}
