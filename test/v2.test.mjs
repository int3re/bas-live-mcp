import test from 'node:test';
import assert from 'node:assert/strict';
import {z} from 'zod';
import {install} from '../v2-tools.mjs';
import {indexRows,compareRows} from '../v2-project.mjs';
import {inspectWorkerXml} from '../worker-xml.mjs';
import {renameResource} from '../v2-resources.mjs';
import {jsonPath,network} from '../v2-network.mjs';
import {note,entries,readEvents,subscribe} from '../v2-observe.mjs';

const project='D:/fixture.xml';
const part=ids=>({rows:ids.map(id=>({id,parentId:0,action:'log',comment:'note',code:'x'}))});
test('incremental history excludes offsets caused by insertion, reports changed data and explicit moves',()=>{
  const base=part([1,2,3]);
  const next=part([4,1,2,3]);
  const changes=compareRows(base,next);
  assert.deepEqual(changes.map(r=>[r.id,r.kind]),[[4,'added']]);
  next.rows[1].comment='changed';
  assert.equal(compareRows(base,next).find(r=>r.id===1).kind,'changed');
  assert.equal(compareRows(base,part([2,3,1])).filter(r=>r.kind==='moved').length,1);
  assert.deepEqual(compareRows(base,part([1,3])).map(r=>[r.id,r.kind]),[[2,'removed']]);
});

test('static index and resource rename retain neighboring identifiers and Dat',()=>{
  const tag=Buffer.from(JSON.stringify({s:'log',d:[{type:'text',id:'Value',data:'{{LABEL}} {{OTHER}}'}]})).toString('base64');
  const xml='<BrowserAutomationStudioProject><Script><![CDATA[\nsection_start("Initialize",0)!\nsection_end()!\nsection_start("",11)!\n/*Dat:'+tag+
    '*/\nVAR_RESULT = RS("LABEL") + VAR_OTHER + RS("OTHER");\nsection_end()!\n]]></Script></BrowserAutomationStudioProject>';
  const changed=inspectWorkerXml(renameResource(xml,'LABEL','TITLE'));
  assert.equal(changed.rows.find(row=>row.id===11).dat.d[0].data,'{{TITLE}} {{OTHER}}');
  assert.match(changed.script,/RS\("TITLE"\)/);
  const index=indexRows(changed);
  assert.deepEqual(index.resources.map(r=>r.name),['TITLE','OTHER']);
  assert.deepEqual(index.variables.find(r=>r.name==='RESULT').writes,[11]);
  assert.deepEqual(index.variables.find(r=>r.name==='OTHER').reads,[11]);
});

test('JSON paths are bounded and evaluated as data',()=>{
  assert.deepEqual(jsonPath({items:[{id:0},{id:false}]},'$.items[*].id'),[0,false]);
  assert.deepEqual(jsonPath({items:[]},'$.items[42]'),[]);
  for(const path of ['$.constructor','$.token','$.__proto__','$.items[?(@.id)]']){
    assert.throws(()=>jsonPath({},path));
  }
  assert.throws(()=>jsonPath(Array(201).fill(null),'$[*]'));
});

test('HAR excludes bodies and correlation stays within the requested worker',async()=>{
  const events=[{time:1000,method:'POST',url:'https://example.test/',status:200,durationMs:100,
    worker:'first',id:'r',response:{preview:'omit'},request:{preview:'omit'}}];
  const traffic={read:async()=>({events,nextCursor:3})};
  const p={project,worker:'first',windowMs:250};
  const har=await network('har',p,null,traffic);
  assert.equal(har.log.entries.length,1);
  assert.doesNotMatch(JSON.stringify(har),/omit/);
  const result=await network('correlate',p,null,traffic,undefined,[
    {time:780,kind:'action',worker:'first',action:14},{time:800,kind:'action',worker:'second',action:61}
  ]);
  assert.equal(result.events[0].action,14);
});

test('subscribers isolate cursors and stop before polling a live project',async()=>{
  const {subscription,after}=subscribe({project,durationMs:5000,intervalMs:1500},null);
  const p={project,subscription,after};
  try{
    note(project,'action',{action:1});
    note(project,'action',{action:2,worker:'other'});
    const r=await readEvents('read',p);
    assert.deepEqual(r.events.map(e=>e.action),[1]);
    assert.equal((await readEvents('read',{...p,after:r.nextCursor})).events.length,0);
    await assert.rejects(readEvents('read',{...p,project:'D:/other.xml'}));
    assert.equal(entries(project).length,2);
  }finally{await readEvents('unsubscribe',p);}
  await assert.rejects(readEvents('read',p));
});

test('2.0 tool definitions require explicit permission for browser, thread and playback changes',()=>{
  const tools=new Map();
  install({project:z.string(),id:z.number().int().positive(),revision:z.string(),offset:z.number().default(0),
    define(name,doc,schema){
      assert.ok(!tools.has(name),name);
      tools.set(name,z.strictObject(schema));
    }});
  for(const name of ['bas_browser_click','bas_test_function','bas_compile','bas_build_run','bas_thread_control','bas_debug_continue'])
    assert.equal(tools.get(name).safeParse({project}).success,false,name);
  const edits=tools.get('bas_editor_batch').parse({project,revision:'r',edits:[{kind:'comment',id:10,comment:'safe'}]});
  assert.equal(edits.apply,false);
  assert.equal(tools.get('bas_resource_set').parse({project,name:'COUNT',value:1}).apply,false);
  assert.equal(tools.get('bas_browser_click').parse({project,selector:'#button',confirm:true}).confirm,true);
  assert.throws(()=>tools.get('bas_browser_click').parse({project,selector:'#button',confirm:true,code:'unknown'}));
});
