// One continuous playback in the already-open, disposable BAS demo. No
// browser, network, manual stepping, pause, restart or project save.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { withClient } from './client.mjs';

await withClient(async call => {
  const {project,background}=await call('bas_status');
  assert.equal(background,true,'Use only a background BAS fixture.');
  assert.ok(project?.replaceAll('\\','/').endsWith('/.lab/native.xml'),
    'Open only the isolated .lab/native.xml copy of the bundled demo.');
  async function status() {
    const s=await call('bas_status');
    assert.equal(s.project,project,'The open project changed');
    return s;
  }
  async function waitFor(test,ms) {
    const end=Date.now()+ms;
    do {
      const s=await status();
      if (test(s)) return s;
      await delay(120);
    } while (Date.now()<end);
    throw Error('Timed out waiting for the BAS execution point. Playback was not interrupted.');
  }
  await waitFor(s=>!s.busy,12000);
  const read=id=>call('bas_read',id===undefined ? {project} : {project,id});
  const original=await read();
  assert.deepEqual(original.rows.map(r=>r.id),[100]);
  const demo=(await read(100)).action;
  assert.ok(demo.type==='setvariable' && demo.parentId===0 && demo.code==='VAR_COUNT=42;',
    'The open copy is not the original BAS demo.');
  const runId='hot-'+randomUUID().slice(0,8);
  const mark=part=>runId+'-'+part;
  let revision=original.revision;
  const session=revision.split(':')[0];
  const bound=()=>({project,revision});
  const owned=new Set();
  async function edit(data) {
    const result=await call('bas_native_action',{...bound(),...data});
    for (const row of result.added) {
      if (row.id>0 && row.id!==100) owned.add(row.id);
    }
    const previous=revision;
    if (result.playback) {
      assert.equal(result.running,true);
      assert.equal(result.canEditNative,true);
      assert.equal(result.playback.runningAtCommit,true);
      assert.equal(result.playback.effect,data.mode==='update' ? 'on-next-visit' : 'next-boundary');
    }
    revision=result.revision;
    assert.notEqual(revision,previous);
    assert.equal(revision.split(':')[0],session,'Editor was restarted');
    assert.equal(result.changed,true);
    assert.equal(result.undoSteps,1);
    assert.deepEqual(result.removed,[]);
    if (data.mode==='update') {
      assert.deepEqual(result.added,[]);
      assert.equal(result.updated.id,data.id);
      return data.id;
    }
    assert.equal(result.added.length,1);
    assert.equal(result.added[0].type,data.action);
    return result.added[0].id;
  }
  const after=(id,action,fields)=>edit({mode:'after',id,action,fields});
  const update=(id,fields)=>edit({mode:'update',id,fields});
  const expr=data=>({class:'expression',data});
  try {
    const begin=await after(100,'log',{LogText:mark('begin')});
    const sleep=await after(begin,'sleep',{sleepfromto:8500});
    const log=await after(sleep,'log',{LogText:mark('old')});
    const set=await after(log,'setvariable',{SetVariableName:'COUNT',SetVariableValue:expr('0')});
    assert.deepEqual((await read()).rows.map(r=>r.id),[100,begin,sleep,log,set]);
    const started=await call('bas_run',{...bound(),id:100});
    assert.equal(started.started,true);
    await waitFor(s=>s.busy && s.nextActionId===sleep,5000);
    const t0=Date.now();
    async function stillSleeping() {
      const s=await status();
      assert.equal(s.revision,revision);
      assert.equal(s.busy,true,'Playback stopped during the edit');
      assert.equal(s.running,true);
      assert.equal(s.canEditNative,true);
      assert.equal(s.nextActionId,sleep,'A live edit changed the running action or waited too long');
    }
    await stillSleeping();
    await assert.rejects(call('bas_native_action',{...bound(),mode:'update',id:log,
      fields:{UnknownFieldForTest:'invalid'}}),/UnknownFieldForTest/);
    await stillSleeping();
    await update(log,{LogText:mark('changed')});
    await stillSleeping();
    const inserted=await after(sleep,'log',{LogText:mark('inserted')});
    await stillSleeping();
    await update(set,{SetVariableValue:expr('VAR_COUNT + 1')});
    await stillSleeping();
    const rows=(await read()).rows;
    assert.deepEqual(rows.map(r=>r.id),[100,begin,sleep,inserted,log,set]);
    for (const id of [log,inserted,set]) {
      const action=(await read(id)).action;
      assert.equal(action.type,id===set?'setvariable':'log');
      assert.doesNotMatch(action.code,/BAS action was not compiled|Code has not been generated/);
    }
    console.log('Three native edits committed during the same sleep in',Date.now()-t0,'ms');

    // The following actions may run faster than polling. Only forward movement
    // is valid, including when a sample skips one or more actions.
    const order=[sleep,inserted,log,set,1];
    let position=0;
    await waitFor(s=>{
      assert.equal(s.revision,revision);
      const p=order.indexOf(s.nextActionId);
      assert.ok(p>=position,'Playback moved backwards or restarted');
      position=p;
      if (!s.busy) assert.equal(s.nextActionId,1,'Playback stopped before finishing');
      return !s.busy;
    },20000);
    const {variables}=await call('bas_variables',{project,names:['COUNT']});
    assert.equal(variables.COUNT.value,'43','The original or duplicated assignment ran');
    const {lines}=await call('bas_log',{project,limit:50});
    const seen=lines.sort((a,b)=>a.n-b.n).flatMap(({line})=>
      [...line.matchAll(new RegExp(runId+'-([a-z]+)','g'))].map(m=>m[1]));
    assert.deepEqual(seen,['begin','inserted','changed'],'The same run must emit all three markers exactly once in order');
    const undo=await call('bas_undo',bound());
    revision=undo.revision;
    assert.equal(undo.restored,1);
    const reverted=await call('bas_native_schema',{project,id:set});
    assert.equal(reverted.fields.find(f=>f.id==='SetVariableValue').data,'0');
    console.log('PASS. One bas_run, ordered markers',seen.join(' -> '),'COUNT=43, editor undo after completion.');
  } finally {
    // Never force an executing script to stop, even after an assertion failure.
    const idle=await waitFor(s=>!s.busy,22000);
    assert.equal(idle.revision,revision,'Skipping cleanup because another editor changed the fixture');
    for (const id of [...owned].reverse()) {
      const result=await call('bas_edit',{...bound(),mode:'remove',id});
      revision=result.revision;
      assert.deepEqual(result.removed,[id]);
    }
    const restored=await read();
    assert.deepEqual(restored.rows,original.rows);
    assert.deepEqual((await read(100)).action,demo);
    assert.equal(restored.diskStamp,original.diskStamp);
    console.log('Demo action tree and XML verified after cleanup.');
  }
});
