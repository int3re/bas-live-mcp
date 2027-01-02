import {fastWorkspace,testEngine,startSession,trackFixture,finishSession} from './session-storage.mjs';
// Opt-in external smoke. Only an immutable public test case on a private desktop.
import assert from 'node:assert/strict';
import {createHash,randomBytes} from 'node:crypto';
import {constants} from 'node:fs';
import {copyFile,lstat,readFile,realpath,unlink,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {withClient} from './client.mjs';
import {launchBackground} from './background-desktop.mjs';

const mode=process.argv[2];
const native=process.argv[3]==='--native';
const unfiltered=native && process.argv[4]==='--unfiltered';
assert.ok(process.argv.length===(unfiltered?5:native?4:3) && ['--run','--exe'].includes(mode));
let sandbox,entry;
const fixture=unfiltered?'test_vidu_browser.xml':'test_vidu_browser_fixed.xml';
const xml=(await readFile(new URL('./examples/'+fixture,import.meta.url),'utf8')).replaceAll('\r\n','\n');
assert.equal(createHash('sha256').update(xml).digest('hex'),
  unfiltered?'c6be500afc6f7f3a140b9f10da92fc10bbf1b377be281e36c9460496efe9886b':
  'd9c3658ac064c0a4a321b55fe15506ef90da81b6ba9ef61b986bbafe61b70e50');
const temp=join(await realpath(new URL('.',import.meta.url)),'.lab','vidu-'+randomBytes(4).toString('hex'));
await startSession(temp,'fixture');
assert.equal((await realpath(temp)).toLowerCase(),temp.toLowerCase());
const source=join(temp,native?'native.xml':'source.xml').replaceAll('\\','/');
const prefix=join(temp,'result-').replaceAll('\\','/');
// Isolated BAS-side test telemetry. Never store DOM contents or browser data.
const reporter=[
  'section_start("", 699914154)!',
  'native("filesystem","writefile",JSON.stringify({path:'+JSON.stringify(prefix)+'+_get_application_process_id()+"-"+thread_number()+".json",',
  ' value:JSON.stringify({pid:Number(_get_application_process_id()),thread:thread_number(),',
  ' title:typeof VAR_TEST_TITLE==="string"?VAR_TEST_TITLE.length:0,',
  ' first:VAR_TEST_DOM_FIRST,second:VAR_TEST_DOM_SECOND,',
  ' correctUrl:VAR_TEST_CURRENT_URL==="https://www.vidu.com/home/recommend"',
  ' })+"\\n",base64:false,append:false}));',
  'section_end()!'
].join('\n');
const test=xml.replace('})!]]></Script>',()=>reporter+'\n})!]]></Script>');
assert.notEqual(test,xml);
await writeFile(source,test,{flag:'wx'});
await trackFixture(source);
// In native mode there must be no bridge, DOM provider, or prepared build.
let project=source;
if (native) assert.doesNotMatch(test,/__basMcp|BAS_MCP_/i);
else {
  const prepared=await withClient(call=>call('bas_worker_prepare',{project:source,domSource:'cdp'}));
  assert.equal(prepared.domBlocks,4);
  project=prepared.project;
  await trackFixture(project);
}
const bytes=await readFile(project);
console.log(mode,project);
let child,installed;
async function check(call,client) {
  console.log('MCP',client.getServerVersion().version);
  assert.equal((await call('bas_status')).state,'disconnected');
  let pid;
  if (mode==='--run') {
    const s=await call('bas_open',{project,mode:'run',confirmResources:true});
    console.log(s.state,s.basPid,s.background,s.projectMatches);
    assert.equal(s.background,true);
    assert.equal(s.projectMatches,true);
    pid=s.basPid;
  } else {
    if (!native) await call('bas_worker_status',{project});
    sandbox=await fastWorkspace(testEngine());
    entry=sandbox.entry;
    await copyFile(project,entry,constants.COPYFILE_EXCL);
    await sandbox.track();
    installed=await lstat(entry);
    child=await launchBackground('runtime',{cwd:sandbox.dir});
    await sandbox.bind(child.pid);
    pid=child.pid;
  }
  assert.ok(pid>0);
  const started=Date.now();
  let prev='',report;
  while (Date.now()-started<145000) {
    if (!native) {
      const {workers}=await call('bas_worker_status',{project,pid});
      assert.ok(workers.length<=1);
      if (workers.length) {
        const {thread,phase,blockId,fault}=workers[0];
        const snapshot=JSON.stringify({pid,thread,phase,blockId,fault:fault?.kind});
        if (snapshot!==prev) console.log(Math.round((Date.now()-started)/1000),prev=snapshot);
      }
    }
    if (!child) {
      const s=await call('bas_status');
      if (s.state==='run_report') {report=s.report;break;}
    } else if (child.exitCode!==null || child.signalCode!==null) break;
    await delay(500);
  }
  if (!child) assert.deepEqual(report,{successes:1,failures:0});
  else assert.equal(child.exitCode,0);
  const values=JSON.parse(await readFile(prefix+pid+'-1.json','utf8'));
  console.log({native,unfiltered,report,values,exit:child?.exitCode});
  if (!native) {
    const final=(await call('bas_worker_status',{project,pid})).workers[0];
    assert.equal(final?.phase,'complete');
    assert.equal(final.fault,null);
    assert.deepEqual(final.domReads,[28579173,429510061,144147404,505360618]);
  }
  assert.ok(values?.title>0);
  assert.deepEqual(values,{pid,thread:1,title:values.title,first:true,second:true,correctUrl:true});
  assert.deepEqual(await readFile(project),bytes);
  assert.equal(await readFile(source,'utf8'),test);
  console.log('PASS. Four original DOM blocks, valid URL and two body checks.');
}
try {
  await withClient(check);
} finally {
  try {
    if (installed && (!child || child.exitCode!==null)) {
      const file=await lstat(entry);
      assert.ok(file.isFile() && file.dev===installed.dev && file.ino===installed.ino);
      assert.deepEqual(await readFile(entry),bytes);
      await unlink(entry);
    }
  } finally {
    await sandbox?.close();
    await finishSession(temp);
  }
}
