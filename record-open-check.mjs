// Opt-in Windows test with a private Studio workspace. Never uses the user's XML.
import {runtime} from './connection.mjs';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {desktopCommand,desktopShell} from './background-desktop.mjs';
import {randomBytes} from 'node:crypto';
import {startSession,trackFixture,finishSession} from './session-storage.mjs';
import {readFile,realpath,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {withClient} from './client.mjs';
import {recordSession} from './record-session.mjs';

if (process.platform!=='win32') throw Error('Нужна Windows.');
process.env.BAS_RUNTIME=await realpath(process.env.BAS_RECORD_TEST_RUNTIME || await runtime());
const lab=fileURLToPath(new URL('./.lab/',import.meta.url));
const tmp=await startSession(join(lab,'record-'+randomBytes(3).toString('hex')),'fixture');
const project=join(tmp,'Проект 6.xml').replaceAll('\\','/');
const demo=await readFile(new URL('./examples/BAS-MCP-Demo.xml',import.meta.url),'utf8');
const models=[1,2,3,4,5,6].map(i=>{
  const name='RECORD_FIELD_'+i,section=i<=3?'SectionAlpha':'SectionBeta',type=i<=3?'FixedInteger':'FixedString';
  return '<Model><Name>'+name+'</Name><Description ru="'+name+'" en="'+name+'"/>'+
    '<SectionName ru="'+section+'" en="'+section+'"/><HintVisible>1</HintVisible><Hint/>'+
    '<VisibilityConditionValue/><VisibilityConditionVariable/><Type>'+type+'</Type><IsAdvanced>0</IsAdvanced>'+
    '<Visible>1</Visible><Enabled>1</Enabled><AllowedTypes>'+type+'</AllowedTypes><Value>1'+i+'</Value>'+
    (i<=3?'<MinValue>0</MinValue><MaxValue>200</MaxValue>':'<NotEmpty>0</NotEmpty><MultiLine>0</MultiLine><Rows>3</Rows>')+
    '</Model><Defaults/>';
});
const studio=process.argv.includes('--studio');
const delayDat=Buffer.from(JSON.stringify({s:'sleep',v:1,d:[
  {id:'sleepfromto',type:'constr',class:'expression',data:'30000'}
]})).toString('base64');
const waitBlock=['section_start("",108)!','/*Dat:'+delayDat+'*/','sleep(30000)!','section_end()!'].join('\r\n');
const xml=demo.replace('<ModelList/>','<ModelList>'+models.join('')+'</ModelList>')
  .replace('<Modules/>','<Modules><Module Name="FixtureOnly" Installed="false"><![CDATA[UEsFBgAAAAAAAAAAAAAAAAAAAAAAAA==]]></Module></Modules>')
  .replace(/section_start\("",100\)![\s\S]*?section_end\(\)!/,block=>[
    'section_start("TestFunction", 101)!','function TestFunction()','{','section_insert()',block.replace('100','102'),
    '}','section_end()!','_call(_on_start, null)!',...(studio?[waitBlock]:[]),block
  ].join('\r\n'));
await writeFile(project,xml,{flag:'wx'});
await trackFixture(project);
async function checkAgentDisabled() {
  const session=await recordSession(process.env.BAS_RUNTIME);
  assert.equal(session.source,project);
  assert.equal(session.background,true);
  execFileSync(desktopShell(),desktopCommand('check',session.id,session.pid),
    {windowsHide:true,timeout:12000});
  assert.equal((await readFile(join(session.cwd,'agent_settings.ini'),'utf8')).trim(),'AgentAutostart=false');
}

try {
  if (studio) await checkStudio();
  else await checkRecord();
} finally {
  await finishSession(tmp);
}

async function checkStudio() {
  const pid=await withClient(async call=>{
    assert.equal((await call('bas_status')).state,'disconnected');
    const before=await call('bas_resources',{project});
    assert.equal(before.total,6);
    assert.deepEqual(before.sections,['SectionAlpha','SectionBeta']);
    const xmlRows=await call('bas_read',{project,source:'xml',limit:10});
    assert.deepEqual(xmlRows.rows.map(r=>r.id),[101,102,108,100]);
    const opened=await call('bas_open',{project,mode:'studio',resources:{RECORD_FIELD_2:88}});
    await checkAgentDisabled();
    assert.equal(opened.background,true);
    assert.equal(opened.state,'studio_ready');
    assert.equal(opened.running,false);
    assert.equal(opened.editorReady,false);
    assert.equal(opened.project,project);
    assert.equal(opened.launchRequested,true);
    const form=await call('bas_studio',{action:'run',controlId:opened.controlId});
    assert.equal(form.state,'resource_input');
    const live=await call('bas_resources',{controlId:form.controlId});
    assert.equal(live.total,6);
    assert.deepEqual(live.sections,before.sections);
    assert.deepEqual(live.fields.map(f=>f.label),before.fields.map(f=>f.name));
    assert.deepEqual(live.fields.map(f=>f.control),['number','number','number','text','text','text']);
    assert.ok(live.fields.every(f=>!Object.hasOwn(f,'value')));
    await assert.rejects(call('bas_studio',{action:'run',controlId:opened.controlId}));
    const cancelled=await call('bas_studio',{action:'cancel_resources',controlId:form.controlId});
    assert.equal(cancelled.state,'studio_ready');
    assert.equal(cancelled.basPid,opened.basPid);
    return opened.basPid;
  });
  await withClient(async call=>{
    let s=await call('bas_status');
    assert.equal(s.project,project);
    for(const [action,state] of [['run','resource_input'],['confirm_resources','running'],
      ['stop','run_report'],['dismiss_report','studio_ready']]) {
      assert.equal(s.basPid,pid);
      assert.ok(s.availableActions.includes(action));
      s=await call('bas_studio',{action,controlId:s.controlId});
      assert.equal(s.operationState,'invoked');
      assert.equal(s.state,state);
      assert.equal(s.editorReady,false);
      assert.equal(s.basPid,pid);
      assert.equal(s.running,state==='running');
      if (s.running) await checkAgentDisabled();
      if (state==='run_report') assert.equal(s.report.failures,0);
    }
    assert.equal(await readFile(project,'utf8'),xml);
  });
  console.log('OK. Два клиента MCP, две секции, отмена формы, запуск, остановка и отчёт. Проверен фоновый запуск.');
}

async function checkRecord() {
  const pid=await withClient(async call=>{
    assert.equal((await call('bas_status')).state,'disconnected');
    const viaStudio=process.argv.includes('--via-studio');
    const opened=await call('bas_open',{project,mode:viaStudio?'studio':'record',
      resources:{RECORD_FIELD_2:88},autoUpdateActions:false,autoSave:false});
    assert.equal(opened.launchRequested,true);
    assert.equal(opened.resourcesApplied,true);
    if(viaStudio)assert.equal(opened.state,'studio_ready');
    const first=viaStudio?await call('bas_open',{project,mode:'record',autoUpdateActions:false,autoSave:false}):opened;
    if(viaStudio){
      assert.equal(first.recordAction,'invoked');
      assert.equal(first.launchRequested,false);
      assert.equal(first.basPid,opened.basPid);
      assert.equal(first.mode,'record');
    }
    await checkAgentDisabled();
    assert.equal(first.background,true);
    assert.equal(first.state,'resource_input');
    assert.equal(first.project,project);
    const status=await call('bas_status');
    assert.equal(status.dialog.pid,first.dialog.pid);
    assert.equal(status.next,'wait_for_resource_confirmation');
    const again=await call('bas_open',{project});
    assert.equal(again.launchRequested,false);
    assert.equal(again.dialog.pid,status.dialog.pid);
    const binding=await recordSession(process.env.BAS_RUNTIME);
    assert.ok(binding?.background && binding.pid===status.dialog.pid);
    const counts=execFileSync(desktopShell(),desktopCommand('fields',binding.id,binding.pid),
      {windowsHide:true,encoding:'utf8',timeout:12000});
    assert.equal(counts.trim(),'1,1,1,1,1,1,1,1,3,3');
    return status.dialog.pid;
  });
  await withClient(async call=>{
    assert.equal((await call('bas_status')).dialog.pid,pid);
    const result=await call('bas_open',{project,confirmResources:true,waitForEditor:true});
    await checkAgentDisabled();
    assert.equal(result.resourceConfirmation,'invoked');
    assert.equal(result.state,'ready');
    assert.equal(result.basPid,pid);
    assert.equal(result.launchRequested,false);
    assert.equal(result.project,project);
    const {rows}=await call('bas_read',{project,limit:10});
    assert.deepEqual(rows.map(row=>row.id),[101,102,100]);
    const {backup}=await call('bas_backup',{project,revision:result.revision});
    const snapshot=await readFile(backup,'utf8');
    assert.equal(snapshot.match(/<Model>/g)?.length,6);
    assert.ok(snapshot.includes('<Value>88</Value>'));
    assert.ok(snapshot.includes('function TestFunction()'));
    assert.equal(await readFile(project,'utf8'),xml);
  });
  console.log('OK. Два клиента MCP, один процесс BAS, 6 полей, 2 секции. Исходник не изменён. Проверен отдельный рабочий стол.');
}
