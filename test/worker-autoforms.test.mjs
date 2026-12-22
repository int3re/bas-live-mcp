import test from 'node:test';
import assert from 'node:assert/strict';
import {appendFile, cp, mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {basename, dirname, join, resolve} from 'node:path';
import {autoForms} from '../worker-autoforms.mjs';
import {runtime} from '../connection.mjs';

const root=await runtime();
const basTest=(name,body)=>test(name,{skip:basename(root)!=='31.3.4'},body);
const forms=await autoForms(root);
const byName=new Map(forms.map(f=>[f.action,f]));

basTest('Reviewed modules emit complete typed bindings without running BAS scripts',()=>{
  assert.equal(forms.length,116);
  assert.equal(byName.size,forms.length);
  for (const {action,fields,code} of forms) {
    const references=Array.from(code.matchAll(/\{\{(\w+)\}\}/g),m=>m[1]);
    assert.deepEqual(new Set(references),new Set(fields.map(f=>f.id)),action);
    assert.doesNotMatch(code,/<%|%>|\)!|\beval\b|\bFunction\b|BrowserAutomationStudio_/);
    for (const field of fields) {
      assert.match(field.type,/^(var|check|constr)$/);
      assert.equal(typeof field.data,field.type==='check'?'boolean':'string');
      if (field.type==='constr') assert.match(field.class,/^(string|int)$/);
    }
  }
  for (const key of ['custom','ExecuteProcess','template','parse_url','filesystem_removefile'])
    assert.equal(byName.has(key),false);
});

basTest('Select handlers link differing input, placeholder and variable names',()=>{
  assert.equal(byName.get('ParseStringToList').code,'{{VariableResult}} = ({{String}}).split({{Separator}})');
  assert.deepEqual(byName.get('find_substring').fields,[
    {id:'string',type:'constr',class:'string',data:'',required:true},
    {id:'substring',type:'constr',class:'string',data:'',required:true},
    {id:'from',type:'constr',class:'int',data:''},
    {id:'Save',type:'var',data:'SUBSTRING_INDEX',required:true}
  ]);
  assert.match(byName.get('find_substring').code,/\{\{from\}\} === "" \? void 0/);
  assert.equal(byName.get('normalize_path').fields.find(f=>f.type==='check').data,true);
  assert.match(byName.get('GetElementByIndex').code,/if \(\{\{Check\}\}\)/);
  assert.match(byName.get('datetime_createdate').code,/return parseInt\(zone\)/);
  assert.equal(byName.get('JsonCreateObject').fields.length,7);
  for (const f of forms.filter(f=>f.module==='JSON' && f.fields.some(k=>k.id==='Path')))
    assert.match(f.code,/Invalid JSON path/);
});

basTest('Absent modules and modified native snippets never become executable forms',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'bas-autoforms-'));
  t.after(async()=>{
    assert.equal(dirname(resolve(dir)),resolve(tmpdir()));
    assert.ok(basename(dir).startsWith('bas-autoforms-'));
    await rm(dir,{recursive:true,force:true});
  });
  assert.deepEqual(await autoForms(dir),[]);
  const folder=join(dir,'modules','ScriptStats');
  await cp(join(root,'modules','ScriptStats'),folder,{recursive:true});
  assert.equal((await autoForms(dir)).length,4);
  await appendFile(join(folder,'script_stats_is_record_code.js'),'\n/* changed template */');
  assert.deepEqual(await autoForms(dir),[]);
});
