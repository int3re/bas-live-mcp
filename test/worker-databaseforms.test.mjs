import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {runInNewContext} from 'node:vm';
import {runtime} from '../connection.mjs';
import {databaseForms,isDemoDatabaseProject,withDemoDatabase} from '../worker-databaseforms.mjs';
import {installed,projectFormsForModules,compileTemplate,projectTemplates} from '../worker-templates.mjs';
import {parseWorkerXml,exportWorkerXml} from '../worker-xml.mjs';

const original=await readFile(new URL('../examples/BAS-MCP-Demo.xml',import.meta.url),'utf8');
const demo=withDemoDatabase(original,'0123456789abcdef');
const index=await installed();
const selected=xml=>projectFormsForModules(xml,index).filter(t=>t.fields.some(d=>d.demoTable));
const forms=selected(demo);
const byName=new Map(forms.map(form=>[form.action.slice('Database_'.length),form]));
const compile=(action,fields={})=>compileTemplate(byName.get(action),fields);

test('demo database requires an explicit isolated XML schema and a local connection',async()=>{
  assert.equal((await databaseForms(await runtime())).length,12);
  assert.equal(forms.length,12);
  assert.equal(isDemoDatabaseProject(demo),true);
  assert.equal(isDemoDatabaseProject(demo.replaceAll('&quot;','"')),true);
  for (const xml of [original,demo.replace('McpDemo','Other'),
    demo.replace('type=&quot;string&quot;','type=&quot;int&quot;'),
    demo.replace('Database.MCP_','Database.'),
    demo.replace('<ConnectionIsRemote>false','<ConnectionIsRemote>true'),
    demo.replace('<ConnectionServer>','<ConnectionServer>remote'),
    demo.replace('<ConnectionPort>','<ConnectionPort>777'),
    demo.replace('<ConnectionLogin>','<ConnectionLogin>login'),
    demo.replace('<ConnectionPassword>','<ConnectionPassword>x'),
    demo.replace('<Schema>','<Schema></Schema><Schema>'),
    demo.replace('<DatabaseId>','<DatabaseId></DatabaseId><DatabaseId>'),
    demo.replace('<Schema>','<Schema><![CDATA[').replace('</Schema>',']]></Schema>')]) {
    assert.equal(isDemoDatabaseProject(xml),false);
    assert.deepEqual(selected(xml),[]);
    assert.deepEqual(selected(xml.replace('<ModulesMetaJson>','<ModulesMetaJson>invalid')),[]);
  }
  for (const id of ['','not-a-demo','../../demo','1234567890123456z',null])
    assert.throws(()=>withDemoDatabase(original,id));
  assert.throws(()=>withDemoDatabase(demo,'0123456789abcdef'));
  assert.throws(()=>withDemoDatabase(original.replace('<Schema>','<Schema>previous'),'0123456789abcdef'));
});

test('native table/column controls survive a complete XML round trip',()=>{
  const changes=forms.map((form,i)=>({...compileTemplate(form),mode:'before',anchor:100,id:800+i}));
  const rows=parseWorkerXml(exportWorkerXml(demo,changes)).slice(0,-1);
  assert.equal(rows.length,12);
  for (const r of rows) {
    const table=r.dat.d.find(d=>d.id==='Table');
    assert.equal(table.type,'select');
    assert.equal(table.data,'73001');
    assert.doesNotMatch(r.code,/LAST_DATABASE_RECORD|_last_group|__basMcp|<%|\beval\b/);
  }
  assert.equal(rows.find(r=>r.action==='Database_InsertRecord').dat.d.find(d=>d.id==='Table_73001_Column_1').data,'sample');
  const bound=projectTemplates(rows,'p',index.ids,forms);
  assert.deepEqual(bound.map(t=>t.action),rows.map(r=>r.action));
  assert.ok(bound.every(t=>t.fields.length>0));
  assert.deepEqual(projectTemplates(rows,'p',index.ids,projectFormsForModules(original,index)),[]);
  assert.deepEqual(projectTemplates(rows.map(r=>({...r,code:r.code+'\nlog("changed")'})),'p',index.ids,forms),[]);
});

test('demo fields reject direct IDs, raw filters, resource flags and arbitrary tables',()=>{
  assert.equal(compile('SelectOne').op.f.Table,73001);
  for (const bad of [0,1,-1,'abc','[[TABLE]]',{class:'expression',data:'73001'}])
    assert.throws(()=>compile('SelectOne',{Table:bad}));
  for (const bad of ['','123456789012345678901234','prefix [[GROUP]]'])
    assert.throws(()=>compile('DeleteRecords',{GroupId:bad}));
  assert.throws(()=>compile('ChangeGroup',{Name:'[[NAME]]'}));
  assert.throws(()=>compile('InsertRecord',{Table_73001_Column_1:'=1+1'}));
  assert.throws(()=>compile('InsertRecord',{AddToResources:'true'}));
  assert.throws(()=>compile('MoveRecordToGroup',{MoveType:'reference'}));
  assert.throws(()=>compile('UpdateRecordsByCriteria',{filters:[]}));
  assert.throws(()=>compile('DeleteRecords',{DeleteResources:'true'}));
  assert.throws(()=>compile('DeleteGroup',{DeleteData:'true'}));
  assert.throws(()=>compile('SelectRecords',{PageSize:257}));
});

test('only worker-created groups and rows are usable, even if a different ID is assigned to a variable',()=>{
  let next=1;
  const id=()=>String(next++).padStart(24,'0');
  const groups=new Map(),records=new Map();
  const members=group=>[...records.keys()].filter(k=>records.get(k).group===group);
  const local={
    _db_add_group(name,description,table){assert.equal(table,73001);const key=id();groups.set(key,name);return key;},
    _db_count_records(filters,table,group){assert.ok(groups.has(group));return members(group).length;},
    _db_change_group(name,description,group){assert.ok(groups.has(group));groups.set(group,name);},
    _db_copy_group(group,table){return local._db_add_group(groups.get(group),'',table);},
    _db_add_record(group,params,table,resources){
      assert.ok(groups.has(group));assert.equal(params[0],1);assert.equal(table,73001);assert.equal(resources,false);
      const key=id();records.set(key,{group,text:params[1]});return key;
    },
    _db_select_one_record(key){return records.get(key).text;},
    _db_select_records(filters,page,size,table,sort,group){return members(group).map(k=>records.get(k).text);},
    _db_update_record(key,params){records.get(key).text=params[1];},
    _db_update_records_by_criteria(params,table,resources,filters,group){
      assert.ok(groups.has(group));for (const k of members(group)) records.get(k).text=params[1];
    },
    _db_move_record_to_group(group,key,type){assert.equal(type,'move');records.get(key).group=group;return key;},
    _db_delete_one_record(key){records.delete(key);},
    _db_delete_records(filters,table,group){assert.ok(groups.has(group));for (const k of members(group)) records.delete(k);},
    _db_delete_group(group,remove){assert.equal(remove,false);assert.deepEqual(members(group),[]);groups.delete(group);}
  };
  const make=thread=>({...local,thread_number:()=>thread,GLOBAL:{}});
  const one=make(1),two=make(2);
  const run=(ctx,name,fields)=>runInNewContext(compile(name,fields).code,ctx);
  for (const ctx of [one,two]) {
    run(ctx,'CreateGroup');
    run(ctx,'CopyGroup');
    run(ctx,'ChangeGroup',{Name:'updated'});
    run(ctx,'InsertRecord',{Table_73001_Column_1:'item '+ctx.thread_number()});
    run(ctx,'SelectOne');
    assert.equal(ctx.VAR_RECORD_STRING_CSV,'item '+ctx.thread_number());
    run(ctx,'SelectRecords');
    assert.deepEqual(ctx.VAR_RECORD_LIST,[ctx.VAR_RECORD_STRING_CSV]);
    assert.throws(()=>run(ctx,'CopyGroup'));
    assert.throws(()=>run(ctx,'DeleteGroup'));
  }
  one.VAR_OTHER_GROUP=two.VAR_NEW_GROUP_ID;
  one.VAR_OTHER_RECORD=two.VAR_NEW_RECORD_ID;
  assert.throws(()=>run(one,'SelectOne',{RecordId:'[[OTHER_RECORD]]'}));
  assert.throws(()=>run(one,'DeleteOneRecord',{RecordId:'[[OTHER_RECORD]]'}));
  assert.throws(()=>run(one,'DeleteRecords',{GroupId:'[[OTHER_GROUP]]'}));
  assert.throws(()=>run(one,'ChangeGroup',{GroupId:'[[OTHER_GROUP]]'}));
  run(one,'UpdateRecord',{Table_73001_Column_1:'changed'});
  assert.equal(records.get(one.VAR_NEW_RECORD_ID).text,'changed');
  run(one,'UpdateRecordsByCriteria',{Table_73001_Column_1:'other'});
  assert.equal(records.get(one.VAR_NEW_RECORD_ID).text,'other');
  run(one,'MoveRecordToGroup');
  assert.equal(records.get(one.VAR_MOVED_RECORD_ID).group,one.VAR_DUPLICATED_GROUP_ID);
  run(one,'DeleteGroup');
  run(one,'DeleteOneRecord');
  assert.throws(()=>run(one,'SelectOne'));
  assert.equal(records.get(two.VAR_NEW_RECORD_ID).text,'item 2');
  two._db_delete_records=function(filters,table){records.clear();};
  assert.throws(()=>run(two,'DeleteRecords'));
  assert.equal(records.size,1);
  two._db_delete_records=local._db_delete_records;
  run(two,'DeleteRecords');
  assert.throws(()=>run(two,'DeleteOneRecord'));
  assert.equal(records.size,0);
  local._db_add_record(two.VAR_NEW_GROUP_ID,[1,'external'],73001,false);
  assert.throws(()=>run(two,'SelectRecords'));
  assert.throws(()=>run(two,'DeleteRecords'));
  assert.equal(records.size,1);
});
