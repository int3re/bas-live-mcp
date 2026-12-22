import test from 'node:test';
import assert from 'node:assert/strict';
import {runInNewContext} from 'node:vm';
import {installed,compileTemplate} from '../worker-templates.mjs';

const {forms,optional}=await installed();
const byName=new Map([...forms,...optional].map(f=>[f.action,f]));
const block=(action,fields)=>compileTemplate(byName.get(action),fields);
const dir='data/output/mcp-job';
const input='data/output/readme.txt',a=dir+'/mcp-one.txt',b=dir+'/mcp-two.txt';
const archive='data/output/mcp-job.zip';
test('only literal text assets in the job directory can be moved or removed',()=>{
  for (const path of [input,dir,dir+'/mcp-bin.exe',dir+'/mcp-../input.txt','[[FILE]]',a+'\n',a+':extra',a+'/file']) {
    assert.throws(()=>block('filesystem_movefile',{Value:path,ValueDest:b}));
    assert.throws(()=>block('filesystem_removefile',{Value:path}));
    assert.throws(()=>block('filesystem_copyfile',{Value:input,ValueDest:path}));
    assert.throws(()=>block('Archive_ArchiveFiles',{File1:path,DestinationPath:archive}));
  }
  for (const path of ['data/output/AUX.txt','data/secret.txt','//host/readme.txt',a])
    assert.throws(()=>block('filesystem_copyfile',{Value:path,ValueDest:a}));
  assert.throws(()=>block('Archive_Unpack',{ArchivePath:archive,DestinationPath:dir,ListOfFiles:'../file'}));
  assert.throws(()=>block('Archive_ArchiveFolder',{FolderPath:'data/output',DestinationPath:archive}));
  assert.throws(()=>block('Archive_ArchiveFiles',{File1:a,DestinationPath:archive,ArchiveType:'7z'}));
});

test('native output actions operate only on unchanged files created by this worker',()=>{
  const files=new Map([[input,'x']]);
  const native=(module,action,arg)=>{
    assert.equal(module,'filesystem');
    if (action==='fileinfo') return JSON.stringify({exists:files.has(arg),size:files.get(arg)?.length,
      last_modified:100,is_directory:files.get(arg)===null});
    if (action==='createdir') return files.set(arg,null);
    if (action==='removefile') return files.delete(arg);
    const {path,dest}=JSON.parse(arg);
    assert.ok(['copyfile','movefile'].includes(action));
    assert.equal(files.has(dest),false);
    files.set(dest,files.get(path));
    if (action==='movefile') files.delete(path);
  };
  const make=thread=>({GLOBAL:{},thread_number:()=>thread,native});
  const first=make(1),other=make(2);
  const run=(context,action,fields)=>runInNewContext(block('filesystem_'+action,fields).code,context);
  run(first,'copyfile',{Value:input,ValueDest:a});
  assert.equal(files.get(a),'x');
  assert.throws(()=>run(other,'removefile',{Value:a}));
  assert.throws(()=>run(other,'movefile',{Value:a,ValueDest:b}));
  assert.throws(()=>run(first,'copyfile',{Value:input,ValueDest:a}));
  run(first,'movefile',{Value:a,ValueDest:b});
  assert.equal(files.has(a),false);
  assert.equal(files.get(b),'x');
  run(first,'copyfile',{Value:input,ValueDest:a});
  files.set(a,'modified');
  assert.throws(()=>run(first,'removefile',{Value:a}));
  run(first,'removefile',{Value:b});
  assert.deepEqual([...files.keys()],[input,dir,a]);
});

test('only the basic masks and literal Accept choices are writable',()=>{
  for (const id of ['cachemaskallow','cachemaskdeny','requestmaskallow','requestmaskdeny']) {
    assert.match(block(id,{Value:'*.png'}).code,/type:"Mask"/);
    for (const value of ['*','[[MASK]]','*.html']) assert.throws(()=>block(id,{Value:value}));
  }
  assert.throws(()=>block('cachemaskallow',{limit:-1}));
  assert.throws(()=>block('notification',{AllowNotifications:'[[FLAG]]'}));
  assert.match(block('httpclientsetheader',{Value:'text/csv'}).code,/http_client_set_header/);
  assert.throws(()=>block('httpclientsetheader',{Name:'Cookie'}));
  assert.throws(()=>block('httpclientsetheader',{Value:'[[HEADER]]'}));
  assert.throws(()=>block('httpclientsetheader',{Value:'text/csv\r\nOther: value'}));
});
