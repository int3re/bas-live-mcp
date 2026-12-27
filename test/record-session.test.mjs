import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import {mkdtemp,readFile,writeFile,mkdir,rm} from 'node:fs/promises';
import {basename,dirname,join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {tmpdir} from 'node:os';
import {describeDialog,promptResponse} from '../bas-dialog.mjs';
import {waitingState,current} from '../open.mjs';
import {asSource,asWorking,bindRecord,prepareRecord,recordSession,settingsForRecord} from '../record-session.mjs';

const windows=process.platform==='win32'?test:test.skip;
const source='D:/sample/source.xml',working='C:/private/source.xml';
const session={source,working,pid:41};
const gate=describeDialog({state:'resource_input',pid:41,resourceId:'f'.repeat(64)});

test('resource input wins over an absent editor and is separate from restart and error responses',async()=>{
  const result=await current({dir:'fake',probe:async()=>({...gate,project:source}),
    attach:async()=>assert.fail('the resource prompt must not touch the socket')});
  assert.equal(result.project,source);
  assert.equal(result.basPid,41);
  assert.equal(promptResponse(gate,'bas_status',{connected:true}).structuredContent.connected,false);
  assert.equal(result.state,'resource_input');
  assert.equal(result.next,'wait_for_resource_confirmation');
  assert.equal(result.connected,false);
  assert.equal(result.editorReady,false);
  assert.equal(result.blocked,true);
  assert.equal(result.running,false);
  assert.equal(result.canEditNative,false);
  assert.equal(result.dialog.kind,'resource_input');
  assert.equal(result.dialog.message,'BAS ожидает настройки ресурсов проекта');
  assert.deepEqual(result.dialog.buttons,['OK','Cancel']);
  assert.equal(result.dialog.requiresUserChoice,true);
  assert.equal(result.dialog.dialogId,undefined);
  assert.equal(promptResponse(gate,'bas_read').structuredContent.operationState,'not_started');
  assert.equal(promptResponse(gate,'bas_status').isError,undefined);
});

test('waiting states distinguish startup, absent process and ambiguous windows without guessing the project',()=>{
  const clear=describeDialog({state:'clear'});
  assert.equal(waitingState(clear,session).state,'disconnected');
  const starting=waitingState({...clear,basPid:41},session);
  assert.equal(starting.state,'starting');
  assert.equal(starting.project,source);
  assert.equal(starting.editorReady,false);
  assert.equal(waitingState({...clear,basPid:42},session).project,undefined);
  assert.equal(waitingState(describeDialog({state:'ambiguous'}),session).state,'unknown');
});

test('a project filename in an empty startup shell is not editor readiness',async()=>{
  let revision='session:0:0:[1,1,1]';
  const options={dir:'test',probe:async()=>describeDialog({state:'clear',pid:41}),
    attach:async()=>({request:async()=>({project:source,workingProject:working,revision}),close(){}})};
  assert.equal(await current(options),undefined);
  revision='session:1:0:["1","1","1"]';
  const ready=await current(options);
  assert.equal(ready.editorReady,true);
  assert.equal(ready.revision,revision);
});

test('a private Qt profile sets only one startup path and escapes Cyrillic followed by hex digits',()=>{
  const ini=settingsForRecord('[General]\r\nDefaultLanguageInterface=ru\r\nCurrentFileName=old.xml\r\nRecentProjects=other.xml\r\n',
    'C:\\private\\Яa6 demo.xml');
  assert.equal(ini.match(/CurrentFileName=/g).length,1);
  assert.ok(ini.includes('CurrentFileName="C:/private/\\x42f\\x61\\x36 demo.xml"'));
  assert.ok(ini.includes('DefaultLanguageInterface=ru'));
  assert.doesNotMatch(ini,/old|other|RecentProjects/);
});

test('source mapping only applies to the bound working XML, including after a manual switch',()=>{
  const input={project:source,revision:'r1'};
  assert.deepEqual(asWorking(input,session),{...input,project:working});
  assert.deepEqual(asSource({project:working},session),{project:source,workingProject:working});
  const other={project:'D:/elsewhere/source.xml'};
  assert.equal(asSource(other,session),other);
  assert.equal(asWorking(other,session),other);
  assert.equal(asSource(input,undefined),input);
});

const models=Array.from({length:6},(_,i)=>{
  const numeric=i<3;
  return '<Model><Name>FIELD_'+i+'</Name><Description en="Input '+i+'"/><SectionName en="'+
    (numeric?'First':'Second')+'"/><Type>'+(numeric?'FixedInteger':'FixedString')+'</Type><Value>1'+i+'</Value>'+
    (numeric?'<MinValue>0</MinValue><MaxValue>200</MaxValue>':'<NotEmpty>1</NotEmpty><MultiLine>0</MultiLine>')+
    '</Model><Defaults/>';
});
const fixture='<?xml version="1.0" encoding="UTF-8"?><BrowserAutomationStudioProject>'+
  '<Script><![CDATA[section_start("TestFunction", 101)!\nfunction TestFunction(){section_insert()}\nsection_end()!]]></Script>'+
  '<Modules><Module Name="FixtureOnly" Installed="true"><![CDATA[UEsFBgAAAAAAAAAAAAAAAAAAAAAAAA==]]></Module></Modules>'+
  '<ModelList>'+models.join('')+'</ModelList></BrowserAutomationStudioProject>';

async function prepareFixture(t) {
  const dir=await mkdtemp(join(tmpdir(),'bas-record-test-'));
  const runtime=join(dir,'apps','31.3.4');
  const file=join(dir,'Тест 1.xml');
  const settings='[General]\r\nCurrentFileName='+file+'\r\nDefaultLanguageInterface=ru\r\n';
  await mkdir(runtime,{recursive:true});
  await writeFile(join(runtime,'settings.ini'),settings);
  await writeFile(file,fixture);
  const copy=await prepareRecord(runtime,file);
  // This fake installation contains no shared code directories or junctions.
  t.after(async()=>{
    assert.equal(dirname(resolve(dir)),resolve(tmpdir()));
    assert.match(basename(dir),/^bas-record-test-[A-Za-z0-9]+$/);
    const root=dirname(copy.root);
    assert.equal(dirname(root),fileURLToPath(new URL('../.runtime/record',import.meta.url)));
    assert.match(basename(root),/^[a-f0-9]{20}$/);
    await rm(root,{recursive:true,force:true});
    await rm(dir,{recursive:true,force:true});
  });
  assert.equal(await readFile(copy.working,'utf8'),fixture);
  assert.equal(await readFile(join(runtime,'settings.ini'),'utf8'),settings);
  assert.equal(copy.sourceStamp,createHash('sha256').update(fixture).digest('hex'));
  return {runtime,file,copy};
}

test('fresh launches isolate the BAS history and keep the original XML byte-for-byte',async t=>{
  const {runtime,file,copy}=await prepareFixture(t);
  const next=await prepareRecord(runtime,file);
  assert.notEqual(copy.cwd,next.cwd);
  const ini=await readFile(join(copy.cwd,'settings.ini'),'utf8');
  assert.equal(ini.match(/CurrentFileName=/g).length,1);
  assert.ok(ini.includes(copy.id));
  assert.ok(!ini.includes(file));
  await writeFile(next.working,'simulated Studio autosave');
  assert.equal(await readFile(file,'utf8'),fixture);
  assert.equal(await readFile(copy.working,'utf8'),fixture);
});

windows('record inputs preserve functions, modules and both sections, with one definition per field',async t=>{
  const {runtime,file}=await prepareFixture(t);
  const marker=randomUUID();
  const old=process.env.BAS_RESOURCE_FIELD_4;
  process.env.BAS_RESOURCE_FIELD_4=marker;
  t.after(()=>{if(old===undefined) delete process.env.BAS_RESOURCE_FIELD_4; else process.env.BAS_RESOURCE_FIELD_4=old;});
  const copy=await prepareRecord(runtime,file,{FIELD_1:87,FIELD_4:{fromEnv:true},FIELD_5:'А & Б <В>'});
  const xml=await readFile(copy.working,'utf8');
  assert.equal(xml.match(/<Model>/g).length,6);
  assert.equal(new Set([...xml.matchAll(/<Name>([^<]+)<\/Name>/g)].map(m=>m[1])).size,6);
  for (const section of ['First','Second']) assert.equal(xml.split('en="'+section+'"').length,4);
  for (const content of ['<Value>10</Value>','<Value>87</Value>','<Value>12</Value>','<Value>13</Value>',
    'А &amp; Б &lt;В&gt;',marker,'FixtureOnly','function TestFunction()']) assert.ok(xml.includes(content));
  await bindRecord(runtime,copy,process.pid);
  const resumed=await recordSession(runtime);
  assert.equal(resumed.source,copy.source);
  assert.equal(resumed.working,copy.working);
  assert.deepEqual(resumed.protectedKeys,['FIELD_4']);
  for (const path of [join(dirname(copy.root),'session.json'),join(copy.cwd,'settings.ini')])
    assert.ok(!(await readFile(path,'utf8')).includes(marker));
  assert.equal(await readFile(file,'utf8'),fixture);
});

windows('invalid overrides do not start Studio, echo user values or change the source',async t=>{
  const {runtime,file}=await prepareFixture(t);
  for (const overrides of [{FIELD_0:201},{FIELD_1:'private-marker'},{FIELD_3:''},{UNKNOWN:'private-marker'}]) {
    await assert.rejects(prepareRecord(runtime,file,overrides),e=>/ресурсы/.test(e.message) && !e.message.includes('private-marker'));
  }
  await writeFile(file,fixture.replace(models[0],models[0]+models[0]));
  await assert.rejects(prepareRecord(runtime,file,{FIELD_0:92}),/ресурсы/);
  assert.equal(await readFile(file,'utf8'),fixture.replace(models[0],models[0]+models[0]));
  assert.equal(await recordSession(runtime),undefined);
});
