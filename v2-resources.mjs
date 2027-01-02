import {execFile} from 'node:child_process';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {projectData,versionFile,indexRows} from './v2-project.mjs';
import {savedResources} from './saved-project.mjs';
import {sensitive} from './traffic-format.mjs';
import {inspectWorkerXml,patchWorkerScript} from './worker-xml.mjs';

export function renameResource(xml,from,to) {
  const part=inspectWorkerXml(xml,{includeFunctions:true});
  const change=s=>s.split('{{'+from+'}}').join('{{'+to+'}}')
    .replace(/(\b(?:RS|GetResour?ceLocation|Resource\w*)\(\s*)(["'])([^"']+)\2/g,
      (all,prefix,q,name)=>name===from?prefix+q+to+q:all);
  const updated=change(part.script).replace(/\/\*Dat:([\w+/=]+)\*\//g,(all,encoded)=>{
    const data=JSON.parse(Buffer.from(encoded,'base64').toString('utf8'));
    let dirty=false;
    const serialized=JSON.stringify(data,(k,v)=>{
      if(typeof v!=='string')return v;
      const next=change(v);
      if(next!==v) dirty=true;
      return next;
    });
    return dirty?'/*Dat:'+Buffer.from(serialized).toString('base64')+'*/':all;
  });
  return patchWorkerScript(part,[{start:0,end:part.script.length,value:updated}]);
}

export async function resourceEdit(op,p) {
  const ctx=await projectData(p.project);
  const refs=indexRows(ctx.part).resources;
  const dependencies=refs.find(r=>r.name===p.name)?.ids||[];
  if(op==='preview'||op==='validate') {
    const data=await savedResources({project:p.project,offset:op==='validate'?0:p.offset,limit:op==='validate'?200:p.limit});
    if(op==='preview')return {...data,stamp:ctx.stamp};
    const names=new Set(data.fields.map(x=>x.name));
    if(data.nextOffset!=null){
      const all=await savedResources({project:p.project,offset:0,limit:data.total});
      all.fields.forEach(x=>names.add(x.name));
    }
    const missing=refs.filter(r=>!names.has(r.name));
    return {stamp:ctx.stamp,unique:names.size,total:data.total,duplicateCount:data.total-names.size,missing,
      valid:!missing.length && names.size===data.total};
  }
  if(op==='delete'&& dependencies.length)throw Error('Ресурс используется в блоках '+dependencies.slice(0,20).join(', '));
  if (p.value!==undefined && sensitive(p.name))throw Error('Не передавайте секреты. Используйте fromEnv при открытии.');
  const shell=join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe');
  const xml=await new Promise((ok,fail)=>{
    const child=execFile(shell,['-NoLogo','-NoProfile','-NonInteractive','-File',fileURLToPath(new URL('./v2-resources.ps1',import.meta.url))],
      {windowsHide:true,env:{...process.env,BAS_XML_RESOURCE_SOURCE:ctx.file},timeout:30000,maxBuffer:120*1024*1024},
      (err,out)=>err?fail(Error('Проверьте имя, вид ресурса, границы и значение. XML не изменён.')):ok(out));
    child.stdin.on('error',()=>{});
    child.stdin.end(JSON.stringify({...p,op}));
  });
  const result=op==='rename'?renameResource(xml,p.name,p.newName):xml;
  inspectWorkerXml(result,{includeFunctions:true});
  if(!p.apply)return {preview:true,stamp:ctx.stamp,op,name:p.name,dependencies};
  if(ctx.stamp!==p.stamp)throw Error('Нужен stamp предпросмотра этой версии.');
  return {...await versionFile(ctx,result,'resources'),op,dependencies};
}
