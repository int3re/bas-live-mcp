// Pass across one natural boundary while BAS compiles an edit, change a
// dispatched sleep, and extend what used to be the very last action.
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';
import {withClient} from './client.mjs';

await withClient(async call=>{
  const {project,background}=await call('bas_status');
  assert.equal(background,true,'Use only a background BAS fixture.');
  assert.ok(project.endsWith('/.lab/native.xml'));
  const original=await call('bas_read',{project});
  assert.equal(original.busy,false);
  assert.deepEqual(original.rows.map(r=>r.id),[100]);
  assert.equal((await call('bas_read',{project,id:100})).action.code,'VAR_COUNT=42;');
  const owned=new Set();
  const marker='mcplive'+randomUUID().slice(0,8);
  let revision=original.revision,paired;
  const bound=()=>({project,revision});
  async function edit(p) {
    const r=await call('bas_native_action',{...bound(),...p});
    revision=r.revision;
    r.added.forEach(t=>owned.add(t.id));
    r.removed.forEach(id=>owned.delete(id));
    assert.equal(r.undoSteps,1);
    return r;
  }
  async function idle() {
    const end=Date.now()+24000;
    while (Date.now()<end) {
      const s=await call('bas_status');
      assert.equal(s.project,project);
      assert.equal(s.revision,revision);
      if (!s.busy) return s;
      await delay(120);
    }
    throw Error('Playback not yet finished. Left the test running.');
  }
  const add=async(id,ms)=>(await edit({mode:'after',id,action:'sleep',fields:{sleepfromto:ms}})).added[0].id;
  const log=s=>({action:'log',fields:{LogText:marker+'-'+s}});
  try {
    const short=await add(100,160);
    const long=await add(short,9500);
    const started=await call('bas_run',{...bound(),id:short});
    assert.ok(started.running);
    const t0=Date.now();
    const pending=await edit({mode:'update',id:long,fields:{sleepfromto:5}});
    console.log('Compile spanned actions',pending.playback);
    assert.equal(pending.playback.activeAtStart,short);
    assert.equal(pending.playback.activeAtCommit,long);
    assert.equal(pending.playback.effect,'already-dispatched');
    assert.equal((await call('bas_native_schema',{project,id:long})).fields.find(f=>f.id==='sleepfromto').data,'5');

    const rejected=bound();
    await assert.rejects(call('bas_native_action',{...rejected,mode:'after',id:long,
      action:'setvariable',fields:{SetVariableName:'',SetVariableValue:'test'}}),/отклонил/);
    await assert.rejects(call('bas_native_action',{...rejected,mode:'after',id:long,
      action:'setvariable',fields:{SetVariableName:'lowerCase',SetVariableValue:'test'}}),/отбросил/);
    const still=await call('bas_status');
    assert.equal(still.revision,revision);
    assert.equal(still.running,true);
    assert.equal(still.canEditNative,true);
    assert.equal(still.nextActionId,long);
    const tail=await edit({mode:'after',id:long,...log('old')});
    assert.equal(tail.playback.effect,'next-boundary');
    const tailId=tail.added[0].id;
    const replaced=await edit({mode:'replace',id:tailId,...log('last')});
    assert.equal(replaced.updated.id,tailId);
    assert.equal(replaced.added.length,0);
    const cond=await edit({mode:'after',id:long,action:'if',fields:{IfExpression:'true',IfElse:true}});
    paired=cond.added[0].id;
    assert.equal(cond.added.length,2);
    assert.equal(cond.playback.effect,'next-boundary');
    await edit({mode:'inside',id:paired,...log('inner')});
    const inserted=await edit({mode:'after',id:long,...log('first')});
    assert.equal(inserted.playback.effect,'next-boundary');
    assert.equal(inserted.nextActionId,long);
    assert.ok(inserted.running);
    const end=await idle();
    assert.equal(end.nextActionId,1);
    assert.ok(Date.now()-t0>=9000,'The active sleep must retain its original duration');
    const {lines}=await call('bas_log',{project,limit:50});
    const seen=lines.sort((a,b)=>a.n-b.n).flatMap(({line})=>
      [...line.matchAll(new RegExp(marker+'-([a-z]+)','g'))].map(m=>m[1]));
    assert.deepEqual(seen,['first','inner','last']);
    console.log('PASS. Single run, no interruption of active sleep, ordered tail',seen);
  } finally {
    await idle();
    if (paired) await edit({mode:'update',id:paired,fields:{IfElse:false}});
    for (const id of [...owned].reverse()) {
      if (id===100) throw Error('Fixture ID collision');
      const r=await call('bas_edit',{...bound(),mode:'remove',id});
      revision=r.revision;
    }
    const restored=await call('bas_read',{project});
    assert.deepEqual(restored.rows,original.rows);
    assert.equal(restored.diskStamp,original.diskStamp);
  }
});
