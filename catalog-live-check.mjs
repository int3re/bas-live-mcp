// Opt-in BAS 31.5.0 integration. No caller-supplied project, source or endpoint.
// The bulk catalog plan targets a branch that is never taken. Only two
// arithmetic types run in the full-size plan. Never run inspection XML.
import assert from 'node:assert/strict';
import {randomBytes,createHash} from 'node:crypto';
import {basename,join} from 'node:path';
import {readFile,realpath,mkdir,writeFile,readdir} from 'node:fs/promises';
import {setTimeout as delay} from 'node:timers/promises';
import {workspace,markDemo} from './session-storage.mjs';
import {runtime} from './connection.mjs';
import {withClient} from './client.mjs';
import {example} from './worker-release-check.mjs';
import {parseWorkerXml} from './worker-xml.mjs';
import {localPackage,startDemo} from './worker-exe-check.mjs';
import {checkDemoEngine} from './worker-demo-cache.mjs';
import {examplesForCatalog,changedExample} from './test/worker-examples.mjs';

const [mode,arg]=process.argv.slice(2);
assert.ok(['pack','run','exe'].includes(mode),'pack | run exe-xxxxxxxx | exe exe-xxxxxxxx');
const version='31.5.0';
process.env.BAS_RUNTIME=await realpath(process.env.BAS_RECORD_TEST_RUNTIME||await runtime());
assert.equal(basename(process.env.BAS_RUNTIME),version);
const name=mode==='pack'?'exe-'+randomBytes(4).toString('hex'):arg;
assert.match(name,/^exe-[a-f0-9]{8}$/);
const lab=join(workspace,'.lab'),folder=join(lab,name),dist=join(folder,'McpLab'+name.slice(4));
const input=join(folder,'demo.xml'),copy=join(folder,'build.xml');
const hash=b=>createHash('sha256').update(b).digest('hex');
const ids=(await readFile(join(workspace,'catalog','native-31.5.0-572.txt'),'utf8')).trim().split(/\r?\n/);
assert.equal(ids.length,572);
assert.equal(new Set(ids).size,572);
const xml=(await example(folder,false,true,true,false,false,false,true,true))
  .replace('<EngineVersion>31.3.4</EngineVersion>','<EngineVersion>'+version+'</EngineVersion>')
  .replace('<ModulesMetaJson>{','<ModulesMetaJson>{&quot;InMail&quot;: true,&quot;SmtpClient&quot;: true,')
  .replace('<HideBrowsers>false</HideBrowsers>','<HideBrowsers>true</HideBrowsers>')
  .replace(/section_start\("", 101\)![\s\S]*?section_end\(\)!/,block=>[
    'section_start("",109)!','sleep(10)!','section_end()!',
    '_if(false,function(){',block,'})!',
    ...Array.from({length:120},(_,i)=>'section_start("",'+(500+i)+')!\nsleep(300)!\nsection_end()!')
  ].join('\n'));
assert.ok(xml.includes('_if(false,function(){\nsection_start("", 101)!'));
if(mode==='pack'){
  await mkdir(lab,{recursive:true});
  assert.equal(await realpath(lab),lab);
  await mkdir(folder);
  await markDemo(folder,'packing');
  await writeFile(input,xml,{flag:'wx'});
  await withClient(async call=>{
    const fresh=await call('bas_worker_prepare',{project:input,localMail:true,localClipboard:true});
    const s=await call('bas_worker_schema',{project:fresh.project});
    assert.equal(fresh.libraryTemplates,0);
    console.log(name,fresh.maxChanges,s.drafts.count,s.actions.length,s.bodyOnly,s.unavailable.length);
    assert.equal(s.maxChanges,572);
    assert.equal(s.drafts.count,572);
    assert.equal(s.catalogCount,572);
    assert.equal(s.actions.length,426);
    const bytes=await readFile(fresh.project);
    await writeFile(copy,bytes,{flag:'wx'});
    await localPackage(folder,copy);
    console.log('Prepared',name,basename(fresh.project));
  });
}else{
  for(const path of [lab,folder,copy,input])assert.equal(await realpath(path),path);
  assert.equal(hash(await readFile(input)),hash(xml));
  const names=(await readdir(folder)).filter(f=>/^demo\.mcp-workers-[a-f0-9]{10}\.xml$/.test(f));
  assert.equal(names.length,1);
  const path=join(folder,names[0]);
  assert.equal(await realpath(path),path);
  const project=path.replaceAll('\\','/'),bytes=await readFile(project);
  assert.deepEqual(await readFile(copy),bytes);
  await withClient(async call=>{
    const schema=await call('bas_worker_schema',{project});
    assert.equal(schema.maxChanges,572);
    const previous=await call('bas_worker_status',{project,limit:200});
    assert.ok(!previous.workers.some(w=>w.active),'Previous run is still active');
    let pid;
    if(mode==='exe'){
      await checkDemoEngine(dist,bytes);
      await startDemo(name);
    }else{
      assert.equal((await call('bas_status')).state,'disconnected');
      const opened=await call('bas_open',{project,mode:'run',autoSave:false,autoUpdateActions:false});
      console.log('Studio',opened.state,opened.background,opened.runAction,opened.basPid);
      assert.ok(opened.background && opened.projectMatches && opened.launchRequested && opened.running);
      pid=opened.basPid;
    }
    const workers=await pair(call,project,pid);
    console.log('Live',mode,workers.map(w=>[w.pid,w.thread,w.blockId]));
    if(mode==='exe'){
      assert.ok(await checkDemoEngine(dist,bytes,workers[0].pid));
      const log=await readFile(join(dist,'data','debug.txt'),'utf8');
      assert.ok(log.includes('EngineVersion "31.5.0"'));
    }
    const result=await verifyBoth(call,project,workers,schema);
    assert.equal(hash(await readFile(input)),hash(xml));
    assert.deepEqual(await readFile(project),bytes);
    await writeFile(join(folder,mode+'-'+workers[0].pid+'.json'),JSON.stringify(result,null,2),{flag:'wx'});
    if(mode==='exe')await markDemo(folder,'verified');
    console.log('PASS',mode,result.map(r=>r.summary));
  });
}

async function pair(call,project,pid){
  const until=Date.now()+(mode==='exe'?360000:35000);
  do{
    const {workers}=await call('bas_worker_status',{project,limit:200});
    const live=workers.filter(w=>w.active && w.blockId>=500 && w.blockId<620).sort((a,b)=>a.thread-b.thread);
    if(live.length===2){
      assert.deepEqual(live.map(w=>w.thread),[1,2]);
      assert.equal(live[0].pid,live[1].pid);
      if(pid)assert.equal(live[0].pid,pid);
      assert.ok(live.every(w=>!w.queued && !w.fault && Date.now()-w.lastSeen<3000));
      return live;
    }
    await delay(350);
  }while(Date.now()<until);
  throw Error('Two fresh catalog workers were not observed.');
}

async function verifyBoth(call,project,workers,schema){
  const {examples,templates}=await examplesForCatalog(await readFile(join(workspace,'examples','BAS-MCP-Demo.xml'),'utf8'));
  const ready=schema.actions.filter(id=>!['success','fail','return'].includes(id));
  const items=examples.filter(e=>ready.includes(e.action));
  assert.deepEqual(new Set(items.map(x=>x.action)),new Set(ready));
  const results=[];
  for(const w of workers){
    const t=w.thread,bound={project,worker:w.worker};
    let revision=w.revision;
    const state=async()=> (await call('bas_worker_status',bound)).workers[0];
    const send=async edits=>{
      const r=await call('bas_worker_batch',{...bound,revision,edits});
      revision=r.revision;
      assert.equal(r.pid,w.pid);
      assert.equal(r.thread,t);
      for(let i=0;i<60;i++){
        const s=await state();
        assert.equal(s.fault,null);
        assert.equal(s.revision,r.revision);
        if(s.received===r.version && !s.pending){
          assert.equal(s.draftCount,r.draftCount);
          assert.ok(s.blockId>=500 && s.blockId<619,'Fixture window closed');
          return r;
        }
        await delay(65);
      }
      throw Error('Worker did not acknowledge plan '+r.version);
    };
    const exportRows=async()=>{
      const output=await call('bas_worker_export',{...bound,revision});
      assert.equal(output.pending,false);
      assert.equal(output.thread,t);
      const rows=parseWorkerXml(await readFile(output.project,'utf8'));
      return new Map(rows.map(row=>[row.id,row]));
    };
    const inserted=await send(ids.map(action=>({action,mode:'before',id:101,draft:{}})));
    assert.equal(inserted.changes,572);
    assert.equal(new Set(inserted.ids).size,572);
    const fresh=await exportRows();
    for(const [i,id] of inserted.ids.entries())assert.equal(fresh.get(id).action,ids[i]);
    const draft={color:String(t),favorite:t===1};
    const updated=await send(inserted.ids.map((id,i)=>({mode:'update',id,draft,comment:'W'+t+'-'+i})));
    assert.deepEqual(updated.ids,inserted.ids);
    assert.equal(updated.draftCount,572);
    const visible=await exportRows();
    assert.deepEqual((await state()).applied,[]);
    const rows=ids.map((action,i)=>{
      const row=visible.get(inserted.ids[i]);
      assert.equal(row.action,action);
      assert.equal(row.metadata.e,true);
      assert.equal(row.metadata.c,draft.color);
      assert.equal(!!row.metadata.fav,draft.favorite);
      assert.equal(row.comment,'W'+t+'-'+i);
      assert.equal(row.code,'');
      assert.deepEqual(row.dat.d,[]);
      return {action,layout:true,layoutId:row.id,status:'layout'};
    });
    if(t===1){
      const other=(await call('bas_worker_status',{project,worker:workers[1].worker})).workers[0];
      assert.equal(other.revision,workers[1].revision);
      await assert.rejects(call('bas_worker_read',{project,worker:other.worker,id:inserted.ids[0]}),/Нет блока/);
    }
    await assert.rejects(call('bas_worker_batch',{...bound,revision:inserted.revision,
      edits:[{mode:'reset',id:inserted.ids[0]}]}),/Версия/);
    await send(inserted.ids.map(id=>({mode:'reset',id})));
    console.log('Verified layouts',w.pid,t,rows.length);
    const entry=action=>rows.find(r=>r.action===action);
    const controls=[
      {action:'goto',fields:{LabelName:'end'}},{action:'break'},
      {action:'label',fields:{Label:'end'}},{action:'continue'}
    ];
    const placed=await send(items.map(e=>({...e,mode:'before',id:101,...(e.action==='for'?{body:controls}:{})})));
    const initial=await exportRows();
    const patches=items.map(e=>changedExample(e,templates,t));
    const changes=items.map((e,i)=>({id:placed.ids[i],mode:'update',comment:'Thread '+t+' '+e.action,fields:patches[i].fields,
      ...(e.action==='for'?{body:controls.map(c=>c.fields?{...c,fields:{[Object.keys(c.fields)[0]]:'newend'}}:c)}:{})}));
    const changed=await send(changes);
    assert.deepEqual(changed.ids,placed.ids);
    const after=await exportRows();
    for(const [i,e] of items.entries()){
      const id=placed.ids[i],before=initial.get(id),row=after.get(id);
      assert.equal(before.action,e.action);
      assert.equal(row.action,e.action);
      assert.equal(row.comment,changes[i].comment);
      assert.deepEqual(row.dat.d,patches[i].dat.d,e.action+' fields');
      assert.deepEqual(row.dat.p,patches[i].dat.p,e.action+' selector');
      const fieldChange=JSON.stringify(before.dat)!==JSON.stringify(row.dat);
      if(patches[i].changed)assert.ok(fieldChange,e.action);
      Object.assign(entry(e.action),{status:fieldChange?'fields':'comment',id});
    }
    const children=index=>[...index.values()].filter(r=>r.parentId===entry('for').id);
    for(const index of [initial,after])assert.deepEqual(children(index).map(r=>r.action),controls.map(c=>c.action));
    for(const action of schema.bodyOnly){
      const child=children(after).find(r=>r.action===action);
      assert.ok(child);
      if(action==='goto' || action==='label'){
        const prefix='MCP_'+entry('for').id+'_';
        assert.ok(child.dat.d.some(field=>field.data===prefix+'newend'));
        assert.ok(children(initial).find(r=>r.action===action).dat.d.some(field=>field.data===prefix+'end'));
      }
      entry(action).status='body';
    }
    console.log('Verified typed batch',t,items.length);
    await send(placed.ids.map(id=>({mode:'reset',id})));
    for(const action of ['success','fail']){
      const key=action==='success'?'SuccessMessage':'FailMessage';
      const first=await send([{mode:'after',id:102,action,fields:{[key]:'Initial'}}]);
      const id=first.ids[0];
      const second=await send([{mode:'update',id,fields:{[key]:'Worker '+t}}]);
      assert.equal(second.ids[0],id);
      const row=(await exportRows()).get(id);
      assert.equal(row.action,action);
      assert.ok(row.code.includes('Worker '+t));
      Object.assign(entry(action),{status:'fields',id});
      await send([{mode:'reset',id}]);
    }
    const retId=210+t;
    await send([{mode:'update',id:retId,fields:{ReturnValue:t*111}}]);
    assert.ok((await exportRows()).get(retId).code.includes(String(t*111)));
    Object.assign(entry('return'),{status:'updateOnly',id:retId});
    // Verify the executable operation limit as well as the layout limit.
    // Replace every inserted increment before the window closes. A stale
    // initial value, a missed increment or a shared plan changes the total.
    await send([{mode:'reset',id:retId}]);
    const add=await send(Array.from({length:571},()=>({mode:'before',id:102,action:'incvariable',
      fields:{SetVariableName:'COUNT',IncVariableValue:10000}})));
    const final=await send([{mode:'update',id:100,fields:{SetVariableValue:100*t}},
      ...add.ids.map(id=>({mode:'update',id,fields:{IncVariableValue:t}}))]);
    assert.deepEqual(final.ids,[100,...add.ids]);
    assert.equal(final.changes,572);
    assert.equal(final.draftCount,0);
    const summary={pid:w.pid,thread:t,layouts:rows.length,operations:final.changes};
    for(const row of rows)summary[row.status]=(summary[row.status]||0)+1;
    assert.deepEqual([summary.fields,summary.comment,summary.body,summary.updateOnly,summary.layout],[405,20,4,1,142]);
    results.push({worker:w.worker,summary,rows,revision,ids:final.ids,version:final.version});
    console.log('Waiting for live edits',summary);
  }
  for(const r of results){
    const deadline=Date.now()+90000;
    let s;
    do{
      [s]=(await call('bas_worker_status',{project,worker:r.worker})).workers;
      assert.equal(s.fault,null);
      assert.equal(s.revision,r.revision);
      // BAS only retains the last 32 confirmations. Check the full sum below.
      if(s.applied.some(x=>x.id===r.ids.at(-1) && x.version===r.version)){
        assert.deepEqual(s.applied.map(x=>[x.id,x.version]),r.ids.slice(-32).map(id=>[id,r.version]));
        break;
      }
      assert.ok(s.active && Date.now()<deadline,'Missing live edit confirmation');
      await delay(220);
    }while(true);
    const result=join(folder,'result-'+s.pid+'-'+s.thread+'.json');
    let body;
    for(let i=0;i<25;i++){
      body=await readFile(result,'utf8').catch(e=>{if(e.code!=='ENOENT')throw e;});
      if(body?.trim())break;
      await delay(80);
    }
    const data=JSON.parse(body);
    // BAS can serialize _get_application_process_id() as decimal text.
    assert.equal(String(data.pid),String(s.pid));
    assert.equal(data.thread,s.thread);
    assert.equal(data.COUNT,671*s.thread);
    r.summary.executedValue=data.COUNT;
  }
  return results;
}
