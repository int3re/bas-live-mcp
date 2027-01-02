import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {basename,dirname,join,resolve} from 'node:path';
import {describeDialog} from '../bas-dialog.mjs';
import {dispatchStudio,openProject,readyRecordState} from '../open.mjs';
import {describeSavedXml,savedResources} from '../saved-project.mjs';

const id='c'.repeat(64),pid=125;
const idle=describeDialog({state:'toolbar',pid,controlId:id,action:'run',projectName:'test.xml'});
const running=describeDialog({state:'toolbar',pid,controlId:'d'.repeat(64),action:'stop',projectName:'test.xml'});
const form=describeDialog({state:'resource_input',pid,resourceId:'e'.repeat(64)});
const report=describeDialog({state:'run_report',pid,controlId:'f'.repeat(64),successes:12,failures:3});

test('Record distinguishes the live title, save receipt and unknown state on a different PID or file',()=>{
  const active={project:'D:/demo/test.xml',revision:'rev',basPid:pid};
  const gate=describeDialog({state:'clear',pid,recordName:'TEST.xml',recordModified:true});
  const direct=readyRecordState(active,gate);
  assert.equal(direct.autoSave.state,'no_receipt');
  assert.equal(direct.autoSave.bas.state,'snapshot_only');
  assert.equal(direct.recordModified,true);
  assert.equal(readyRecordState(active,{...gate,recordModified:false}).recordModified,false);
  assert.equal(readyRecordState(active,{...gate,basPid:pid+1}).recordModified,null);
  assert.equal(readyRecordState(active,{...gate,recordName:'other.xml'}).recordModified,null);
  const copy={...active,workingProject:'D:/tmp/copy.xml',autoSave:{verified:true,bas:{verified:true}}};
  const managed=readyRecordState(copy,{...gate,recordName:'copy.xml',recordModified:false});
  assert.equal(managed.recordModified,false);
  assert.equal(managed.autoSave.bas.verified,true);
});

test('only an enabled Record command on this idle toolbar can dispatch once',async()=>{
  const ready=describeDialog({state:'toolbar',pid,controlId:id,action:'run',projectName:'test.xml',
    projectPath:'D:/demo/test.xml',canRecord:true});
  assert.equal(ready.toolbarPathVerified,true);
  assert.deepEqual(ready.availableActions,['run','record']);
  const states=[ready,ready,form];
  let count=0;
  const r=await dispatchStudio('x',{action:'record',controlId:id},{
    read:async()=>states.shift(),invoke:async()=>{count++;return 'invoked';},sleep:async()=>{}
  });
  assert.equal(count,1);
  assert.equal(r.state,'resource_input');
  await assert.rejects(dispatchStudio('x',{action:'record',controlId:running.controlId},{read:async()=>running}));
});

test('native Studio, Run, resources and completed reports only advertise their own commands',()=>{
  assert.equal(idle.state,'studio_ready');
  assert.equal(idle.projectName,'test.xml');
  assert.equal(idle.project,undefined);
  assert.deepEqual(idle.availableActions,['run']);
  assert.equal(running.state,'running');
  assert.equal(running.running,true);
  assert.deepEqual(running.availableActions,['stop']);
  assert.equal(form.controlId,form.dialog.resourceId);
  assert.deepEqual(form.availableActions,['confirm_resources','cancel_resources']);
  assert.deepEqual(report.availableActions,['dismiss_report']);
  assert.deepEqual(report.report,{successes:12,failures:3});
  for (const s of [idle,running,form,report]) {
    assert.equal(s.studioConnected,true);
    assert.equal(s.basPid,pid);
    assert.equal(s.canEditNative,false);
    assert.equal(s.dialog?.dialogId,undefined);
  }
  for(const payload of [{state:'toolbar',action:'click'}, {state:'toolbar',action:'stop',controlId:'wrong'},
    {state:'run_report',successes:1,failures:-1}]) {
    const unrecognized=describeDialog({pid,controlId:id,projectName:'lab.xml',...payload});
    assert.equal(unrecognized.availableActions,undefined);
  }
});

test('stale, unavailable and unrelated buttons fail before dispatch',async()=>{
  for(const input of [{action:'run',controlId:'a'.repeat(64)},{action:'stop',controlId:id},
    {action:'confirm_resources',controlId:id},{action:'dismiss_report',controlId:id},{action:'click',controlId:id}]) {
    await assert.rejects(dispatchStudio('test',input,{read:async()=>idle,
      invoke:async()=>assert.fail('stale action')}),/Состояние|Неверная/);
  }
});

test('a command survives a startup transition but is dispatched only once',async()=>{
  for (const [before,action,after] of [[idle,'run',form],[form,'cancel_resources',idle],
    [form,'confirm_resources',running],[running,'stop',report],[report,'dismiss_report',idle]]) {
    let calls=0;
    const steps=[before,before,{state:'starting',basPid:pid},after];
    const result=await dispatchStudio('test',{action,controlId:before.controlId},{
      read:async()=>steps.shift(),invoke:async(dir,status,value)=>{
        calls++; assert.equal(value,action); assert.equal(status,before); return 'invoked';
      },sleep:async()=>{}});
    assert.equal(calls,1);
    assert.equal(result.state,after.state);
    assert.equal(result.operationState,'invoked');
    assert.equal(result.basPid,pid);
  }
});

test('unknown outcome, PID change and no observed transition do not replay writes',async()=>{
  for (const scenario of ['lost','timeout','replaced']) {
    let calls=0,t=0;
    const result=await dispatchStudio('test',{action:'run',controlId:id},{
      read:async()=>scenario==='replaced' && calls?{...running,basPid:53}:idle,
      invoke:async()=>{calls++;return scenario==='lost'?'result_unknown':'invoked';},
      sleep:async()=>{t+=50;},now:()=>t,timeout:100});
    assert.equal(calls,1);
    if (scenario==='lost') assert.equal(result.operationState,'result_unknown');
    else assert.equal(result.transitionPending,true);
  }
});

test('Studio options cannot implicitly execute the demo or request a Record wait',async()=>{
  await assert.rejects(openProject(undefined,{mode:'run'}),/полный путь/);
  await assert.rejects(openProject('demo.xml',{mode:'studio',confirmResources:true}),/только открывает/);
  await assert.rejects(openProject('demo.xml',{mode:'run',waitForEditor:true}),/waitForEditor/);
});

const demo=await readFile(new URL('../examples/BAS-MCP-Demo.xml',import.meta.url),'utf8');
test('offline XML reads preserve function IDs, include child blocks and never fabricate an editor revision',()=>{
  const text=demo.replace(/section_start\("",100\)![\s\S]*?section_end\(\)!/,block=>[
    'section_start("TestFunction", 101)!','function TestFunction()','{','section_insert()',block.replace('100','102'),
    '}','section_end()!','_call(_on_start, null)!',block
  ].join('\r\n'));
  const read=args=>describeSavedXml(Buffer.from(text),{project:'C:\\test.xml',...args});
  const first=read({limit:1});
  assert.equal(first.actions,3);
  assert.equal(first.source,'xml');
  assert.equal(first.project,'C:/test.xml');
  assert.equal(first.revision,undefined);
  assert.equal(first.canEditNative,false);
  assert.equal(first.rows[0].type,'function');
  assert.equal(first.nextOffset,1);
  assert.deepEqual(read({offset:1}).rows.map(row=>row.id),[102,100]);
  assert.equal(read({parentId:101}).rows[0].id,102);
  assert.equal(read({id:102}).action.code,'VAR_COUNT=42;');
  assert.throws(()=>read({id:999}),/нет такого/);
});

test('resource metadata uses both tabs, excludes values, rejects duplicate overrides and supports pagination',
  {skip:process.platform!=='win32'},async t=>{
  const dir=await mkdtemp(join(tmpdir(),'bas-studio-schema-'));
  t.after(async()=>{
    assert.equal(dirname(resolve(dir)),resolve(tmpdir()));
    assert.match(basename(dir),/^bas-studio-schema-[\w-]+$/);
    await rm(dir,{recursive:true,force:true});
  });
  const project=join(dir,'пример.xml');
  const models=['DUP','DUP','OTHER'].map((name,i)=>'<Model><Name>'+name+'</Name><Type>FixedString</Type>'+
    '<SectionName ru="'+(i===2?'Вторая':'Первая')+'"/><Description en="Field"/><NotEmpty>1</NotEmpty>'+
    '<Hint>private_value</Hint><Value>private_value</Value></Model><Defaults>private_value</Defaults>');
  await writeFile(project,demo.replace('<ModelList/>','<ModelList>'+models.join('')+'</ModelList>'));
  const list=await savedResources({project,limit:2});
  assert.equal(list.total,3);
  assert.equal(list.unique,2);
  assert.deepEqual(list.sections,['Первая','Вторая']);
  assert.equal(list.nextOffset,2);
  assert.ok(list.fields.every(row=>!row.canPrefill && row.required));
  assert.ok(!JSON.stringify(list).includes('private_value'));
  assert.equal((await savedResources({project,offset:2})).fields[0].canPrefill,true);
  await writeFile(project,demo);
  assert.deepEqual((await savedResources({project})).fields,[]);
});
