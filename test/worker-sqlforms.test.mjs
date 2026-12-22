import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {runInNewContext} from 'node:vm';
import {installed,projectFormsForModules,compileTemplate,projectTemplates,templateSource} from '../worker-templates.mjs';
import {exportWorkerXml,parseWorkerXml} from '../worker-xml.mjs';

const inventory=await installed();
const forProject=meta=>projectFormsForModules('<ModulesMetaJson>'+meta+'</ModulesMetaJson>',inventory)
  .filter(form=>form.module==='SQL');
const sql=forProject('{"SQL":true}');
const byName=new Map(sql.map(form=>[form.action,form]));
const compile=(action,fields)=>compileTemplate(byName.get(action),fields);
const rebound=rows=>projectTemplates(rows,'p',inventory.ids,sql);
const countQuery='SELECT COUNT(*) AS total FROM mcp_items';
const examples={
  SQL_Setup:{timeout:30},
  SQL_Query:{query:countQuery,data_format:'CSV list',Save:'TOTALS'},
  SQL_Debug:{enable:'true'},
  SQL_InsertRecord:{data:'{"value":"row-1"}',Save:'ITEM_ID'},
  SQL_Insert:{data:'[{"value":"Строка 2"},{"value":"row-3"}]'},
  SQL_CountRecords:{where:'id <= 3',Save:'TOTAL'},
  SQL_SelectRecord:{where:'id = 2',data_format:'List',Save:'ITEM'},
  SQL_SelectRecords:{order_direction:'descending',offset:100000,limit:1000,data_format:'2D list'},
  SQL_UpdateRecord:{where:'id = 2',values:'value=updated row'},
  SQL_UpdateRecords:{where:'id >= 2',values:'value=новая строка',limit:2},
  SQL_DeleteRecord:{where:'id = 3'},
  SQL_DeleteRecords:{where:'id < 3',limit:2},
  SQL_Close:{}
};

test('SQL module settings expose only the reviewed in-memory forms',()=>{
  assert.deepEqual(sql.map(f=>f.action).sort(),Object.keys(examples).sort());
  assert.ok(sql.every(f=>f.memorySql && f.requiresModule));
  assert.deepEqual(forProject('{"SQL":false}'),[]);
  assert.deepEqual(forProject('{bad metadata'),[]);
  for (const form of inventory.optional.filter(f=>f.module==='SQL')) {
    assert.ok(!forProject('{}').includes(form));
    assert.ok(sql.includes(form));
  }
});

test('all SQL blocks retain native Dat and validated parameters on XML insertion, rebind and update',async()=>{
  const demo=await readFile(new URL('../examples/BAS-MCP-Demo.xml',import.meta.url),'utf8');
  const blocks=Object.entries(examples).map(([action,fields],i)=>({
    ...compile(action,fields),mode:'before',anchor:100,id:501+i
  }));
  const xml=exportWorkerXml(demo,blocks);
  const rows=parseWorkerXml(xml).filter(row=>row.id!==100);
  assert.equal(rows.length,blocks.length);
  const forms=rebound(rows);
  assert.equal(forms.length,blocks.length);
  for (const {id,dat,code,op} of blocks) {
    assert.deepEqual(rows.find(r=>r.id===id).dat,dat);
    const form=forms.find(f=>f.sourceId===id);
    assert.ok(form.memorySql);
    assert.equal(form.key,'p'+id);
    const next=compileTemplate(form);
    assert.deepEqual(next.op.f,op.f);
    assert.equal(next.code,code);
    assert.doesNotMatch(code,/<%|%>|\{\{|__basMcp/);
  }
  const select=forms.find(f=>f.action==='SQL_SelectRecords');
  const id=select.sourceId;
  const updated=exportWorkerXml(xml,[{...compileTemplate(select,{limit:1}),id,anchor:id,mode:'update'}]);
  const [form]=rebound(parseWorkerXml(updated).filter(r=>r.id===id));
  const {op}=compileTemplate(form);
  assert.equal(op.f.limit,1);
  assert.equal(op.f.offset,100000);
  assert.equal(op.f.order_direction,'descending');
});

test('SQL rejects external configuration, raw statements, invalid predicates, rows and bounds',()=>{
  const invalid={
    SQL_Setup:[{dialect:'mysql'},{storage:'table.db'},{host:'example.invalid'},{timeout:29},{timeout:3601}],
    SQL_Query:[{query:'SELECT 1'},{query:countQuery+';'},{query:'[[QUERY]]'},{Check:true},{Save:'invalid name'}],
    SQL_CountRecords:[{table:'other'},{where:'id >= 0'},{where:'id = 1 OR id = 2'}],
    SQL_SelectRecord:[{order_column:'value'},{offset:100001},{data_format:'Object list'}],
    SQL_SelectRecords:[{limit:1001},{limit:0},{offset:-1},{limit:{class:'expression',data:'1+1'}}],
    SQL_UpdateRecord:[{where:'id >= 1'},{values:'id=2'},{values:'value=one,two'},{Check2:true}],
    SQL_UpdateRecords:[{where:''},{where:'id = 1\n'},{values:'value=[[ROW]]'},{values:'value='+'x'.repeat(121)}],
    SQL_DeleteRecord:[{where:'id < 2'},{where:'id = 1000000000'}],
    SQL_DeleteRecords:[{where:''},{where:'id = 01'},{limit:-1}],
    SQL_InsertRecord:[{data:'[]'},{data:'null'},{data:'{"value":1}'},{data:'{"value":"ok","extra":1}'},
      {data:'{"value":"secret"}'},{idFieldName:'other'}],
    SQL_Insert:[{data:'bad json'},{data:'[]'},{data:'{"value":"single"}'},
      {data:JSON.stringify(Array(101).fill({value:'row'}))}],
    SQL_Debug:[{enable:'yes'}],
    SQL_Close:[{id:2}]
  };
  for (const [action,cases] of Object.entries(invalid)) {
    assert.ok(byName.has(action));
    for (const fields of cases) assert.throws(()=>compile(action,fields),action+' '+JSON.stringify(fields));
  }
});

test('a project SQL action is rebound only when native code, Dat and module guards match',()=>{
  const action='SQL_Query';
  const row={...compile(action,examples[action]),id:307,action};
  assert.equal(rebound([row]).length,1);
  assert.deepEqual(projectTemplates([row],'p',inventory.ids,[]),[]);
  const {code,dat}=row;
  for (const changed of [
    {code:code+'\nlog("extra")'},
    {code:code.slice(code.indexOf('_call_function('))},
    {code:code.replace('VAR_TOTALS','VAR_OTHER')},
    {dat:{...dat,uw:'1'}},
    {dat:{...dat,d:[...dat.d,dat.d[0]]}},
    {dat:{...dat,d:dat.d.map(d=>d.id==='query'?{...d,data:'SELECT 1'}:d)}}
  ]) assert.deepEqual(rebound([{...row,...changed}]),[]);
});

test('prepared SQL callbacks verify ownership and revalidate live arguments before calling a mock module',()=>{
  const GLOBAL={},config={id:'mock',data:{dialect:''}},calls=[];
  let thread=1,params;
  const scope={
    GLOBAL,_SQL_CONFIG:config,thread_number:()=>thread,
    SQL_Setup:(dialect,host,port,user,password,database,storage)=>{config.data={dialect,host,database,storage};},
    SQL_Query:'query',SQL_Close:'close',
    _call_function:(name,args)=>calls.push([name,args.query]),
    _result_function:()=>42,
    __basMcpParam:(key,variable)=>variable?'VAR_'+params[key]:params[key],
    __basMcpNetworkDone:()=>{}
  };
  const actions=['SQL_Setup','SQL_Query','SQL_Close'];
  const source=templateSource(actions.map(a=>byName.get(a))).replace(/\)!(?=\r?\n)/g,');');
  runInNewContext(source,scope);
  function run(action,overrides) {
    params={...compile(action,examples[action]).op.f,...overrides};
    GLOBAL.__basMcpLibrary[byName.get(action).key]();
  }
  assert.throws(()=>run('SQL_Query'));
  run('SQL_Setup');
  assert.equal(config.data.storage,':memory:');
  assert.throws(()=>run('SQL_Setup'));
  assert.throws(()=>run('SQL_Query',{query:'SELECT 1'}));
  thread=2;
  assert.throws(()=>run('SQL_Query'));
  assert.throws(()=>run('SQL_Close'));
  thread=1;
  config.id='other';
  assert.throws(()=>run('SQL_Query'));
  config.id='mock';
  assert.deepEqual(calls,[]);
  run('SQL_Query');
  assert.equal(GLOBAL.VAR_TOTALS,42);
  run('SQL_Close');
  assert.deepEqual(calls,[['query',countQuery],['close',undefined]]);
  assert.throws(()=>run('SQL_Query'));
  run('SQL_Setup');
});
