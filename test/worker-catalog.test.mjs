import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {catalogSchema,workerSchema,compile} from '../worker-project.mjs';
import {nativeIds} from '../native-catalog.mjs';
import {runWorkerBlock} from '../worker-forms.mjs';
import {installed,projectTemplates,templateSource,compileTemplate,liveHeader} from '../worker-templates.mjs';
import {parseWorkerXml,exportWorkerXml,prepareWorkerXml} from '../worker-xml.mjs';
import {outputExamples,examplesForCatalog} from './worker-examples.mjs';

const demo=await readFile(new URL('../examples/BAS-MCP-Demo.xml',import.meta.url),'utf8');
const lib=await readFile(new URL('../examples/Worker-Library.xml',import.meta.url),'utf8');
const {ids,forms}=await installed();
const samples=projectTemplates(parseWorkerXml(lib),'l',ids,forms);

test('worker schema describes the restrictions of local AI, browser settings and legacy mail',async()=>{
  for(const action of ['browsersettings','AiConfig','AiChat']) {
    const row=await catalogSchema({action});
    assert.ok(row.ready && row.scope?.length,action);
  }
  for(const action of ['emailsettings','emaillength','emailsearchfirst','emailsearchall','emailpull','emailremove']) {
    const row=await catalogSchema({action});
    assert.equal(row.status,'moduleRequired');
    assert.match(row.next,/localMail:true/);
  }
});

test('the offline worker catalog partitions every native ID exactly once',async()=>{
  const {all}=await nativeIds();
  const result=await catalogSchema();
  const list=[...result.actions,...result.libraryRequired,...result.moduleRequired,...result.projectRequired,...result.bodyOnly,...result.unavailable];
  assert.equal(result.catalogCount,all.length);
  assert.deepEqual(list.sort(),[...all].sort());
  assert.equal(result.count,result.actions.length);
  const unconditional=forms.filter(t=>!t.fields.some(f=>f.demoTable));
  assert.equal(result.count,new Set([...workerSchema().actions,...unconditional.map(f=>f.action)]).size);
  const db=forms.filter(t=>t.fields.some(f=>f.demoTable)).map(t=>t.action);
  assert.equal(db.length,12);
  assert.deepEqual(new Set(result.projectRequired),new Set([...db,'executefunction','return',
    'executefunctioninseveralthreads','asyncfunction_call','asyncfunction_stop']));
  assert.equal(result.moduleForms.filter(id=>ids.modules[id]==='SQL').length,13);
  assert.equal((await catalogSchema({action:'custom'})).ready,false);
  assert.equal((await catalogSchema({action:'JsonGetValue'})).ready,true);
  await assert.rejects(catalogSchema({action:'text',template:'l1234567'}));
  await assert.rejects(catalogSchema({action:'NOT_A_REAL_BAS_ACTION'}));
});

test('paginated schema has one status per action and keeps descriptive fields separate',async()=>{
  const summary=await catalogSchema(),rows=[];
  let offset=0;
  do {
    const page=await catalogSchema({view:'catalog',offset,limit:37});
    rows.push(...page.rows);
    offset=page.nextOffset;
  } while (offset!==null);
  assert.equal(rows.length,summary.catalogCount);
  assert.deepEqual(new Set(rows.map(r=>r.id)),new Set(ids.all));
  for (const row of rows) {
    assert.equal(row.ready,summary.actions.includes(row.id));
    if (!row.ready) assert.ok(summary[row.status].includes(row.id));
    assert.ok(Array.isArray(row.declaredFields));
    assert.equal(row.fields,undefined);
  }
  const result=await catalogSchema({query:'SaveText'});
  assert.ok(result.rows.some(r=>r.id==='text'));
  for (const action of summary.moduleForms) {
    const detail=await catalogSchema({action});
    assert.equal(detail.status,'moduleRequired');
    assert.equal(detail.moduleForm,true);
    assert.deepEqual(detail.fields,[]);
  }
  for (const action of summary.projectRequired) {
    const detail=await catalogSchema({action});
    assert.equal(detail.status,'projectRequired');
    assert.equal(detail.ready,false);
    assert.deepEqual(detail.fields,[]);
  }
  await assert.rejects(catalogSchema({view:'catalog',action:'log'}));
  await assert.rejects(catalogSchema({view:'catalog',limit:101}));
});

test('each installed form can produce a separate, reparsable native section',()=>{
  const changes=forms.map((form,index)=>{
    const fields=Object.fromEntries(form.fields.filter(f=>f.required && f.data==='').map(f=>
      [f.id,f.dataFile?'data/input.'+f.dataFile[0]:f.type==='var'?'FIELD':(['int','expression'].includes(f.class)?'1':'title')]));
    if (form.action==='foreach') fields.ForArray='[[LIST]]';
    Object.assign(fields,outputExamples[form.action]);
    for (const def of form.fields) if (def.pureName) fields[def.id]='MCP_EXAMPLE';
    const block=compileTemplate(form,fields,form.body?[{action:'log',fields:{LogText:'example'}}]:undefined);
    assert.deepEqual(Object.keys(block.op).sort(),form.body?['action','body','f','key']:
      form.endAction?['action','f','key','kind']:['action','f','key']);
    assert.equal(block.dat.s,form.action);
    assert.doesNotMatch(block.code,/__basMcp|<%|\{\{\w+\}\}/);
    return {...block,id:1001+index,mode:'after',anchor:100};
  });
  const result=parseWorkerXml(exportWorkerXml(demo,changes));
  assert.deepEqual(result.slice(1).filter(x=>!x.parentId).map(x=>x.action),forms.map(f=>f.action));
});

test('every insertable built-in ID including enabled modules survives a combined native export',async()=>{
  const {xml:source,examples,templates}=await examplesForCatalog(demo);
  const actions=examples.map(item=>item.action);
  const direct=new Set(workerSchema().actions);
  const changes=examples.map(({action,fields,body},i)=>{
    const form=templates.find(t=>t.action===action);
    const block=direct.has(action)?compile(action,fields):compileTemplate(form,fields,body);
    assert.deepEqual(JSON.parse(JSON.stringify(block.op)),block.op,action);
    return {...block,id:1001+i,mode:'after',anchor:100};
  });
  const xml=exportWorkerXml(source,changes);
  const rows=parseWorkerXml(xml);
  assert.deepEqual(rows.filter(x=>!x.parentId && !x.functionId && x.id!==100).map(r=>r.dat.s),actions);
  assert.equal(new Set(rows.map(r=>r.id)).size,rows.length);
  assert.doesNotMatch(xml,/__basMcp|BAS_MCP_RUNTIME_V1/);
  const moduleRows=rows.filter(r=>['Excel','Archive','SQL'].includes(ids.modules[r.action]));
  const rebound=projectTemplates(moduleRows,'p',ids,templates);
  assert.deepEqual(rebound.map(f=>f.sourceId),moduleRows.map(r=>r.id));
  assert.deepEqual(rebound.filter(f=>!f.fields.length).map(f=>f.action),['SQL_Close']);
  for (const row of moduleRows) {
    const wrongCode={...row,code:row.code+'\nlog("changed")'};
    const wrongSync={...row,dat:{...row.dat,uw:row.dat.uw==='1'?'0':'1'}};
    assert.deepEqual(projectTemplates([wrongCode,wrongSync],'p',ids,templates),[]);
  }
});

test('built-in containers accept only synchronous typed actions and export distinct native IDs',async()=>{
  for (const [action,fields] of Object.entries({if:{IfExpression:'true'},while:{WhileExpression:'false'},
      for:{ForFrom:1,ForTo:2},foreach:{ForArray:'[[ITEMS]]'},loopelement:{Selector:'>CSS>.items'},
      ignoreerrors:{},ThreadSync_Semaphore:{name:'MCP_TEST',maxThreads:2}})) {
    const form=forms.find(t=>t.action===action);
    const schema=await catalogSchema({action});
    assert.ok(schema.bodyRequired && schema.bodyActions.includes('log') && !schema.bodyActions.includes('sleep'));
    const say={action:'log',fields:{LogText:'ok'}};
    for (const bad of [[],[...Array(33).fill(say)],[{...say,code:'1'}],[{action:'sleep'}],[{action:'custom'}]])
      assert.throws(()=>compileTemplate(form,fields,bad));
    const block=compileTemplate(form,fields,[say,say]);
    assert.deepEqual(block.op.body.map(op=>Object.keys(op)),[['action','f'],['action','f']]);
    const changes=[200,201].map(id=>({...block,mode:'after',anchor:100,id}));
    const xml=exportWorkerXml(demo,changes);
    const rows=parseWorkerXml(xml);
    assert.deepEqual(rows.slice(1).map(r=>r.action),[action,'log','log',action,'log','log']);
    assert.equal(new Set(rows.map(r=>r.id)).size,7);
    assert.doesNotMatch(xml,/__basMcp/);
  }
  assert.throws(()=>compileTemplate(forms.find(t=>t.action==='foreach'),{ForArray:'1'},[{action:'log'}]));
});

test('break and continue have native child IDs only in a compatible loop',async()=>{
  assert.deepEqual(new Set((await catalogSchema()).bodyOnly),new Set(['break','continue','goto','label']));
  for (const action of ['break','continue']) {
    const schema=await catalogSchema({action});
    assert.equal(schema.status,'bodyOnly');
    assert.equal(schema.ready,false);
    assert.deepEqual(new Set(schema.allowedParents),new Set(['while','for','foreach','loopelement']));
    for (const parent of schema.allowedParents)
      assert.ok((await catalogSchema({action:parent})).bodyActions.includes(action));
    const loop=forms.find(t=>t.action==='for');
    const fields={ForFrom:1,ForTo:5};
    assert.throws(()=>compileTemplate({...loop,loopExits:false},fields,[{action}]));
    assert.throws(()=>compileTemplate(loop,fields,[{action,fields:{unexpected:1}}]));
    assert.throws(()=>compileTemplate(forms.find(t=>t.action==='if'),{IfExpression:'true'},[{action}]));
    const b=compileTemplate(loop,fields,[{action}]);
    const rows=parseWorkerXml(exportWorkerXml(demo,[{...b,id:200,mode:'after',anchor:100}]));
    assert.equal(rows[2].parentId,200);
    assert.equal(rows[2].action,action);
    assert.equal(rows[2].code,action==='break'?'_break("function")':'_next("function")');
  }
});

test('semaphore bounds and literal response metadata are checked before enqueueing',()=>{
  const gate=forms.find(t=>t.action==='ThreadSync_Semaphore');
  const child=[{action:'log',fields:{LogText:'example'}}];
  for (const bad of [{maxThreads:0},{name:'[[QUEUE]]'},{interval:1},{timeout:-1}])
    assert.throws(()=>compileTemplate(gate,bad,child));
  const header=forms.find(t=>t.action==='httpclientgetheader');
  assert.equal(compileTemplate(header,{Value:'Content-Type'}).op.f.Value,'Content-Type');
  for (const name of ['Authorization','Set-Cookie','[[PICK]]','X-Private'])
    assert.throws(()=>compileTemplate(header,{Value:name}));
  const loop=forms.find(t=>t.action==='loopelement');
  const {dat,op}=compileTemplate(loop,{Selector:'li'},child);
  assert.equal(dat.p.css,'>CSS>li');
  assert.equal(op.f.Selector,dat.p.css);
  const native=templateSource([loop]);
  assert.match(native,/get_element_selector\(_SELECTOR, true\)\.length\(\)!/);
  assert.doesNotMatch(native,/__basMcpDomLoop|__basMcpDomLength/);
  assert.match(templateSource([loop],'cdp'),/__basMcpDomLoop=function/);
});

test('library containers insert repeatedly as separate native trees, with no live bridge in the export',()=>{
  assert.equal(samples.length,3);
  const compiled=templateSource(samples);
  assert.doesNotMatch(compiled,/section_(start|end|insert)|\/\*Dat:/);
  assert.match(compiled,/__basMcpParam/);
  const branch=samples.find(f=>f.key==='l201');
  const copy=exportWorkerXml(demo,[true,false].map((condition,index)=>({
    ...compileTemplate(branch,{IfExpression:String(condition)}),mode:'after',anchor:100,id:501+index
  })));
  const rows=parseWorkerXml(copy);
  assert.deepEqual(rows.map(r=>r.action),['setvariable','if','setvariable','if','setvariable']);
  assert.equal(new Set(rows.map(r=>r.id)).size,5);
  assert.equal(rows[2].parentId,501);
  assert.equal(rows[4].parentId,502);
  assert.match(rows[1].code,/_if\(true/);
  assert.match(rows[3].code,/_if\(false/);
  assert.doesNotMatch(copy,/__basMcp/);
  assert.throws(()=>compileTemplate(branch,{IfExpression:'globalThis.process()'}));
});

test('editing a container header preserves its live child and its independent exported change',()=>{
  const rows=parseWorkerXml(lib);
  const [parent,child]=projectTemplates(rows,'p',ids,forms);
  const live=prepareWorkerXml(lib,[202],new Map([[201,liveHeader(parent)]]));
  assert.match(live,/__basMcpOriginal\(201/);
  assert.match(live,/__basMcpBefore\(202\)!/);
  const out=exportWorkerXml(lib,[
    {...compileTemplate(parent,{IfExpression:'false'}),id:201,mode:'update',anchor:201},
    {...compileTemplate(child,{SetVariableValue:456}),id:202,mode:'update',anchor:202}
  ]);
  const [a,b]=parseWorkerXml(out);
  assert.match(a.code,/_if\(false/);
  assert.equal(b.parentId,201);
  assert.equal(b.code,'VAR_BRANCH = 456');
  assert.equal(b.dat.d.find(x=>x.id==='SetVariableValue').data,'456');
});

test('opaque, repeated or unsafe fields cannot be substituted into native source',()=>{
  const data={s:'log',d:[{id:'LogText',type:'constr',class:'string',data:'foo'}]};
  const row={action:'log',id:10,dat:data,code:'log("foo" + "foo")'};
  assert.deepEqual(projectTemplates([row],'p',ids)[0].fields,[]);
  for (const code of ['eval("foo")','__basMcpParam("foo")','ScriptWorker.Sleep(42,"foo")'])
    assert.equal(projectTemplates([{...row,code}],'p',ids).length,0);
  const [sample]=projectTemplates([{...row,code:'log("foo")'}],'p',ids);
  const compiled=compileTemplate(sample,{LogText:'x"\\\n)! </Script>'});
  assert.doesNotMatch(compiled.code,/\)!|<\/Script>/);
  assert.throws(()=>compileTemplate(sample,{unknown:'out of schema'}));
});

test('a condition around an arbitrary child can only be updated in place and never copies its child into the library',()=>{
  const xml=lib.replace('_if(true,function(){','_set_if_expression("dHJ1ZQ==");\n_if(true,function(){')
    .replace(/\/\*Dat:[\w+/=]+\*\/\s*VAR_BRANCH = 123/,'VAR_BRANCH = 456');
  const [form]=projectTemplates(parseWorkerXml(xml),'p',ids,forms);
  assert.equal(form.updateOnly,true);
  assert.equal(form.key,'p201');
  assert.doesNotMatch(templateSource([form]),/p201|BRANCH/);
  const block=compileTemplate(form,{IfExpression:'1 + 2 >= 3 && !false || [[MISSING]]'});
  assert.equal(runWorkerBlock({action:'__value',f:{value:block.op.f.IfExpression}}),true);
  const copy=exportWorkerXml(xml,[{...block,id:201,mode:'update',anchor:201}]);
  assert.match(copy,/VAR_BRANCH = 456/);
  assert.doesNotMatch(copy,/dHJ1ZQ==/);
  assert.throws(()=>compileTemplate(form,{IfExpression:'true || injected()'}));
  assert.throws(()=>compileTemplate(form,{IfExpression:'1; 0'}));
});
