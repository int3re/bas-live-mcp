import {launchBackground} from './background-desktop.mjs';
import {fastWorkspace} from './session-storage.mjs';
import {randomUUID} from 'node:crypto';
import {join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {lstat,readFile,realpath,writeFile,unlink} from 'node:fs/promises';
import {inspectWorkerXml,patchWorkerScript} from './worker-xml.mjs';
import {literal,digest} from './autopilot-plan.mjs';

export const resourceName=/^[\w\u0400-\u04ff -]{1,80}$/;
export const variableName=/^[A-Z_][A-Z_0-9]{0,78}$/;
const protectedName=/pass|secret|token|key|auth|cookie|session|credential|парол|секрет|токен/i;

// Substitute only a complete native RS + _result().get() statement pair.
// Do not change project declarations, raw text, headers or resource files.
export function runtimeXml(text,{resources={},expect={},trace=false},marker) {
  const part=inspectWorkerXml(text);
  const patches=[], used=new Set();
  for (const [k,v] of Object.entries(resources)) {
    if (!resourceName.test(k) || protectedName.test(k) || typeof v!=='string' || v.length>4096 || /[\0\r\n]|\{\{|\[\[/.test(v))
      throw Error('Нужны обычные тестовые строки для ресурсов.');
  }
  for (const row of part.rows) {
    if (trace && !row.metadata.e) {
      // Only numeric action IDs and times. The random filename is local to
      // this run, counts are bounded even inside an infinite BAS loop.
      const path=literal(marker.replaceAll('\\','/')+'.steps');
      const counter='GLOBAL.__basAutopilotSteps';
      const code=counter+' = ('+counter+' || 0) + 1;\n'+
        'if ('+counter+' <= 2001) {native("filesystem","writefile",JSON.stringify({path:'+path+
        ',value:'+row.id+'+","+(new Date()).getTime()+"\\n",base64:false,append:true}));}';
      patches.push({start:row.bodyAt,value:part.eol+code+part.eol});
    }
    if (!row.dat || row.container || row.metadata.e) continue;
    const body=part.script.slice(row.bodyAt,row.close);
    const re=/^([ \t]*)RS\(\s*("(?:\\.|[^"\\\r\n])*")\s*,\s*false\s*,\s*false\s*\)![ \t]*;?[ \t]*\r?\n[ \t]*([A-Za-z_][\w]*)\s*=\s*_result\(\)\.get\(\)[ \t]*;?[ \t]*$/gm;
    for (const m of body.matchAll(re)) {
      const key=JSON.parse(m[2]);
      if (!Object.hasOwn(resources,key)) continue;
      used.add(key);
      const start=row.bodyAt+m.index;
      patches.push({start,end:start+m[0].length,value:m[1]+m[3]+' = '+literal(resources[key])+';'});
    }
  }
  if (Object.keys(resources).length!==used.size) throw Error('Не найдена стандартная подстановка RS для каждого указанного ресурса.');
  const checks=Object.entries(expect).map(([name,value])=>{
    if (!variableName.test(name) || protectedName.test(name) || !['string','number','boolean'].includes(typeof value))
      throw Error('Нужны обычные тестовые переменные BAS.');
    return '(typeof VAR_'+name+'!=="undefined" && VAR_'+name+'==='+literal(value)+')';
  });
  const end=/\n([ \t]*\}[ \t]*\)[ \t]*![ \t]*;?\s*)$/.exec(part.script);
  if (!end || !part.rows.length ||
      !/^\s*section\(\s*1\s*,\s*1\s*,\s*1\s*,/.test(part.script))
    throw Error('Для runtime-проверки нужен проект с одним потоком и одним проходом Main.');
  let id=1;while(part.ids.has(id))id++;
  const proof='native("filesystem","writefile",JSON.stringify({path:'+literal(marker.replaceAll('\\','/'))+
    ',value:JSON.stringify({pid:_get_application_process_id(),ok:'+ (checks.join(' && ')||'true') +
    '}),base64:false,append:false}));';
  patches.push({start:part.script.length-end[1].length,
    value:['section_start("", '+id+')!',proof,'section_end()!',''].join(part.eol)});
  return {xml:patchWorkerScript(part,patches,true),substitutions:patches.filter(p=>p.end!==undefined).length,assertions:checks.length};
}

async function readTrace(path,text) {
  const stat=await lstat(path).catch(()=>null);
  if (!stat || !stat.isFile() || stat.size>128*1024) return {steps:[],traceIncomplete:true};
  const known=new Map(inspectWorkerXml(text).rows.map(r=>[r.id,r.action]));
  const steps=[];
  for (const line of (await readFile(path,'utf8')).trim().split(/\r?\n/)) {
    const m=/^(\d{1,10}),(\d{13})$/.exec(line);
    if (!m || !known.has(+m[1])) return {steps,traceIncomplete:true};
    if (steps.length===2000) return {steps,traceIncomplete:true};
    const action=known.get(+m[1]);
    steps.push({id:+m[1],action:/^\w{1,80}$/.test(action)?action:'other',at:new Date(+m[2]).toISOString()});
  }
  return {steps,traceIncomplete:false};
}

export async function runRuntime(text,options) {
  if (!options.confirmRuntime) throw Error('Необходимо подтвердить запуск.');
  const root=process.env.BAS_AUTOPILOT_RUNTIME || fileURLToPath(new URL('./.runtime/autopilot-engine/',import.meta.url));
  const missing=()=>{throw Error('Нужен отдельный FastExecuteScript в .runtime/autopilot-engine или BAS_AUTOPILOT_RUNTIME.');};
  const source=await realpath(root).catch(missing),exe=join(source,'FastExecuteScript.exe');
  if (resolve(exe)!==await realpath(exe).catch(missing) || !(await lstat(exe)).isFile()) missing();
  const sandbox=await fastWorkspace(source);
  try {return await runIsolated(text,options,sandbox);}
  finally {await sandbox.close();}
}

async function runIsolated(text,options,sandbox) {
  const {dir,entry}=sandbox;
  const marker=join(dir,'bas-check-'+randomUUID()+'.json');
  const {xml,substitutions,assertions}=runtimeXml(text,options,marker);
  await writeFile(entry,xml,{flag:'wx',mode:0o600}).catch(()=>{throw Error('Каталог занят или в нём уже есть project.xml. Файл не перезаписан.');});
  let timer,expired=false;
  try {
    await sandbox.track();
    const child=await launchBackground('runtime',{cwd:dir});
    timer=setTimeout(()=>{expired=true;child.kill();},options.timeoutMs||45000);
    await sandbox.bind(child.pid);
    const {code}=await child.done;
    let receipt;
    try {
      const stat=await lstat(marker);
      if (stat.isFile() && stat.size<1024) receipt=JSON.parse((await readFile(marker,'utf8')).trim());
    } catch { /* Reaching the final action is mandatory even for exit code 0. */ }
    const reached=receipt && Number(receipt.pid)===child.pid;
    const passed=!!(code===0 && !expired && reached && receipt.ok===true);
    const trace=options.trace?await readTrace(marker+'.steps',text):{};
    return {passed,pid:child.pid,exitCode:code,substitutions,assertions,...trace,
      outcome:expired?'timeout':code!==0?'exit_error':!reached?'incomplete':passed?'passed':'assertion_failed'};
  } finally {
    clearTimeout(timer);
    await unlink(marker).catch(()=>{});
    if (options.trace) await unlink(marker+'.steps').catch(()=>{});
    if (digest(await readFile(entry))!==digest(xml))
      throw Error('Файл в каталоге проверки изменился. Проверьте его вручную.');
  }
}
