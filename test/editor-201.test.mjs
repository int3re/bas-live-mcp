import test from 'node:test';
import assert from 'node:assert/strict';
import {Script,createContext} from 'node:vm';
import {editorRequest} from '../editor.mjs';
import {editorTools} from '../v2-editor.mjs';
import {editorProgram,preflightEditor,runEditorProgram} from '../editor-program.mjs';
import {markerWarnings} from '../editor-fields.mjs';
import {nativeBatch} from '../native-batch.mjs';
import {liveNative} from '../live-native.mjs';
import {routeNext} from '../live-boundary.mjs';
import {updateActions} from '../action-update.mjs';
import {nativeForm} from '../native-form.mjs';
import {describeSavedXml} from '../saved-project.mjs';
import {inspectNative} from '../native-actions.mjs';

const parts=[['editor.mjs',editorRequest],['v2-editor.mjs',editorTools]];
const fixture='D:/fixture.xml';
const asData=value=>JSON.parse(JSON.stringify(value));
function context(legacy=false){
  let rev=1;
  const make=(id,name,code,extra={})=>{
    const row={id,name,code,parentid:0,...extra};
    return {get:k=>row[k],set:(k,v)=>typeof k==='string'?row[k]=v:Object.assign(row,k),toJSON:()=>({...row})};
  };
  const b64=value=>Buffer.from(value).toString('base64');
  const code='/*Dat:'+b64(JSON.stringify({s:'custom',v:1,d:[{id:'Code',type:'constr',data:'log(1)'}]}))+'*/\nlog(1)';
  const rows=[make(0,'',''),make(10,'Main step',code),make(20,'Work','function Work(){}',{fd:'{"rv":"OUT","extra":5}'})];
  const api={
    ProjectEditVersion:()=>({edit_revision:String(rev)}),
    ProjectGetEditorState:()=>({selected_action_ids:[]}),
    ProjectGetUndoState:()=>({data_seq:rev,edit_saves:rev}),
    FindFunctionTaskByName:name=>rows.find(t=>t.get('name')===name),
    TaskDat(task){
      const m=/\/\*Dat:([^*]+)/.exec(task.get('code'));
      return m?JSON.parse(Buffer.from(m[1],'base64').toString()):null;
    },
    BuildFunctionData:s=>({fd:JSON.stringify({p:s.params,fd_ru:s.description_ru,rf:s.return?.fields,hr:s.return?.has,rt:s.return?.type})}),
    ParseFunctionData:raw=>({params:JSON.parse(raw).p,return:{}}),
    ProjectRangeIds:id=>({ids:[id]}),
    async ProjectEditBatch({edits}){
      for(const edit of edits)if(edit.op==='set_comments')await this.ProjectSetComments(edit);
      rev++;
      return {success:true,project_changed:true,undo_steps:1};
    }
  };
  const env=createContext({_BASHelper:api,_TaskCollection:rows,_ProjectFileName:fixture,
    window:{},_MainView:{},_GobalModel:{get:()=>false},_UndoManager:{CurrentChanges:[]},_A:{custom:{}},
    IsFunctionNode:id=>id===20,IsAnsectorOf:()=>false,FindTaskById:id=>rows.find(t=>t.get('id')===id),utf8_to_b64:b64});
  async function invoke(op,input){
    if(legacy){
      const socket={call:async(method,{expression,silent})=>{
        if(silent && !expression.includes('var basMcpHelper ='))throw Error('SyntaxError: unsupported');
        return {result:{value:await new Script(expression).runInContext(env)}};
      }};
      return asData(await runEditorProgram(socket,'legacy-actions','31.5.0',op==='v2'?parts:parts.slice(0,1),op,
        {project:fixture,...input}));
    }
    const program=editorProgram(op==='v2'?parts:parts.slice(0,1),op,{project:fixture,...input});
    return asData(await new Script(program.expression).runInContext(env));
  }
  const edit=(a,apply=false,revision=String(rev))=>invoke('v2',{command:'batch',revision,edits:[a],apply});
  return {invoke,edit,rows};
}

test('BAS renderer payloads parse without ES2020 operators and do not execute during preflight',async()=>{
  for(const fn of [editorRequest,editorTools,nativeBatch,liveNative,routeNext,updateActions,nativeForm]){
    assert.doesNotMatch(fn.toString(),/\?\.|\?\?/);
    new Script('void (\n'+fn.toString()+'\n)').runInNewContext();
  }
  let calls=0;
  const socket={call:async(method,{expression})=>{calls++;new Script(expression).runInNewContext();}};
  for(let i=0;i<2;i++)await preflightEditor(socket,'test1','31.5.0',parts);
  assert.equal(calls,2);
});
test('a failed parser aborts before dispatch, includes helper line and excludes arguments',async()=>{
  let calls=0;
  const socket={call:async()=>{calls++;throw Object.assign(Error('SyntaxError'),{basLocation:{line:2,column:3}});}};
  await assert.rejects(runEditorProgram(socket,'test2','31.5.0',parts,'v2',{secret:'NEVER_PRINT'}),e=>{
    assert.match(e.message,/31\.5\.0 preflight editor\.mjs:2:4/);
    assert.doesNotMatch(e.message,/NEVER_PRINT/);
    return true;
  });
  assert.equal(calls,2); // Original and ES5 parse attempts, no operation.
});
test('ES5 fallback compiles trusted code only, caches per renderer and never replays an edit',async()=>{
  const helper=async function sample(op,input){
    const data={...input, n:input?.count??0};
    return await Promise.resolve(data);
  };
  const pair=[['sample.mjs',helper]];
  let probes=0,dispatches=0;
  const env=createContext({});
  const socket={call:async(method,{expression,silent})=>{
    if(silent){
      probes++;
      assert.doesNotMatch(expression,/SECRET_ARG/);
      if(expression.includes('?.'))throw Object.assign(Error('SyntaxError: Unexpected token .'),{basLocation:{line:2,column:12}});
      assert.doesNotMatch(expression,/\?\.|\?\?|\.\.\.|=>|\b(?:async|await|const|let)\b/);
    }else{
      dispatches++;
      if(dispatches===2){
        const line=expression.split('\n').findIndex(s=>s.includes('Promise.resolve(data)'));
        assert.ok(line>0);
        throw Object.assign(Error('SyntaxError: project action'),{basLocation:{line,column:expression.split('\n')[line].indexOf('Promise')}});
      }
    }
    return {result:{value:await new Script(expression).runInContext(env)}};
  }};
  const [report]=await preflightEditor(socket,'legacy','31.5.0',pair);
  assert.equal(report.syntax,'es5');
  assert.match(report.diagnostic,/sample\.mjs:2:13/);
  assert.equal(dispatches,0);
  const input={count:0,text:'SECRET_ARG?.x ?? null'};
  const run=()=>runEditorProgram(socket,'legacy','31.5.0',pair,'v2',input);
  assert.deepEqual(asData(await run()),{...input,n:0});
  await assert.rejects(run(),/sample\.mjs:3:.*Promise.resolve\(data\)/);
  assert.equal(probes,2);
  assert.equal(dispatches,2);
  assert.equal(env.basMcpHelper,undefined);
  assert.equal(env.__awaiter,undefined);
});
test('all seven renderer helpers can be lowered and parsed without execution',async()=>{
  const parts=[editorRequest,editorTools,nativeBatch,liveNative,routeNext,updateActions,nativeForm].map(f=>[f.name+'.mjs',f]);
  const socket={call:async(method,{expression,silent})=>{
    assert.ok(silent);
    if(!expression.includes('var basMcpHelper ='))throw Error('SyntaxError: renderer requires ES5');
    new Script(expression).runInNewContext();
  }};
  const reports=await preflightEditor(socket,'legacy-all','31.5.0',parts);
  assert.equal(reports.filter(r=>r.syntax==='es5').length,7);
});
test('lowered editor and batch helpers preserve flags, function previews and custom Code on the same row',async()=>{
  const {edit,invoke}=context(true);
  for(const disabled of [true,false]){
    await edit({kind:'skip',disabled,ids:[10]},true);
    assert.equal((await invoke('meta',{id:10})).attributes.donotexecuteduringrecord,disabled);
  }
  assert.equal((await edit({kind:'duplicate_function',name:'Work',newName:'Copy'})).total,1);
  assert.equal((await edit({kind:'move',start:10,anchor:20,where:'inside'})).preview,true);
  await edit({kind:'custom',id:10,code:'log("test")'},true);
  assert.equal((await invoke('read',{id:10})).action.source,'log("test")');
});
test('skip, enable, color, favorite and fold round trip and reject stale edits',async()=>{
  const {edit,invoke}=context();
  const skip={kind:'skip',disabled:true,ids:[10]};
  assert.equal((await edit(skip)).changes[0].before.donotexecuteduringrecord,false);
  assert.equal((await invoke('meta',{id:10})).attributes.donotexecuteduringrecord,false);
  assert.equal((await edit(skip,true)).changed,true);
  await assert.rejects(edit(skip,true,'1'),/Версия/);
  assert.equal((await invoke('read',{id:10})).action.attributes.donotexecuteduringrecord,true);
  await edit({...skip,disabled:false},true);
  await edit({kind:'attributes',id:10,attributes:{color:'4',is_fold:true,is_favorite:true}},true);
  assert.deepEqual((await invoke('meta',{id:10})).attributes,{color:'4',donotexecuteduringrecord:false,is_fold:true,is_favorite:true});
});
test('same ID custom edit retains attributes, changes generated body and Dat, warnings handle nested calls',async()=>{
  const {edit,invoke}=context();
  await edit({kind:'attributes',id:10,attributes:{color:'2'}},true);
  const code='_call_function(Work,{x:String(7)})!';
  await edit({kind:'custom',id:10,code},true);
  const {action}=await invoke('read',{id:10});
  assert.equal(action.id,10);
  assert.equal(action.source,code);
  assert.equal(action.dat.d[0].data,code);
  assert.equal(action.code,code);
  assert.equal(action.attributes.color,'2');
  await assert.rejects(edit({kind:'custom',id:20,code},true),/одиночное/);
  assert.equal(markerWarnings(code).length,0);
  assert.equal(markerWarnings('// _thread_start()\n"_thread_start(x)"').length,0);
  assert.equal(markerWarnings(code.slice(0,-1))[0].type,'BAS_ASYNC_MARKER');
});
test('parameter and return changes reach async form metadata without losing unknown fd keys',async()=>{
  const {edit,invoke}=context();
  const params=[{name:'count',type:'Number',default:0}];
  await edit({kind:'signature',name:'Work',schema:{params,rv:'RESULT',return:{has:true,type:'Object',
    fields:[{key:'ok',default_variable:'OK'}]}}},true);
  const {attributes:{fd}}=await invoke('meta',{name:'Work'});
  assert.equal(fd.rv,'RESULT');
  assert.equal(fd.extra,5);
  assert.equal(fd.rf[0].key,'ok');
  assert.deepEqual(fd.p,params);
  const header=await inspectNative({request:invoke},{project:fixture,id:20});
  assert.equal(header.schema.rv,'RESULT');
  assert.deepEqual(header.schema.params,params);
  assert.equal(header.editTool,'bas_function_schema_set');
  assert.deepEqual((await invoke('nativeInfo',{functionName:'Work'})).functionProperties,fd);
  const c={request:async()=>({ids:['asyncfunction_call'],revision:'1',functionProperties:fd}),
    form:async p=>{assert.equal(p.functionProperties,fd);return {action:p.action,fields:[],options:{}};}};
  await inspectNative(c,{project:fixture,action:'asyncfunction_call',functionName:'Work'});
});
test('asyncfunction_call renders argument controls from the live header even before the toolbox cache refreshes',async()=>{
  const action='asyncfunction_call';
  const root={firstElementChild:{},getElementById:key=>['FunctionName','FunctionParametersNoReturn'].includes(key)?{}:null,
    querySelector:()=>null,querySelectorAll:query=>query==='[data-preserve=true]'?
      [{dataset:{preserveId:'FunctionName',preserveType:'text'},querySelector:()=>null}]:[]};
  const env=createContext({_A:{[action]:{}},_MainView:{templates:{[action]:()=>''}},_U:{},CurrentParameters:{},
    document:{createElement:()=>({content:root})},_FunctionCollection:{toJSON:()=>[{name:'Work',properties:{p:[]}}]},
    tohex:s=>Buffer.from(s).toString('hex')});
  const properties={hr:true,rv:'OUT',p:['legacy',{name:'count',type:'Number',defaults:'0'},{name:'ok',type:'Boolean',defaults:'false'}]};
  const c={request:async()=>({ids:[action],revision:'1',functionProperties:properties}),
    form:async p=>asData(new Script(editorProgram([['native-form.mjs',nativeForm]],null,p).expression).runInContext(env))};
  const target={project:fixture,action,functionName:'Work'};
  const schema=await inspectNative(c,target);
  assert.deepEqual(schema.fields.map(f=>f.id),['FunctionName','ParamId_6c6567616379','ParamId_636f756e74','ParamId_6f6b']);
  assert.equal(schema.fields[2].data,'0');
  assert.equal(schema.fields[3].data,'false');
  const built=await inspectNative(c,{project:fixture,action,mode:'after',id:10,revision:'1',
    fields:{FunctionName:'Work',ParamId_636f756e74:2}},true);
  assert.equal(built.dat.d.find(f=>f.id==='ParamId_636f756e74').data,'2');
});
test('duplicating a function and moving blocks can be previewed without dispatch',async()=>{
  const {edit}=context();
  assert.equal((await edit({kind:'duplicate_function',name:'Work',newName:'Copy'})).total,1);
  assert.equal((await edit({kind:'move',start:10,anchor:20,where:'inside'})).preview,true);
  await assert.rejects(edit({kind:'move',start:10,anchor:10,where:'after'}),/Якорь/);
});
test('offline XML reports BAS section metadata without altering the file',()=>{
  const meta=JSON.stringify(JSON.stringify({e:true,f:true,c:'2',fav:true}));
  const xml='<BrowserAutomationStudioProject><Script><![CDATA[\nsection_start("Initialize",0)!\nsection_end()!\nsection_start('+meta+',11)!\nlog(1)\nsection_end()!\n]]></Script></BrowserAutomationStudioProject>';
  const {action}=describeSavedXml(Buffer.from(xml),{id:11,project:fixture});
  assert.deepEqual(action.attributes,{donotexecuteduringrecord:true,is_fold:true,color:'2',is_favorite:true});
});
