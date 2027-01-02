import {basename,join,relative,resolve} from 'node:path';
import {randomBytes} from 'node:crypto';
import {copyFile,readFile,writeFile,mkdir,readdir,lstat,realpath} from 'node:fs/promises';
import {constants} from 'node:fs';
import {runtime} from './connection.mjs';
import {plain,markDemo,workspace,cleanLocalBuilds} from './session-storage.mjs';
import {launchBackground} from './background-desktop.mjs';
import {checkDemoEngine} from './worker-demo-cache.mjs';
import {workerStatus} from './worker-store.mjs';
import {digest,projectData,locked,writeAtomic} from './v2-project.mjs';

const launcher='RemoteExecuteScript.exe';
const running=new Set();
const assets=['bearer','iconengines','imageformats','platforms','translations','D3Dcompiler_47.dll',
  'libeay32.dll','libEGL.dll','libGLESV2.dll','msvcp120.dll','msvcr120.dll','opengl32sw.dll',
  'Qt5Core.dll','Qt5Gui.dll','Qt5Network.dll','Qt5Svg.dll','Qt5Widgets.dll','RemoteExecuteScriptSilent.exe','ssleay32.dll'];
async function files(dir,name) {
  const stat=await lstat(join(dir,name));
  if(stat.isFile())return [name];
  if(!stat.isDirectory()||stat.isSymbolicLink())throw Error('Неожиданная ссылка в сборке.');
  const result=[];
  for(const entry of await readdir(join(dir,name)))result.push(...await files(dir,join(name,entry)));
  return result;
}
async function ordinary(path) {
  if(!(await lstat(path)).isFile() || (await realpath(path)).toLowerCase()!==resolve(path).toLowerCase())
    throw Error('Файл сборки заменён или недоступен.');
  return readFile(path);
}
const paths=id=>{
  if(!/^[a-f0-9]{8}$/.test(id))throw Error('Укажите id из bas_build_list.');
  const name='McpLab'+id,folder=join(workspace,'.lab','exe-'+id);
  return {folder,name,dist:join(folder,name)};
};
async function usable(info) {
  const {dist,name,folder}=paths(info.id);
  if (!await plain(workspace,dist))return false;
  const xml=await ordinary(join(dist,'data','project.xml'));
  if(digest(xml)!==info.stamp||digest(await ordinary(join(folder,'build.xml')))!==info.stamp)return false;
  const root=await runtime();
  if (basename(root)!==info.version)return false;
  const src=join(root,'RemoteExecuteScript');
  for(const asset of [launcher,...assets])for(const f of await files(src,asset)) {
    const out=join(dist,f===launcher?name+'.exe':f);
    if(!(await ordinary(join(src,f))).equals(await ordinary(out)))return false;
  }
  await checkDemoEngine(dist,xml);
  return true;
}
export async function build(op,p) {
  const ctx=await projectData(p.project,op==='compile');
  const registry=join(ctx.dir,'builds');
  await plain(workspace,registry,true);
  return locked(registry,async()=>{
    const db=join(registry,'index.json');
    const records=JSON.parse(await ordinary(db).catch(e=>{if(e.code==='ENOENT')return '[]';throw e;}));
    const selected=id=>{
      const item=records.find(r=>r.id===id);
      if(!item)throw Error('Неизвестный id сборки.');
      return item;
    };
    const persist=()=>writeAtomic(db,JSON.stringify(records));
    if(op==='list'||op==='status'){
      const rows=[];
      for(const r of records.filter(r=>!p.id||p.id===r.id)){
        const {dist,name}=paths(r.id);
        const exists=await lstat(join(dist,name+'.exe')).then(x=>x.isFile(),()=>false);
        rows.push({...r,available:exists,runningInThisSession:running.has(r.id)});
      }
      return {builds:rows};
    }
    if(op==='compare'){
      const a=selected(p.id),b=selected(p.otherId);
      return {a,b,sameProject:a.stamp===b.stamp,sameRuntime:a.version===b.version,sameLauncher:a.launcher===b.launcher};
    }
    if(op==='clean')return cleanLocalBuilds(records.map(r=>r.id));
    if(op==='compile'){
      const root=await runtime();
      const version=basename(root);
      const old=records.find(x=>x.stamp===ctx.stamp&&x.version===version);
      if(old && await usable(old).catch(()=>false))return {...old,reused:true};
      const src=join(root,'RemoteExecuteScript');
      const entry=await ordinary(join(src,launcher));
      if(entry.toString('ascii',0,2)!=='MZ')throw Error('Не найден штатный launcher BAS.');
      const id=randomBytes(4).toString('hex'),{dist,folder,name}=paths(id);
      await plain(workspace,join(workspace,'.lab'),true);
      await mkdir(folder);
      await markDemo(folder,'packing');
      try {
        await mkdir(dist);
        await writeFile(join(folder,'build.xml'),ctx.bytes,{flag:'wx'});
        for (const asset of [launcher,...assets])for(const f of await files(src,asset)){
          const out=join(dist,f===launcher?name+'.exe':f);
          const parent=relative(dist,out).split(/[\\/]/).slice(0,-1);
          if(parent.length)await plain(workspace,join(dist,...parent),true);
          await copyFile(join(src,f),out,constants.COPYFILE_EXCL);
        }
        await mkdir(join(dist,'data'));
        await writeFile(join(dist,'data','project.xml'),ctx.bytes,{flag:'wx'});
        await writeFile(join(dist,'data','remote_settings.ini'),'KeepVersionNumber=5\r\n',{flag:'wx'});
        const record={id,version,stamp:ctx.stamp,format:'local-unprotected',created:Date.now(),
          launcher:digest(entry),exe:join(dist,name+'.exe'),validated:false};
        await markDemo(folder,'packed');
        records.unshift(record);
        await persist();
        return record;
      } catch(err){await markDemo(folder,'closed');throw err;}
    }
    const r=selected(p.id),{dist,folder}=paths(r.id);
    if (!await usable(r))throw Error('Сборка отсутствует или не совпадает с текущей установкой BAS.');
    if(op==='validate'){
      if(ctx.stamp!==r.stamp)throw Error('XML изменился с момента упаковки.');
      if(p.worker){
        const w=(await workerStatus({project:p.project,worker:p.worker})).workers[0];
        if(!w?.active||!w.pid||w.fault)throw Error('Нужен работающий поток этой сборки без зарегистрированной ошибки.');
        await checkDemoEngine(dist,ctx.bytes,w.pid);
        r.engineConfirmedAt=Date.now();
        await markDemo(folder,'verified');
      }
      r.validated=true;
      await persist();
      return {...r,scope:p.worker?'active worker, launcher PID and XML':'local files only',playback:false};
    }
    if (!r.validated || ctx.stamp!==r.stamp || running.has(r.id))throw Error('Нужна актуальная проверенная сборка, которая ещё не запущена.');
    running.add(r.id);
    let child;
    try{ child=await launchBackground('demo',{cwd:dist}); }
    catch(e){running.delete(r.id);throw e;}
    child.done.finally(()=>running.delete(r.id));
    child.unref();
    return {id:r.id,pid:child.pid,background:true,state:'launched'};
  });
}
