// Manual integration check for the already open, isolated copy of the bundled fixture.
// Never switch projects, save the file or execute an action from this test.
import assert from 'node:assert/strict';
import { withClient } from './client.mjs';

await withClient(async call => {
  const start = await call('bas_status');
  assert.equal(start.background,true,'Use only a background BAS fixture.');
  const { project } = start;
  assert.ok(typeof project === 'string' && project.replaceAll('\\','/').endsWith('/.lab/native.xml'),
    'Open the isolated .lab/native.xml fixture before running native-check.');
  assert.equal(start.busy,false);
  assert.equal(start.actions,1);
  const read = id => call('bas_read',id === undefined ? {project} : {project,id});
  const original = await read();
  assert.deepEqual(original.rows.map(row => row.id),[100]);
  const demo = (await read(100)).action;
  assert.ok(demo.id === 100 && demo.parentId === 0 && demo.code === 'VAR_COUNT=42;',
    'Expected the original BAS demo action at ID 100.');

  let revision = original.revision;
  const owned = new Set();
  const schema = target => call('bas_native_schema',{project,...target});
  const field = (description,id) => {
    assert.ok(Array.isArray(description.fields));
    const item = description.fields.find(f => f.id === id);
    assert.ok(item && typeof item.type === 'string' && Object.hasOwn(item,'data'),'Missing field '+id);
    return item;
  };
  async function current() {
    const state = await read();
    assert.equal(state.project,project);
    assert.equal(state.revision,revision,'The fixture was changed outside this check.');
    return {project,revision:state.revision};
  }
  async function native(input) {
    const before = await current();
    const result = await call('bas_native_action',{...before,...input});
    for (const row of result.added) {
      if (Number.isSafeInteger(row.id) && row.id > 0 && row.id !== 100) owned.add(row.id);
    }
    revision = result.revision;
    assert.equal(result.changed,true);
    assert.notEqual(revision,before.revision);
    assert.equal(result.undoSteps,1);
    assert.deepEqual(result.removed,[]);
    if (input.mode === 'update') {
      assert.deepEqual(result.added,[]);
      return input.id;
    }
    assert.equal(result.added.length,1);
    const row = result.added[0];
    assert.ok(owned.has(row.id));
    assert.equal(row.type,input.action);
    return row.id;
  }
  async function checkLog(id,text,parentId=0) {
    const description = await schema({id});
    assert.equal(description.action,'log');
    assert.equal(field(description,'LogText').data,text);
    const {action} = await read(id);
    assert.equal(action.id,id);
    assert.equal(action.parentId,parentId);
    assert.equal(action.type,'log');
    assert.match(action.code,/\blog\s*\(/);
    assert.ok(action.code.includes(text),'The generated log code does not contain its saved text.');
    return action;
  }
  async function remove(id) {
    assert.ok(owned.has(id) && id !== 100);
    const result = await call('bas_edit',{...await current(),mode:'remove',id});
    revision = result.revision;
    assert.deepEqual(result.removed,[id]);
    owned.delete(id);
  }

  try {
    const live = await schema({});
    assert.equal(live.actions.length,live.count);
    assert.ok(live.actions.includes('log') && live.actions.includes('text') && !live.actions.includes('custom'));
    console.log(live.count,'registered native forms excluding raw code');
    const logSchema = await schema({action:'log'});
    assert.equal(logSchema.action,'log');
    assert.equal(field(logSchema,'LogText').type,'constr');
    const first = 'native check A';
    const second = 'native check B';
    const stale = revision;
    const id = await native({mode:'after',id:100,action:'log',fields:{LogText:first}});
    const initialLog = await checkLog(id,first);
    const update = {mode:'update',id,fields:{LogText:second}};
    await assert.rejects(call('bas_native_action',{project,revision:stale,...update}),/Версия/i);
    const valid = await current();
    await assert.rejects(call('bas_native_action',{...valid,mode:'update',id,fields:{MissingFieldForTest:'invalid'}}));
    await current();
    assert.deepEqual(await checkLog(id,first),initialLog);
    await native(update);
    const updatedLog = await checkLog(id,second);
    assert.ok(!updatedLog.code.includes(first));
    const undone = await call('bas_undo',await current());
    revision = undone.revision;
    assert.equal(undone.restored,1);
    assert.deepEqual(await checkLog(id,first),initialLog);
    await remove(id);
    console.log('Native log insertion, stale revision, unknown field, update and undo OK');

    const variable = await native({mode:'before',id:100,action:'setvariable',comment:'value',
      fields:{SetVariableName:'MCP_TITLE',SetVariableValue:{class:'expression',data:'42'}}});
    const beforeError = await read(variable);
    for (const invalid of ['lowerCase','']) {
      await assert.rejects(call('bas_native_action',{...await current(),mode:'update',id:variable,
        fields:{SetVariableName:invalid}}), /отбросил|отклонил/);
      assert.equal((await read()).busy,false);
      assert.deepEqual((await read(variable)).action,beforeError.action);
    }
    await remove(variable);
    console.log('Rollback on normalized or invalid field released the editor');

    const text = await schema({action:'element_get_text'});
    assert.equal(text.action,'text');
    assert.equal(text.needsSelector,true);
    const opts={timeout:5,waitElement:false,failAction:false};
    const textId = await native({mode:'first',action:text.action,selector:'>CSS>h1',
      fields:{SaveText:'MCP_TITLE'},options:opts});
    await native({mode:'update',id:textId,selector:'>XPATH>//main/h2'});
    const edited = await schema({id:textId});
    assert.equal(edited.selector,'>XPATH>//main/h2');
    assert.equal(field(edited,'SaveText').data,'MCP_TITLE');
    assert.deepEqual(edited.options,opts);
    await remove(textId);
    console.log('Agent alias, CSS, XPath, timeout and wait settings OK');

    const listFields = {Variable:'MCP_NATIVE_LIST',Value1:'alpha',Value2:'beta'};
    const listId = await native({mode:'after',id:100,action:'CreateList',fields:listFields});
    const list = await schema({id:listId});
    assert.equal(list.action,'CreateList');
    for (const [key,value] of Object.entries(listFields)) assert.equal(field(list,key).data,value);
    const listCode = (await read(listId)).action.code;
    assert.match(listCode,/VAR_MCP_NATIVE_LIST\s*=\s*\[\]/);
    assert.match(listCode,/\.push\([^)]*alpha/);
    assert.match(listCode,/\.push\([^)]*beta/);
    await remove(listId);
    console.log('CreateList module fields and generated code OK');

    const parent = await native({mode:'after',id:100,action:'if',fields:{IfExpression:'true',IfElse:false}});
    const child = await native({mode:'inside',id:parent,action:'log',fields:{LogText:'child log'}});
    const childBefore = await checkLog(child,'child log',parent);
    const parentBefore = (await read(parent)).action;
    assert.equal(parentBefore.container,true);
    assert.equal(field(await schema({id:parent}),'IfExpression').data,'true');
    await native({mode:'update',id:parent,fields:{IfExpression:'false'}});
    const after = await schema({id:parent});
    assert.equal(after.action,'if');
    assert.equal(field(after,'IfExpression').data,'false');
    assert.equal(field(after,'IfElse').data,false);
    const parentAfter = (await read(parent)).action;
    assert.equal(parentAfter.id,parent);
    assert.equal(parentAfter.container,true);
    assert.notEqual(parentAfter.code,parentBefore.code);
    assert.match(parentAfter.code,/section_insert\s*\(\)/);
    assert.deepEqual(await checkLog(child,'child log',parent),childBefore);
    assert.deepEqual((await read()).rows.map(row=>[row.id,row.parentId]),[[100,0],[parent,0],[child,parent]]);
    console.log('In-place if update retained the child and action IDs');
  } finally {
    // BAS stores one undo token per client. Remove only actions created above, children first.
    for (const id of [...owned].reverse()) await remove(id);
    const restored = await read();
    assert.deepEqual(restored.rows,original.rows);
    assert.deepEqual((await read(100)).action,demo);
    assert.equal(restored.diskStamp,original.diskStamp);
  }
  console.log('PASS. Native fixture restored, no script execution or save.');
});
