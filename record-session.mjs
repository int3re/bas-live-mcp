import {createHash,randomUUID} from 'node:crypto';
import {spawn} from 'node:child_process';
import {constants} from 'node:fs';
import {copyFile,lstat,mkdir,readFile,readdir,rename,symlink,writeFile} from 'node:fs/promises';
import {basename,join,normalize} from 'node:path';
import {fileURLToPath} from 'node:url';
import {ensureWorkerSettings} from './worker-settings.mjs';
import {startSession,setOwner,rememberCopy,finishSession} from './session-storage.mjs';

const home=fileURLToPath(new URL('./.runtime/record/',import.meta.url));
const sha=value=>createHash('sha256').update(value).digest('hex');
const posix=s=>s.replaceAll('\\','/');
export const samePath=(a,b)=>!!a && !!b && normalize(a).toLowerCase()===normalize(b).toLowerCase();
const rootOf=dir=>join(home,sha(normalize(dir).toLowerCase()).slice(0,20));
const manifest=dir=>join(rootOf(dir),'session.json');

function locations(dir,{id,source}) {
  const root=join(rootOf(dir),id);
  return {root,cwd:join(root,'apps',basename(dir)),working:posix(join(root,'xml',basename(source)))};
}

// Qt 5.6 reads settings.ini relative to the process working directory.
// Supply exactly one startup path. Do not copy CurrentFileName or RecentProjects.
export function settingsForRecord(settings,working) {
  const language=/^DefaultLanguageInterface=([a-zA-Z_-]{2,20})\r?$/m.exec(settings)?.[1]||'en';
  const engine=/^DefaultWorker=([\w.]{1,64})\r?$/m.exec(settings)?.[1]||'MultiProcessQt5';
  const path=posix(working).replace(/[^\x20-\x7e][\da-fA-F]*/g,part=>part.split('').map(
    ch=>'\\x'+ch.charCodeAt(0).toString(16)).join(''));
  return '[General]\r\nDefaultLanguageInterface='+language+'\r\nDefaultWorker='+engine+
    '\r\nCurrentFileName="'+path+'"\r\n';
}

async function applyResources(working,resources) {
  const shell=join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe');
  const ps=fileURLToPath(new URL('./record-resources.ps1',import.meta.url));
  const child=spawn(shell,['-NoProfile','-NonInteractive','-File',ps],{windowsHide:true,
    stdio:['pipe','ignore','ignore'],env:{...process.env,BAS_RECORD_COPY:working},timeout:15000});
  const code=await new Promise(resolve=>{
    child.once('error',()=>resolve(-1));
    child.once('exit',resolve);
    child.stdin.on('error',()=>{});
    child.stdin.end(JSON.stringify(resources));
  });
  if (code!==0) throw Error('Не удалось подставить ресурсы. Проверьте имена, типы FixedInteger/FixedString, ограничения полей и доступность переменных среды.');
}

export async function prepareRecord(dir,file,resources,{autoUpdateActions=false,autoSave=true}={}) {
  const protectedKeys=Object.entries(resources||{}).filter(([,v])=>v?.fromEnv===true).map(([k])=>k);
  const state={id:randomUUID(),source:posix(file),protectedKeys,autoUpdateActions,autoSave};
  const {root,cwd,working}=locations(dir,state);
  await startSession(root,'record');
  try {
    return await populateRecord(dir,file,resources,state,{root,cwd,working});
  } catch(error) {
    await finishSession(root).catch(()=>{});
    throw error;
  }
}

async function populateRecord(dir,file,resources,state,{root,cwd,working}) {
  await mkdir(join(root,'xml'),{recursive:true});
  await mkdir(cwd,{recursive:true});
  await ensureWorkerSettings(cwd);
  const settings=await readFile(join(dir,'settings.ini'),'utf8').catch(()=> '');
  // Share the installed code and modules. Keep mutable launch state, port,
  // profiles, backups and log files out of the user's normal Studio directory.
  for (const item of await readdir(dir,{withFileTypes:true})) {
    if (item.isDirectory() && /^(?:html|modules|Worker\.\d+|custom|config)$/i.test(item.name))
      await symlink(join(dir,item.name),join(cwd,item.name),'junction');
    if (item.isFile() && /^(?:browser_versions\.json|browser_code\.txt|chrome_command_line\.txt|settings_(?:interface|worker|multilogin)\.ini)$/i.test(item.name))
      await copyFile(join(dir,item.name),join(cwd,item.name),constants.COPYFILE_EXCL);
  }
  await copyFile(file,working,constants.COPYFILE_EXCL);
  const contents=await readFile(working);
  state.sourceStamp=sha(contents);
  // BAS resolves the database provider relative to its working directory.
  // Only projects declaring a schema need this part of the installed engine.
  const projectXml=contents.toString('utf8').replace(/<!\[CDATA\[[\s\S]*?\]\]>|<!--[\s\S]*?-->/g,'');
  if (/<Schema>\s*[^<\s]/.test(projectXml)) {
    const wrapper=join(dir,'MongoWrapper.dll');
    const stat=await lstat(wrapper).catch(e=>{if(e.code!=='ENOENT')throw e;});
    if(stat?.isFile())await copyFile(wrapper,join(cwd,'MongoWrapper.dll'),constants.COPYFILE_EXCL);
  }
  let owner=file;
  if (state.autoUpdateActions && !resources) {
    const {upgradedCopy}=await import('./autosave.mjs');
    const cached=await upgradedCopy(file,state.sourceStamp,basename(dir));
    if (cached) {
      await writeFile(working,cached.bytes);
      owner=cached.file;
      state.reused=true;
    }
  }
  await rememberCopy(root,working,owner);
  if (resources) await applyResources(working,resources);
  // BAS reads Agent preferences from its working directory. New Record,
  // Studio and Run sessions must not inherit credentials or open Agent on start.
  await writeFile(join(cwd,'agent_settings.ini'),'AgentAutostart=false\n',{flag:'wx'});
  await writeFile(join(cwd,'settings.ini'),settingsForRecord(settings,working),{flag:'wx'});
  return {...state,root,cwd,working};
}

export async function bindRecord(dir,{id,source,sourceStamp,protectedKeys=[],mode='record',background=false,
    autoUpdateActions=false,autoSave=true,reused=false},pid) {
  const temp=join(rootOf(dir),randomUUID()+'.tmp');
  await writeFile(temp,JSON.stringify({id,source,sourceStamp,pid,protectedKeys,mode,background,autoUpdateActions,autoSave,reused}),{flag:'wx',mode:0o600});
  await rename(temp,manifest(dir));
  await setOwner(join(rootOf(dir),id),pid);
}

export async function recordSession(dir) {
  try {
    const data=JSON.parse(await readFile(manifest(dir),'utf8'));
    const {pid,source,id,sourceStamp,protectedKeys=[],mode='record',background=false,
      autoUpdateActions=false,autoSave=true,reused=false}=data;
    if (![autoUpdateActions,autoSave,reused].every(x=>typeof x==='boolean')) return;
    if (!['record','studio','run'].includes(mode) || typeof background!=='boolean') return;
    if (!Array.isArray(protectedKeys) || protectedKeys.length>128 ||
        protectedKeys.some(k=>typeof k!=='string' || !/^[A-Za-z_][A-Za-z0-9_]{0,119}$/.test(k))) return;
    if (!/^[a-f0-9-]{36}$/.test(id) || !/^[a-z]:\/[^:*?"<>|\0]+\.xml$/i.test(source) ||
        !Number.isSafeInteger(pid) || pid<=0 || !/^[a-f0-9]{64}$/.test(sourceStamp)) return;
    process.kill(pid,0);
    const paths=locations(dir,data);
    if (!(await lstat(paths.working)).isFile()) return;
    return {id,pid,source,sourceStamp,protectedKeys,mode,background,autoUpdateActions,autoSave,reused,...paths};
  } catch { return undefined; }
}

export function asSource(state,session) {
  if (!session || !samePath(state?.project,session.working)) return state;
  return {...state,project:session.source,workingProject:state.project};
}
export function asWorking(input,session) {
  return session && samePath(input?.project,session.source) ? {...input,project:session.working} : input;
}
