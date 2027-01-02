// Isolated demo only. "prepare" supplies Studio input. "pack" assembles a
// local NoProtection folder using the installed, unchanged BAS launcher.
// Only "start" launches the separately prepared, local demo on a private desktop.
import {launchBackground} from './background-desktop.mjs';
import {markDemo,maintain} from './session-storage.mjs';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {lstat,mkdir,readFile,realpath,writeFile,cp,readdir} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {basename,dirname,join,resolve} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {fileURLToPath} from 'node:url';
import {withClient} from './client.mjs';
import {runtime} from './connection.mjs';
import {compileWorkerBlock} from './worker-forms.mjs';
import {exportWorkerXml,parseWorkerXml} from './worker-xml.mjs';

const lab=fileURLToPath(new URL('./.lab/',import.meta.url));
const posix=s=>s.replaceAll('\\','/');
const sourcePath=folder=>join(folder,'demo.xml');
const resultName=(folder,pid,thread)=>join(folder,'result-'+pid+'-'+thread+'.json');
const demoName=folder=>'McpLab'+basename(folder).slice(4);
const digest=data=>createHash('sha256').update(data).digest('hex');
const launcherHashes=new Map([
  ['31.3.4','518d700b6d0ed631a81c49e04f424cfd3045b3321d9872741d0194a5f190c481'],
  ['31.5.0','9e1f2d00c2c86e75998b4963d5e12c04d67cfbd2bcc6c6fb5adae80fd0c9dd99']
]);
function expectedLauncher(xml){
  const versions=[...xml.toString('utf8').matchAll(/<EngineVersion>([\d.]+)<\/EngineVersion>/g)];
  assert.equal(versions.length,1);
  const hash=launcherHashes.get(versions[0][1]);
  assert.ok(hash,'No reviewed demo launcher for this BAS version.');
  return hash;
}

export async function localPackage(folder,build) {
  const root=await runtime();
  const bytes=await readFile(build);
  const launcherHash=expectedLauncher(bytes);
  assert.equal(launcherHashes.get(basename(root)),launcherHash,'The launcher and project BAS versions must match.');
  const name=demoName(folder),dist=join(folder,name);
  const source=join(root,'RemoteExecuteScript');
  const original=join(source,'RemoteExecuteScript.exe');
  assert.equal(digest(await readFile(original)),launcherHash,'Unexpected launcher version.');
  await markDemo(folder,'packing');
  await mkdir(dist);
  const entry=join(dist,name+'.exe');
  await cp(original,entry,{force:false,errorOnExist:true});
  for (const asset of ['bearer','iconengines','imageformats','platforms','translations',
    'D3Dcompiler_47.dll','libeay32.dll','libEGL.dll','libGLESV2.dll','msvcp120.dll','msvcr120.dll',
    'opengl32sw.dll','Qt5Core.dll','Qt5Gui.dll','Qt5Network.dll','Qt5Svg.dll','Qt5Widgets.dll',
    'RemoteExecuteScriptSilent.exe','ssleay32.dll']) {
    await cp(join(source,asset),join(dist,asset),{recursive:true,force:false,errorOnExist:true,
      filter:async file=>{
        assert.ok(!(await lstat(file)).isSymbolicLink(),'Unexpected linked runtime asset');
        return true;
      }});
  }
  const data=join(dist,'data');
  await mkdir(data);
  await writeFile(join(data,'remote_settings.ini'),'KeepVersionNumber=5\r\n',{flag:'wx'});
  await writeFile(join(data,'project.xml'),bytes,{flag:'wx'});
  assert.equal(digest(await readFile(entry)),launcherHash);
  await markDemo(folder,'packed');
  await maintain();
  console.log('The first start downloads the BAS engine. Use this command for a private desktop:');
  console.log('node worker-exe-check.mjs start "'+basename(folder)+'"');
  console.log('Project SHA-256',digest(bytes));
}

export async function startDemo(name) {
  assert.match(name,/^exe-[0-9a-f]{8}$/);
  const root=await realpath(lab),folder=join(root,name);
  const dist=join(folder,demoName(folder)),exe=join(dist,demoName(folder)+'.exe');
  for (const path of [folder,dist,exe,join(folder,'build.xml'),join(dist,'data','project.xml')])
    assert.equal((await realpath(path)).toLowerCase(),path.toLowerCase(),'Unexpected demo link');
  assert.equal(digest(await readFile(exe)),expectedLauncher(await readFile(join(folder,'build.xml'))),'Unexpected demo launcher');
  assert.ok((await readFile(join(folder,'build.xml'))).equals(await readFile(join(dist,'data','project.xml'))),
    'Unexpected demo project');
  await markDemo(folder,'started');
  const app=await launchBackground('demo',{cwd:dist});
  app.unref();
  console.log('Background demo PID',app.pid);
  return app.pid;
}

function localActions(thread,pid) {
  const suffix=pid?pid+'-'+thread:String(thread);
  const input='data/output/run'+suffix+'.txt',prefix='data/output/mcp-run'+suffix+'/mcp-';
  return [
    ['CreateResource',{Name:'DEMO'}],
    ['ResourceAddElement',{ResourceName:'DEMO',Data:'compiled-'+thread}],
    ['ResourceToArray',{ResourceName:'DEMO',Save:'STAGED'}],
    ['ArrayToResource',{ResourceName:'DEMO',Variable:'STAGED'}],
    ['ResourceToArray',{ResourceName:'DEMO',Save:'ITEMS'}],
    ['filesystem_createdir',{Value:'data/output'}],
    ['filesystem_writefile',{File:input,Value:'thread '+thread}],
    ['filesystem_copyfile',{Value:input,ValueDest:prefix+'copy.txt'}],
    ['filesystem_movefile',{Value:prefix+'copy.txt',ValueDest:prefix+'result.txt'}],
    ...(pid?[
      ['setvariable',{SetVariableName:'VISITS',SetVariableValue:0}],
      ['for',{ForFrom:1,ForTo:4},[
        {action:'incvariable',fields:{SetVariableName:'VISITS',IncVariableValue:1}},
        {action:thread===1?'break':'continue'},
        {action:'incvariable',fields:{SetVariableName:'VISITS',IncVariableValue:100}}
      ]]
    ]:[])
  ];
}

async function fixture(folder,stress=false,local=true,loops=true) {
  const demo=await readFile(new URL('./examples/BAS-MCP-Demo.xml',import.meta.url),'utf8');
  assert.equal(parseWorkerXml(demo)[0].code,'VAR_COUNT=42;');
  const prefix=JSON.stringify(posix(join(folder,'result-')));
  const reporter=[
    'section_start("", 102)!',
    'native("filesystem","writefile",JSON.stringify({',
    ' path:'+prefix+'+_get_application_process_id()+"-"+thread_number()+".json",',
    ' value:JSON.stringify({pid:_get_application_process_id(),thread:thread_number(),',
    ' count:VAR_COUNT,label:typeof VAR_LABEL==="undefined"?null:VAR_LABEL,',
    ' column:typeof VAR_COLUMN==="undefined"?null:VAR_COLUMN,',
    ' synced:typeof VAR_SYNCED==="undefined"?null:VAR_SYNCED,',
    ...(local?[
      ' localItems:typeof VAR_ITEMS==="undefined"?null:VAR_ITEMS,',
      ...(loops?[
        ' visits:typeof VAR_VISITS==="undefined"?null:VAR_VISITS,',
        ' moved:typeof VAR_VISITS==="undefined"?null:native("filesystem","readfile",JSON.stringify({value:"data/output/mcp-run"+_get_application_process_id()+"-"+thread_number()+"/mcp-result.txt",base64:false,from:0,to:0})),'
      ]:[' moved:native("filesystem","readfile",JSON.stringify({value:"data/output/mcp-run"+thread_number()+"/mcp-result.txt",base64:false,from:0,to:0})),'])
    ]:[]),
    ...(stress?[' batchTotal:typeof VAR_BATCH_TOTAL==="undefined"?null:VAR_BATCH_TOTAL,']:[]),
    ' position:typeof VAR_POS==="undefined"?null:VAR_POS})+"\\n",',
    ' base64:false,append:false}));',
    'sleep(3500)!',
    'section_end()!'
  ].join('\n');
  const name=demoName(folder);
  const base=demo.replace('section(1,1,1','section(2,1,1')
    .replace('<ScriptName></ScriptName>','<ScriptName>'+name+'</ScriptName>')
    .replace('<ScriptVersion></ScriptVersion>','<ScriptVersion>1.0.0</ScriptVersion>')
    .replace('<CopySilent>false</CopySilent>','<CopySilent>true</CopySilent>')
    .replace(/&quot;(Excel|Checksum|Archive)&quot;: false/g,'&quot;$1&quot;: true')
    .replace('})!]]></Script>',()=>reporter+'\n})!]]></Script>');
  assert.ok(base.includes('section(2,1,1'));
  const xml=exportWorkerXml(base,[{mode:'before',anchor:100,id:101,
    ...compileWorkerBlock('sleep',{sleepfromto:45000})}]);
  assert.deepEqual(parseWorkerXml(xml).map(r=>[r.id,r.action]),[[101,'sleep'],[100,'setvariable'],[102,'raw']]);
  return xml;
}

async function prepare(pack=false,stress=false) {
  await mkdir(lab,{recursive:true});
  const folder=join(lab,'exe-'+randomUUID().slice(0,8));
  await mkdir(folder);
  const input=sourcePath(folder);
  const xml=await fixture(folder,stress);
  await writeFile(input,xml,{flag:'wx'});
  await withClient(async call=>{
    const result=await call('bas_worker_prepare',{project:input});
    assert.equal(result.mode,'runtime');
    assert.equal(result.libraryTemplates,0);
    assert.equal(await readFile(input,'utf8'),xml);
    const build=join(folder,'build.xml');
    await writeFile(build,await readFile(result.project),{flag:'wx'});
    if (pack) await localPackage(folder,build);
    else console.log('Open the following copy in BAS for manual compilation\n'+posix(build));
    console.log('Forms',result.forms,'library',result.libraryTemplates);
    console.log('node worker-exe-check.mjs verify "'+result.project+'"');
  });
}

const value=(fields,name)=>fields.find(f=>f.id===name)?.data;
const ref=(project,w)=>({project,worker:w.worker});
async function waitForPair(call,project) {
  const end=Date.now()+900000;
  console.log('Waiting up to 15 minutes for both workers in their initial 45-second sleep.');
  while (Date.now()<end) {
    const {workers}=await call('bas_worker_status',{project,limit:200,waitMs:Math.min(1500,Math.max(0,end-Date.now()))});
    const active=workers.filter(w=>w.active && w.phase==='before' && w.blockId===101 && Date.now()-w.lastSeen<45000)
      .sort((a,b)=>a.thread-b.thread);
    if (active.length>=2) {
      assert.deepEqual(active.map(w=>w.thread),[1,2],'Ambiguous set of live demo workers.');
      assert.equal(active[0].pid,active[1].pid,'The two threads must be in the same execution.');
      assert.notEqual(active[0].worker,active[1].worker);
      for (const w of active) {
        assert.equal(w.queued,0,'The fixture has already been edited.');
        assert.equal(w.fault,null);
        console.log('PID',w.pid,'thread',w.thread,'phase',w.phase,'block',w.blockId);
      }
      return active;
    }
    await delay(120);
  }
  throw Error('Two fresh demo workers were not observed in the initial sleep within 15 minutes.');
}

async function edit(call,project,w,stress,local,loops) {
  const bound=ref(project,w);
  const current=await call('bas_worker_read',{...bound,id:100});
  assert.equal(current.revision,w.revision);
  assert.equal(current.action.action,'setvariable');
  assert.equal(Number(value(current.action.fields,'SetVariableValue')),42);
  let revision=w.revision;
  async function change(args) {
    const result=await call('bas_worker_action',{...bound,revision,...args});
    assert.equal(result.worker,w.worker);
    assert.equal(result.state,'queued');
    assert.equal(result.blockId,101);
    assert.notEqual(result.revision,revision);
    revision=result.revision;
    return result;
  }
  const count=101*w.thread,label='compiled-'+w.thread,position=w.thread+1;
  const original=await change({mode:'update',id:100,fields:{SetVariableValue:count}});
  const added=await change({mode:'before',id:102,action:'setvariable',
    fields:{SetVariableName:'LABEL',SetVariableValue:label}});
  const inserted=await change({mode:'before',id:102,action:'find_substring',
    fields:{string:'abcde',substring:'a',Save:'POS'}});
  const substring='abcde'[position];
  const edited=await change({mode:'update',id:inserted.id,fields:{substring}});
  assert.equal(edited.id,inserted.id);
  const parsed=await change({mode:'before',id:102,action:'parseline',
    fields:{Value:'demo,'+label,VariablesList:'ROW_NAME,COLUMN'}});
  const locked=await change({mode:'before',id:102,action:'ThreadSync_Semaphore',
    fields:{name:'MCP_TEST',maxThreads:1,interval:100,timeout:15},
    body:[{action:'setvariable',fields:{SetVariableName:'SYNCED',SetVariableValue:count+1}}]});
  const checked=await call('bas_worker_read',{...bound,id:edited.id});
  assert.equal(checked.revision,revision);
  assert.equal(checked.action.action,'find_substring');
  assert.equal(value(checked.action.fields,'substring'),substring);
  const applied=[original,added,edited,parsed,locked].map(r=>[r.id,r.version]);
  const extra=local?localActions(w.thread,loops?w.pid:null):[];
  for (const [action,fields,body] of extra) {
    const changeData=action==='ResourceAddElement';
    let item=await change({mode:'before',id:102,action,fields:changeData?{...fields,Data:'pending'}:fields,body});
    if (changeData) {
      const id=item.id;
      item=await change({mode:'update',id,fields:{Data:fields.Data}});
      assert.equal(item.id,id);
      const read=await call('bas_worker_read',{...bound,id});
      assert.equal(value(read.action.fields,'Data'),label);
      console.log('PID',w.pid,'thread',w.thread,'ResourceAddElement',id,'edited to',label);
    }
    applied.push([item.id,item.version]);
  }
  const increments=523-applied.length;
  if (stress) {
    // Include all existing changes in the 524-element revision.
    // The total checks operations that have already left the 32-entry history.
    const edits=[
      {mode:'update',id:100,fields:{SetVariableValue:count}},
      {mode:'update',id:added.id,fields:{SetVariableValue:label}},
      {mode:'update',id:edited.id,fields:{substring}},
      {mode:'update',id:parsed.id,fields:{Value:'demo,'+label}},
      {mode:'update',id:locked.id,fields:{interval:150}},
      ...extra.map(([,fields],i)=>({mode:'update',id:applied[5+i][0],fields})),
      {mode:'before',id:100,action:'setvariable',fields:{SetVariableName:'BATCH_TOTAL',SetVariableValue:0}},
      ...Array.from({length:increments},()=>({mode:'before',id:100,action:'incvariable',
        fields:{SetVariableName:'BATCH_TOTAL',IncVariableValue:w.thread}}))
    ];
    const batch=await call('bas_worker_batch',{...bound,revision,edits});
    assert.equal(batch.state,'queued');
    assert.equal(batch.changes,524);
    assert.equal(new Set(batch.ids).size,524);
    assert.deepEqual(batch.ids.slice(0,applied.length),applied.map(([id])=>id));
    for (const pair of applied) pair[1]=batch.version;
    revision=batch.revision;
    console.log('PID',w.pid,'thread',w.thread,'batch',batch.version,'changes',batch.changes);
  }
  console.log('PID',w.pid,'thread',w.thread,'inserted then updated',edited.id,'current revision',applied[0][1]);
  return {...bound,pid:w.pid,thread:w.thread,revision,applied,count,label,position,substring,stress,extra,increments,loops};
}

async function confirm(call,folder,plan) {
  const {project,worker,pid,thread,revision,applied}=plan;
  const file=resultName(folder,pid,thread);
  const end=Date.now()+90000;
  while (Date.now()<end) {
    const {workers}=await call('bas_worker_status',{project,worker,waitMs:1000});
    const state=workers[0];
    assert.equal(state?.worker,worker);
    assert.equal(state.revision,revision);
    assert.equal(state.fault,null);
    if (state.applied.some(r=>r.id===applied.at(-1)[0] && r.version===applied.at(-1)[1])) {
      assert.equal(state.pending,false);
      assert.deepEqual(state.applied.slice(-applied.length).map(r=>[r.id,r.version]),applied);
      try {
        const info=await lstat(file);
        assert.ok(info.isFile() && info.size<=4096 && info.mtimeMs>=Number(worker.split('-')[2]));
        const body=await readFile(file,'utf8');
        if (body.endsWith('\n')) {
          const row=JSON.parse(body);
          assert.equal(Number(row.pid),pid);
          assert.equal(Number(row.thread),thread);
          assert.equal(row.count,plan.count);
          assert.equal(row.label,plan.label);
          assert.equal(row.position,plan.position);
          assert.equal(row.column,plan.label);
          assert.equal(row.synced,plan.count+1);
          if (plan.extra.length) {
            assert.deepEqual(row.localItems,[plan.label]);
            assert.equal(row.moved.trim(),'thread '+thread);
            console.log('PID',pid,'thread',thread,'resource',row.localItems[0],'moved',row.moved.trim());
          }
          if (plan.loops) {
            assert.equal(row.visits,thread===1?1:4);
            console.log('PID',pid,'thread',thread,'loop visits',row.visits);
          }
          if (plan.stress) {
            assert.equal(row.batchTotal,plan.increments*thread);
            console.log('PID',pid,'thread',thread,'batch total',row.batchTotal);
          }
          console.log('PID',pid,'thread',thread,'recent acknowledgements',state.applied.length,'COUNT',row.count,
            'LABEL',row.label,'POS',row.position,'COLUMN',row.column,'SYNCED',row.synced);
          return;
        }
      } catch (e) {if (e.code!=='ENOENT') throw e;}
    }
    if (!state.active) throw Error('Demo worker '+thread+' ended without the expected acknowledgements and report.');
    await delay(140);
  }
  throw Error('Missing execution acknowledgements or report from demo worker '+thread);
}

async function checkExport(call,plan) {
  const {project,worker,revision,thread}=plan;
  const saved=await call('bas_worker_export',{project,worker,revision});
  assert.equal(saved.revision,revision);
  assert.equal(saved.pending,false);
  assert.equal(saved.changes,plan.stress?524:plan.applied.length);
  assert.notEqual(saved.project,project);
  const text=await readFile(saved.project,'utf8');
  assert.doesNotMatch(text,/__basMcp|BAS_MCP_RUNTIME/);
  const rows=parseWorkerXml(text);
  assert.equal(new Set(rows.map(r=>r.id)).size,rows.length);
  if (plan.stress) {
    const prefix=rows.splice(1,plan.increments+1);
    assert.equal(prefix[0].action,'setvariable');
    assert.ok(prefix.slice(1).every(r=>r.action==='incvariable' &&
      Number(value(r.dat.d,'IncVariableValue'))===thread));
  }
  if (plan.extra.length) {
    const added=rows.splice(7,plan.extra.length);
    assert.deepEqual(added.map(r=>r.action),plan.extra.map(([action])=>action));
    assert.deepEqual(added.map(r=>r.id),plan.applied.slice(5).map(([id])=>id));
    assert.equal(value(added[1].dat.d,'Data'),plan.label);
    assert.equal(value(added[8].dat.d,'ValueDest'),plan.extra[8][1].ValueDest);
    if (plan.loops) {
      const body=rows.splice(7,3);
      assert.deepEqual(body.map(r=>r.action),['incvariable',thread===1?'break':'continue','incvariable']);
      assert.ok(body.every(r=>r.parentId===added.at(-1).id));
    }
  }
  assert.deepEqual(rows.map(r=>r.action),['sleep','setvariable','setvariable','find_substring',
    'parseline','ThreadSync_Semaphore','setvariable','raw']);
  assert.deepEqual(rows.slice(1,6).map(r=>r.id),plan.applied.slice(0,5).map(([id])=>id));
  assert.equal(rows[6].parentId,rows[5].id);
  assert.equal(Number(value(rows[6].dat.d,'SetVariableValue')),plan.count+1);
  assert.equal(Number(value(rows[1].dat.d,'SetVariableValue')),plan.count);
  assert.equal(value(rows[2].dat.d,'SetVariableName'),'LABEL');
  assert.equal(value(rows[2].dat.d,'SetVariableValue'),plan.label);
  assert.equal(value(rows[3].dat.d,'Save'),'POS');
  assert.equal(value(rows[3].dat.d,'substring'),plan.substring);
  console.log('Thread',thread,'native export',saved.project);
  return saved.project;
}

// A second independent run of the same packaged project. The synchronous
// Excel actions must write and re-read actual data in the BAS process.
async function checkIo(call,project,worker,folder,engine,exchange) {
  const {pid,thread}=worker;
  const bound=ref(project,worker);
  const name='t'+pid+'-'+thread, label='Sheet '+thread;
  const FilePath='data/output/mcp-example.xlsx';
  const sheet={FilePath,SheetIndexOrName:{class:'string',data:'Demo'},CellAddress:'A1'};
  const input='data/output/'+name+'.txt';
  const dir='data/output/mcp-'+name, file=dir+'/mcp-copy.txt';
  const zip=dir+'.zip',output=dir+'-out';
  const edit=(action,fields)=>({mode:'before',id:102,action,fields});
  const operations=[
    edit('filesystem_createdir',{Value:'data/output'}),
    edit('filesystem_writefile',{File:input,Value:name}),
    edit('filesystem_copyfile',{Value:input,ValueDest:file}),
    edit('Excel_CreateFile',{FilePath}),
    edit('Excel_AddSheet',{FilePath,SheetName:'Demo'}),
    edit('Excel_WriteToCell',{...sheet,Data:'pending'}),
    edit('Excel_ReadCell',{...sheet,Save:'LABEL'}),
    edit('Excel_ClearCell',sheet),
    edit('Excel_WriteToCell',{...sheet,Data:'after '+thread}),
    edit('Excel_ReadCell',{...sheet,Save:'COLUMN'}),
    edit('Excel_SetFormulaToCell',{...sheet,CellAddress:'B1',Formula:'(2+3)*4'}),
    ...(exchange?[
      edit('CreateResource',{Name:'DemoData'}),
      edit('ResourceAddElement',{ResourceName:'DemoData',Data:name}),
      edit('Excel_ExportFromResources',{FilePath,ResourceList:'DemoData'}),
      edit('Excel_ImportToResources',{FilePath,SheetList:'DemoData'}),
      edit('ResourceToArray',{ResourceName:'DemoData',Save:'ITEMS'})
    ]:[]),
    edit('Excel_CloseFile',{FilePath}),
    edit('Archive_ArchiveFiles',{File1:file,DestinationPath:zip}),
    edit('Archive_Unpack',{ArchivePath:zip,DestinationPath:output}),
    edit('Archive_ArchiveFolder',{FolderPath:dir,DestinationPath:dir+'-folder.zip'})
  ];
  const start=await call('bas_worker_batch',{...bound,revision:worker.revision,edits:operations});
  const updated=await call('bas_worker_action',{...bound,revision:start.revision,mode:'update',
    id:start.ids[5],fields:{Data:label}});
  assert.equal(updated.id,start.ids[5]);
  console.log('PID',pid,'thread',thread,'Excel write',updated.id,'edited to',label,'version',updated.version);
  const report=resultName(folder,pid,thread);
  const deadline=Date.now()+150000;
  while (Date.now()<deadline) {
    const state=(await call('bas_worker_status',{...bound,waitMs:500})).workers[0];
    assert.equal(state.revision,updated.revision);
    if (state.fault) throw Error('BAS failed at '+operations[start.ids.indexOf(state.fault.id)]?.action);
    if (state.applied.length===operations.length) {
      assert.deepEqual(state.applied.map(r=>r.id),start.ids);
      assert.equal(state.applied[5].version,updated.version);
      const body=await readFile(report,'utf8').catch(e=>{if(e.code!=='ENOENT') throw e;});
      if (body?.endsWith('\n')) {
        const row=JSON.parse(body);
        assert.equal(Number(row.pid),pid);
        assert.equal(row.thread,thread);
        assert.equal(row.label,label);
        assert.equal(row.column,'after '+thread);
        if (exchange) assert.deepEqual(row.localItems,[name]);
        const book='data/output/mcp-'+pid+'-'+thread+'-example.xlsx';
        for (const artifact of [book,zip,dir+'-folder.zip']) {
          const bytes=await readFile(join(engine,artifact));
          assert.equal(bytes.readUInt32LE(0),0x04034b50,artifact);
        }
        const extracted=await readdir(join(engine,output),{recursive:true,withFileTypes:true});
        const files=extracted.filter(e=>e.isFile());
        assert.equal(files.length,1);
        assert.equal(files[0].name,'mcp-copy.txt');
        assert.equal((await readFile(join(files[0].parentPath,files[0].name),'utf8')).trim(),name);
        const saved=await call('bas_worker_export',{...bound,revision:updated.revision});
        assert.equal(saved.pending,false);
        const blocks=parseWorkerXml(await readFile(saved.project,'utf8')).slice(2,-1);
        assert.deepEqual(blocks.map(b=>b.action),operations.map(op=>op.action));
        assert.equal(value(blocks[5].dat.d,'Data'),label);
        console.log('Thread',thread,'read',row.label,'and',row.column,'ZIP, XLSX and native export',saved.project);
        return;
      }
    }
    if (!state.active) throw Error('Worker ended early after '+state.applied.length+' native IO actions.');
    await delay(120);
  }
  throw Error('The packaged project did not complete its native IO actions in time.');
}

async function verify(path,io=false) {
  const file=await realpath(path);
  const folder=dirname(file);
  assert.equal(resolve(dirname(folder)).toLowerCase(),resolve(await realpath(lab)).toLowerCase());
  assert.match(basename(folder),/^exe-[0-9a-f]{8}$/);
  assert.match(basename(file),/^demo\.mcp-workers-[0-9a-f]{10}\.xml$/);
  const original=sourcePath(folder);
  assert.ok((await lstat(original)).isFile());
  const input=await readFile(original,'utf8');
  const stress=input.includes('batchTotal:typeof VAR_BATCH_TOTAL');
  const local=input.includes('localItems:typeof VAR_ITEMS');
  const loops=input.includes('visits:typeof VAR_VISITS');
  const expected=await fixture(folder,stress,local,loops);
  assert.equal(input,expected,'The source must be the unchanged generated demo.');
  const project=posix(file);
  const copy=await readFile(project);
  const dist=join(folder,demoName(folder));
  const {checkDemoEngine}=await import('./worker-demo-cache.mjs');
  const pack=await lstat(dist).catch(e=>{if(e.code!=='ENOENT') throw e;});
  if (pack) {
    assert.ok(pack.isDirectory());
    assert.equal(digest(await readFile(join(dist,demoName(folder)+'.exe'))),expectedLauncher(copy));
    assert.deepEqual(await readFile(join(dist,'data','project.xml')),copy);
    await checkDemoEngine(dist,copy);
  }
  await withClient(call=>withClient(async second=>{
    for (const action of new Set(['setvariable','find_substring','parseline','ThreadSync_Semaphore',
      ...(local?localActions(1).map(([action])=>action):[])])) {
      assert.equal((await call('bas_worker_schema',{project,action})).ready,true,action);
    }
    const [a,b]=await waitForPair(call,project);
    if (pack) {
      const engine=await checkDemoEngine(dist,copy,a.pid);
      console.log('BAS launcher confirmed engine PID',a.pid,'with project',digest(copy));
      if (io) {
        await Promise.all([checkIo(call,project,a,folder,engine,loops),checkIo(second,project,b,folder,engine,loops)]);
        return;
      }
    }
    assert.ok(!io,'Use verify-io with an isolated demo pack.');
    const first=await edit(call,project,a,stress,local,loops);
    const untouched=await second('bas_worker_read',{...ref(project,b),id:100});
    assert.equal(untouched.revision,b.revision);
    assert.equal(Number(value(untouched.action.fields,'SetVariableValue')),42);
    await assert.rejects(second('bas_worker_action',{...ref(project,a),revision:a.revision,
      mode:'update',id:100,fields:{SetVariableValue:999}}));
    const other=await edit(second,project,b,stress,local,loops);
    assert.notEqual(first.count,other.count);
    assert.notEqual(first.label,other.label);
    assert.notEqual(first.position,other.position);
    await Promise.all([confirm(call,folder,first),confirm(second,folder,other)]);
    const exports=await Promise.all([checkExport(call,first),checkExport(second,other)]);
    assert.notEqual(exports[0],exports[1]);
  }));
  assert.equal(await readFile(original,'utf8'),expected);
  assert.deepEqual(await readFile(project),copy);
  console.log('PASS. Same PID, two independent live edits and reports, distinct native exports.');
}

if (process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  const [mode,path,...rest]=process.argv.slice(2);
  if ((mode==='prepare' || mode==='pack') && (!path || path==='--stress') && !rest.length)
    await prepare(mode==='pack',path==='--stress');
  else if (mode==='start' && path && !rest.length) await startDemo(path);
  else if (mode==='verify' && path && !rest.length) await verify(path);
  else if (mode==='verify-io' && path && !rest.length) await verify(path,true);
  else throw Error('Use node worker-exe-check.mjs prepare, pack, verify or verify-io <prepared.xml>');
  if(mode.startsWith('verify')) await markDemo(dirname(path),'verified');
}
