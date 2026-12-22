import test from 'node:test';
import assert from 'node:assert/strict';
import {describeDialog,recordConnection,promptResponse} from '../bas-dialog.mjs';
import {current} from '../open.mjs';

const candidate=(hits,modal=true)=>describeDialog({state:'candidate',pid:711,hits,modal});
const alert=candidate([0,2,3]);
const clear=describeDialog({state:'clear'});
const dir='C:/BAS/apps/31.3.4';

test('database change is distinct from a generic restart and an unrelated modal',()=>{
  assert.equal(alert.dialog.kind,'database_structure_changed');
  assert.equal(alert.dialog.restartRequiredToApply,true);
  assert.equal(alert.dialog.requiresUserChoice,true);
  assert.deepEqual(alert.dialog.buttons,['Перезапустить','Продолжить без перезапуска']);
  assert.match(alert.dialog.message,/Структура базы данных изменилась/);
  const english=candidate([1,4,5],false);
  assert.equal(english.dialog.kind,alert.dialog.kind);
  assert.deepEqual(english.dialog.buttons,['Restart','Continue without restart']);
  const partial=candidate([0]);
  assert.deepEqual(partial.dialog.buttons,[]);
  assert.deepEqual(partial.dialog.expectedButtons,alert.dialog.buttons);
  assert.equal(candidate([2,3]).dialog.kind,'restart_prompt');
  assert.equal(candidate([2]).dialog.kind,'native_modal');
  assert.deepEqual(candidate([2],false),clear);
  assert.deepEqual(candidate([],false),clear);
  assert.equal(candidate([]).dialog.restartRequiredToApply,undefined);
});

test('unknown probe output cannot leak arbitrary desktop text or claim a clear result',()=>{
  for (const result of [null,{}, {state:'unavailable'}, {state:'ambiguous'}, {state:'candidate',hits:[0],pid:0}]) {
    const data=describeDialog({...result,caption:'PRIVATE_WINDOW'});
    assert.equal(data.blocked,null);
    assert.equal(data.dialog,null);
    assert.ok(!JSON.stringify(data).includes('PRIVATE_WINDOW'));
  }
});

test('startup checks the requested PID before connecting and reports a prompt without an editor',async()=>{
  let calls=0;
  const status=await current({dir,pid:711,probe:async (root,pid)=>{
    assert.equal(root,dir);
    assert.equal(pid,711);
    return alert;
  },attach:async()=>{calls++;throw Error('must not connect');}});
  assert.equal(calls,0);
  assert.equal(status.runtime,'31.3.4');
  assert.equal(status.blocked,true);
  assert.equal(status.busy,true);
  assert.equal(status.connected,false);
  assert.equal(status.editorReady,false);
  assert.equal(status.canEditNative,false);
  assert.ok(!Object.hasOwn(status,'revision'));
});

test('a prompt wins over both a late connection failure and a successful but empty editor reply',async()=>{
  for (const fail of ['connect','status','none']) {
    const states=[clear,alert];
    let closed=0;
    const status=await current({dir,probe:async()=>states.shift(),attach:async()=>{
      if (fail==='connect') throw Error('timeout');
      return {close(){closed++;},request:async()=>{
        if(fail==='status') throw Error('timeout');
        return {canEditNative:true,actions:0};
      }};
    }});
    assert.equal(closed,fail==='connect'?0:1);
    assert.equal(status.blocked,true);
    assert.equal(status.canEditNative,false);
    assert.equal(status.dialog.pid,711);
    assert.equal(status.actions,undefined);
  }
  const recovered=await current({dir,probe:async()=>clear,attach:async()=>({
    request:async()=>({project:'demo.xml',revision:'new',canEditNative:true}),close(){}
  })});
  assert.equal(recovered.dialog,null);
  assert.equal(recovered.blocked,false);
  assert.equal(recovered.revision,'new');
  assert.equal(recovered.canEditNative,true);
});

test('ordinary connection failures are preserved and ambiguous startup does not launch a duplicate',async()=>{
  const attach=async()=>{ throw Error('connection failed'); };
  await assert.rejects(recordConnection({dir,probe:async()=>clear,attach}),/connection failed/);
  await assert.rejects(current({dir,probe:async()=>describeDialog({state:'ambiguous'}),attach}),/Несколько окон/);
});

test('MCP prompt responses distinguish waits, skipped mutations and unknown outcomes',()=>{
  for (const name of ['bas_status','bas_wait','bas_native_action','bas_save','bas_run']) {
    const response=promptResponse(alert,name);
    const data=response.structuredContent;
    assert.deepEqual(JSON.parse(response.content[0].text),data);
    assert.equal(data.canEditNative,false);
    if (name==='bas_status' || name==='bas_wait') {
      assert.ok(!response.isError);
      if(name==='bas_wait') assert.equal(data.changed,null);
    } else {
      assert.equal(response.isError,true);
      assert.equal(data.operationState,'not_started');
      const sent=promptResponse(alert,name,{connected:true,attempted:true});
      assert.equal(sent.structuredContent.operationState,'result_unknown');
    }
  }
});
