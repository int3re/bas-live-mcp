import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {catalog} from '../catalog.mjs';
import {buildCatalog} from '../catalog-import.mjs';

test('BAS Agent snapshot covers 440 unique editor actions across 44 modules',async()=>{
  const first=await catalog({});
  assert.equal(first.catalogSize,440);
  assert.equal(first.total,440);
  assert.equal(first.categories.length,44);
  assert.equal(first.categories.reduce((n,m)=>n+m.count,0),440);
  assert.ok(first.categories.every(c=>c.label && c.count>0));
  const names=new Set();
  for (let page=first;page;page=page.nextOffset===null ? null : await catalog({offset:page.nextOffset})) {
    for (const a of page.actions) {
      assert.ok(a.description?.length>0,a.name);
      assert.ok(!names.has(a.name),a.name);
      names.add(a.name);
      const {action}=await catalog({name:a.name});
      assert.equal(action.signature,a.signature);
      const params=a.signature.slice(a.name.length+1,-1).replace(/\.\.\.|\s/g,'').split(',').filter(Boolean);
      assert.deepEqual(action.params.map(p=>p.name),params);
    }
  }
  assert.equal(names.size,440);
  for (const name of ['load','log','sleep','CreateList','element_get_text','element_for_each',
    'element_move_click_and_type','getthreadnumber','ThreadSync_Semaphore','HttpGetStatus']) assert.ok(names.has(name));
});

test('Russian modules, mixed parameter searches, exact names and page bounds',async()=>{
  assert.equal((await catalog({category:'Элементы страницы'})).total,29);
  assert.equal((await catalog({category:'браузер_ элементы'})).total,0);
  assert.equal((await catalog({category:'Сеть браузера'})).total,23);
  assert.equal((await catalog({category:'HTTP-клиент'})).total,10);
  assert.equal((await catalog({category:'excel'})).total,38);
  assert.equal((await catalog({query:'afterCompletedSequence'})).actions[0].name,'getCapturedBrowserNetworkEntries');
  assert.equal((await catalog({query:'текст элемента Selector'})).actions[0].name,'element_get_text');
  const r=await catalog({query:'Load',limit:1});
  assert.equal(r.actions[0].name,'load');
  assert.equal(r.nextOffset,1);
  assert.equal((await catalog({query:'unknown_no_such_name_fk3'})).total,0);
  assert.deepEqual((await catalog({offset:440})).actions,[]);
  await assert.rejects(catalog({name:'toString'}));
  await assert.rejects(catalog({limit:0}));
  await assert.rejects(catalog({offset:-1}));
});

test('Detail retains typed parameters, defaults, nested options and signature discrepancies',async()=>{
  const {action}=await catalog({name:'Element_Get_Text'});
  assert.equal(action.returns.type,'string');
  assert.equal(action.params[0].optional,false);
  assert.equal(action.params[2].optional,true);
  assert.equal(action.params[2].defaultValue,'true');
  assert.equal(action.params[2].literal,true);
  const network=await catalog({name:'getCapturedBrowserNetworkEntries'});
  assert.ok(network.action.typedefs.some(t=>t.properties.some(p=>p.name==='afterCompletedSequence')));
  const date=await catalog({name:'datetime_datetostring'});
  assert.equal(date.action.params.length,2);
  assert.equal(date.action.params[0].name,'Date');
  assert.ok(date.warning);
  const thread=await catalog({name:'asyncfunction_wait'});
  assert.equal(thread.action.params[0].name,'threadId');
  assert.equal(thread.action.params[0].type,null);
});

test('Importer checks autocomplete names and argument order and drops all example code',()=>{
  const item={name:'fn',signature:'fn(x, y)',params:[],returns:null,typedefs:[],examples:['example content']};
  const docs=JSON.stringify({success:true,modules:[{name:'mod',actions:[item]}]});
  const declarations=text=>JSON.stringify({success:true,declarations:text});
  const data=buildCatalog(docs,declarations('declare function fn(x?: any, y?: any): any;'));
  assert.doesNotMatch(JSON.stringify(data),/example content/);
  assert.throws(()=>buildCatalog(docs,declarations('declare function fn(y?: any, x?: any): any;')));
  assert.throws(()=>buildCatalog(docs,declarations('declare function other(): any;')));
  assert.throws(()=>buildCatalog(docs,declarations('')));
});

test('Offline HTML includes the same 440 action records as the MCP catalog',async()=>{
  const html=await readFile(new URL('../catalog/index.html',import.meta.url),'utf8');
  const json=html.match(/<script type="application\/json" id="data">([^<]+)<\/script>/)[1];
  const {groups,items}=JSON.parse(json);
  assert.deepEqual(groups,(await catalog()).categories);
  assert.equal(items.length,440);
  assert.equal(new Set(items.map(a=>a.name)).size,440);
  for (const item of items) assert.deepEqual(item,(await catalog({name:item.name})).action);
  assert.doesNotMatch(html,/<script[^>]+src=|<link[^>]+href=|<img[^>]+src=/i);
});
