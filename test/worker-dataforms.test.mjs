import test from 'node:test';
import assert from 'node:assert/strict';
import {runtime} from '../connection.mjs';
import {typedControls} from '../worker-forms.mjs';
import {dataForms,validateData} from '../worker-dataforms.mjs';

const forms=await dataForms(await runtime());
const byAction=new Map(forms.map(f=>[f.action,f]));
function check(name,fields={}) {
  const form=byAction.get('filesystem_'+name);
  assert.ok(form,name);
  const {f,dat}=typedControls(form.action,form.fields,fields);
  validateData(form,f,dat);
  return f;
}
const File='data/output/report.csv',Value='строка 1,42';
test('pinned output forms preserve their native control IDs and compile the same restrictions into BAS',()=>{
  assert.deepEqual([...byAction.keys()].sort(),['filesystem_createdir','filesystem_list_to_file',
    'filesystem_search','filesystem_writefile']);
  for (const {action,fields,code} of forms) {
    assert.equal(fields.filter(f=>f.dataOutput).length,1);
    assert.match(code,/function checkData\(/);
    assert.ok(code.includes(')("'+action+'",'));
    assert.ok(code.includes('},true)'));
    assert.doesNotMatch(code,/<%|%>|\beval\b/);
    assert.deepEqual(new Set([...code.matchAll(/\{\{(\w+)\}\}/g)].map(m=>m[1])),new Set(fields.map(f=>f.id)));
  }
  assert.equal(check('createdir',{Value:'data'}).Value,'data');
  assert.equal(check('createdir').Value,'data/output');
  assert.equal(check('writefile',{File,Value}).Check,true);
  assert.equal(check('list_to_file',{File:'data/output/итоги.txt',Save:'ROWS'}).Check2,true);
  assert.match(byAction.get('filesystem_list_to_file').code,/row\(f\.Save\[i\]\)/);
});

test('output locations are literal, limited to plain filenames and never accept devices or alternate paths',()=>{
  for (const path of ['data/output/sub','data/output/..','../output','data\\output','data/*','[[DIR]]'])
    assert.throws(()=>check('createdir',{Value:path}));
  for (const path of ['data/a.csv','data/output/../a.csv','data/output/one/two.txt','data/output/a.txt:stream',
    'data/output/aux.txt','data/output/CoM4.csv','data/output/a .txt','data/output/report.exe','[[FILE]]',
    'data/output/[[NAME]].csv','//host/output/report.csv',{class:'expression',data:'1'}]) {
    assert.throws(()=>check('writefile',{File:path,Value}));
    assert.throws(()=>check('list_to_file',{File:path,Save:'ROWS'}));
  }
});

test('text rows require append, a line ending and no expressions, formulas or credential fields',()=>{
  for (const bad of ['=1+1','a; -1','a, @field','a,"=1"','a\tb','line\nline','[[VAL]]','secret: sample'])
    assert.throws(()=>check('writefile',{File,Value:bad}));
  for (const flags of [{Check:false},{Check2:true},{Check3:false}])
    assert.throws(()=>check('writefile',{File,Value,...flags}));
  for (const flags of [{Check:false},{Check2:false},{Save:'API_TOKEN'}])
    assert.throws(()=>check('list_to_file',{File,Save:'ROWS',...flags}));
});

test('search accepts only local output names, excludes directories and never scans contents',()=>{
  assert.deepEqual(check('search',{Mask:'*.csv'}),{Folder:'data/output',Mask:'*.csv',FileContains:'',
    Check:false,Check2:true,Check3:false,Save:'FILE_SEARCH_RESULT'});
  const {code}=byAction.get('filesystem_search');
  assert.match(code,/^native_async\("filesystem", "search", JSON.stringify\(/);
  assert.match(code,/\)!\n\{\{Save\}\} = JSON.parse\(_result\(\)\)/);
  for (const bad of [{Mask:'*'},{Folder:'data'},{FileContains:'sample'},{Check:true},{Check2:false},{Check3:true}])
    assert.throws(()=>check('search',bad));
});
