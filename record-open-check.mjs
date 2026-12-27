// Opt-in Windows test for a separate, idle Studio installation. Never uses the user's XML.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdir,mkdtemp,readFile,realpath,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {withClient} from './client.mjs';

if (process.platform!=='win32' || !process.env.BAS_RECORD_TEST_RUNTIME)
  throw Error('Укажите BAS_RECORD_TEST_RUNTIME с отдельной тестовой установкой BAS 31.3.4.');
process.env.BAS_RUNTIME=await realpath(process.env.BAS_RECORD_TEST_RUNTIME);
const lab=fileURLToPath(new URL('./.lab/',import.meta.url));
await mkdir(lab,{recursive:true});
const project=join(await mkdtemp(join(lab,'record-')),'Проект 6.xml').replaceAll('\\','/');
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
const xml=demo.replace('<ModelList/>','<ModelList>'+models.join('')+'</ModelList>')
  .replace('<Modules/>','<Modules><Module Name="FixtureOnly" Installed="false"><![CDATA[UEsFBgAAAAAAAAAAAAAAAAAAAAAAAA==]]></Module></Modules>')
  .replace(/section_start\("",100\)![\s\S]*?section_end\(\)!/,block=>[
    'section_start("TestFunction", 101)!','function TestFunction()','{','section_insert()',block.replace('100','102'),
    '}','section_end()!','_call(_on_start, null)!',block
  ].join('\r\n'));
await writeFile(project,xml,{flag:'wx'});
const pid=await withClient(async call=>{
  assert.equal((await call('bas_status')).state,'disconnected');
  const first=await call('bas_open',{project,mode:'record',resources:{RECORD_FIELD_2:88}});
  assert.equal(first.state,'resource_input');
  assert.equal(first.project,project);
  assert.equal(first.launchRequested,true);
  assert.equal(first.resourcesApplied,true);
  const status=await call('bas_status');
  assert.equal(status.dialog.pid,first.dialog.pid);
  assert.equal(status.next,'wait_for_resource_confirmation');
  const again=await call('bas_open',{project});
  assert.equal(again.launchRequested,false);
  assert.equal(again.dialog.pid,status.dialog.pid);
  const counts=execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-File',
    fileURLToPath(new URL('./test/record-fields.ps1',import.meta.url)),String(status.dialog.pid)],{encoding:'utf8'});
  assert.equal(counts.trim(),'1,1,1,1,1,1,1,1,3,3');
  return status.dialog.pid;
});
await withClient(async call=>{
  assert.equal((await call('bas_status')).dialog.pid,pid);
  const result=await call('bas_open',{project,confirmResources:true,waitForEditor:true});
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
console.log('OK. Два клиента MCP, один процесс BAS, 6 полей, 2 секции. Исходник не изменён. Тестовый редактор оставлен открытым.');
