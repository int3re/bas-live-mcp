import test from 'node:test';
import assert from 'node:assert/strict';
import { scenarioSocket } from '../connection.mjs';
import { withClient } from '../client.mjs';

const target = {type:'page',url:'file:///html/scenario/index_prepared.html',id:'8af34ba168d3',
  webSocketDebuggerUrl:'ws://127.0.0.1:10242/devtools/page/8af34ba168d3'};

test('Only the local scenario editor is eligible', () => {
  assert.equal(scenarioSocket([{url:'https://example.test/'},target],10242), target.webSocketDebuggerUrl);
  assert.equal(scenarioSocket([{...target,url:target.url+'#'}],10242), target.webSocketDebuggerUrl);
  assert.equal(scenarioSocket([{...target,url:target.url+'#section'}],10242), target.webSocketDebuggerUrl);
  assert.throws(() => scenarioSocket([{...target,url:target.url+'?other=1#'}],10242));
  assert.throws(() => scenarioSocket([target,{...target,url:target.url+'#'}],10242));
  for(const list of [[],[target,target],[{...target,type:'worker'}],[{...target,url:'https://example.test/scenario/index_prepared.html'}],
    [{...target,webSocketDebuggerUrl:'ws://example.test/devtools/page/8af34ba168d3'}]]) {
    assert.throws(() => scenarioSocket(list,10242));
  }
  assert.throws(() => scenarioSocket([target],10243));
});

test('MCP lists tools even without BAS. Invalid arguments are rejected before editor access.', async () => {
  await withClient(async (call,client) => {
    const {tools} = await client.listTools();
    const names = tools.map(t=>t.name);
    for (const name of ['bas_task_meta_get','bas_task_meta_set','bas_function_schema_get','bas_function_schema_set','bas_editor_preflight'])
      assert.ok(names.includes(name),name);
    assert.ok(tools.find(t=>t.name==='bas_edit').inputSchema.properties.mode.enum.includes('update'));
    for (const suffix of ['html','body','text','dom','element','snapshot','screenshot','frames','console','response']) {
      const tool=tools.find(t=>t.name==='bas_browser_'+suffix);
      assert.equal(tool.annotations.readOnlyHint,true);
      assert.ok(tool.inputSchema.required.includes('project'));
      assert.equal(tool.inputSchema.additionalProperties,false);
    }
    for (const args of [{port:9222},{expression:'1'},{url:'http://example.test'},{worker:'1'}])
      await assert.rejects(call('bas_browser_body',{project:'x',...args}),/invalid/i);
    await assert.rejects(call('bas_browser_screenshot',{project:'x',path:'image.png'}),/invalid/i);
    await assert.rejects(call('bas_browser_element',{project:'x'}),/invalid/i);
    await assert.rejects(call('bas_browser_response',{project:'x',id:'1.2'}),/invalid/i);
    for(const name of ['bas_open','bas_status','bas_read','bas_edit','bas_backup','bas_undo','bas_step','bas_http_action',
      'bas_native_schema','bas_native_action','bas_variables','bas_log','bas_wait','bas_http','bas_run','bas_save','bas_traffic_start',
      'bas_traffic_read','bas_traffic_stop','bas_traffic_status','bas_devtools','bas_traffic_prepare','bas_catalog',
      'bas_update_actions','bas_autosave'])
      assert.ok(names.includes(name),name);
    assert.equal((await call('bas_catalog',{name:'element_get_text'})).catalogSize,440);
    assert.equal((await call('bas_catalog',{kind:'native',name:'httpclientget'})).action.id,'httpclientget');
    await assert.rejects(call('bas_devtools',{project:'x',port:5000}),/invalid/i);
    await assert.rejects(call('bas_traffic_start',{project:'x',mode:'runtime'}),/XML BAS/);
    const action=tools.find(t=>t.name==='bas_dialog_action');
    assert.equal(action.annotations.readOnlyHint,false);
    assert.equal(action.annotations.idempotentHint,false);
    assert.deepEqual(action.inputSchema.required.sort(),['choice','dialogId','project']);
    const args={choice:'restart',dialogId:'f'.repeat(64),project:'D:/test.xml'};
    for (const bad of [{choice:'close'},{dialogId:'stale'},{project:undefined},{pid:5},{button:'Restart'}])
      await assert.rejects(call('bas_dialog_action',{...args,...bad}),/invalid/i);
    assert.ok(tools.find(t=>t.name==='bas_edit').inputSchema.required.includes('revision'));
    assert.ok(tools.find(t=>t.name==='bas_native_action').inputSchema.required.includes('revision'));
    const edit={project:'x',revision:'v',mode:'update',id:100};
    for (const bad of [{revision:undefined},{dat:{}},{fields:{v:{data:'test',class:'made-up'}}},
      {fields:{urlFilters:[{type:'Mask',value:{class:'html',data:''}}]}},{options:{unknown:true}}])
      await assert.rejects(call('bas_native_action',{...edit,...bad}), /invalid/i);
    await assert.rejects(call('bas_step',{project:'x',revision:'y',steps:-1}), /invalid/i);
    await assert.rejects(call('bas_edit',{project:'x',mode:'remove',id:100}), /invalid/i);
    await assert.rejects(call('bas_status',{endpoint:'http://example.test'}), /invalid/i);
    await assert.rejects(call('bas_update_actions',{project:'x'}), /invalid/i);
    await assert.rejects(call('bas_autosave',{project:'x',revision:'y',path:'x.xml'}), /invalid/i);
  });
});
