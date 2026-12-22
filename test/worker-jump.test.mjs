import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {runtime} from '../connection.mjs';
import {catalogSchema} from '../worker-project.mjs';
import {installed,compileTemplate,projectTemplates} from '../worker-templates.mjs';
import {exportWorkerXml,parseWorkerXml} from '../worker-xml.mjs';
import {jumpTemplates,verifiedJumps,existingJumpNames} from '../worker-jumps.mjs';

const demo=await readFile(new URL('../examples/BAS-MCP-Demo.xml',import.meta.url),'utf8');
const {forms,ids}=await installed();
const loop=forms.find(f=>f.action==='for');
const jump=LabelName=>({action:'goto',fields:{LabelName}});
const label=Label=>({action:'label',fields:{Label}});
const log=LogText=>({action:'log',fields:{LogText}});
const fields={ForFrom:1,ForTo:2};
const build=body=>compileTemplate(loop,fields,body);

test('only loops verified against the installed BAS label and goto templates allow jumps',async()=>{
  const root=await runtime();
  const html=await readFile(join(root,'html','toolbox','index_prepared.html'),'utf8');
  const templates=new Map();
  for (const [,id,body] of html.matchAll(/<script\s+type="text\/template"\s+id="(\w+)"\s*>([\s\S]*?)<\/script>/gi))
    if (jumpTemplates.includes(id)) templates.set(id,body.trim().split('\n').map(l=>l.trim()).join('\n'));
  assert.ok(await verifiedJumps(root,templates,html));
  for (const name of jumpTemplates)
    assert.equal(await verifiedJumps(root,new Map(templates).set(name,'changed'),html),false);
  for (const [action,id] of [['goto','LabelName'],['label','Label']]) {
    const schema=await catalogSchema({action});
    assert.equal(schema.ready,false);
    assert.equal(schema.status,'bodyOnly');
    assert.equal(schema.fields[0].id,id);
    assert.deepEqual(new Set(schema.allowedParents),new Set(['for','foreach','while','loopelement']));
    for (const parent of schema.allowedParents)
      assert.ok((await catalogSchema({action:parent})).bodyActions.includes(action));
  }
});

test('forward jumps skip exactly their unreachable typed operations on each live iteration',()=>{
  const body=[log('first'),jump('one'),log('skip'),label('one'),log('second'),
    jump('Метка 2'),{action:'break'},label('Метка 2'),log('third')];
  const {op}=build(body);
  assert.deepEqual(op.body.map(b=>b.f.LogText),['first','second','third']);
  const changed=build([jump('end'),...body,label('end')]);
  assert.deepEqual(changed.op.body,[{action:'continue',f:{}}]);
  assert.deepEqual(build(body).op,op);
});

test('missing, duplicate, backward, invalid or cross-body targets fail even in skipped branches',()=>{
  const a=jump('a'),b=label('a');
  for (const body of [[a],[b],[b,a],[a,b,b],[a,a,b],[a,label('other')],
    [a,jump('missing'),b],[a,{action:'sleep'},b],[a,{...b,code:'raw'}],
    [a,label({class:'expression',data:'1'})],[{action:'goto',fields:{Label:'a'}},b]])
    assert.throws(()=>build(body));
  for (const value of ['',' space','[[VAR]]','_internal_1','a\nb','x'.repeat(65),'constructor'])
    assert.throws(()=>build([jump(value),label(value)]));
  assert.throws(()=>compileTemplate({...loop,loopJumps:false},fields,[a,b]));
  assert.throws(()=>compileTemplate(forms.find(f=>f.action==='if'),{IfExpression:'true'},[a,b]));
});

test('XML uses native sibling destinations and distinct names for repeated exports and existing labels',()=>{
  const emit=id=>({...build([jump('end'),log('skipped'),label('end')]),id,mode:'after',anchor:100});
  const initial=exportWorkerXml(demo,[emit(501),emit(502)]);
  // A prior copy received a new Studio section ID but kept its native label.
  const collision=initial.replace('section_start("", 501)!','section_start("", 550)!');
  const xml=exportWorkerXml(collision,[emit(501)]);
  const rows=parseWorkerXml(xml);
  const names=new Set();
  for (const id of [550,502,501]) {
    const children=rows.filter(r=>r.parentId===id);
    assert.deepEqual(children.map(r=>r.action),['goto','log','label']);
    const [go,,target]=children;
    const name=target.dat.d[0].data;
    assert.deepEqual([go.dat.d[0].id,go.dat.d[0].type,go.dat.d[0].data],['LabelName','text',name]);
    assert.deepEqual([target.dat.d[0].id,target.dat.d[0].class],['Label','string']);
    assert.equal(go.code,'_long_goto("'+name+'", 0, [])!');
    assert.equal(target.code,'_set_goto_label("'+name+'")!');
    names.add(name);
  }
  assert.equal(names.size,3);
  assert.equal(existingJumpNames(xml).size,3);
  assert.ok(!projectTemplates(rows,'p',ids,forms).some(t=>['goto','label'].includes(t.action)));
  assert.doesNotMatch(xml,/__basMcp|BAS_MCP_RUNTIME/);
});
