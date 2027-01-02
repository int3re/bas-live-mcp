import {createHash,randomUUID} from 'node:crypto';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {join,basename,normalize,resolve,dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {lstat,mkdir,open,readFile,rename,unlink,realpath} from 'node:fs/promises';
import {inspectWorkerXml,patchWorkerScript} from './worker-xml.mjs';
import {syncRecordSave} from './record-save.mjs';
import {projectStamp} from './save-project.mjs';

const home=fileURLToPath(new URL('./autosaves',import.meta.url));
const sha=data=>createHash('sha256').update(data).digest('hex');
const key=p=>sha(normalize(resolve(p)).toLowerCase());
const same=(a,b)=>a&&b&&key(a)===key(b);
const version=/^\d+\.\d+\.\d+$/;
const marker=/\n<!-- BAS-MCP-1 (upgrade|latest) ([0-9a-f]{64}) ([0-9a-f]{64}) ([\d.]+) ([0-9a-f]{64}) -->\n$/;
const unsafe=()=>Error('Файл автосохранения изменён извне или недоступен. Существующая копия сохранена.');
const stale=(reason='версия движка или статус обновления не совпали')=>Error('Автосохранение отменено — '+reason+'.');
const equal=(a,b)=>JSON.stringify(a)===JSON.stringify(b);

async function slot(project,kind,base,create) {
  let dir=base;
  for (const part of ['',key(project).slice(0,24),kind]) {
    dir=join(dir,part);
    if (create) await mkdir(dir,{mode:0o700}).catch(e=>{if(e.code!=='EEXIST') throw e;});
    const stat=await lstat(dir);
    if (!stat.isDirectory() || stat.isSymbolicLink() || !same(dir,await realpath(dir))) throw unsafe();
  }
  return join(dir,basename(project));
}
async function ordinary(file) {
  const stat=await lstat(file);
  if (!stat.isFile() || stat.nlink!==1 || stat.isSymbolicLink() || !same(await realpath(file),file)) throw unsafe();
  return readFile(file);
}
async function owned(file,kind,project) {
  const bytes=await ordinary(file);
  const text=bytes.toString('utf8');
  const tag=marker.exec(text);
  if (!tag || tag[1]!==kind || tag[2]!==key(project) || sha(text.slice(0,tag.index))!==tag[5]) throw unsafe();
  return {bytes,stamp:tag[3],target:tag[4],body:text.slice(0,tag.index)};
}
const optional=e=>{if(e.code!=='ENOENT')throw e;return null;};

// Cache only an unedited migration, never silently reopen a later MCP edit.
// The source hash includes embedded modules, resource defaults and settings.
export async function upgradedCopy(project,stamp,target,base=home) {
  try {
    const file=await slot(project,'upgrade',base,false);
    const copy=await owned(file,'upgrade',project);
    if (copy.stamp!==stamp || copy.target!==target || !version.test(target)) return null;
    const parsed=inspectWorkerXml(copy.body,{includeFunctions:true});
    if (engine(parsed)!==target) return null;
    return {file,bytes:copy.bytes};
  } catch {return null;}
}
function engine(parsed) {
  const matches=[...(parsed.prefix+parsed.suffix).matchAll(/<EngineVersion>\s*(\d+\.\d+\.\d+)\s*<\/EngineVersion>/g)];
  if (matches.length!==1) throw Error('Нет однозначной версии движка в XML BAS.');
  return matches[0][1];
}

export function buildSnapshot(original,live,upgrade) {
  const part=inspectWorkerXml(original,{includeFunctions:true});
  const {source,target,phase}=live.actionUpdate;
  if (!version.test(target) || !version.test(source) || source.localeCompare(target,'en',{numeric:true})>0)
    throw Error('Не удалось подтвердить версию движка.');
  const from=engine(part);
  if (from!==source && !(from!==target && source===target && live.reused) &&
      !(from===target && phase==='complete')) throw stale();
  if (!live.script || /^\s*fail\s*\(\s*['"](?:Code has not been generated\.|BAS action was not compiled)/m.test(live.script))
    throw Error('В редакторе есть несгенерированные действия.');
  if (upgrade && phase!=='complete') throw stale();
  const shape=rows=>rows.map(r=>[r.id,r.parentId,r.action]);
  if (upgrade && !equal(shape(part.rows),live.structure)) throw Error('При обновлении изменилась структура проекта.');
  if (phase==='complete' || source===target) {
    for (const k of ['prefix','suffix'])
      part[k]=part[k].replace(/<EngineVersion>\s*\d+\.\d+\.\d+\s*<\/EngineVersion>/,'<EngineVersion>'+target+'</EngineVersion>');
  }
  const xml=patchWorkerScript(part,[{start:0,end:part.script.length,value:live.script}]);
  const check=inspectWorkerXml(xml,{includeFunctions:true});
  if (check.script!==live.script || check.rows.length!==live.actions || !equal(shape(check.rows),live.structure))
    throw Error('Список действий XML не совпал с редактором.');
  return {xml,engine:engine(check)};
}

// Independent parser with DTD and external resolution disabled. Check the actual
// top-level Script and EngineVersion, including XML newline normalisation.
async function validateXml(file,script,engine) {
  const shell=join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe');
  const command=String.raw`
$ErrorActionPreference='Stop'
$opts=[Xml.XmlReaderSettings]::new()
$opts.DtdProcessing=[Xml.DtdProcessing]::Prohibit
$opts.XmlResolver=$null
$r=[Xml.XmlReader]::Create($env:BAS_CHECK_XML,$opts)
try {
  $doc=[Xml.XmlDocument]::new()
  $doc.XmlResolver=$null
  $doc.Load($r)
  $s=$doc.SelectNodes('/BrowserAutomationStudioProject/Script')
  $v=$doc.SelectNodes('/BrowserAutomationStudioProject/EngineVersion')
  if ($s.Count -ne 1 -or $v.Count -ne 1 -or $v[0].InnerText.Trim() -cne $env:BAS_CHECK_VERSION) {exit 2}
  $hash=[Security.Cryptography.SHA256]::Create()
  try { $actual=[BitConverter]::ToString($hash.ComputeHash([Text.Encoding]::UTF8.GetBytes($s[0].InnerText))).Replace('-','') }
  finally { $hash.Dispose() }
  if ($actual -ne $env:BAS_CHECK_SCRIPT) {exit 3}
} finally { $r.Dispose() }
`;
  await promisify(execFile)(shell,['-NoLogo','-NoProfile','-NonInteractive','-Command',command],{
    env:{...process.env,BAS_CHECK_XML:file,BAS_CHECK_VERSION:engine,BAS_CHECK_SCRIPT:sha(script.replace(/\r\n?/g,'\n'))},
    windowsHide:true,timeout:20000
  }).catch(()=>{throw Error('Повторная проверка XML через System.Xml не прошла.');});
}

// At most two durable results per project. The integrity record is part of the
// atomic rename, so there is no second metadata file to lose after a crash.
export async function saveVerified(c,{project,revision,diskStamp},{upgrade=false,base=home,validate=validateXml}={}) {
  const session=c.session;
  if (!revision || !project) throw stale('нужны project и revision');
  if (session && (!same(session.source,project) || same(session.source,session.working))) throw stale('другой проект или нет изолированной копии');
  if (upgrade && session?.mode!=='record') throw stale('для миграции нужна рабочая копия MCP');
  // A manually opened editor has no managed working XML. Validate the real
  // local path and bind both captures to the exact source. Never invoke Save.
  if (!session) {
    const active=await c.request('status');
    if (!same(active.project,project) || active.revision!==revision || active.workingProject)
      throw stale('другой проект или ревизия редактора');
    project=active.project;
  }
  const expected=session?session.sourceStamp:await projectStamp(project);
  if(!expected || (diskStamp && expected!==diskStamp))throw stale('исходный XML недоступен или diskStamp устарел');
  const kind=upgrade?'upgrade':'latest';
  const file=await slot(project,kind,base,true);
  const before=await owned(file,kind,project).catch(optional);
  const verify=s=>{
    if (!same(s.project,project) || (session?!same(s.workingProject,session.working):!!s.workingProject)) throw stale('изменился проект редактора');
    if(s.revision!==revision)throw stale('изменена ревизия редактора');
    if(s.busy!==false || s.running!==false)throw stale('редактор занят или сценарий выполняется');
    if(s.actionUpdate?.target!==c.version ||
        ['preparing','errors','updating','backup','validating','review'].includes(s.actionUpdate.phase)) throw stale();
  };
  const original=await ordinary(project);
  if (sha(original)!==expected) throw stale('XML изменён на диске');
  const live=await c.request('capture',{project,revision},20000);
  verify(live);
  const {xml,engine}=buildSnapshot(original.toString('utf8'),{...live,reused:session?.reused},upgrade);
  const content=xml+'\n<!-- BAS-MCP-1 '+kind+' '+key(project)+' '+expected+' '+c.version+' '+sha(xml)+' -->\n';
  const temp=join(dirname(file),randomUUID()+'.tmp');
  const handle=await open(temp,'wx',0o600);
  try {
    try {await handle.writeFile(content);await handle.sync();} finally {await handle.close();}
    await validate(temp,live.script,engine);
    const next=await c.request('capture',{project,revision},20000);
    verify(next);
    if (next.script!==live.script || !equal(next.structure,live.structure))throw stale('результат повторной генерации изменился');
    if (sha(await ordinary(project))!==expected || sha(await ordinary(temp))!==sha(content)) throw stale('изменён XML или временный снимок');
    const latest=await owned(file,kind,project).catch(optional);
    // Two stdio clients can observe the completion of the same editor job.
    // An identical committed result is success. Never overwrite another revision.
    if (!latest || !latest.bytes.equals(Buffer.from(content))) {
      if (before ? !latest || !latest.bytes.equals(before.bytes) : latest) throw unsafe();
      verify(await c.request('status'));
      await rename(temp,file);
    }
    const result=await owned(file,kind,project);
    if (sha(result.bytes)!==sha(content)) throw unsafe();
    const receipt={state:'saved',verified:true,path:file.replaceAll('\\','/'),actions:live.actions,version:engine,
      kind,stamp:sha(result.bytes),sourceUnchanged:true};
    if (session?.pid && session.mode==='record') receipt.bas=await syncRecordSave(c,live);
    else receipt.bas={state:'snapshot_only',verified:false,operation:'not_started',reason:'no_managed_record_copy'};
    if(sha(await ordinary(project))!==expected)throw stale('исходный XML изменён во время сохранения');
    return receipt;
  } finally {await unlink(temp).catch(optional);}
}

export async function autoSave(c,state,options) {
  if (c.session?.autoSave===false) return {state:'disabled',verified:false};
  if (state.running || state.busy) return {state:'deferred',reason:'editor_busy'};
  let result;
  try {result=await saveVerified(c,state,options);}
  catch(e) {result={state:'failed',verified:false,reason:e.code||e.message.slice(0,180)};}
  await c.request('saveReport',{project:state.project,revision:state.revision,result}).catch(()=>{});
  return result;
}
