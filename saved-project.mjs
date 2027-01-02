import {execFile} from 'node:child_process';
import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';
import {selectProject} from './open.mjs';
import {inspectWorkerXml} from './worker-xml.mjs';

const script=fileURLToPath(new URL('./record-resources.ps1',import.meta.url));
const posix=file=>file.replaceAll('\\','/');
const supported=/^[\w\u0400-\u04ff -]{1,120}$/;

export async function savedResources({project,offset=0,limit=60}) {
  const file=await selectProject(null,project);
  const shell=join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe');
  let fields;
  try {
    const {stdout}=await promisify(execFile)(shell,['-NoProfile','-NonInteractive','-File',script,'-Describe'],{
      env:{...process.env,BAS_RECORD_COPY:file},windowsHide:true,timeout:15000,maxBuffer:4*1024*1024
    });
    fields=JSON.parse(stdout);
    if (!Array.isArray(fields)) throw Error();
  } catch { throw Error('Не удалось прочитать список ресурсов XML. Проверьте проект и доступность Windows PowerShell.'); }
  const names=new Map();
  for (const {name} of fields) names.set(name,(names.get(name)||0)+1);
  const end=offset+limit;
  return {project:posix(file),source:'xml',total:fields.length,unique:names.size,
    sections:[...new Set(fields.map(f=>f.section))],nextOffset:end<fields.length?end:null,
    fields:fields.slice(offset,end).map(f=>({...f,canPrefill:names.get(f.name)===1 && supported.test(f.name) &&
      ['FixedInteger','FixedString'].includes(f.type)}))};
}

// The saved XML has no live editor revision. Never expose a disk hash as a
// revision, or let the caller confuse a saved block with unsaved editor data.
export function describeSavedXml(bytes,{project,id,parentId,offset=0,limit=40}) {
  const {rows}=inspectWorkerXml(bytes.toString('utf8'),{includeFunctions:true});
  const base={source:'xml',project:posix(project),actions:rows.length,canEditNative:false,
    diskStamp:createHash('sha256').update(bytes).digest('hex')};
  const describe=row=>{
    const m=row.metadata;
    const attributes={donotexecuteduringrecord:!!m.e,color:String(m.c||''),is_fold:!!m.f,is_favorite:!!m.fav};
    if(row.action==='function')attributes.fd=typeof m.fd==='string'?JSON.parse(m.fd||'{}'):m.fd||{};
    return {id:row.id,parentId:row.parentId,type:row.action,comment:row.comment.slice(0,256),
      functionName:row.functionName,container:row.container,codeChars:row.code.length,attributes};
  };
  if (id) {
    const row=rows.find(r=>r.id===id);
    if (!row) throw Error('В сохранённом XML нет такого действия.');
    const code=row.code.slice(offset,offset+32000);
    const action={...describe(row),code,nextOffset:offset+32000<row.code.length?offset+32000:null};
    if (row.dat?.s==='custom') {
      const field=row.dat.d?.find(f=>f?.id==='Code');
      if (typeof field?.data==='string') {
        action.source=field.data.slice(offset,offset+32000);
        action.dat={s:'custom',v:row.dat.v,d:[{id:'Code',type:field.type,class:field.class,data:action.source}]};
        action.sourceChars=field.data.length;
        if (offset+32000<field.data.length) action.nextOffset=offset+32000;
      }
    }
    return {...base,action};
  }
  const matches=rows.filter(row=>parentId===undefined || row.parentId===parentId);
  const end=offset+limit;
  return {...base,matched:matches.length,rows:matches.slice(offset,end).map(describe),nextOffset:end<matches.length?end:null};
}

export async function readSavedProject(input) {
  const project=await selectProject(null,input.project);
  return describeSavedXml(await readFile(project),{...input,project});
}
