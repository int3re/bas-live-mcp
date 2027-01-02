import {fastWorkspace,testEngine,startSession,trackFixture,finishSession} from './session-storage.mjs';
// Use a disposable working directory and two pages on loopback.
import assert from 'node:assert/strict';
import {launchBackground} from './background-desktop.mjs';
import {randomUUID} from 'node:crypto';
import {constants} from 'node:fs';
import {copyFile,lstat,readFile,unlink,writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {fileURLToPath} from 'node:url';
import {withClient} from './client.mjs';
import {compileWorkerBlock} from './worker-forms.mjs';
import {compileTemplate,installed as installedActions} from './worker-templates.mjs';
import {runtimeKey,runtimeHome} from './runtime-project.mjs';
import {readdir} from 'node:fs/promises';
import {exportWorkerXml,parseWorkerXml} from './worker-xml.mjs';

const compat=process.argv.includes('--cdp');
let sandbox,entry;
const tmp=fileURLToPath(new URL('./.lab/worker-dom-'+randomUUID()+'/',import.meta.url));
await startSession(tmp,'fixture');
const input=join(tmp,'source.xml');
const prefix=join(tmp,'result-').replaceAll('\\','/');
const pages=new Set(),finished=new Set(),pending=new Set();
function release() {
  for (const response of pending) response.end('ok');
  pending.clear();
}

function page(thread) {
  // Build the DOM in the page, so checking the raw HTTP body cannot pass.
  return [
    '<!doctype html><meta charset="utf-8"><link rel="icon" href="data:,">',
    '<title>Worker fixture</title><body><h2>old selector</h2><script>',
    'const n='+thread+';',
    'const heading=document.createElement("h1");',
    'heading.textContent="Heading "+n;',
    'heading.title="Title "+n;',
    'heading.id="worker-"+n;',
    'heading.style.color="rgb(12, 34, 56)";',
    'const invisible=document.createElement("span");invisible.hidden=true;invisible.className="sample";document.body.append(invisible);',
    'heading.className="sample";',
    'const list=document.createElement("ul");',
    'for(let i=0;i<n+2;i++){const li=document.createElement("li");li.textContent=String(i);list.append(li);}',
    'const link=document.createElement("a");link.id="detail";link.href="/detail/"+n;link.textContent="Details";',
    'document.body.append(heading,list,link);',
    '</script></body>'
  ].join('\n');
}

const server=createServer((req,res)=>{
  const route=/^\/(page|done)\/([12])$/.exec(req.url);
  if (!route || req.method!=='GET') {res.writeHead(404);res.end();return;}
  const thread=Number(route[2]);
  if (route[1]==='page') {
    pages.add(thread);
    res.writeHead(200,{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store'});
    res.end(page(thread));
    return;
  }
  // BAS may end the run as soon as the first worker succeeds. Only return
  // its last request once both native file reports have been written.
  finished.add(thread);
  pending.add(res);
  res.once('close',()=>pending.delete(res));
  if (finished.size===2) release();
});
await new Promise((resolve,reject)=>{
  server.once('error',reject);
  server.listen(0,'127.0.0.1',resolve);
});
const base='http://127.0.0.1:'+server.address().port;

// Only persist the fixed fixture outputs. Do not query arbitrary variables
// or copy page source, cookies, headers or traffic into the result files.
const reporter=[
  'section_start("", 102)!',
  'native("filesystem","writefile",JSON.stringify({path:'+JSON.stringify(prefix)+'+thread_number()+".json",',
  ' value:JSON.stringify({thread:thread_number(),pid:_get_application_process_id(),count:VAR_COUNT,',
  ' heading:typeof VAR_DOM_HEADING==="undefined"?null:VAR_DOM_HEADING,',
  ' initial:typeof VAR_INITIAL_TEXT==="undefined"?null:VAR_INITIAL_TEXT,',
  ' title:typeof VAR_DOM_TITLE==="undefined"?null:VAR_DOM_TITLE,',
  ' color:typeof VAR_DOM_COLOR==="undefined"?null:VAR_DOM_COLOR,',
  ' markup:typeof VAR_DOM_MARKUP==="string" && VAR_DOM_MARKUP.indexOf("Heading "+thread_number())>=0,',
  ' items:typeof VAR_DOM_ITEMS==="undefined"?null:VAR_DOM_ITEMS,',
  ' visits:typeof VAR_DOM_VISITS==="undefined"?null:VAR_DOM_VISITS,',
  ' exists:typeof VAR_DOM_EXISTS==="undefined"?null:VAR_DOM_EXISTS,',
  ' absent:typeof VAR_DOM_ABSENT==="undefined"?null:VAR_DOM_ABSENT,',
  ' link:typeof VAR_DOM_LINK==="undefined"?null:VAR_DOM_LINK,',
  ' htmlLength:typeof VAR_DOM_HTML==="string"?VAR_DOM_HTML.length:0,',
  ' rendered:typeof VAR_DOM_HTML==="string" && VAR_DOM_HTML.indexOf("Heading "+thread_number())>=0',
  ' })+"\\n",base64:false,append:false}));',
  '_switch_http_client_main()',
  'http_client_get2("'+base+'/done/"+thread_number(),{method:"GET",headers:""})!',
  'section_end()!'
].join('\n');

async function actions(call,project,w) {
  const thread=w.thread;
  const ids=[];
  let revision=w.revision;
  async function change(args) {
    const r=await call('bas_worker_action',{project,worker:w.worker,revision,...args});
    assert.equal(r.worker,w.worker);
    assert.equal(r.state,'queued');
    revision=r.revision;
    return r.id;
  }
  async function add(action,fields,id=102,body) {
    const block=await change({mode:'before',id,action,fields,body});
    ids.push(block);
    return block;
  }
  if (thread===1) await add('load',{LoadUrl:base+'/page/'+thread},100);
  else await add('addtab',{Url:base+'/page/'+thread},100);
  // The first .sample is intentionally hidden. BAS waits for the first
  // match, whereas the compatibility provider considers any visible match.
  await add('waitelement',{Selector:compat?'>CSS>.sample':'>CSS>h1.sample',Check:true});
  await add('xml',{Selector:'>CSS>h1',SaveXml:'DOM_MARKUP'});
  await add('style',{Selector:'>CSS>h1',Value:'color',Save:'DOM_COLOR'});
  const heading=await add('text',{Selector:'>CSS>h2',SaveText:'DOM_HEADING'});
  assert.equal(await change({mode:'update',id:heading,fields:{Selector:'>CSS>h1'}}),heading);
  await add('attr',{Selector:'>CSS>h1',Value:'title',Save:'DOM_TITLE'});
  await add('length',{Selector:'>CSS>ul li',Save:'DOM_ITEMS'});
  await add('setvariable',{SetVariableName:'DOM_VISITS',SetVariableValue:0});
  await add('loopelement',{Selector:'>CSS>ul li'},102,[{action:'incvariable',fields:{SetVariableName:'DOM_VISITS',IncVariableValue:1}}]);
  await add('exist',{Selector:'>CSS>#worker-'+thread,Check:false,Save:'DOM_EXISTS'});
  await add('exist',{Selector:'>CSS>#worker-'+(3-thread),Check:false,Save:'DOM_ABSENT'});
  await add('linkurl',{Selector:'>CSS>#detail',LinkURL:'DOM_LINK'});
  await add('html',{Save:'DOM_HTML'});
  return {worker:w.worker,thread,revision,ids};
}

let child,exit,installed,bytes;
async function naturalExit() {
  let timer;
  try {
    return await Promise.race([exit,new Promise((_,reject)=>{
      timer=setTimeout(()=>reject(Error('Runtime still active. Keeping its process and project.xml intact.')),195000);
    })]);
  } finally {clearTimeout(timer);}
}

async function check(call,second) {
  const demo=await readFile(new URL('./examples/BAS-MCP-Demo.xml',import.meta.url),'utf8');
  assert.equal(parseWorkerXml(demo)[0].code,'VAR_COUNT=42;');
  const fixture=demo.replace('section(1,1,1','section(2,1,1')
    .replace('})!]]></Script>',()=>reporter+'\n})!]]></Script>');
  const text=(await installedActions()).forms.find(t=>t.action==='text');
  // Match the ordinary Studio spelling of a CSS literal and waiter flag.
  const original=compileTemplate(text,{Selector:'>CSS>h1',SaveText:'INITIAL_TEXT'});
  original.dat.uw='1';
  original.code=original.code.replaceAll('\\u003e','>').replace('_SELECTOR = ','_SELECTOR=');
  const xml=exportWorkerXml(fixture,[{mode:'before',anchor:100,id:101,
    ...compileWorkerBlock('sleep',{sleepfromto:12000})},
    {mode:'after',anchor:100,id:103,...original}]);
  assert.ok(xml.includes('section(2,1,1'));
  assert.deepEqual(parseWorkerXml(xml).map(r=>[r.id,r.action]),[[101,'sleep'],[100,'setvariable'],[103,'text'],[102,'raw']]);
  await writeFile(input,xml,{flag:'wx'});
  await trackFixture(input);
  const {project,libraryTemplates,domSource}=await call('bas_worker_prepare',{project:input,...(compat?{domSource:'cdp'}:{})});
  await trackFixture(project);
  assert.equal(domSource,compat?'cdp':'native');
  assert.equal(libraryTemplates,0);
  for (const action of ['load','text','attr','length','exist','linkurl','html']) {
    assert.equal((await call('bas_worker_schema',{project,action})).ready,true,action);
  }
  bytes=await readFile(project);
  sandbox=await fastWorkspace(testEngine());
  entry=sandbox.entry;
  await copyFile(project,entry,constants.COPYFILE_EXCL);
  await sandbox.track();
  installed=await lstat(entry);
  child=await launchBackground('runtime',{cwd:sandbox.dir});
  exit=child.done;
  await sandbox.bind(child.pid);
  const status=async()=> (await call('bas_worker_status',{project,pid:child.pid})).workers;
  let workers=[];
  const until=Date.now()+90000;
  while (Date.now()<until && child.exitCode===null && child.signalCode===null) {
    workers=(await status()).filter(w=>w.active && w.blockId===101 && w.phase==='before')
      .sort((a,b)=>a.thread-b.thread);
    if (workers.length===2) break;
    await delay(120);
  }
  assert.deepEqual(workers.map(w=>w.thread),[1,2],'Expected two live workers in the initial sleep.');
  assert.notEqual(workers[0].worker,workers[1].worker);
  const plans=await Promise.all([actions(call,project,workers[0]),actions(second,project,workers[1])]);
  const live=await status();
  for (const plan of plans) {
    const w=live.find(x=>x.worker===plan.worker);
    assert.equal(w?.blockId,101);
    assert.equal(w.phase,'before');
    assert.equal(w.revision,plan.revision);
  }
  console.log('Both DOM plans queued in PID',child.pid,'before the first load.');
  const result=await naturalExit();
  const states=await status();
  const summary=states.map(({thread,phase,blockId,received,applied,fault})=>
    ({thread,phase,blockId,received,applied:applied.length,fault}));
  console.log('DOM result files in',tmp,'worker states',summary);
  assert.deepEqual(result,{code:0,signal:null});
  assert.deepEqual(pages,new Set([1,2]));
  assert.deepEqual(finished,new Set([1,2]));
  for (const plan of plans) {
    const {thread}=plan;
    const w=states.find(x=>x.worker===plan.worker);
    assert.equal(w.fault,null);
    assert.deepEqual(w.applied.map(row=>row.id),plan.ids);
    const row=JSON.parse(await readFile(prefix+thread+'.json','utf8'));
    assert.equal(Number(row.pid),child.pid);
    assert.equal(Number(row.thread),thread);
    assert.equal(row.count,42);
    assert.equal(row.heading,'Heading '+thread);
    assert.equal(row.initial,row.heading);
    assert.equal(row.title,'Title '+thread);
    assert.equal(row.color,'rgb(12, 34, 56)');
    assert.equal(row.markup,true);
    assert.equal(Number(row.items),thread+2);
    assert.equal(Number(row.visits),thread+2);
    assert.equal(row.exists,true);
    assert.equal(row.absent,false);
    // BAS preserves the relative href. The CDP compatibility provider
    // resolves it against the current document URL.
    assert.equal(row.link,(compat?base:'')+'/detail/'+thread);
    assert.ok(row.htmlLength>0);
    assert.equal(row.rendered,true);
    console.log('Thread',thread,row.heading,row.title,row.items,'items, HTML length',row.htmlLength);
  }
  assert.equal(await readFile(input,'utf8'),xml);
  const inbox=join(runtimeHome,await runtimeKey(project),'dom');
  if (compat) assert.deepEqual((await readdir(inbox)).filter(name=>/^(ask|reply|claim)-/.test(name)),[]);
  else await assert.rejects(readdir(inbox),{code:'ENOENT'});
  assert.deepEqual(await readFile(project),bytes);
  console.log('PASS. Two workers, distinct rendered DOMs and independent live inserts and edits.');
}

try {
  await withClient(call=>withClient(second=>check(call,second)));
} finally {
  try {
    release();
    try {
      if (exit && child.pid && child.exitCode===null && child.signalCode===null) {
        try {await naturalExit();}
        catch (error) {child.unref();throw error;}
      }
      if (installed) {
        const current=await lstat(entry);
        assert.ok(current.isFile() && current.dev===installed.dev && current.ino===installed.ino,
          'Lab entry was replaced. Keeping it.');
        assert.deepEqual(await readFile(entry),bytes,'Lab entry was modified. Keeping it.');
        await unlink(entry);
      }
    } finally {
      server.closeAllConnections();
      server.close();
    }
  } finally {
    await sandbox?.close();
    await finishSession(tmp);
  }
}
