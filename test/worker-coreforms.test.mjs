import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdir,mkdtemp,rmdir,unlink,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {runtime} from '../connection.mjs';
import {coreForms} from '../worker-coreforms.mjs';
import {installed,compileTemplate} from '../worker-templates.mjs';

const forms=await coreForms(await runtime());
const byAction=new Map(forms.map(f=>[f.action,f]));
const keys=action=>byAction.get(action)?.fields.map(f=>f.id);

test('reviewed built-ins use only native Dat field names and complete typed placeholders',()=>{
  assert.equal(byAction.size,forms.length);
  for (const {action,module,code,fields} of forms) {
    assert.equal(module,'BAS');
    assert.doesNotMatch(action,/proxy|cookie|captcha|authorization|custom|javascript|^script$|^die$|^fail$|^success$/i);
    assert.doesNotMatch(code,/<%|%>|\beval\b|section_(?:insert|start|end)\s*\(/);
    const used=new Set([...code.matchAll(/\{\{(\w+)\}\}/g)].map(m=>m[1]));
    assert.equal(used.size,fields.length,action);
    for (const field of fields) {
      assert.ok(used.has(field.id),action+'.'+field.id);
      assert.ok(['var','constr','check'].includes(field.type));
      if (field.type==='var') assert.match(field.data,/^[A-Z_][A-Z_0-9]*$/);
      if (field.type==='constr') assert.ok(['string','int','expression'].includes(field.class));
      if (field.type==='check') assert.equal(typeof field.data,'boolean');
    }
  }
  assert.ok(forms.length>=40,[...byAction.keys()].join(', '));
});

test('browser forms retain asynchronous BAS calls, variable targets and model defaults',()=>{
  assert.deepEqual(keys('clearlog'),[]);
  assert.equal(byAction.get('clearlog').code,'clear_log()');
  assert.equal(byAction.get('navigateback').code,'navigate_back(true)!');
  assert.equal(byAction.get('url').code,'/*Browser*/\nurl()!\n{{SaveUrl}} = _result()');
  assert.equal(byAction.get('url').fields[0].data,'CURRENT_URL');
  assert.match(byAction.get('html').code,/GetPageContent.*\)!\n\{\{Save\}\} = _result\(\)/);
  assert.deepEqual(keys('tabinfo'),['UrlList','TotalTabs','CurrentIndex']);
  assert.match(byAction.get('tabinfo').code,/\{\{TotalTabs\}\} = json\["urls"\]\.length/);
  assert.deepEqual(byAction.get('resize').fields.map(f=>[f.id,f.class,f.data]),
    [['ResizeX','int','1024'],['ResizeY','int','768']]);
  assert.equal(byAction.get('selecttab').fields[0].data,'0');
  assert.equal(byAction.get('screen').fields.length,8);
  assert.equal(byAction.get('waitfullload').code,'/*Browser*/\nwait_async_load()!');
  for (const action of ['waiturl','waitcss','waitcontent']) {
    assert.deepEqual(keys(action),['Wait']);
    assert.equal(byAction.get(action).fields[0].required,true);
  }
  for (const action of ['getstatus','isloaded','waitload']) {
    const id=action==='waitload' ? 'Wait' : 'Value';
    const form=byAction.get(action);
    assert.equal(form.fields.find(f=>f.id===id).data,'*');
    assert.ok(form.code.includes('type:"Mask",value:({{'+id+'}})'));
  }
});

test('all core templates compile into native export data and a source-free worker operation',async()=>{
  const {forms:available}=await installed();
  for (const {action,fields} of forms) {
    const form=available.find(f=>f.action===action);
    assert.ok(form,action);
    const input=Object.fromEntries(fields.filter(f=>f.required && !f.data).map(f=>[f.id,'fixture']));
    const {dat,op,code}=compileTemplate(form,input);
    assert.equal(dat.s,action);
    const fixed=form.localRule?['urlFilters',...(action==='redirectrequests'?[]:['contentFilters']),'replaceMode','methods','limit']:[];
    assert.deepEqual(dat.d.map(f=>f.id),[...keys(action),...fixed]);
    assert.deepEqual(Object.keys(op.f),keys(action));
    assert.equal(op.key,form.key);
    assert.equal(Object.hasOwn(op,'code'),false);
    assert.doesNotMatch(code,/\{\{\w+\}\}|<%|%>|__basMcp|\/\*Dat:/);
  }
});

test('HTTP result readers switch back to the main client and preserve controls on XPath blocks',()=>{
  for (const action of ['httpclienturl','httpclientstatus','httpclientcontent','httpclientiserror','httpclientgeterrorstring']) {
    assert.match(byAction.get(action).code,/^_switch_http_client_main\(\)\n\{\{Save\}\} = http_client_/);
  }
  const content=byAction.get('httpclientcontent');
  assert.equal(content.fields.find(f=>f.id==='Encoding').data,'auto');
  assert.equal(content.code,'_switch_http_client_main()\n{{Save}} = http_client_encoded_content({{Encoding}})');
  for (const suffix of ['text','xml']) {
    const form=byAction.get('httpclientxpath'+suffix);
    assert.deepEqual(form.fields.find(f=>f.id==='Check'),{id:'Check',type:'check',data:true});
    assert.ok(form.code.includes('({{Value}},!({{Check}}))'));
    assert.equal(form.fields.find(f=>f.id==='Value').required,true);
  }
});

test('absent, changed and ambiguous templates are omitted independently without evaluating source',async t=>{
  const root=await mkdtemp(join(tmpdir(),'bas-worker-toolbox-'));
  const dir=join(root,'html','toolbox');
  const file=join(dir,'index_prepared.html');
  await mkdir(dir,{recursive:true});
  t.after(async()=>{
    await unlink(file);
    await rmdir(dir);
    await rmdir(join(root,'html'));
    await rmdir(root);
  });
  assert.deepEqual(await coreForms(root),[]);
  const script=(id,body)=>'<script type="text/template" id="'+id+'">'+body+'</script>';
  const valid=script('clearlog','<div>Clear</div>')+script('clearlog_code','clear_log()');
  const bad=script('navigateback','<div>Back</div>')+script('navigateback_code','<%= throw Error("changed") %>')+
    script('waitfullload','<div>Wait</div>')+script('waitfullload_code','unknown();\nwait_async_load()!');
  await writeFile(file,valid+bad,{flag:'wx'});
  assert.deepEqual(await coreForms(root),[{action:'clearlog',module:'BAS',fields:[],code:'clear_log()'}]);
  await writeFile(file,valid+valid);
  assert.deepEqual(await coreForms(root),[]);
});
