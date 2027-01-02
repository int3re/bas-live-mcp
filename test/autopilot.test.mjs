import test from 'node:test';
import assert from 'node:assert/strict';
import {startSession,trackFixture,finishSession} from '../session-storage.mjs';
import {readFile,writeFile} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {setTimeout as delay} from 'node:timers/promises';
import {withClient} from '../client.mjs';
import {editorRequest} from '../editor.mjs';
import {runInNewContext} from 'node:vm';
import {parseWorkerXml} from '../worker-xml.mjs';
import {planProject,applyPlan,digest} from '../autopilot-plan.mjs';
import {verifyCandidate} from '../autopilot-verify.mjs';
import {countSelectors} from '../autopilot-dom.mjs';
import {runtimeXml} from '../autopilot-runtime.mjs';
import {nextNight} from '../autopilot.mjs';

const demo=await readFile(new URL('../examples/BAS-MCP-Demo.xml',import.meta.url),'utf8');
const section=demo.match(/section_start\("",100\)![\s\S]*?section_end\(\)!/)[0];
const withSection=str=>demo.replace(section,()=>str);
const click=(id=101,css='>CSS>#old')=>[
  'section_start("", '+id+')!',
  '/*Dat:'+Buffer.from(JSON.stringify({s:'clickelement',v:1,d:[],p:{current:'css',css}})).toString('base64')+'*/',
  '/*Browser*/','_SELECTOR = '+JSON.stringify(css)+';','get_element_selector(_SELECTOR, false).click()!','section_end()!'
].join('\n');
const config={goals:['repair_selectors','wait_clicks'],rules:[{id:101,alternatives:['>CSS>#new','>CSS>#other']}]};
const counts={'>CSS>#old':0,'>CSS>#new':1,'>CSS>#other':0};

test('many functions are planned in order, get native logs once and the verifier detects unrelated changes',async()=>{
  const units=[];
  for(let n=1;n<=12;n++) units.push(['section_start("F", '+(1000+n)+')!','function F'+n+'()','{','section_insert()',
    section.replace('100)!',n+')!'),'}','section_end()!'].join('\n'));
  const original=withSection([...units,section].join('\n')).replace(/\r?\n/g,'\r\n');
  const progress=[],options={goals:['log_functions'],batchSize:5};
  const plan=await planProject(original,options,{step:async p=>progress.push(p.processed)});
  assert.deepEqual(progress,[5,10,13]);
  assert.equal(plan.functions,13);
  const {xml,proof}=await applyPlan(original,plan.proposals);
  assert.equal(verifyCandidate(original,xml,proof).changes,13);
  assert.equal((await planProject(xml,options)).proposals.length,0);
  assert.throws(()=>verifyCandidate(original,xml.replace('VAR_COUNT=42;','VAR_COUNT=45;'),proof));
  assert.throws(()=>verifyCandidate(original,xml.replace('[BAS] F1','[BAS] XX'),proof));
  assert.throws(()=>verifyCandidate(original,xml,proof.slice(1)));
  assert.throws(()=>verifyCandidate(original,xml.replace('<Modules/>','<Modules><New/></Modules>'),proof));
});

test('selector repair requires exactly one approved unique match and a supported assignment',async()=>{
  const original=withSection(click());
  for(const changes of [{'>CSS>#new':0},{'>CSS>#other':1},{'>CSS>#old':2},{'>CSS>#other':2}]) {
    const plan=await planProject(original,config,{counts:{...counts,...changes}});
    assert.ok(!plan.proposals.some(p=>p.enabled));
  }
  const plan=await planProject(original,config,{counts});
  const inspectOnly=await planProject(original,{...config,goals:['wait_clicks']},{counts});
  assert.equal(inspectOnly.proposals.some(p=>p.enabled),false);
  const fix=plan.proposals.find(p=>p.kind==='selector');
  assert.equal(fix.to,'>CSS>#new');
  const {xml,proof}=await applyPlan(original,[fix]);
  assert.equal(verifyCandidate(original,xml,proof).changes,1);
  assert.equal(parseWorkerXml(xml)[0].dat.p.css,fix.to);
  assert.throws(()=>verifyCandidate(original,xml.replace('.click()!', '.other()!'),proof));
  await assert.rejects(applyPlan(original,plan.proposals.filter(p=>p.kind==='wait')),/связанные/);
  const dynamic=await planProject(original.replace('_SELECTOR =','_SELECTOR += '),config,{counts});
  assert.ok(dynamic.proposals.some(p=>p.kind==='unsupported_selector'));
});

test('browser binding rejects an ambiguous tab, a challenge or navigation during query',async()=>{
  const page='https://example.test/items';
  function socket({tabs=1,challenge=false,change=false}={}) {
    let n=0;
    return {call:async(method,p)=>{
      if(method==='Target.getTargets') return {targetInfos:Array(tabs).fill({type:'page',url:page,targetId:'a'})};
      if(method==='Target.attachToTarget') return {sessionId:'s'};
      if(method==='DOM.getDocument') return {root:{documentURL:page,backendNodeId:change?++n:1,nodeId:7}};
      assert.equal(method,'DOM.querySelectorAll');
      return {nodeIds:p.selector==='#new' || challenge?[1]:[]};
    }};
  }
  assert.deepEqual(await countSelectors(socket(),page,Object.keys(counts)),counts);
  await assert.rejects(countSelectors(socket({tabs:2}),page,[]),/вкладка/);
  await assert.rejects(countSelectors(socket({challenge:true}),page,[]),/Cloudflare/);
  await assert.rejects(countSelectors(socket({change:true}),page,[]),/изменилась/);
});

test('runtime resources are escaped data, no silent fallback to a missing input or multi-run',()=>{
  const text=demo.replace('VAR_COUNT=42;','RS("INPUT", false, false)!\nVAR_COUNT = _result().get()');
  const options={resources:{INPUT:'Some "text" </Script>!'},expect:{COUNT:'value'}};
  const {xml,assertions,substitutions}=runtimeXml(text,options,'receipt.json');
  assert.equal(assertions,1);
  assert.equal(substitutions,1);
  const traced=runtimeXml(text,{...options,trace:true},'receipt.json');
  assert.equal(traced.substitutions,1);
  assert.match(traced.xml,/__basAutopilotSteps/);
  assert.match(traced.xml,/receipt.json.steps/);
  assert.ok(!xml.includes('RS("INPUT"'));
  assert.ok(xml.includes('VAR_COUNT==='));
  assert.equal(parseWorkerXml(xml).length,2);
  assert.throws(()=>runtimeXml(demo,options,'receipt.json'),/подстановка/);
  assert.throws(()=>runtimeXml(text,{resources:{TOKEN:'private'}},'receipt.json'),/тестовые/);
  assert.throws(()=>runtimeXml(text.replace('section(1,1,1','section(2,1,1'),options,'receipt.json'),/одним потоком/);
});

test('local nightly schedule rolls past an elapsed time',()=>{
  const now=new Date(2026,0,31,23,41,10);
  assert.equal(nextNight('23:42',now),new Date(2026,0,31,23,42).toISOString());
  assert.equal(nextNight('23:41',now),new Date(2026,1,1,23,41).toISOString());
});

test('project timeline delegates search and pagination to the BAS log helper',async()=>{
  let params;
  const context={window:{},_TaskCollection:[],_ProjectFileName:'C:/demo.xml',_BASHelper:{
    ProjectEditVersion:()=>({edit_revision:'r'}),
    ProjectDebugReadLog:async p=>{params=p;return {success:true,total_lines:120,matched_lines:5,lines:[{n:82,line:'marker'}]};}
  }};
  const editor=runInNewContext('('+editorRequest.toString()+')',context);
  const page=await editor('log',{project:'C:/demo.xml',query:'marker',limit:1,offset:2});
  assert.equal(page.matched,5);
  assert.equal(page.total,120);
  assert.deepEqual({...params},{find:'marker',lines:1,offset:2});
  await assert.rejects(editor('log',{project:'C:/different.xml'}),/Проект изменился/);
});

test('a selector that needs a linked wait cannot leave behind a stale wait',async()=>{
  const wait=click(90).replace(/\/\*Dat:.*?\*\//,'/*Dat:'+Buffer.from(JSON.stringify({
    s:'waitelement',d:[],p:{current:'css',css:'>CSS>#old'}})).toString('base64')+'*/');
  const input=withSection(wait+'\n'+click());
  const first=await planProject(input,config,{counts});
  assert.equal(first.proposals.find(p=>p.anchor===101).kind,'linked_wait');
  const plan=await planProject(input,{...config,rules:[...config.rules,{...config.rules[0],id:90}]},{counts});
  assert.equal(plan.proposals.find(p=>p.anchor===101).requires,'selector-90');
  assert.equal(plan.proposals.find(p=>p.key==='selector-90').requires,'selector-101');
  const orphan=await planProject(input,{...config,rules:[{...config.rules[0],id:90}]},{counts});
  assert.equal(orphan.proposals.find(p=>p.key==='selector-90').enabled,false);
});

test('MCP advertises guide, rejects ambiguous timelines and unconfirmed runtime requests',async()=>{
  await withClient(async (call,client)=>{
    const guide=await client.readResource({uri:'bas://llms.txt'});
    assert.match(guide.contents[0].text,/bas_autopilot/);
    const tools=(await client.listTools()).tools;
    for (const name of ['bas_autopilot','bas_timeline','bas_runtime_check']) assert.ok(tools.some(t=>t.name===name));
    await assert.rejects(call('bas_runtime_check',{project:'x'}),/invalid/i);
    await assert.rejects(call('bas_autopilot',{action:'create',project:'x',nightly:'26:05'}),/invalid/i);
    await assert.rejects(call('bas_timeline',{job:randomUUID(),project:'x'}),/источник/);
    await assert.rejects(call('bas_autopilot',{action:'create',project:'x',goals:['repair_selectors']}),/rules/);
  });
});

async function until(call,job,target) {
  for(let i=0;i<100;i++){
    const s=await call('bas_autopilot',{action:'status',job});
    if (s.status===target || s.status==='failed') {
      assert.equal(s.status,target,s.last.message);
      return s;
    }
    await delay(120);
  }
  assert.fail('Timed out waiting for '+target);
}
test('a stale saved XML cannot be accepted and a scheduled run can be cancelled',{skip:process.platform!=='win32'},async t=>{
  const dir=new URL('../.lab/test-pilot-'+randomUUID()+'/',import.meta.url);
  const tmp=await startSession(fileURLToPath(dir),'fixture');
  t.after(()=>finishSession(tmp));
  const project=fileURLToPath(new URL('stale.xml',dir));
  await writeFile(project,demo,{flag:'wx'});
  await withClient(async call=>{
    const {job}=await call('bas_autopilot',{action:'create',project,goals:['log_functions']});
    const {planId}=await until(call,job,'review');
    await writeFile(project,demo.replace('42;','43;'));
    await trackFixture(project);
    await call('bas_autopilot',{action:'approve',job,planId});
    const state=await until(call,job,'failed');
    assert.equal(state.output,undefined);
    assert.equal(state.verification,undefined);
    const nightly=new Date(Date.now()+3600000).toTimeString().slice(0,5);
    const queued=await call('bas_autopilot',{action:'create',project,nightly});
    await call('bas_autopilot',{action:'cancel',job:queued.job});
    const cancelled=await until(call,queued.job,'cancelled');
    assert.equal(cancelled.run,0);
    assert.equal(cancelled.nextRun,undefined);
  });
});

test('detached jobs persist across MCP clients, page ideas and verify only selected edits',{skip:process.platform!=='win32'},async t=>{
  const dir=new URL('../.lab/test-pilot-'+randomUUID()+'/',import.meta.url);
  const tmp=await startSession(fileURLToPath(dir),'fixture');
  t.after(()=>finishSession(tmp));
  const project=fileURLToPath(new URL('example.xml',dir)), original=withSection(click());
  await writeFile(project,original,{flag:'wx'});
  await trackFixture(project);
  const {job}=await withClient(call=>call('bas_autopilot',{action:'create',project,mode:'review',goals:['log_functions','wait_clicks']}));
  await withClient(async call=>{
    const {planId}=await until(call,job,'review');
    const page=await call('bas_timeline',{job,view:'ideas',limit:1});
    assert.equal(page.nextOffset,1);
    assert.equal((await call('bas_timeline',{job,view:'ideas',query:'wait'})).rows[0].key,'wait-101');
    await assert.rejects(call('bas_autopilot',{action:'approve',job,planId:'0'.repeat(64)}),/planId/);
    await call('bas_autopilot',{action:'approve',job,planId,accept:['log-101']});
    const result=await until(call,job,'verified');
    assert.notEqual(result.verification.pid,result.runnerPid);
    assert.equal(result.verification.changes,1);
    assert.equal(digest(await readFile(result.output)),result.verification.outputHash);
    assert.equal(await readFile(project,'utf8'),original);
    assert.match(await readFile(result.report,'utf8'),/Проверено/);
    assert.equal((await call('bas_timeline',{job,phase:'checking',view:'narration'})).lines.length,1);
  });
});
