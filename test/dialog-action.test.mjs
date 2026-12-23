import test from 'node:test';
import assert from 'node:assert/strict';
import {describeDialog} from '../bas-dialog.mjs';
import {answerDialog,reconnect,rememberProject,reconnecting} from '../dialog-action.mjs';

const dir='C:/BAS/31.3.4', project='C:/Projects/demo.xml', dialogId='a'.repeat(64);
const input={choice:'restart',dialogId,project};
const candidate={state:'candidate',pid:77,modal:true,hits:[0,2,3],dialogId};
const gate=describeDialog(candidate);
const ready={editorReady:true,dialogCheck:'clear',basPid:78,blocked:false,project,revision:'new'};
const helpers={
  dir,lock:fn=>fn(),probe:async()=>gate,select:async(_,path)=>path,
  discover:async()=>({identity:'old'}),invoke:async()=>'invoked'
};

test('only a verified matching language, message and pair of buttons expose choices',()=>{
  for (const hits of [[0,2,3],[1,4,5]]) {
    const {dialog,next}=describeDialog({...candidate,hits});
    assert.equal(dialog.dialogId,dialogId);
    assert.equal(dialog.requiresUserChoice,false);
    assert.deepEqual(dialog.choices,['restart','continue_without_restart']);
    assert.match(next,/bas_dialog_action/);
  }
  for (const data of [{hits:[0,4,5]},{hits:[2,3]},{hits:[0]},{hits:[]},{dialogId:'bad'}]) {
    const {dialog}=describeDialog({...candidate,...data});
    assert.equal(dialog.dialogId,undefined);
    assert.equal(dialog.choices,undefined);
    assert.equal(dialog.requiresUserChoice,true);
  }
});

test('wrong project, stale or partial prompt, and unrecognized button fail before dispatch',async()=>{
  let calls=0;
  const opts={...helpers,invoke:async()=>{calls++;return 'not_started';}};
  const startup=rememberProject({...gate,expectedProject:project,launchRequested:true});
  assert.equal(rememberProject(gate).expectedProject,startup.expectedProject);
  for (const change of [{dialogId:'b'.repeat(64)},{choice:'anything'},{project:'C:/different.xml'}])
    await assert.rejects(answerDialog({...input,...change},opts),/не отправлено/);
  for (const result of [{state:'clear'},{state:'ambiguous'},{...candidate,hits:[0]}])
    await assert.rejects(answerDialog(input,{...opts,probe:async()=>describeDialog(result)}),/не отправлено/);
  assert.equal(calls,0);
  await assert.rejects(answerDialog(input,opts),/не отправлено/);
  assert.equal(calls,1);
  assert.equal(reconnecting(),undefined);
});

test('answer dispatches once even on a lost response and reports pending until reconnect',async()=>{
  for (const choice of gate.dialog.choices) {
    let count=0,invalidated=0;
    const reply=await answerDialog({...input,choice},{...helpers,
      invoke:async(root,args)=>{
        count++;
        assert.equal(root,dir);
        assert.deepEqual(args,{dialogId,choice});
        return 'result_unknown';
      },
      onRestart:()=>invalidated++,
      wait:async options=>{
        assert.equal(reconnecting().reconnectState,'waiting');
        assert.equal(reconnecting().canEditNative,false);
        assert.equal(options.previous,choice==='restart'?'old':undefined);
        return {...ready,reconnectState:'ready'};
      }});
    assert.equal(reply.operationState,'result_unknown');
    assert.equal(reply.reconnectState,'ready');
    assert.equal(count,1);
    assert.equal(invalidated,choice==='restart'?1:0);
    assert.equal(reconnecting(),undefined);
  }
});

// Inject the editor and clock only. The real reconnect loop must poll fresh
// targets and never submit a second action.
function sequence(frames,overrides={}) {
  let time=0;
  const options={dir,project,dialog:gate.dialog,choice:'restart',previous:'old',...overrides};
  return reconnect(options,{
    now:()=>time,timeout:frames.length*400,sleep:async(ms)=>{time+=ms;},
    attach:async()=>({identity:frames[0]?.identity || 'new'}),
    read:async({attach})=>{
      await attach();
      const item=frames.shift();
      if (item instanceof Error) throw item;
      return item;
    }
  });
}

test('restart ignores the previous editor, a lost port, incomplete replies and an empty project',async()=>{
  const result=await sequence([
    gate,{...ready,identity:'old',basPid:77,revision:'old'},undefined,Error('disconnected'),
    {...ready,dialogCheck:'unavailable'},{...ready,project:''},{...ready,revision:''},
    {...ready,project:'c:\\PROJECTS\\demo.xml'}
  ]);
  assert.equal(result.reconnectState,'ready');
  assert.equal(result.connected,true);
  assert.equal(result.revision,'new');
  assert.equal(result.basPid,78);
});

test('restart before a port exists requires a new process, a new target also supports an in-process reload',async()=>{
  const original={...ready,basPid:77};
  assert.equal((await sequence([original],{previous:undefined})).reconnectState,'timeout');
  assert.equal((await sequence([ready],{previous:undefined})).reconnectState,'ready');
  assert.equal((await sequence([original])).reconnectState,'ready');
});

test('continuation stays in the same process, and another XML or a new dialog ends reconnect',async()=>{
  const choice='continue_without_restart';
  assert.equal((await sequence([{...ready,basPid:77}],{choice})).reconnectState,'ready');
  assert.equal((await sequence([ready],{choice})).reconnectState,'process_changed');
  const mismatch=await sequence([{...ready,project:'C:/other.xml'}]);
  assert.equal(mismatch.reconnectState,'project_mismatch');
  assert.equal(mismatch.canEditNative,false);
  assert.equal(mismatch.revision,undefined);
  const blocked=await sequence([describeDialog({...candidate,dialogId:'d'.repeat(64)})]);
  assert.equal(blocked.reconnectState,'blocked');
  assert.equal(blocked.dialog.dialogId,'d'.repeat(64));
  assert.equal((await sequence([gate,gate])).reconnectState,'timeout');
});
