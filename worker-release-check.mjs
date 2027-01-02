// Isolated two-thread native action tests. This utility never
// starts an executable. Only its own unmodified demo may receive edits.
import assert from 'node:assert/strict';
import {randomUUID,createHash} from 'node:crypto';
import {createServer} from 'node:http';
import {lstat,mkdir,readFile,realpath,writeFile} from 'node:fs/promises';
import {basename,dirname,join,resolve} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {fileURLToPath} from 'node:url';
import {withClient} from './client.mjs';
import {checkDemoEngine} from './worker-demo-cache.mjs';
import {markDemo} from './session-storage.mjs';
import {samplePem} from './test/worker-public-key.mjs';
import {compileWorkerBlock} from './worker-forms.mjs';
import {demoFunctions} from './worker-functionforms.mjs';
import {taskActions} from './worker-tasks.mjs';
import {ruleSite} from './worker-localrules.mjs';
import {withDemoDatabase} from './worker-databaseforms.mjs';
import {exportWorkerXml,parseWorkerXml} from './worker-xml.mjs';

const lab=fileURLToPath(new URL('./.lab/',import.meta.url));
const name=folder=>'McpLab'+basename(folder).slice(4);
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
// Synthetic Studio messages only. The two branches exercise a text literal
// and a variable reference without copying any user code or project data.
function originalResults() {
  const section=(id,data,code,check)=>{
    const dat={s:'fail',v:1,f:[],uw:'0',ut:'0',uto:'0',um:'0',ue:'0',usp:'0',d:[
      {id:'FailMessage',type:'constr',class:'string',data,is_def:false},
      {id:'Check',type:'check',data:check,is_def:false}
    ]};
    return ['section_start("",'+id+')!','/*Dat:'+Buffer.from(JSON.stringify(dat)).toString('base64')+'*/',
      'fail_user('+code+','+check+')','section_end()!'].join('\n');
  };
  return ['_if_else(thread_number()===1,function(){',section(103,'Before','"Before"',false),
    '},function(){',section(104,'Value [[COUNT]]','"Value " + VAR_COUNT',true),'})!'].join('\n');
}
export async function example(folder,stress=false,withFtp=false,withTable=false,mail=false,metrics=false,results=false,legacy=false,tasks=false) {
  const demo=await readFile(new URL('./examples/BAS-MCP-Demo.xml',import.meta.url),'utf8');
  const prefix=JSON.stringify(join(folder,'result-').replaceAll('\\','/'));
  const keys=['COUNT','CALL_VALUE','SQL_ID','SQL_ROW','SQL_ROWS','SQL_TOTAL','SQL_LEFT'];
  if (tasks) keys.push('TASK_ID','TASK_LIST','TASK_RESULT','TASK_OK','SLOW_ID','STOPPED_OK','STOPPED_RUNNING');
  if (metrics) keys.push('PAGE_TITLE','ELEMENT_TAG','MCP_ELEMENT_METRIC','MCP_PAGE_METRIC','MARKS','MCP_MASK');
  if (stress) keys.push('SUM','SKIPS','TEMPLATE_RESULT');
  if (withFtp) keys.push('FTP_TEXT','FTP_SIZE','FTP_EXISTS','FTP_LIST','FTP_FILES','FTP_DELETED','FTP_COPY');
  if (mail) keys.push('MAIL_TOTAL','MAIL_COUNT','MAIL_LAST_UID','MAIL_UID','MAIL_SUBJECT','MAIL_READ',
    'MAIL_MATCHES','MAIL_FIRST_UID','MAIL_FLAGS','MAIL_FINAL','MAIL_COPY_COUNT','MAIL_MOVED','CACHE_META','CACHE_LEFT','CACHED_CSS');
  const reporter=[
    'section_start("", 102)!',
    'native("filesystem","writefile",JSON.stringify({',
    'path:'+prefix+'+_get_application_process_id()+"-"+thread_number()+".json",',
    'value:JSON.stringify({pid:_get_application_process_id(),thread:thread_number(),',
    ...(stress?['pathFound:typeof VAR_RECEIVED_PATH==="string" && VAR_RECEIVED_PATH.length>0,']:[]),
    ...(mail?['mailMove:GLOBAL._basMailDemo?GLOBAL._basMailDemo.moveKind:null,']:[]),
    keys.map(k=>k+':typeof VAR_'+k+'==="undefined"?null:VAR_'+k).join(',\n'),
    '})+"\\n",base64:false,append:false}));',
    'sleep(3500)!','section_end()!'
  ].join('\n');
  const base=demo.replace('section(1,1,1','section(2,1,1')
    .replace('<HideBrowsers>false</HideBrowsers>',mail?'<HideBrowsers>true</HideBrowsers>':'<HideBrowsers>false</HideBrowsers>')
    .replace('<ScriptName></ScriptName>','<ScriptName>'+name(folder)+'</ScriptName>')
    .replace('<ScriptVersion></ScriptVersion>','<ScriptVersion>1.0.0</ScriptVersion>')
    .replace('<CopySilent>false</CopySilent>','<CopySilent>true</CopySilent>')
    .replace(/&quot;(SQL|Excel|Archive|Checksum)&quot;: false/g,'&quot;$1&quot;: true')
    .replace('&quot;MailDeprecated&quot;: false',legacy?'&quot;MailDeprecated&quot;: true':'&quot;MailDeprecated&quot;: false')
    .replace('&quot;FTP&quot;: false',withFtp?'&quot;FTP&quot;: true':'&quot;FTP&quot;: false')
    .replace('section_start("",100)!',()=>demoFunctions(tasks)+(tasks?'\n_call(_on_start, null)!':'')+'\nsection_start("",100)!')
    .replace('})!]]></Script>',()=>reporter+(results?'\n'+originalResults():'')+'\n})!]]></Script>');
  const xml=exportWorkerXml(base,[{mode:'before',anchor:100,id:101,...compileWorkerBlock('sleep',{sleepfromto:mail?20000:45000})}]);
  assert.deepEqual(parseWorkerXml(xml).map(r=>r.id),[...(tasks?[221,211,222,212,223,230,213]:[211,212]),101,100,102,...(results?[103,104]:[])]);
  return withTable?withDemoDatabase(xml,hash(name(folder)).slice(0,16)):xml;
}
async function prepare(stress=false,pack=false,withFtp=false,withTable=false,mail=false,metrics=false,results=false,legacy=false,tasks=false) {
  await mkdir(lab,{recursive:true});
  const folder=join(lab,'exe-'+randomUUID().slice(0,8));
  await mkdir(folder);
  const input=join(folder,tasks?'demo-tasks.xml':legacy?'demo-legacy.xml':results?'demo-results.xml':metrics?'demo-metrics.xml':mail?'demo-suite.xml':withTable?'demo-full.xml':'demo.xml');
  await writeFile(input,await example(folder,stress,withFtp,withTable,mail,metrics,results,legacy,tasks),{flag:'wx'});
  await withClient(async call=>{
    const result=await call('bas_worker_prepare',{project:input,localMail:mail,localClipboard:tasks});
    assert.equal(result.libraryTemplates,0);
    console.log(result.project,result.forms);
    const schema=await call('bas_worker_schema',{project:result.project});
    if(stress) {
      for (const id of ['template','get_system_path','for']) assert.ok(schema.actions.includes(id),id);
      for (const id of ['goto','label']) assert.ok(schema.bodyOnly.includes(id),id);
    }
    for(const action of taskActions) assert.equal(schema.actions.includes(action),tasks,action);
    if(withFtp) for(const [id] of ftp()) assert.ok(schema.actions.includes(id),id);
    if(withTable) assert.deepEqual(schema.projectRequired.filter(id=>!taskActions.includes(id)),[]);
    if(mail) for(const [id] of mailActions(1)) assert.ok(schema.actions.includes(id),id);
    if(tasks) for(const id of ['timezones_ip_info','timezones_set_geolocation','timezones_set_timezone_and_geolocation_by_ip',
      'user_notification_web_interface_eval','clipboard_getclipboard','clipboard_setclipboard']) assert.ok(schema.actions.includes(id),id);
    if(legacy) for(const id of ['browsersettings','AiConfig','AiChat','emailsettings','emaillength','emailsearchall',
      'emailsearchfirst','emailpull','emailremove']) assert.ok(schema.actions.includes(id),id);
    if(metrics) for(const id of ['javascript','script','browserjavascript','browserscript','onloadjavascript',
      'disablerules','openfile','dragfile','Checksum_RSAEncrypt']) assert.ok(schema.actions.includes(id),id);
    for (const action of ['executefunction','return',...sql(1).map(a=>a[0])])
      assert.ok(schema.actions.includes(action),action);
    await writeFile(join(folder,'build.xml'),await readFile(result.project),{flag:'wx'});
    if (pack) {
      const {localPackage}=await import('./worker-exe-check.mjs');
      await localPackage(folder,join(folder,'build.xml'));
      console.log('node worker-release-check.mjs '+(results?'verify-original':withTable?'verify-catalog':withFtp?'verify-ftp':'verify')+' "'+result.project+'"');
    }
  });
}
async function databaseExample() {
  const dir=join(lab,'database-'+randomUUID().slice(0,8));
  await mkdir(dir,{recursive:true});
  const input=join(dir,'demo.xml');
  const demo=await readFile(new URL('./examples/BAS-MCP-Demo.xml',import.meta.url),'utf8');
  const source=demo.replace(/&quot;(SQL|Excel|Archive|Checksum|FTP)&quot;: false/g,'&quot;$1&quot;: true')
    .replace('section_start("",100)!',()=>demoFunctions(tasks)+(tasks?'\n_call(_on_start, null)!':'')+'\nsection_start("",100)!');
  await writeFile(input,withDemoDatabase(source,randomUUID().replaceAll('-','').slice(0,16)),{flag:'wx'});
  await withClient(async call=>{
    const result=await call('bas_worker_prepare',{project:input});
    const schema=await call('bas_worker_schema',{project:result.project});
    assert.equal(result.libraryTemplates,0);
    assert.equal(schema.projectRequired.length,0);
    console.log(result.project);
    console.log('Forms',schema.count,'nested',schema.bodyOnly.length,'library',result.libraryTemplates);
  });
}
function mailActions(t) {
  const subject='Worker'+t;
  return [
    ['smtp_set_settings',{}],['smtp_enable_debug',{}],
    ['smtp_send_mail',{Subject:'Pending',MailBody:'message '+t}],
    ['InMail_Configure',{}],['InMail_SetDebug',{}],['InMail_GetBoxes',{}],
    ['InMail_Status',{}],['InMail_AddBox',{name:'Archive'}],
    ['InMail_RenameBox',{oldName:'Archive',newName:'Saved'}],
    ['InMail_SearchLast',{}],['InMail_GetLastMessage',{}],['InMail_Count',{subject}],
    ['InMail_Search',{subject}],['InMail_SearchOne',{subject}],['InMail_FindMessage',{subject}],
    ['InMail_GetMessage',{}],['InMail_SetFlags',{}],['InMail_GetFlags',{}],['InMail_DelFlags',{}],
    ['InMail_CopyMessages',{toBox:'Saved'}],['InMail_Status',{name:'Saved',total:'MAIL_COPY_COUNT'}],
    ['InMail_MoveMessages',{toBox:'Saved'}],['InMail_Status',{name:'Saved',total:'MAIL_MOVED'}],
    ['smtp_send_mail',{Subject:'Second'+t}],['InMail_GetLastMessage',{saveSubject:'MAIL_SECOND'}],
    ['InMail_DelMessages',{}],['InMail_Status',{total:'MAIL_FINAL'}],
    ['InMail_DelBox',{name:'Saved'}],['InMail_Close',{}]
  ];
}
function ftp() {
  return [
    ['FTP_Config',{}],['FTP_Create',{}],['FTP_WriteFile',{Value:'initial'}],
    ['FTP_ReadFile',{}],['FTP_FileToList',{}],['FTP_ListToFile',{}],['FTP_GetInfo',{}],
    ['FTP_Copy',{}],['FTP_Move',{FilePath:'out/copy.txt'}],
    ['FTP_Download',{}],['FTP_Upload',{}],['FTP_ReadFile',{FilePath:'uploaded/note.txt',Save:'FTP_COPY'}],
    ['FTP_Delete',{FilePath:'out/moved.txt'}],
    ['FTP_CheckExist',{FilePath:'out/moved.txt',Save:'FTP_DELETED'}],
    ['FTP_Search',{}],['FTP_Close',{}]
  ];
}
function sql(t) {
  return [
    ['SQL_Setup',{}],['SQL_Debug',{}],['SQL_Query',{}],
    ['SQL_InsertRecord',{data:'{"value":"initial"}'}],
    ['SQL_Insert',{data:JSON.stringify([{value:'two'},{value:'three'}])}],
    ['SQL_SelectRecord',{Save:'SQL_ROW'}],
    ['SQL_UpdateRecord',{values:'value=updated'+t}],
    ['SQL_UpdateRecords',{where:'id >= 2',values:'value=bulk'+t}],
    ['SQL_SelectRecords',{Save:'SQL_ROWS'}],
    ['SQL_CountRecords',{Save:'SQL_TOTAL'}],
    ['SQL_DeleteRecord',{}],['SQL_DeleteRecords',{where:'id >= 2'}],
    ['SQL_CountRecords',{Save:'SQL_LEFT'}],['SQL_Close',{}]
  ];
}
async function wait(call,project) {
  const end=Date.now()+200000;
  do {
    const {workers}=await call('bas_worker_status',{project,limit:200,waitMs:1200});
    const pair=workers.filter(w=>w.active && w.phase==='before' && w.blockId===101 && Date.now()-w.lastSeen<45000)
      .sort((a,b)=>a.thread-b.thread);
    if(pair.length>=2) {
      assert.deepEqual(pair.map(w=>w.thread),[1,2]);
      assert.equal(pair[0].pid,pair[1].pid);
      assert.notEqual(pair[0].worker,pair[1].worker);
      for(const w of pair) { assert.equal(w.queued,0); assert.equal(w.fault,null); }
      return pair;
    }
    await delay(200);
  } while(Date.now()<end);
  throw Error('Timed out waiting for two fresh demo workers.');
}
const value=(row,id)=>row.action.fields.find(f=>f.id===id).data;
async function edit(call,project,w,withSql,stress,withFtp,site,mail) {
  const bound={project,worker:w.worker}, t=w.thread, fn=t===1?'BasDemoOne':'BasDemoTwo';
  const original=await call('bas_worker_read',{...bound,id:100});
  assert.equal(original.revision,w.revision);
  assert.equal(Number(value(original,'SetVariableValue')),42);
  const inserts=mail?mailActions(t):withFtp?ftp():withSql?sql(t):[];
  const file='data/output/mcp-dl-result.txt';
  if (site) inserts.unshift(['filesystem_createdir',{Value:'data/output'}],
    ['httpclientdownload',{Value:site+'/pending.txt',File:file}]);
  const edits=[
    {mode:'update',id:100,fields:{SetVariableValue:101*t}},
    {mode:'update',id:210+t,fields:{ReturnValue:111*t}},
    {mode:'before',id:102,action:'executefunction',fields:{FunctionName:t===1?'BasDemoTwo':'BasDemoOne',Save:'CALL_VALUE'}},
    ...inserts.map(([action,fields])=>({mode:'before',id:102,action,fields}))
  ];
  let increments=0;
  if (stress && !mail) {
    const before=(action,fields,body,id=102)=>({mode:'before',id,action,fields,body});
    const add=(name,n)=>({action:'incvariable',fields:{SetVariableName:name,IncVariableValue:n}});
    edits.push(before('get_system_path',{name:'Temp'}),
      before('template',{Template:'worker'+t+' {ok|ok}'}),
      before('setvariable',{SetVariableName:'SKIPS',SetVariableValue:0}),
      before('for',{ForFrom:1,ForTo:3},[
        {action:'goto',fields:{LabelName:'done'}},add('SKIPS',100),
        {action:'label',fields:{Label:'done'}},add('SKIPS',t)
      ]),before('setvariable',{SetVariableName:'SUM',SetVariableValue:0},undefined,100));
    increments=524-edits.length;
    for(let i=0;i<increments;i++) edits.push({...add('SUM',t),id:100,mode:'before'});
  }
  const batch=await call('bas_worker_batch',{...bound,revision:w.revision,edits});
  assert.equal(batch.changes,edits.length);
  assert.equal(new Set(batch.ids).size,edits.length);
  assert.equal(batch.state,'queued');
  assert.equal(batch.worker,w.worker);
  const ids=batch.ids;
  let revision=batch.revision;
  const versions=ids.map(()=>batch.version);
  async function change(index,fields) {
    const id=ids[index];
    const updated=await call('bas_worker_action',{...bound,revision,mode:'update',id,fields});
    assert.equal(updated.id,id);
    assert.equal(updated.blockId,101);
    assert.equal(updated.worker,w.worker);
    assert.notEqual(updated.revision,revision);
    versions[index]=updated.version;
    revision=updated.revision;
    const read=await call('bas_worker_read',{...bound,id});
    assert.equal(read.revision,revision);
    for(const [k,v] of Object.entries(fields)) assert.equal(value(read,k),v);
  }
  await change(2,{FunctionName:fn});
  if (mail) await change(edits.findIndex(a=>a.action==='smtp_send_mail'),{Subject:'Worker'+t});
  if (site) await change(edits.findIndex(a=>a.action==='httpclientdownload'),{Value:site+'/worker-'+t+'.txt'});
  if(withSql) await change(edits.findIndex(a=>a.action==='SQL_InsertRecord'),{data:JSON.stringify({value:'row'+t})});
  if(withFtp) await change(edits.findIndex(a=>a.action==='FTP_WriteFile'),{Value:'worker'+t});
  console.log('PID',w.pid,'thread',t,'edited',ids[2],fn,'expected return',111*t,'changes',ids.length);
  return {...bound,revision,ids,versions,fn,t,pid:w.pid,withSql,withFtp,increments,site,file,mail,
    types:edits.map(e=>e.action||e.mode)};
}
// Test plan transport and XML round trips for every available form. The
// before-101 boundary has already passed in this one-shot demo. These example
// edits must never run. Use the subsequent real call to confirm delivery.
async function layoutIds(call,project,schema) {
  const ids=[];
  let offset=0;
  do {
    const page=await call('bas_worker_schema',{project,view:'catalog',offset,limit:100});
    ids.push(...page.rows.filter(r=>r.canDraft).map(r=>r.id));
    offset=page.nextOffset;
  } while(offset!=null);
  assert.equal(ids.length,schema.drafts.count);
  assert.equal(new Set(ids).size,ids.length);
  assert.ok(ids.length>=524 && ids.length<=schema.maxChanges);
  return ids;
}
// Exercise a full-size, non-executing layout independently from the typed plan.
async function layoutPlan(call,project,w) {
  const ids=await layoutIds(call,project,await call('bas_worker_schema',{project}));
  const t=w.thread,bound={project,worker:w.worker};
  const added=await call('bas_worker_batch',{...bound,revision:w.revision,
    edits:ids.map(action=>({action,mode:'before',id:100,draft:{}}))});
  const draft={color:String(t),favorite:t===1};
  const updated=await call('bas_worker_batch',{...bound,revision:added.revision,
    edits:added.ids.map((id,i)=>({mode:'update',id,draft,comment:'Layout '+t+' '+i}))});
  assert.deepEqual(updated.ids,added.ids);
  assert.equal(updated.draftCount,ids.length);
  console.log('Full layout',w.pid,t,added.ids.length,'inserted and updated');
  return async()=>{
    const end=Date.now()+60000;
    let state;
    do {
      [state]=(await call('bas_worker_status',{...bound,waitMs:500})).workers;
      assert.equal(state.fault,null);
      assert.equal(state.revision,updated.revision);
      if(!state.pending) break;
    } while(state.active && Date.now()<end);
    assert.equal(state.pending,false);
    assert.equal(state.draftCount,ids.length);
    assert.deepEqual(state.applied,[]);
    const output=await call('bas_worker_export',{...bound,revision:updated.revision});
    assert.equal(output.draftCount,ids.length);
    const rows=parseWorkerXml(await readFile(output.project,'utf8')).filter(row=>added.ids.includes(row.id));
    assert.deepEqual(rows.map(row=>row.action),ids);
    assert.deepEqual(rows.map(row=>row.id),added.ids);
    for(const [i,row] of rows.entries()) {
      assert.equal(row.metadata.e,true);
      assert.equal(row.metadata.c,draft.color);
      assert.equal(!!row.metadata.fav,draft.favorite);
      assert.equal(row.comment,'Layout '+t+' '+i);
      assert.equal(row.code,'');
      assert.deepEqual(row.dat.d,[]);
    }
    console.log('Verified',ids.length,'non-executable layout entries in',basename(output.project));
    return output.project;
  };
}

async function catalogPlan(call,project,w) {
  const {examplesForCatalog,changedExample}=await import('./test/worker-examples.mjs');
  const demo=await readFile(new URL('./examples/BAS-MCP-Demo.xml',import.meta.url),'utf8');
  const {examples,templates}=await examplesForCatalog(demo);
  const schema=await call('bas_worker_schema',{project});
  const ordinary=schema.actions.filter(x=>!['return','success','fail'].includes(x));
  const items=examples.filter(x=>ordinary.includes(x.action));
  assert.deepEqual(new Set(items.map(x=>x.action)),new Set(ordinary));
  const t=w.thread,bound={project,worker:w.worker};
  const baseline=await layoutIds(call,project,schema);
  const supported=new Set([...schema.actions,...schema.bodyOnly]);
  const drafts=baseline.filter(action=>!supported.has(action));
  const inserted=await call('bas_worker_batch',{...bound,revision:w.revision,
    edits:[...items.map(x=>({...x,mode:'before',id:101})),
      ...drafts.map(action=>({action,mode:'before',id:101,draft:{},comment:'Pending'}))]});
  assert.equal(inserted.changes,items.length+drafts.length);
  assert.equal(inserted.draftCount,drafts.length);
  const fn=t===1?'BasDemoOne':'BasDemoTwo',comment='batch '+t;
  const next=items.map(item=>changedExample(item,templates,t));
  const edits=items.map(({action},i)=>({
    mode:'update',id:inserted.ids[i],comment,fields:next[i].fields,
    ...(action==='for'?{body:[
      {action:'goto',fields:{LabelName:'end'}},{action:'break'},
      {action:'label',fields:{Label:'end'}},{action:'continue'}
    ]}:{})
  }));
  const layout=drafts.map((action,i)=>({action,id:inserted.ids[items.length+i],comment:'Layout '+t,
    draft:{color:String(t),favorite:t===1}}));
  edits.push(...layout.map(entry=>({...entry,mode:'update'})));
  edits.push({mode:'update',id:100,fields:{SetVariableValue:101*t}},
    {mode:'update',id:210+t,fields:{ReturnValue:t*111}},
    {mode:'before',id:102,action:'executefunction',fields:{FunctionName:t===1?'BasDemoTwo':'BasDemoOne',Save:'CALL_VALUE'}});
  const updated=await call('bas_worker_batch',{...bound,revision:inserted.revision,edits});
  assert.deepEqual(updated.ids.slice(0,inserted.ids.length),inserted.ids);
  for(const sample of [layout[0],layout.at(-1)].filter(Boolean)) {
    const read=await call('bas_worker_read',{...bound,id:sample.id});
    assert.equal(read.action.executable,false);
    assert.deepEqual(read.action.draft,sample.draft);
  }
  const ids=updated.ids.slice(-3);
  const final=await call('bas_worker_action',{...bound,revision:updated.revision,
    mode:'update',id:ids[2],fields:{FunctionName:fn}});
  assert.equal(final.blockId,101);
  assert.equal(final.id,ids[2]);
  console.log('PID',w.pid,'thread',t,'inserted and updated',items.length,'before elapsed boundary, updated return and live call');
  console.log('Changed native fields in',next.filter(n=>n.changed).length,'types, thread',t);
  return {...bound,pid:w.pid,revision:final.revision,ids,t,fn,versions:[updated.version,updated.version,final.version],
    expected:next.map(n=>n.dat),
    layout,staged:items.map(({action},i)=>({id:inserted.ids[i],action,comment}))};
}
async function fixturePlan(call,project,w,mode,site) {
  const ai=mode==='ai',regions=mode==='regions',tasks=mode==='tasks';
  const t=w.thread,bound={project,worker:w.worker},fn=t===1?'BasDemoOne':'BasDemoTwo';
  const uid='[[MAIL_FIRST_UID]]',subject='Worker'+t;
  const address=t===1?'8.8.8.8':'1.1.1.1';
  const other=t===1?'BasDemoTwo':'BasDemoOne';
  const rules=mode==='rules';
  const items=rules?[
    ['executefunction',{FunctionName:fn,Save:'CALL_VALUE'}],['reset',{}],
    ['IdleEmulationResetGeneralSettings',{}],
    ['IdleEmulationSetDebug',{enable:t===1?'false':'true'},{enable:t===1?'true':'false'}],
    ['redirectrequests',{},{newValue:ruleSite+'page/worker-'+t}],
    ['replacerequestcontent',{},{newValue:'input-'+t}],
    ['replaceresponsecontent',{},{newValue:'output-'+t}],
    ['load',{LoadUrl:ruleSite+'start'}],['sleep',{sleepfromto:1600}],
    ['javascript',{Value:'document.title',Save:'PAGE_TITLE'}]
  ]:tasks?[
    ['executefunction',{FunctionName:fn,Save:'CALL_VALUE'}],
    ['asyncfunction_call',{FunctionName:other},{FunctionName:fn}],
    ['asyncfunction_wait',{ThreadId:'[[TASK_ID]]'}],
    ['asyncfunction_result',{ThreadId:'[[TASK_ID]]',Result:'TASK_RESULT',IsSuccess:'TASK_OK'}],
    ['asyncfunction_call',{FunctionName:fn,ResultThreadId:'SLOW_ID'},{FunctionName:'BasDemoSlow'}],
    ['sleep',{sleepfromto:500}],
    ['asyncfunction_stop',{ThreadId:'[[TASK_ID]]'},{ThreadId:'[[SLOW_ID]]'}],
    ['sleep',{sleepfromto:600}],
    ['asyncfunction_result',{ThreadId:'[[SLOW_ID]]',IsSuccess:'STOPPED_OK',IsRunnig:'STOPPED_RUNNING'}],
    ['executefunctioninseveralthreads',{FunctionName:other},{FunctionName:fn}]
  ]:regions?[
    ['executefunction',{FunctionName:fn,Save:'CALL_VALUE'}],
    ['reset',{}],['load',{LoadUrl:site+'/region-'+t}],
    ['timezones_ip_info',{Value:'8.8.4.4',SaveValid:'MARKS',SaveTimezone:'TEMPLATE_RESULT',SaveCountry:'ELEMENT_TAG'},{Value:address}],
    ['timezones_set_timezone_and_geolocation_by_ip',{Value:'8.8.4.4'},{Value:address}],
    ['timezones_set_geolocation',{},t===1?{Latitude:'51.5074',Longitude:'-0.1278'}:{Latitude:'-33.8688',Longitude:'151.2093'}],
    ['user_notification_web_interface_eval',{},{Code:t===1?'performance.mark("BAS_ready")':'performance.mark("BAS_render")'}],
    ['javascript',{Value:'document.title',Save:'PAGE_TITLE'}]
  ]:ai?[
    ['executefunction',{FunctionName:fn,Save:'CALL_VALUE'}],
    ['AiConfig',{endpoint:'http://127.0.0.1:18124/v1',model:'pending'},{model:'demo-'+t}],
    ['AiChat',{prompt:'Pending',saveText:'TEMPLATE_RESULT',saveSuccess:'MARKS'},{prompt:'Test worker '+t}]
  ]:[
    ['executefunction',{FunctionName:fn,Save:'CALL_VALUE'}],
    ['smtp_set_settings',{}],
    ['smtp_send_mail',{Subject:subject,MailBody:'message '+t}],
    ['emailsettings',{Port:14143},{Port:4143}],
    ['emaillength',{Save:'PENDING'},{Save:'MAIL_TOTAL'}],
    ['emailsearchall',{Subject:'Pending'},{Subject:subject}],
    ['emailsearchfirst',{Subject:'Pending'},{Subject:subject}],
    ['emailpull',{Value:'[[PENDING]]'},{Value:uid}],
    ['emailremove',{Value:'[[PENDING]]'},{Value:uid}],
    ['emaillength',{Save:'MAIL_FINAL'}]
  ];
  const edits=[{mode:'update',id:100,fields:{SetVariableValue:101*t}},
    {mode:'update',id:210+t,fields:{ReturnValue:t*111}},
    ...items.map(([action,fields])=>({mode:'before',action,id:102,fields}))];
  const initial=await call('bas_worker_batch',{...bound,revision:w.revision,edits});
  const ids=initial.ids,versions=ids.map(()=>initial.version);
  let revision=initial.revision;
  const changed=[];
  for(const [i,[action,,fields]] of items.entries()) {
    if(!fields) continue;
    const id=ids[i+2];
    const update=await call('bas_worker_action',{...bound,revision,id,mode:'update',fields});
    assert.equal(update.blockId,101);
    assert.equal(update.id,id);
    assert.notEqual(update.revision,revision);
    versions[i+2]=update.version;
    revision=update.revision;
    const read=await call('bas_worker_read',{...bound,id});
    assert.equal(read.revision,revision);
    for(const [k,v] of Object.entries(fields)) assert.equal(String(value(read,k)),String(v),action);
    changed.push({id,action,fields});
  }
  assert.equal(changed.length,rules || tasks || regions?4:ai?2:6);
  console.log(mode,w.pid,t,'inserted and updated',changed.map(x=>x.action));
  return {...bound,pid:w.pid,t,fn,revision,ids,versions,types:edits.map(e=>e.action||e.mode),changed,ai,regions,tasks,rules};
}

async function resourcePlan(call,project,w) {
  const t=w.thread,bound={project,worker:w.worker},fn=t===1?'BasDemoOne':'BasDemoTwo';
  const insert=(action,fields,template)=>({mode:'before',action,id:102,fields,...(template?{template}:{})});
  const acquire=(await call('bas_worker_schema',{project,action:'setvariable'})).templates.find(f=>f.acquireResource);
  assert.ok(acquire);
  const edits=[
    {mode:'update',id:100,fields:{SetVariableValue:101*t}},
    {mode:'update',id:210+t,fields:{ReturnValue:t*111}},
    insert('executefunction',{FunctionName:fn,Save:'CALL_VALUE'}),
    insert('CreateResource',{Name:'QUEUE',Interval:0}),
    insert('ResourceAddElement',{ResourceName:'QUEUE',Data:'First '+t}),
    insert('ResourceAddElement',{ResourceName:'QUEUE',Data:'Second '+t}),
    insert('ResourceToArray',{ResourceName:'QUEUE',Save:'SQL_ROWS'}),
    insert('setvariable',{SetVariableValue:'{{PENDING}}',SetVariableName:'TEMPLATE_RESULT'},acquire.template),
    insert('DeleteCurrentElement',{ResourceName:'PENDING'}),
    insert('ResourceToArray',{ResourceName:'QUEUE',Save:'SQL_ROW'}),
    insert('ResourceReload',{ResourceName:'PENDING'}),
    insert('ResourceToArray',{ResourceName:'QUEUE',Save:'SQL_LEFT'})
  ];
  const batch=await call('bas_worker_batch',{...bound,revision:w.revision,edits});
  const ids=batch.ids,versions=ids.map(()=>batch.version);
  let revision=batch.revision;
  for (const index of [7,8,10]) {
    const change=await call('bas_worker_action',{...bound,revision,id:ids[index],mode:'update',
      fields:index===7?{SetVariableValue:'{{QUEUE}}'}:{ResourceName:'QUEUE'}});
    assert.equal(change.blockId,101);
    revision=change.revision;
    versions[index]=change.version;
  }
  console.log('Resource plan queued',w.pid,t);
  return {...bound,pid:w.pid,t,fn,revision,ids,versions,types:edits.map(e=>e.action||e.mode),resources:true};
}
async function endingPlan(call,project,w) {
  const t=w.thread,bound={project,worker:w.worker},fn=t===1?'BasDemoOne':'BasDemoTwo';
  const initial=await call('bas_worker_batch',{...bound,revision:w.revision,edits:[
    {mode:'update',id:100,fields:{SetVariableValue:101*t}},
    {mode:'update',id:210+t,fields:{ReturnValue:t*111}},
    {mode:'before',id:102,action:'executefunction',fields:{FunctionName:fn,Save:'CALL_VALUE'}}
  ]});
  let revision=initial.revision;
  const send=async edit=>{
    const r=await call('bas_worker_action',{...bound,revision,...edit});
    assert.equal(r.blockId,101);
    revision=r.revision;
    return r;
  };
  if (basename(project).startsWith('demo-results.')) {
    const id=102+t,other=105-t;
    const row=await call('bas_worker_read',{...bound,id});
    assert.ok(row.action.editable && row.action.updateOnly);
    await assert.rejects(send({mode:'update',id,fields:{FailMessage:'Invalid',Check:t!==2}}),/предложенных/);
    const message='Updated result '+t;
    const changed=await send({mode:'update',id,fields:{FailMessage:message}});
    const untouched=await call('bas_worker_read',{...bound,id:other});
    assert.equal(value(untouched,'FailMessage'),t===1?'Value [[COUNT]]':'Before');
    return {...bound,pid:w.pid,t,fn,revision,terminal:'fail',originalMessage:message,ids:[...initial.ids,id],
      versions:[initial.version,initial.version,initial.version,changed.version]};
  }
  await assert.rejects(send({action:'success',mode:'before',id:102}),/Main/);
  const actions=t===1?['fail','success']:['success','fail'];
  for(const action of actions) {
    const schema=await call('bas_worker_schema',{project,action});
    assert.equal(schema.placement,'afterLastMain');
    assert.equal(schema.lastMainId,102);
    const key=action==='success'?'SuccessMessage':'FailMessage';
    const added=await send({mode:'after',id:102,action,fields:{[key]:'Pending'}});
    const message='Demo '+action+' worker '+t;
    const changed=await send({mode:'update',id:added.id,fields:{[key]:message}});
    assert.equal(changed.id,added.id);
    const current=await call('bas_worker_read',{...bound,id:added.id});
    assert.equal(value(current,key),message);
    const result=await call('bas_worker_export',{...bound,revision});
    const row=parseWorkerXml(await readFile(result.project,'utf8')).at(-1);
    assert.equal(row.id,added.id);
    assert.equal(row.action,action);
    assert.equal(row.code,action==='success'?'success("'+message+'")':'fail_user("'+message+'",true)');
    console.log('Verified terminal insert and edit',t,action,added.id,message);
    if (action===actions[0]) await send({mode:'reset',id:added.id});
    else return {...bound,pid:w.pid,t,fn,revision,terminal:action,ids:[...initial.ids,added.id],
      versions:[initial.version,initial.version,initial.version,changed.version]};
  }
}
async function confirm(call,folder,plan,engine) {
  const {project,worker,revision,ids,versions,t,pid,fn,withSql}=plan;
  const end=Date.now()+90000;
  for(;;) {
    const {workers:[state]}=await call('bas_worker_status',{project,worker,waitMs:700});
    assert.equal(state.worker,worker);
    assert.equal(state.pid,pid);
    assert.equal(state.revision,revision);
    assert.equal(state.fault,null,'fault '+JSON.stringify(state.fault)+' at '+state.blockId+' '+plan.types?.[ids.indexOf(state.fault?.id)]);
    // The bridge retains the last 32 acknowledgements. In stress mode,
    // verify every later action and the result of all earlier increments.
    const tail=plan.increments?ids.slice(0,ids.length-plan.increments-1):ids;
    if (!state.pending && tail.every((id,i)=>state.applied.some(r=>r.id===id && r.version===versions[i]))) {
      const file=join(folder,'result-'+pid+'-'+t+'.json');
      const info=await lstat(file).catch(e=>{if(e.code!=='ENOENT') throw e;});
      if(info) {
        assert.ok(info.isFile() && info.size<4096 && info.mtimeMs>=Number(worker.split('-')[2]));
        const report=await readFile(file,'utf8');
        if (report.endsWith('\n')) {
          const r=JSON.parse(report);
          console.log('Recent acknowledgements',state.applied.length,JSON.stringify(r));
          if (plan.terminal) assert.equal(state.phase,'complete');
          assert.equal(Number(r.pid),pid);
          assert.equal(Number(r.thread),t);
          assert.equal(r.COUNT,101*t);
          assert.equal(r.CALL_VALUE,111*t);
          if (plan.resources) {
            assert.deepEqual(r.SQL_ROWS,['First '+t,'Second '+t]);
            assert.ok(r.SQL_ROWS.includes(r.TEMPLATE_RESULT));
            assert.deepEqual(r.SQL_ROW,r.SQL_ROWS.filter(v=>v!==r.TEMPLATE_RESULT));
            assert.deepEqual(r.SQL_LEFT,[]);
          }
          if (plan.cache) {
            if (plan.metrics) {
              assert.equal(r.PAGE_TITLE,'Worker'+t);
              assert.equal(r.ELEMENT_TAG,t===1?'H1':'H2');
              assert.equal(Number(r.MARKS),1);
              assert.equal(r.MCP_PAGE_METRIC,2*t);
              assert.equal(r.MCP_ELEMENT_METRIC,t);
              assert.ok(r.MCP_MASK!=null);
              assert.equal(Buffer.from(r.TEMPLATE_RESULT,'base64').length,256);
            }
            assert.equal(r.CACHED_CSS,'h1{color:#'+String(t).repeat(6)+'}');
            assert.deepEqual(r.CACHE_META,[{status:200,method:'GET'}]);
            assert.deepEqual(r.CACHE_LEFT,[]);
          }
          if(plan.tasks) {
            assert.equal(r.TASK_OK,true);
            assert.equal(Number(r.TASK_RESULT),11*t);
            assert.equal(r.STOPPED_RUNNING,false);
            assert.equal(r.STOPPED_OK,false);
            assert.notEqual(r.TASK_ID,r.SLOW_ID);
            assert.deepEqual(r.TASK_LIST,[r.TASK_ID,r.SLOW_ID]);
          } else if (plan.rules) {
            assert.equal(r.PAGE_TITLE,'worker-'+t+' input-'+t+' output-'+t);
          } else if (plan.regions) {
            assert.equal(r.PAGE_TITLE,'Region '+t);
            assert.ok(r.MARKS);
            assert.match(r.TEMPLATE_RESULT,/^[A-Za-z_]+\/[\w/+_-]+$/);
            assert.match(r.ELEMENT_TAG,/^[a-z]{2}$/i);
          } else if (plan.ai) {
            assert.equal(r.MARKS,true);
            assert.equal(r.TEMPLATE_RESULT,'Local reply '+t);
          } else if(plan.changed) {
            assert.equal(Number(r.MAIL_TOTAL),1);
            assert.deepEqual(r.MAIL_MATCHES,[r.MAIL_FIRST_UID]);
            assert.match(r.MAIL_FIRST_UID,/^[1-9]\d*$/);
            assert.equal(r.MAIL_SUBJECT,'message '+t);
            assert.equal(r.MAIL_READ,r.MAIL_SUBJECT);
            assert.equal(Number(r.MAIL_FINAL),0);
          }
          if (plan.mail) {
            assert.equal(r.MAIL_READ,'Worker'+t);
            assert.equal(r.MAIL_SUBJECT,r.MAIL_READ);
            assert.equal(Number(r.MAIL_TOTAL),1);
            assert.equal(Number(r.MAIL_COUNT),1);
            assert.equal(Number(r.MAIL_COPY_COUNT),1);
            assert.equal(Number(r.MAIL_MOVED),2);
            assert.ok(['MOVE','COPY+DELETE'].includes(r.mailMove));
            assert.equal(Number(r.MAIL_FINAL),0);
            assert.equal(String(r.MAIL_FIRST_UID),String(r.MAIL_LAST_UID));
            assert.deepEqual(r.MAIL_MATCHES.map(String),[String(r.MAIL_FIRST_UID)]);
            assert.match(JSON.stringify(r.MAIL_FLAGS),/Flagged/i);
          }
          if (plan.withFtp) {
            assert.equal(r.FTP_TEXT,'worker'+t);
            assert.equal(r.FTP_COPY,r.FTP_TEXT);
            assert.equal(r.FTP_EXISTS,true);
            assert.equal(r.FTP_DELETED,false);
            assert.equal(Number(r.FTP_SIZE),r.FTP_TEXT.length);
            assert.deepEqual(r.FTP_LIST,[r.FTP_TEXT]);
            assert.deepEqual(r.FTP_FILES.map(v=>basename(v)).sort(),['list.txt','note.txt']);
          }
          if (plan.increments) {
            assert.equal(r.SUM,plan.increments*t);
            assert.equal(r.SKIPS,3*t);
            assert.equal(r.TEMPLATE_RESULT,'worker'+t+' ok');
            assert.equal(r.pathFound,true);
          }
          if(withSql) {
            assert.equal(Number(r.SQL_ID),1);
            assert.equal(r.SQL_ROW.value,'row'+t);
            assert.deepEqual(r.SQL_ROWS.map(o=>o.value),['updated'+t,'bulk'+t,'bulk'+t]);
            assert.equal(Number(r.SQL_TOTAL),3);
            assert.equal(Number(r.SQL_LEFT),0);
          }
          break;
        }
      }
    }
    if (!state.active || Date.now()>end) throw Error('Missing demo report, thread '+t+' after '+
      state.applied.map(a=>plan.types?.[ids.indexOf(a.id)] || a.id).join(', '));
    await delay(180);
  }
  const output=await call('bas_worker_export',{project,worker,revision});
  const rows=parseWorkerXml(await readFile(output.project,'utf8'));
  assert.equal(output.changes,ids.length+(plan.staged?.length || 0)+(plan.layout?.length || 0));
  if(plan.staged) {
    const {workers:[status]}=await call('bas_worker_status',{project,worker});
    assert.equal(status.draftCount,plan.layout.length);
    assert.equal(output.draftCount,plan.layout.length);
    const all=rows.filter(r=>!r.parentId && r.id!==101 && r.at<rows.find(b=>b.id===101).at);
    const staged=all.slice(0,plan.staged.length);
    const layout=all.slice(plan.staged.length);
    assert.deepEqual(layout.map(r=>({action:r.action,id:r.id,comment:r.comment,
      draft:{color:r.metadata.c,favorite:!!r.metadata.fav}})),plan.layout);
    for(const row of layout) {
      assert.equal(row.metadata.e,true);
      assert.equal(row.code,'');
      assert.deepEqual(row.dat.d,[]);
      assert.ok(!status.applied.some(x=>x.id===row.id));
    }
    console.log('Verified layout only',t,layout.length,'distinct drafts without executable payloads');
    assert.deepEqual(staged.map(({id,action,comment})=>({id,action,comment})),plan.staged);
    for (const [i,row] of staged.entries()) {
      assert.deepEqual(row.dat.d,plan.expected[i].d,row.action+' fields');
      assert.deepEqual(row.dat.p,plan.expected[i].p,row.action+' selector');
    }
    for (const action of ['goto','break','label','continue']) assert.ok(rows.some(r=>r.parentId && r.action===action));
    const inserted=staged.find(r=>r.action==='SQL_InsertRecord');
    assert.equal(inserted.dat.d.find(f=>f.id==='data').data,JSON.stringify({value:'row'+t}));
    console.log('Export checked',t,'all staged IDs, types, thread-specific comments and four nested controls');
  }
  const exportedIds=new Set(rows.map(r=>r.id));
  assert.ok(ids.every(id=>exportedIds.has(id)));
  if (plan.originalMessage) {
    const row=rows.find(r=>r.id===102+t);
    assert.equal(row.code,'fail_user("'+plan.originalMessage+'",'+(t===2)+')');
    assert.equal(row.dat.d.find(d=>d.id==='Check').data,t===2);
    assert.equal(row.dat.d.find(d=>d.id==='FailMessage').data,plan.originalMessage);
    console.log('Verified original result and restart flag',t,row.id,plan.originalMessage);
  }
  if (plan.changed) {
    for(const {id,action,fields} of plan.changed) {
      const row=rows.find(r=>r.id===id);
      assert.equal(row.action,action);
      for(const [key,v] of Object.entries(fields)) assert.equal(String(row.dat.d.find(d=>d.id===key).data),String(v));
    }
  }
  if (plan.resources) {
    for (const i of [7,8,10]) {
      const row=rows.find(r=>r.id===ids[i]);
      assert.equal(row.action,plan.types[i]);
      const input=row.dat.d.find(d=>d.id===(i===7?'SetVariableValue':'ResourceName'));
      assert.equal(input.data,i===7?'{{QUEUE}}':'QUEUE');
      assert.equal(input.type,i===7?'constr':'var');
    }
    console.log('Verified acquisition, deletion, reload and native controls',t);
  }
  if(plan.metrics) {
    for (const [action,fields] of Object.entries(plan.changes)) {
      const row=rows.find(r=>r.id===ids[plan.types.indexOf(action)]);
      assert.equal(row.action,action);
      for (const [name,value] of Object.entries(fields)) {
        if (name==='Selector') assert.equal(row.dat.p.css,'>CSS>'+value);
        else assert.equal(row.dat.d.find(f=>f.id===name).data,value,action+' '+name);
      }
    }
    console.log('Verified edited native fields in browser export for thread',t);
  }
  if (plan.site) {
    const data=rows.find(r=>r.action==='httpclientdownload').dat.d;
    assert.equal(data.find(f=>f.id==='Value').data,plan.site+'/worker-'+t+'.txt');
    assert.equal(data.find(f=>f.id==='File').data,plan.file);
    const actual='data/output/mcp-dl-'+pid+'-'+t+'-result.txt';
    const downloaded=await readFile(join(engine,actual),'utf8');
    assert.equal(downloaded,'download-'+t);
    console.log('Verified HTTP file',actual,downloaded);
  }
  if (plan.increments) {
    assert.equal(rows.filter(r=>r.action==='goto').length,1);
    assert.equal(rows.filter(r=>r.action==='label').length,1);
  }
  const row=rows.find(r=>r.id===ids[2]);
  assert.equal(row.action,'executefunction');
  assert.equal(row.dat.d.find(f=>f.id==='FunctionName').data,fn);
  assert.equal(rows.find(r=>r.id===210+t).code,'_function_return('+(111*t)+')');
  if (withSql) assert.deepEqual(rows.filter(r=>r.action.startsWith('SQL_')).map(r=>r.action),sql(t).map(([k])=>k));
  if (plan.withFtp) assert.deepEqual(rows.filter(r=>r.action.startsWith('FTP_')).map(r=>r.action),ftp().map(([k])=>k));
  if (plan.mail) assert.deepEqual(rows.filter(r=>/^(smtp_|InMail_)/.test(r.action)).map(r=>r.action),mailActions(t).map(([k])=>k));
  return output.project;
}
async function verify(file,withSql,catalog,withFtp,site,mail=false,cache=false,ending=false) {
  const project=resolve(file),folder=dirname(project),dist=join(folder,name(folder));
  assert.equal(dirname(folder).toLowerCase(),resolve(lab).toLowerCase());
  assert.match(basename(folder),/^exe-[0-9a-f]{8}$/);
  assert.match(basename(project),/^demo(?:-full|-suite|-metrics|-results|-legacy|-tasks)?\.mcp-workers-[0-9a-f]{10}\.xml$/);
  const results=basename(project).startsWith('demo-results.');
  assert.equal(ending==='original',results,'Use verify-original exclusively with --results.');
  const tasks=basename(project).startsWith('demo-tasks.');
  if(ending==='tasks') assert.ok(tasks,'Use --tasks for the dispatcher check.');
  const legacy=tasks || basename(project).startsWith('demo-legacy.');
  if(['legacy','ai','regions'].includes(ending)) assert.ok(legacy,'Prepare a new --legacy package.');
  const metrics=legacy || results || basename(project).startsWith('demo-metrics.');
  const suite=metrics || basename(project).startsWith('demo-suite.');
  const full=suite || basename(project).startsWith('demo-full.');
  if (mail || cache) assert.ok(suite,'Prepare a new --suite package for local mail or cache.');
  const input=join(folder,tasks?'demo-tasks.xml':legacy?'demo-legacy.xml':results?'demo-results.xml':metrics?'demo-metrics.xml':suite?'demo-suite.xml':full?'demo-full.xml':'demo.xml');
  for(const path of [project,dist,input,join(dist,'data','project.xml')])
    assert.equal((await realpath(path)).toLowerCase(),path.toLowerCase());
  const expected=await readFile(input,'utf8');
  const stress=expected.includes('pathFound:typeof VAR_RECEIVED_PATH');
  const copy=await readFile(project);
  const ftpEnabled=expected.includes('FTP_TEXT:typeof VAR_FTP_TEXT');
  if (withFtp) assert.ok(ftpEnabled,'Use prepare --ftp or pack --ftp first.');
  assert.equal(hash(await example(folder,stress,ftpEnabled,full,suite,metrics,results,legacy,tasks)),hash(expected));
  assert.equal(hash(await readFile(join(dist,'data','project.xml'))),hash(copy));
  await checkDemoEngine(dist,copy);
  await withClient(call=>withClient(async second=>{
    const [a,b]=await wait(call,project);
    const engine=await checkDemoEngine(dist,copy,a.pid);
    console.log('Launcher log matches PID',a.pid,'project SHA-256',hash(copy));
    if(ending==='layout') {
      const first=await layoutPlan(call,project,a);
      assert.equal((await second('bas_worker_read',{project,worker:b.worker,id:100})).revision,b.revision);
      const other=await layoutPlan(second,project,b);
      await assert.rejects(second('bas_worker_action',{project,worker:b.worker,revision:a.revision,
        mode:'before',id:100,draft:{},action:'log'}),/Версия потока/);
      const paths=await Promise.all([first(),other()]);
      assert.notEqual(paths[0],paths[1]);
      return;
    }
    const apply=['ai','legacy','regions','tasks','rules'].includes(ending)?(client,path,w)=>fixturePlan(client,path,w,ending,site):
      ending==='resources'?resourcePlan:ending?endingPlan:catalog?catalogPlan:cache?cachePlan:edit;
    const first=await apply(call,project,a,withSql,stress,withFtp,site,mail,metrics);
    const untouched=await second('bas_worker_read',{project,worker:b.worker,id:100});
    assert.equal(untouched.revision,b.revision);
    assert.equal(Number(value(untouched,'SetVariableValue')),42);
    await assert.rejects(second('bas_worker_action',{project,worker:a.worker,revision:a.revision,
      mode:'update',id:100,fields:{SetVariableValue:999}}),/Версия потока/);
    const other=await apply(second,project,b,withSql,stress,withFtp,site,mail,metrics);
    const exports=await Promise.all([confirm(call,folder,first,engine),confirm(second,folder,other,engine)]);
    assert.notEqual(exports[0],exports[1]);
    if(ending==='tasks') {
      const reports=await Promise.all([1,2].map(async t=>JSON.parse(await readFile(join(folder,'result-'+a.pid+'-'+t+'.json'),'utf8'))));
      assert.equal(new Set(reports.flatMap(r=>r.TASK_LIST)).size,4);
      const status=await call('bas_worker_status',{project,limit:200});
      const children=status.workers.filter(w=>w.pid===a.pid && w.thread>2);
      assert.ok(children.length>=2,'Missing child worker reports');
      for(const child of children) {
        assert.equal(child.fault,null);
        assert.equal(child.applied.length,0);
        assert.ok(![100,101,102].includes(child.blockId),'A child entered Main');
      }
      console.log('Verified isolated child workers',children.length);
    }
  }));
  assert.equal(hash(await readFile(project)),hash(copy));
  assert.equal(await readFile(input,'utf8'),expected);
  if (ending==='layout') console.log('PASS. Two plans received. Layout only, no action executed.');
  else if (!site) console.log('PASS. Same process, independent changes, stale revision rejected, two reports and native exports.');
}
async function verifyRules(file) {
  const seen=[];
  const server=createServer(async (req,res)=>{
    res.setHeader('Cache-Control','no-store');
    const page=/^\/bas-mcp\/page\/(worker-[12])$/.exec(req.url);
    if(page) {
      seen.push(page[1]);
      res.setHeader('Content-Type','text/html');
      res.end('<!doctype html><title>wait</title><script>Promise.all(['+
        'fetch("/bas-mcp/input",{method:"POST",body:"original"}),fetch("/bas-mcp/output")'+
        ']).then(rs=>Promise.all(rs.map(r=>r.text()))).then(xs=>document.title="'+page[1]+' "+xs.join(" "))</script>');
    } else if(req.url==='/bas-mcp/input' && req.method==='POST') {
      let body='';
      for await(const part of req) if(body.length<64) body+=part;
      res.setHeader('Content-Type','text/plain');
      if(!/^input-[12]$/.test(body)) return res.end('unexpected');
      seen.push(body);
      res.end(body);
    } else if(req.url==='/bas-mcp/output') {
      res.setHeader('Content-Type','text/plain');
      res.end('original');
    } else {res.writeHead(404);res.end();}
  });
  await new Promise((ok,fail)=>{server.once('error',fail);server.listen(Number(new URL(ruleSite).port),'127.0.0.1',ok);});
  try {
    await verify(file,false,false,false,ruleSite,false,false,'rules');
    assert.deepEqual(seen.sort(),['input-1','input-2','worker-1','worker-2']);
    console.log('PASS. Browser redirect, fixture request and response, two independent workers and exports.');
  } finally {server.close();}
}

async function verifyRegions(file) {
  const seen=new Set();
  const server=createServer((req,res)=>{
    const hit=/^\/region-([12])$/.exec(req.url);
    if(!hit) {res.writeHead(404);res.end();return;}
    seen.add(hit[1]);
    res.setHeader('Content-Type','text/html');
    res.end('<!doctype html><title>Region '+hit[1]+'</title>');
  });
  await new Promise((ok,fail)=>{server.once('error',fail);server.listen(0,'127.0.0.1',ok);});
  try {
    await verify(file,false,false,false,'http://127.0.0.1:'+server.address().port,false,false,'regions');
    assert.deepEqual([...seen].sort(),['1','2']);
    console.log('PASS. Local regional controls, independent browser pages and separate exports.');
  } finally {server.close();}
}

async function verifyAi(file) {
  const seen=[];
  const server=createServer(async (req,res)=>{
    try {
      assert.equal(req.method,'POST');
      assert.equal(req.url,'/v1/chat/completions');
      let body='';
      for await(const part of req) {
        body+=part;
        assert.ok(body.length<16384);
      }
      const {model,messages,tools}=JSON.parse(body);
      const t=Number(/^demo-([12])$/.exec(model)?.[1]);
      assert.ok(t && !tools);
      assert.equal(messages.length,1);
      assert.equal(messages[0].role,'user');
      assert.equal(messages[0].content,'Test worker '+t);
      seen.push(t);
      res.setHeader('Content-Type','application/json');
      res.end(JSON.stringify({id:'local-'+t,model,object:'chat.completion',choices:[
        {index:0,finish_reason:'stop',message:{role:'assistant',content:'Local reply '+t}}
      ]}));
    } catch {res.writeHead(400);res.end();}
  });
  await new Promise((ok,fail)=>{server.once('error',fail);server.listen(18124,'127.0.0.1',ok);});
  try {
    await verify(file,false,false,false,undefined,false,false,'ai');
    assert.deepEqual(seen.sort(),[1,2]);
  } finally {server.close();}
}

async function cachePlan(call,project,w,withSql,stress,withFtp,site,mail,metrics) {
  const t=w.thread,bound={project,worker:w.worker},fn=t===1?'BasDemoOne':'BasDemoTwo';
  const add=(action,fields={})=>({mode:'before',action,id:102,fields});
  const fps=/^demo-(legacy|tasks)\./.test(basename(project));
  const stem='data/output/mcp-qa-'+w.pid+'-'+t, input=stem+'.txt',sample=stem+'/mcp-sample-'+t+'.txt';
  const edits=[{mode:'update',id:100,fields:{SetVariableValue:101*t}},
    {mode:'update',id:210+t,fields:{ReturnValue:t*111}},
    add('executefunction',{FunctionName:fn,Save:'CALL_VALUE'}),add('reset'),
    ...(fps?[add('browsersettings',{MaxFPS:15})]:[]),
    add('timezones_set_timezone',{TimezoneName:t===1?'UTC':'Europe/Paris'}),
    add('cachemaskallow',{Value:'*.css',limit:10,...(metrics?{Save:'MCP_MASK'}:{})}),
    ...(metrics?[add('onloadjavascript')]:[]),
    add('load',{LoadUrl:site+'/page-'+t}),add('getallcache'),add('getfromcache',{Value:'*app.css'}),
    ...(metrics?[add('javascript',{Value:'document.readyState',Save:'PAGE_TITLE'}),
      add('script',{Selector:'body',ScriptValue:'self.nodeName',SaveScript:'ELEMENT_TAG'}),
      add('browserjavascript',{Code:'[[MCP_PAGE_METRIC]] = document.images.length;'}),
      add('browserscript',{Selector:'body',Code:'[[MCP_ELEMENT_METRIC]] = self.tagName.length;'}),
      add('javascript',{Value:'performance.getEntriesByName("BAS_render").length',Save:'MARKS'}),
      add('disablerules'),add('filesystem_createdir'),add('filesystem_writefile',{File:input,Value:'BAS sample '+t}),
      add('filesystem_copyfile',{Value:input,ValueDest:sample}),
      add('openfile'),add('clickelement',{Selector:'#choose'}),
      add('dragfile'),add('dropelement',{Selector:'#drop'}),
      add('sleep',{sleepfromto:650}),
      add('Checksum_RSAEncrypt',{key:samplePem,data:'Pending',Save:'TEMPLATE_RESULT'})]:[]),
    add('cleardata'),...(metrics?[add('load',{LoadUrl:site+'/control-'+t})]:[]),
    add('getallcache',{Save:'CACHE_LEFT'})];
  const batch=await call('bas_worker_batch',{...bound,revision:w.revision,edits});
  const ids=batch.ids,versions=ids.map(()=>batch.version);
  const changes={getfromcache:{Value:'*mcp-'+t+'.css'},...(metrics?{
    ...(fps?{browsersettings:{MaxFPS:String(t*30)}}:{}),
    onloadjavascript:{Value:'performance.mark("BAS_render")'},
    javascript:{Value:'document.title'},script:{Selector:'h'+t,ScriptValue:'self.tagName'},
    browserjavascript:{Code:'[[MCP_PAGE_METRIC]] = document.links.length;'},
    browserscript:{Selector:'h'+t,Code:'[[MCP_ELEMENT_METRIC]] = self.childElementCount;'},
    disablerules:{ids:'[[MCP_MASK]]'},openfile:{Value:sample},dragfile:{Value:sample},
    Checksum_RSAEncrypt:{data:'Test '+t}
  }:{})};
  let revision=batch.revision;
  for (const [action,fields] of Object.entries(changes)) {
    const i=edits.findIndex(e=>e.action===action);
    const change=await call('bas_worker_action',{...bound,revision,id:ids[i],mode:'update',fields});
    versions[i]=change.version;
    revision=change.revision;
    assert.equal(change.id,ids[i]);
    assert.equal(change.blockId,101);
  }
  console.log('Cache plan queued',w.pid,t,Object.keys(changes));
  return {...bound,revision,ids,versions,fn,t,pid:w.pid,types:edits.map(e=>e.action||e.mode),cache:true,metrics,changes};
}
async function verifyCache(file) {
  const requested=new Set(),events=new Set(),afterRelease=new Set();
  const server=createServer((req,res)=>{
    const page=/^\/page-([12])$/.exec(req.url);
    const css=/^\/mcp-([12])\.css$/.exec(req.url);
    const control=/^\/control-([12])(\.css)?$/.exec(req.url);
    if (control) {
      if(control[2]) {
        afterRelease.add(control[1]);
        res.setHeader('Content-Type','text/css');
        res.end('body{color:navy}');
      } else {
        res.setHeader('Content-Type','text/html');
        res.end('<!doctype html><link rel="stylesheet" href="/control-'+control[1]+'.css">Control');
      }
      return;
    }
    if (/^\/(choose|drop)-[12]$/.test(req.url)) {
      events.add(req.url);
      res.writeHead(204);res.end();return;
    }
    if(page) {
      res.setHeader('Content-Type','text/html');
      const t=Number(page[1]);
      res.end('<!doctype html><title>Worker'+t+'</title><link rel="stylesheet" href="/mcp-'+t+'.css">'+
        '<h'+t+'>'+'<span>Test</span>'.repeat(t)+'</h'+t+'>'+'<a href="#test">Link</a>'.repeat(t*2)+
        '<input type="file" id="choose"><div id="drop" style="height:180px;background:silver">Drop here</div>'+
        '<script>function check(kind,file){if(file && file.name==="mcp-sample-'+t+'.txt")'+
        'file.text().then(text=>{if(text==="BAS sample '+t+'\\r\\n") fetch("/"+kind+"-'+t+'")})}'+
        'document.querySelector("#choose").onchange=e=>check("choose",e.target.files[0]);'+
        'const box=document.querySelector("#drop");box.ondragover=e=>e.preventDefault();'+
        'box.ondrop=e=>{e.preventDefault();check("drop",e.dataTransfer.files[0])};</script>');
    } else if(css) {
      requested.add(css[1]);
      res.setHeader('Content-Type','text/css');
      res.end('h1{color:#'+css[1].repeat(6)+'}');
    } else {res.writeHead(404);res.end();}
  });
  await new Promise((ok,fail)=>{server.once('error',fail);server.listen(0,'127.0.0.1',ok);});
  try {
    await verify(file,false,false,false,'http://127.0.0.1:'+server.address().port,false,true);
    assert.deepEqual([...requested].sort(),['1','2']);
    if (/^demo-(metrics|legacy|tasks)\./.test(basename(file))) {
      assert.deepEqual([...afterRelease].sort(),['1','2']);
      console.log('Local file events', [...events].sort());
      assert.deepEqual([...events].sort(),['/choose-1','/choose-2','/drop-1','/drop-2']);
    }
    console.log('PASS. Both workers loaded their own stylesheets, returned GET 200 and cleared their cache.');
  } finally {server.close();}
}
async function verifyDownloads(file,withFtp) {
  const requests=[];
  const server=createServer((req,res)=>{
    requests.push(req.url);
    const thread=/^\/worker-([12])\.txt$/.exec(req.url)?.[1];
    if (!thread || req.method!=='GET') {res.writeHead(404);res.end();return;}
    res.setHeader('Content-Type','text/plain');
    res.end('download-'+thread);
  });
  await new Promise((ready,reject)=>{
    server.once('error',reject);
    server.listen(0,'127.0.0.1',ready);
  });
  try {
    await verify(file,false,false,withFtp,'http://127.0.0.1:'+server.address().port);
    assert.deepEqual(requests.sort(),['/worker-1.txt','/worker-2.txt']);
    console.log('PASS. Verified exactly two worker-specific GETs. No request reached the initial URL.');
  } finally {server.close();}
}
if(process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
const [mode,file]=process.argv.slice(2);
if(['prepare','pack'].includes(mode) && file==='--tasks') await prepare(true,mode==='pack',true,true,true,true,false,true,true);
else if(['prepare','pack'].includes(mode) && file==='--legacy') await prepare(true,mode==='pack',true,true,true,true,false,true);
else if(['prepare','pack'].includes(mode) && file==='--results') await prepare(true,mode==='pack',true,true,true,true,true);
else if(['prepare','pack'].includes(mode) && (!file || ['--stress','--ftp','--full','--suite','--metrics'].includes(file)))
  await prepare(!!file,mode==='pack',['--ftp','--full','--suite','--metrics'].includes(file),
    ['--full','--suite','--metrics'].includes(file),['--suite','--metrics'].includes(file),file==='--metrics');
else if(file && mode==='verify-tasks') await verify(file,false,false,false,undefined,false,false,'tasks');
else if(file && mode==='verify-layout') await verify(file,false,false,false,null,false,false,'layout');
else if(file && mode==='verify-rules') await verifyRules(file);
else if(file && mode==='verify-regions') await verifyRegions(file);
else if(file && mode==='verify-ai') await verifyAi(file);
else if(file && mode==='verify-legacy') await verify(file,false,false,false,undefined,false,false,'legacy');
else if(file && mode==='verify-mail') await verify(file,false,false,false,undefined,true);
else if(file && mode==='verify-cache') await verifyCache(file);
else if(file && mode==='verify-end') await verify(file,false,false,false,undefined,false,false,true);
else if(file && mode==='verify-resources') await verify(file,false,false,false,undefined,false,false,'resources');
else if(file && mode==='verify-original') await verify(file,false,false,false,undefined,false,false,'original');
else if(mode==='database' && !file) await databaseExample();
else if(file && ['verify-ftp','verify-http'].includes(mode)) await verifyDownloads(file,mode==='verify-ftp');
else if(file && ['verify','verify-functions','verify-catalog'].includes(mode))
  await verify(file,mode==='verify',mode==='verify-catalog',false);
else throw Error('Use prepare or pack [--stress|--ftp|--full|--suite|--metrics|--results|--legacy|--tasks], database, verify, verify-end, verify-resources, verify-original, verify-cache, verify-mail, verify-legacy, verify-ai, verify-rules, verify-regions, verify-tasks, verify-http, verify-ftp, verify-layout, verify-catalog or verify-functions <prepared.xml>.');
if(mode.startsWith('verify')) await markDemo(dirname(file),'verified');
}
