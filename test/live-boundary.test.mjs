import test from 'node:test';
import assert from 'node:assert/strict';
import { runInNewContext } from 'node:vm';
import { routeNext } from '../live-boundary.mjs';

const project='C:/fixtures/live.xml';
const callback='BrowserAutomationStudio_NotRunningTask';

// Each edit arrives as a separately serialized function in the same editor.
// Simulate the synchronous change notifications of the BAS Backbone model.
function editor() {
  const state={isscriptexecuting:true,isexecutionaborting:false,execute_next_id:100,
    isstepnextactivated:false,run_only_one_enabled:false,current_run_until_target_id:-1};
  const listeners=new Map();
  const model={
    get:key=>state[key],
    set(key,value) {
      state[key]=value;
      for (const f of [...(listeners.get('change:'+key) || [])]) f(model,value);
    },
    on(events,fn) {
      for (const event of events.split(' ')) {
        if (!listeners.has(event)) listeners.set(event,new Set());
        listeners.get(event).add(fn);
      }
    },
    off(events,fn) {
      for (const event of events.split(' ')) listeners.get(event)?.delete(fn);
    }
  };
  const calls=[];
  function original(id,...args) {
    calls.push({id,args,receiver:this});
    return 'received '+id;
  }
  const window={ [callback]:original };
  const rows=[100,110,200];
  const sandbox={window,_GobalModel:model,_ProjectFileName:'C:\\fixtures\\live.xml',
    FindNextSiblingOrUpper(id) {
      const next=rows[rows.indexOf(id)+1];
      return next && {get:key=>key==='id' ? next : undefined};
    }};
  function install(next=200,to=110) {
    const route=runInNewContext('('+routeNext.toString()+')',sandbox);
    assert.equal(route({from:100,next,to},project),true);
  }
  function restored() {
    assert.equal(window[callback],original);
    assert.ok(!('__basMcpNativeBoundary' in window));
    for (const handlers of listeners.values()) assert.equal(handlers.size,0);
  }
  return {window,model,rows,calls,install,restored,sandbox};
}

test('one continuation visits the new immediate sibling and restores the original callback',()=>{
  const e=editor();
  e.install();
  const receiver={};
  assert.equal(e.window[callback].call(receiver,'200','payload',17),'received 110');
  e.restored();
  assert.deepEqual(e.calls,[{id:110,args:['payload',17],receiver}]);
  assert.equal(e.window[callback](200),'received 200');
  assert.deepEqual(e.calls.map(c=>c.id),[110,200]);
});

test('preview (-3) is passed through without consuming the playback edge',()=>{
  const e=editor();
  e.install();
  const handler=e.window[callback];
  assert.equal(e.window[callback](-3,'preview'),'received -3');
  assert.equal(e.window[callback],handler);
  e.window[callback](200);
  assert.deepEqual(e.calls.map(c=>c.id),[-3,110]);
  assert.deepEqual(e.calls[0].args,['preview']);
  e.restored();
});

test('a different successor consumes the pending route without redirecting later events',()=>{
  const e=editor();
  e.install();
  e.window[callback](300);
  e.restored();
  e.window[callback](200);
  assert.deepEqual(e.calls.map(c=>c.id),[300,200]);
});

test('a new project, model or different sibling invalidates the pending route',()=>{
  for (const mutate of [
    e=>{e.sandbox._ProjectFileName='C:/fixtures/other.xml';},
    e=>{e.sandbox._GobalModel={...e.model};},
    e=>{e.rows.splice(1,1);},
    e=>{e.sandbox.FindNextSiblingOrUpper=()=>{throw Error('reloading');};}
  ]) {
    const e=editor();
    e.install();
    mutate(e);
    e.window[callback](200);
    assert.deepEqual(e.calls.map(c=>c.id),[200]);
    e.restored();
  }
});

test('stop, abort and execution point changes detach immediately even without a completion callback',()=>{
  for (const [key,value] of [['isscriptexecuting',false],['isexecutionaborting',true],['execute_next_id',500]]) {
    const e=editor();
    e.install();
    e.model.set(key,value);
    e.restored();
    assert.equal(e.calls.length,0);
    e.window[callback](200);
    assert.equal(e.calls[0].id,200);
  }
});

test('two inserts after the same running block visit the latest insertion first, with one listener',()=>{
  const e=editor();
  e.install();
  const handler=e.window[callback];
  e.rows.splice(1,0,120);
  e.install(110,120);
  assert.equal(e.window[callback],handler);
  e.window[callback](200);
  e.restored();
  for (const id of e.rows.slice(2)) e.window[callback](id);
  assert.deepEqual(e.calls.map(c=>c.id),[120,110,200]);
});

test('a debugger, single step or run-until target retains the BAS continuation',()=>{
  for (const configure of [
    e=>{e.window._BASHelperDebugBoundary=()=>true;},
    e=>e.model.set('isstepnextactivated',true),
    e=>e.model.set('run_only_one_enabled',true),
    e=>e.model.set('current_run_until_target_id',200)
  ]) {
    const e=editor();
    configure(e);
    e.install();
    e.window[callback](200);
    assert.deepEqual(e.calls.map(c=>c.id),[200]);
    e.restored();
  }
});
