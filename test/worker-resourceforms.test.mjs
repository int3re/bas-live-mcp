import test from 'node:test';
import assert from 'node:assert/strict';
import {runInNewContext} from 'node:vm';
import {readFile} from 'node:fs/promises';
import {installed,compileTemplate,templateSource,projectTemplates,projectFormsForModules} from '../worker-templates.mjs';
import {isLocalDatabaseProject,resourceLookup} from '../worker-resourceforms.mjs';
import {exportWorkerXml,parseWorkerXml} from '../worker-xml.mjs';

const {ids,forms}=await installed();
const demo=await readFile(new URL('../examples/BAS-MCP-Demo.xml',import.meta.url),'utf8');
const actions=['CreateResource','ResourceAddElement','ResourceToArray','ArrayToResource','Database_CountRecords','Database_GetGroupList'];
const local=forms.filter(f=>actions.includes(f.action));
const compile=(action,fields)=>compileTemplate(local.find(f=>f.action===action),fields);
const queue=action=>forms.find(f=>f.action===action && (action!=='setvariable' || f.fields.some(d=>d.acquireResource)));

test('resource assignment, deletion and reload export only worker-local native variants',()=>{
  const items=[
    ['setvariable',{SetVariableValue:'{{QUEUE}}',SetVariableName:'ITEM'}],
    ['DeleteCurrentElement',{ResourceName:'QUEUE'}],['ResourceReload',{ResourceName:'QUEUE'}]
  ];
  const changes=items.map(([action,fields],i)=>({anchor:100,id:501+i,mode:'after',...compileTemplate(queue(action),fields)}));
  assert.equal(changes[0].op.f.SetVariableValue,'QUEUE');
  const rows=parseWorkerXml(exportWorkerXml(demo,changes)).slice(1);
  assert.equal(rows[0].dat.d[1].data,'{{QUEUE}}');
  for (const row of rows.slice(1)) assert.equal(row.dat.d[0].type,'var');
  assert.deepEqual(projectTemplates(rows,'p',ids,forms).map(f=>f.action),items.map(([action])=>action));
  assert.deepEqual(projectTemplates(rows.slice(1).map(r=>({...r,code:r.code+'\nextra()'})),'p',ids,forms),[]);
  for (const text of ['{{QUEUE|notreuse}}','{{A}}{{B}}','{{../other}}','{{PASSWORD}}','[[ANY]]','text'])
    assert.throws(()=>compileTemplate(queue('setvariable'),{SetVariableValue:text}));
});

test('worker queue cannot remove a different item, operate twice or address another worker',()=>{
  const items=new Map([['QUEUE',['shared']]]);
  const GLOBAL={},_R={};
  let thread=1,id,current,acquired;
  const env={GLOBAL,_R,thread_number:()=>thread,
    RCreate:key=>{id=key;items.set(key,[]);},RInsert:(key,text)=>items.get(key).push(text),RSync(){},
    RPick:key=>items.get(key).slice(),Reload:key=>items.set(key,[]),
    RS(key,reuse,onlyFail) {
      assert.equal(key,id);
      assert.equal(reuse,false);
      assert.equal(onlyFail,false);
      acquired=items.get(key)[0];
      current=_R[key]={get:()=>acquired,die:()=>items.get(key).shift()};
    },_result:()=>current};
  const run=(action,fields)=>runInNewContext(compileTemplate(queue(action),fields).code.replaceAll(')!',');'),env);
  const named={ResourceName:'QUEUE'};
  const remove=()=>run('DeleteCurrentElement',named);
  const reload=()=>run('ResourceReload',named);
  const read=()=>run('setvariable',{SetVariableValue:'{{QUEUE}}'});
  assert.throws(remove);
  assert.throws(reload);
  run('CreateResource',{Name:'QUEUE'});
  assert.throws(read);
  for (const Data of ['one','two']) run('ResourceAddElement',{...named,Data});
  assert.throws(remove);
  read();
  assert.equal(env.VAR_CURRENT_ITEM,'one');
  assert.throws(reload);
  thread=2;
  assert.throws(remove);
  assert.throws(reload);
  thread=1;
  acquired='two';
  assert.throws(remove);
  acquired='one';
  remove();
  assert.deepEqual(items.get(id),['two']);
  assert.throws(remove);
  reload();
  assert.throws(read);
  assert.deepEqual(items.get(id),[]);
  assert.deepEqual(items.get('QUEUE'),['shared']);
});
const samples=[
  {Name:'Demo'},
  {ResourceName:'Demo',Data:'blue'},
  {ResourceName:'Demo',Save:'ITEMS'},
  {ResourceName:'Demo',Variable:'ROWS'},
  {Table:17,RecordsCount:'COUNT'},
  {Table:17,GroupList:'GROUPS'}
];

test('typed resource and count forms export native controls and rebind only matching bodies',()=>{
  assert.deepEqual(local.map(f=>f.action),actions);
  const changes=local.map((f,i)=>({...compileTemplate(f,samples[i]),id:801+i,mode:'after',anchor:100}));
  const rows=parseWorkerXml(exportWorkerXml(demo,changes)).slice(1);
  assert.deepEqual(rows.map(r=>r.dat.s),actions);
  assert.equal(rows[0].dat.d.find(d=>d.id==='Name').type,'constr');
  for (const i of [1,2,3]) {
    const alias=rows[i].dat.d.find(d=>d.id==='ResourceName');
    assert.equal(alias.type,'var');
    assert.equal(alias.data,'Demo');
    assert.ok(!('class' in alias));
  }
  for (const index of [4,5]) {
    const table=rows[index].dat.d.find(d=>d.id==='Table');
    assert.equal(table.type,'select');
    assert.equal(table.data,'17');
    assert.ok(!('class' in table));
  }
  assert.equal(rows[5].dat.d.find(d=>d.id==='GroupList').type,'var');
  assert.match(rows[5].code,/VAR_GROUPS = _db_select_groups\(/);
  assert.doesNotMatch(rows[5].code,/_db_(?:select_records|insert|delete|update)/);
  const rebound=projectTemplates(rows,'p',ids,local);
  assert.deepEqual(rebound.map(f=>f.fields.map(d=>d.id)),local.map(f=>f.fields.map(d=>d.id)));
  const original={...rows[2],code:'VAR_ITEMS = RPick("Demo")'};
  const existing=projectTemplates([original],'p',ids,local);
  assert.deepEqual(existing[0].fields,[]);
  assert.equal(existing[0].parts[0],original.code);
});

test('two workers can create the same alias without addressing existing project resources',()=>{
  const resources=new Map([['Demo',['private project data']]]);
  function worker(thread) {
    let active;
    const GLOBAL={};
    runInNewContext(templateSource(local),{
      GLOBAL,thread_number:()=>thread,
      __basMcpParam:(key,variable)=>variable?'VAR_'+active[key]:active[key],
      __basMcpNetworkDone:()=>{},
      RCreate(id,...options) {
        assert.ok(!resources.has(id));
        assert.deepEqual(options,[1,1,1,5000,false,false]);
        resources.set(id,[]);
      },
      RInsert(id,value,onlyWrite) {
        assert.notEqual(id,'Demo');
        assert.equal(onlyWrite,false);
        resources.get(id).push(value);
      },
      RSync:id=>assert.ok(resources.has(id) && id!=='Demo'),
      RClear(id) {
        assert.ok(resources.has(id) && id!=='Demo');
        resources.set(id,[]);
      },
      RPick:id=>resources.get(id),
      _db_count_records(filters,table,group) {
        assert.equal(filters.length,0);
        assert.equal(table,17);
        assert.equal(group,'');
        return 42;
      },
      _db_select_groups(table) {
        assert.equal(table,17);
        assert.equal(arguments.length,1);
        return ['17:Blue:Example'];
      }
    });
    return (index,overrides={})=>{
      const {op}=compileTemplate(local[index],samples[index]);
      active={...op.f,...overrides};
      GLOBAL.__basMcpLibrary[op.key]();
      return GLOBAL;
    };
  }
  const one=worker(1),two=worker(2);
  assert.throws(()=>one(2),/Create the worker-local/);
  one(0);
  one(1);
  assert.throws(()=>two(1),/Create the worker-local/);
  two(0);
  two(1,{Data:'green'});
  one(0);
  assert.equal(resources.size,3);
  assert.deepEqual(Array.from(one(2).VAR_ITEMS),['blue']);
  assert.deepEqual(Array.from(two(2).VAR_ITEMS),['green']);
  assert.deepEqual(resources.get('Demo'),['private project data']);
  const second=two(2);
  second.VAR_ROWS=['yellow','red'];
  two(3);
  assert.deepEqual(Array.from(two(2).VAR_ITEMS),['yellow','red']);
  second.VAR_ROWS=['new','not\nallowed'];
  assert.throws(()=>two(3));
  assert.deepEqual(Array.from(two(2).VAR_ITEMS),['yellow','red']);
  assert.deepEqual(Array.from(one(2).VAR_ITEMS),['blue']);
  assert.deepEqual(resources.get('Demo'),['private project data']);
  assert.equal(two(4).VAR_COUNT,42);
  assert.deepEqual(two(5).VAR_GROUPS,['17:Blue:Example']);
  assert.throws(()=>one(5,{Table:'17'}));
  assert.throws(()=>one(1,{Check2:true}));
  assert.throws(()=>one(1,{Data:'a\nb'}));
  assert.throws(()=>one(4,{Table:'17'}));
  assert.throws(()=>one(4,{GroupId:'123'}));
  for (const [id,items] of resources) if (id.startsWith('BAS_LOCAL_1_')) items[0]='external';
  assert.throws(()=>one(2),/Unexpected resource item/);
});

test('resource inputs are literals and table operations accept metadata parameters only',()=>{
  for (const alias of ['../test','[[NAME]]','{{NAME}}','secret','\\server','a'.repeat(65)]) {
    assert.throws(()=>compile('CreateResource',{Name:alias}));
    assert.throws(()=>compile('ResourceToArray',{ResourceName:alias}));
  }
  for (const data of ['[[VALUE]]','http://example.test/','secret: example','a'.repeat(257)])
    assert.throws(()=>compile('ResourceAddElement',{ResourceName:'Demo',Data:data}));
  for (const fields of [{SuccessNumber:0},{FailNumber:-1},{SimultaneousUsage:1025},{Interval:-1}])
    assert.throws(()=>compile('CreateResource',{Name:'Test',...fields}));
  for (const fields of [{Table:-1},{Table:2147483648},{Table:'[[ID]]'},{GroupId:'g'},{Filter:'field'}])
    for (const action of ['Database_CountRecords','Database_GetGroupList'])
      assert.throws(()=>compile(action,{Table:17,...fields}));
  assert.equal(compile('Database_GetGroupList',{Table:17}).op.f.GroupList,'GROUP_LIST');
});

test('worker IDs fit Excel sheet names and lookups cannot switch to arbitrary physical IDs',()=>{
  const ids=new Set();
  for (const thread of [1,2,4294967295]) {
    const GLOBAL={};
    let active;
    const env={GLOBAL,thread_number:()=>thread,
      Date:class { getTime() {return 1000;} },
      Math:{floor:Math.floor,random:()=>0},
      __basMcpParam:key=>active[key],__basMcpNetworkDone:()=>{},
      RCreate(id) {
        assert.ok(id.length<=31);
        assert.match(id,/^BAS_LOCAL_[0-9A-Z]{1,7}_[0-9A-Z]{13}$/);
        assert.ok(!ids.has(id));
        ids.add(id);
      },
      RInsert() { assert.fail('an unowned resource must never receive inserts'); }
    };
    runInNewContext(templateSource(local),env);
    const apply=(action,fields)=>{
      const {op}=compile(action,fields);
      active=op.f;
      GLOBAL.__basMcpLibrary[op.key]();
    };
    const lookup=runInNewContext('(function(alias){return '+resourceLookup('alias')+';})',env);
    assert.throws(()=>lookup('Demo'));
    apply('CreateResource',{Name:'Demo'});
    const first=lookup('Demo');
    apply('CreateResource',{Name:'Demo'});
    assert.equal(lookup('Demo'),first);
    apply('CreateResource',{Name:'Demo',SuccessNumber:2});
    const second=lookup('Demo');
    assert.notEqual(first.id,second.id);
    for (let n=2;n<128;n++) apply('CreateResource',{Name:'Item'+n});
    assert.throws(()=>apply('CreateResource',{Name:'TooMany'}),/capacity/);
    assert.throws(()=>lookup(second.id));
    for (const id of ['Other',first.id,lookup('Item2').id]) {
      second.id=id;
      assert.throws(()=>lookup('Demo'),/Invalid worker-local resource/);
      assert.throws(()=>apply('ResourceAddElement',{ResourceName:'Demo',Data:'blue'}),/Invalid worker-local resource/);
    }
  }
  assert.equal(ids.size,384);
});

test('database metadata forms are precompiled only for a local project',()=>{
  const applicable=text=>projectFormsForModules(text,{forms:local,optional:[]}).map(f=>f.action);
  const marker='<ConnectionIsRemote>false</ConnectionIsRemote>';
  assert.ok(isLocalDatabaseProject(demo));
  assert.deepEqual(applicable(demo),actions);
  for (const xml of [demo.replace(marker,''),demo.replace(marker,'<ConnectionIsRemote>true</ConnectionIsRemote>'),
      demo.replace(marker,marker+marker),demo.replace(marker,'<![CDATA['+marker+']]>'),
      demo.replace(marker,'<!--'+marker+'-->'),demo.replace('<ConnectionServer>','<ConnectionServer>remote.example')]) {
    assert.equal(isLocalDatabaseProject(xml),false);
    assert.deepEqual(applicable(xml),actions.slice(0,4));
    assert.deepEqual(applicable(xml.replace('<ModulesMetaJson>','<ModulesMetaJson>!')),actions.slice(0,4));
  }
});
