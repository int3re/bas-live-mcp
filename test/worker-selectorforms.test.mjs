import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdir,mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {basename,dirname,join,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {runtime} from '../connection.mjs';
import {selectorForms} from '../worker-selectorforms.mjs';
import {coreForms} from '../worker-coreforms.mjs';
import {compileTemplate,installed} from '../worker-templates.mjs';

const root=await runtime();
const basTest=(name,body)=>test(name,{skip:basename(root)!=='31.3.4'},body);
const forms=await selectorForms(root);
const byName=new Map(forms.map(f=>[f.action,f]));

basTest('Selector forms use stock output IDs without duplicating core forms',async()=>{
  const existing=new Set((await coreForms(root)).map(f=>f.action));
  assert.equal(byName.size,10);
  assert.equal(byName.get('text').fields.find(f=>f.type==='var').id,'SaveText');
  assert.equal(byName.get('linkurl').fields.find(f=>f.type==='var').id,'LinkURL');
  assert.equal(byName.get('xml').fields.find(f=>f.type==='var').id,'SaveXml');
  assert.equal(byName.get('coordinates').fields.filter(f=>f.type==='var').length,6);
  for (const {action,fields,code,selectorId} of forms) {
    assert.equal(existing.has(action),false,action);
    assert.deepEqual(fields.find(f=>f.id===selectorId),{
      id:'Selector',type:'constr',class:'string',classes:['string'],data:'',required:true
    });
    assert.match(code,/^\/\*Browser\*\//);
    assert.doesNotMatch(code,/<%|%>|\beval\b|\.script2?\(|_image\(/);
    assert.deepEqual(new Set(Array.from(code.matchAll(/\{\{(\w+)\}\}/g),m=>m[1])),new Set(fields.map(f=>f.id)));
  }
});

basTest('Generated native paths preserve single/all selection, optional visibility and no-wait checks',()=>{
  const code=id=>byName.get(id).code;
  assert.match(code('text'),/wait_element\(_SELECTOR\)!\nget_element_selector\(_SELECTOR, false\)\.text\(\)!/);
  assert.match(code('length'),/get_element_selector\(_SELECTOR, true\)\.length\(\)!/);
  assert.match(code('exist'),/\.nowait\(\)\.exist\(\)!/);
  assert.match(code('exist'),/_if\(\{\{Check\}\} && \{\{Save\}\}/);
  assert.doesNotMatch(code('exist')+code('length'),/\bwait_element\(/);
  assert.match(code('waitelement'),/wait_element_visible\(_SELECTOR\)!/);
  assert.match(code('waitelement'),/wait_element\(_SELECTOR\)!/);
  assert.match(code('attr'),/\.attr\(\{\{Value\}\}\)!/);
  assert.match(code('style'),/JSON\.stringify\(\{\{Value\}\}\)/);
});

basTest('Native export stores CSS in Dat.p and keeps the worker parameter separate',async()=>{
  const {forms:installedForms}=await installed();
  for (const {action} of forms) {
    const form=installedForms.find(f=>f.action===action);
    assert.ok(form,action);
    const fields={Selector:'>CSS>.card',...(['attr','style'].includes(action)?{Value:'title'}:{})};
    const {dat,op,code}=compileTemplate(form,fields);
    assert.equal(dat.p.css,fields.Selector);
    assert.equal(dat.p.current,'css');
    assert.equal(dat.p.is_image,false);
    assert.equal(op.f.Selector,fields.Selector);
    assert.ok(!dat.d.some(f=>f.id==='Selector'));
    assert.doesNotMatch(code,/\{\{\w+\}\}/);
    assert.throws(()=>compileTemplate(form,{...fields,Selector:'[[USER_INPUT]]'}));
  }
});

basTest('Missing, duplicate and modified templates are skipped independently',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'bas-selectors-'));
  t.after(async()=>{
    assert.equal(dirname(resolve(dir)),resolve(tmpdir()));
    assert.ok(basename(dir).startsWith('bas-selectors-'));
    await rm(dir,{recursive:true,force:true});
  });
  const part=join('html','toolbox','index_prepared.html');
  assert.deepEqual(await selectorForms(dir),[]);
  const html=await readFile(join(root,part),'utf8');
  const fragment=Array.from(html.matchAll(/<script\s+type="text\/template"\s+id="(?:text|length|exist)(?:_code)?"\s*>[\s\S]*?<\/script>/gi),m=>m[0]).join('\n');
  await mkdir(join(dir,dirname(part)),{recursive:true});
  await writeFile(join(dir,part),fragment.replace('.text()!','.xml()!')+
    '\n<script type="text/template" id="exist_code">duplicate</script>');
  assert.deepEqual((await selectorForms(dir)).map(f=>f.action),['length']);
});
