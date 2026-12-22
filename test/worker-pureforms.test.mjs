import test from 'node:test';
import assert from 'node:assert/strict';
import {runInNewContext} from 'node:vm';
import {mkdir,mkdtemp,readFile,rmdir,unlink,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {runtime} from '../connection.mjs';
import {pureForms,matchesPure} from '../worker-pureforms.mjs';
import {installed,compileTemplate,templateSource} from '../worker-templates.mjs';

const root=await runtime();
const actions=['parseline','globalset','incglobalvariable'];
const forms=(await installed()).forms.filter(f=>actions.includes(f.action));
const form=action=>forms.find(f=>f.action===action);
const compile=(action,fields)=>compileTemplate(form(action),fields);

// Evaluate only pinned BAS snippets with local test doubles. No real project,
// global storage, browser or network is involved.
function fixture() {
  const store=new Map(),reads=[],writes=[],GLOBAL={};
  let values;
  const env={GLOBAL,
    csv_parse:value=>value.split(';'),
    P:(ns,key)=>{reads.push([ns,key]);return store.get(key);},
    PSet:(ns,key,v)=>{writes.push([ns,key,v]);store.set(key,String(v));},
    __basMcpParam:(key,variable)=>{assert.equal(variable,false);return values[key];},
    __basMcpNetworkDone(){}};
  runInNewContext(templateSource(forms),env);
  return {GLOBAL,reads,writes,apply(op) {
    values=op.f;
    GLOBAL.__basMcpLibrary[op.key]();
  }};
}

test('parse-line binds a native list of local output names and clears missing columns',()=>{
  assert.deepEqual(forms.map(f=>f.action).sort(),[...actions].sort());
  const {dat,op,code}=compile('parseline',{Value:'one;two',VariablesList:'FIRST, SECOND, THIRD'});
  assert.equal(dat.d.find(f=>f.id==='VariablesList').type,'var');
  assert.match(code,/\bcsv_parse\(/);
  assert.doesNotMatch(code,/<%|%>|\{\{|__basMcp|\)!/);
  const worker=fixture();
  worker.apply(op);
  assert.deepEqual([worker.GLOBAL.VAR_FIRST,worker.GLOBAL.VAR_SECOND,worker.GLOBAL.VAR_THIRD],['one','two','']);
  const single=compile('parseline',{Value:'hello;there',VariablesList:'FIRST'});
  worker.apply(single.op);
  assert.equal(worker.GLOBAL.VAR_FIRST,'hello');
  for (const list of ['A,,B','[[LIST]]','A,SESSION_ID','A,B.C','A,1BAD']) {
    assert.throws(()=>compile('parseline',{Value:'a;b',VariablesList:list}));
    assert.throws(()=>worker.apply({...op,f:{Value:'a;b',VariablesList:list}}));
    assert.equal(worker.GLOBAL.VAR_A,undefined);
  }
});

test('global actions use the shared basglobal namespace and ordinary variable metadata',()=>{
  const name='MCP_ITEMS';
  const set=compile('globalset',{Name:name,Value:12});
  const increment=compile('incglobalvariable',{SetVariableName:name,IncVariableValue:-2});
  for (const {dat,code} of [set,increment]) {
    const key=dat.d.find(d=>d.type==='var');
    assert.equal(key.data,name);
    assert.equal(key.class,undefined);
    assert.match(code,/PSet\("basglobal",/);
    assert.doesNotMatch(code,/<%|%>|\{\{|__basMcp|\)!/);
    assert.match(form(dat.s).fields.find(f=>f.id===key.id).label,/всех потоков/);
  }
  const worker=fixture();
  worker.apply(set.op);
  worker.apply(increment.op);
  worker.apply(compile('incglobalvariable',{SetVariableName:'MCP_NEW'}).op);
  assert.deepEqual(worker.writes,[['basglobal',name,'12'],['basglobal',name,10],['basglobal','MCP_NEW',1]]);
  assert.deepEqual(worker.reads,[['basglobal',name],['basglobal','MCP_NEW']]);
});

test('both compilation and runtime reject indirect, private and unrelated global names before access',()=>{
  const worker=fixture();
  for (const [action,id,extra] of [['globalset','Name',{Value:1}],['incglobalvariable','SetVariableName',{}]]) {
    const {op}=compile(action,{...extra,[id]:'MCP_COUNT'});
    for (const key of ['COUNT','MCP_',' MCP_COUNT','MCP_X,Y','MCP_[[COUNT]]','[[NAME]]','MCP_API_KEY','MCP_SECRET','MCP_PIN','MCP_TOKEN']) {
      assert.throws(()=>compile(action,{...extra,[id]:key}));
      assert.throws(()=>worker.apply({...op,f:{...op.f,[id]:key}}));
    }
  }
  assert.deepEqual(worker.reads,[]);
  assert.deepEqual(worker.writes,[]);
  for (const delta of [-10000000,10001,1.5,'[[N]]']) {
    assert.throws(()=>compile('incglobalvariable',{SetVariableName:'MCP_TOTAL',IncVariableValue:delta}));
  }
});

test('only an exact native Studio body matches its declared normal controls',()=>{
  const rows=[
    ['globalset',{Name:'MCP_ROWS',Value:'Row <[[INDEX]]>'},[
      'var val = JSON.stringify("Row \\u003c" + VAR_INDEX + "\\u003e");',
      'PSet("basglobal", "MCP_ROWS", val)']],
    ['incglobalvariable',{SetVariableName:'MCP_ROWS',IncVariableValue:-2},[
      'PSet("basglobal", "MCP_ROWS", parseInt(JSON.parse(P("basglobal", "MCP_ROWS") || "0")) + parseInt(-2))']],
    ['parseline',{VariablesList:'A, B',Value:'[[INPUT]]'},[
      'var csv_parse_result = csv_parse(VAR_INPUT)',
      'VAR_A = csv_parse_result[0]',"if(typeof(VAR_A) == 'undefined' || !VAR_A)",'{','VAR_A = ""','}',
      'VAR_B = csv_parse_result[1]',"if(typeof(VAR_B) == 'undefined' || !VAR_B)",'{','VAR_B = ""','}']]
  ];
  for (const [action,values,lines] of rows) {
    const meta=form(action);
    const {dat}=compile(action,values);
    const fields=meta.fields.map(field=>({...field,data:dat.d.find(d=>field.id===d.id).data}));
    const candidate={...meta,fields,dat};
    const source=lines.join('\r\n   ');
    assert.ok(matchesPure(candidate,source),action);
    assert.equal(matchesPure(candidate,source+'\nlog("extra")'),false);
    assert.equal(matchesPure(candidate,source.replace(/MCP_ROWS|VAR_INPUT/,'OTHER')),false);
    const invalid=fields.map(f=>f.pureName?{...f,data:'[[NAME]]'}:f);
    assert.equal(matchesPure({...candidate,fields:invalid},source),false);
  }
});

test('a changed control or code template disables only that action',async t=>{
  const html=await readFile(join(root,'html/toolbox/index_prepared.html'),'utf8');
  const folder=await mkdtemp(join(tmpdir(),'bas-native-tools-'));
  const dir=join(folder,'html','toolbox');
  const file=join(dir,'index_prepared.html');
  await mkdir(dir,{recursive:true});
  t.after(async()=>{
    await unlink(file);
    await rmdir(dir);
    await rmdir(join(folder,'html'));
    await rmdir(folder);
  });
  assert.deepEqual(await pureForms(folder),[]);
  const snippets=Array.from(html.matchAll(/<script\s+type="text\/template"\s+id="(?:parseline|globalset|incglobalvariable)(?:_code)?"\s*>[\s\S]*?<\/script>/gi),m=>m[0]);
  assert.equal(snippets.length,6);
  await writeFile(file,snippets.join('\n')
    .replace('id="globalset">','id="globalset">changed')
    .replace('id="incglobalvariable_code">','id="incglobalvariable_code">changed'));
  assert.deepEqual((await pureForms(folder)).map(f=>f.action),['parseline']);
});
