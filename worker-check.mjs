// Manual integration test for an isolated FastExecuteScript distribution.
// The only executable input is our bundled demo plus the fixed fixture below.
// Never replace an existing project.xml, stop a BAS process, or use the network.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {constants} from 'node:fs';
import {copyFile,lstat,mkdir,readFile,realpath,unlink,writeFile} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {setTimeout as delay} from 'node:timers/promises';
import {withClient} from './client.mjs';
import {compileWorkerBlock} from './worker-forms.mjs';
import {exportWorkerXml,parseWorkerXml} from './worker-xml.mjs';

assert.ok(process.env.BAS_RUNTIME,'Set BAS_RUNTIME to an isolated lab distribution.');
const dir=await realpath(process.env.BAS_RUNTIME);
assert.match(dir,/[\\/]\.lab[\\/]/i,'Only a disposable FastExecuteScript under .lab is allowed.');
const engine=await realpath(join(dir,'FastExecuteScript.exe'));
assert.equal(engine.toLowerCase(),join(dir,'FastExecuteScript.exe').toLowerCase());
const entry=join(dir,'project.xml');
const tmp=fileURLToPath(new URL('./.lab/worker-'+randomUUID()+'/',import.meta.url));
await mkdir(tmp,{recursive:true});
const input=join(tmp,'source.xml');
const library=process.argv.includes('--no-library') ? undefined : join(tmp,'palette.xml');
const paths=join(tmp,'result-').replaceAll('\\','/');
const reporter=[
  'section_start("", 102)!',
  'native("filesystem","writefile",JSON.stringify({path:'+JSON.stringify(paths)+'+thread_number()+".json",',
  ' value:JSON.stringify({thread:thread_number(),pid:_get_application_process_id(),',
  ' count:VAR_COUNT,extra:typeof VAR_EXTRA==="undefined" ? null : VAR_EXTRA,',
  ' index:typeof VAR_POS==="undefined" ? null : VAR_POS,',
  ' label:typeof VAR_LABEL==="undefined" ? null : VAR_LABEL,',
  ' total:typeof VAR_TOTAL==="undefined" ? null : VAR_TOTAL,',
  ' branch:typeof VAR_BRANCH==="undefined" ? null : VAR_BRANCH})+"\\n",',
  ' base64:false,append:false}));',
  // Both workers can persist their result before the first success ends the run.
  'sleep(1300)!',
  'section_end()!'
].join('\n');

const demo=await readFile(new URL('./examples/BAS-MCP-Demo.xml',import.meta.url),'utf8');
assert.equal(parseWorkerXml(demo)[0].code,'VAR_COUNT=42;');
const base=demo.replace('section(1,1,1','section(2,1,1')
  .replace('})!]]></Script>',()=>reporter+'\n})!]]></Script>');
assert.ok(base.includes('section(2,1,1'));
const xml=exportWorkerXml(base,[{mode:'before',anchor:100,id:101,
  ...compileWorkerBlock('sleep',{sleepfromto:10500})}]);
assert.deepEqual(parseWorkerXml(xml).map(r=>[r.id,r.action]),[[101,'sleep'],[100,'setvariable'],[102,'raw']]);
await writeFile(input,xml,{flag:'wx'});
const encode=dat=>'/*Dat:'+Buffer.from(JSON.stringify(dat)).toString('base64')+'*/';
const branch={s:'if',v:1,d:[{id:'IfExpression',type:'constr',data:'true',class:'expression'}]};
const childBlock=compileWorkerBlock('setvariable',{SetVariableName:'BRANCH',SetVariableValue:123});
const delayed=compileWorkerBlock('sleep',{sleepfromto:53});
const palette=demo.replace(/section_start\("",100\)![\s\S]*?section_end\(\)!/,()=>[
  'section_start("", 201)!',encode(branch),'_if(true,function(){','section_insert()',
  'section_start("", 202)!',encode(childBlock.dat),childBlock.code,'section_end()!',
  '})!', 'section_end()!',
  'section_start("", 203)!',encode(delayed.dat),delayed.code,'section_end()!'
].join('\n'));
if (library) await writeFile(library,palette,{flag:'wx'});

let child,exit,installed,bytes;
async function naturalExit() {
  let timer;
  try {
    const result=await Promise.race([exit,new Promise((_,reject)=>{
      timer=setTimeout(()=>reject(Error('Test runtime has not exited. Leaving the process and its project.xml intact.')),35000);
    })]);
    return result;
  } finally { clearTimeout(timer); }
}
async function resultFile(thread) {
  const end=Date.now()+20000;
  while (Date.now()<end) {
    try {
      const text=await readFile(paths+thread+'.json','utf8');
      if (text.endsWith('\n')) return JSON.parse(text);
    } catch (e) { if (e.code!=='ENOENT') throw e; }
    if (child.exitCode!==null) break;
    await delay(80);
  }
  throw Error('No result from test worker '+thread);
}
const value=(fields,name)=>fields.find(f=>f.id===name)?.data;
try {
  await withClient(call=>withClient(async second=>{
    const {project,mode,forms,libraryTemplates}=await call('bas_worker_prepare',{project:input,library});
    assert.ok(forms>58);
    assert.equal(libraryTemplates,library?3:0);
    const branchSchema=await call('bas_worker_schema',{project,action:'if'});
    assert.ok(branchSchema.bodyActions.includes('setvariable'));
    assert.equal(branchSchema.templates.some(t=>t.template==='l201'),!!library);
    assert.equal((await call('bas_worker_schema',{project,action:'find_substring'})).ready,true);
    assert.equal(mode,'runtime');
    assert.equal(await readFile(input,'utf8'),xml);
    bytes=await readFile(project);
    await copyFile(project,entry,constants.COPYFILE_EXCL);
    installed=await lstat(entry);
    child=spawn(engine,['--silent'],{cwd:dir,windowsHide:true,stdio:'ignore'});
    exit=new Promise((resolve,reject)=>{
      child.once('exit',(code,signal)=>resolve({code,signal}));
      child.once('error',reject);
    });
    let workers=[];
    const until=Date.now()+24000;
    while (Date.now()<until && child.exitCode===null) {
      const status=await call('bas_worker_status',{project});
      workers=status.workers.filter(w=>w.pid===child.pid && w.blockId===101 && w.phase==='before')
        .sort((a,b)=>a.thread-b.thread);
      if (workers.length===2) break;
      await delay(90);
    }
    assert.deepEqual(workers.map(w=>w.thread),[1,2],'Expected the same two live workers to be sleeping');
    assert.notEqual(workers[0].worker,workers[1].worker);
    const [a,b]=workers;
    const target=(w,revision=w.revision)=>({project,worker:w.worker,revision});
    const read=(client,w,id)=>client('bas_worker_read',{project,worker:w.worker,id});
    const initial=await read(second,b,100);
    assert.equal(Number(value(initial.action.fields,'SetVariableValue')),42);

    async function edit(client,w,count,extra) {
      const updated=await client('bas_worker_action',{...target(w),mode:'update',id:100,fields:{SetVariableValue:count}});
      assert.equal(updated.id,100);
      assert.notEqual(updated.revision,w.revision);
      const inserted=await client('bas_worker_action',{...target(w,updated.revision),mode:'after',id:100,
        action:'setvariable',fields:{SetVariableName:'EXTRA',SetVariableValue:extra}});
      assert.ok(Number.isInteger(inserted.id) && ![100,101,102].includes(inserted.id));
      assert.notEqual(inserted.revision,updated.revision);
      let revision=inserted.revision;
      const add=async (action,fields,template,body)=>{
        const r=await client('bas_worker_action',{...target(w,revision),mode:'before',id:102,action,fields,template,body});
        revision=r.revision;
        return r.id;
      };
      const pos=await add('find_substring',{string:'abcde',substring:'a',Save:'POS'});
      const index=w.thread+1;
      const edited=await client('bas_worker_action',{...target(w,revision),mode:'update',id:pos,fields:{substring:'abcde'[index]}});
      revision=edited.revision;
      const label='worker-'+w.thread;
      await add('JsonGetValue',{Data:JSON.stringify({name:label}),Path:'$.name',Save:'LABEL'});
      await add('sleep',{sleepfromto:75},library?'l203':undefined);
      if (library) await add('if',{IfExpression:w.thread===1?'true':'false'},'l201');
      else {
        const assign=(name,value)=>({action:'setvariable',fields:{SetVariableName:name,SetVariableValue:value}});
        const inc=by=>({action:'incvariable',fields:{SetVariableName:'TOTAL',IncVariableValue:by}});
        const id=await add('if',{IfExpression:'[[COUNT]] < 200'},undefined,[assign('BRANCH',99)]);
        const change=await client('bas_worker_action',{...target(w,revision),mode:'update',id,body:[assign('BRANCH',123)]});
        revision=change.revision;
        assert.deepEqual((await read(client,w,id)).action.body,[assign('BRANCH',123)]);
        await add('setvariable',assign('TOTAL',0).fields);
        await add('for',{ForFrom:1,ForTo:w.thread},undefined,[inc(1)]);
        await add('while',{WhileExpression:'[[TOTAL]] < '+(3+w.thread)},undefined,[inc(1)]);
        await add('CreateList',{Variable:'DEMO_NUMBERS',Value1:1,Value2:2,Value3:3});
        await add('foreach',{ForArray:'[[DEMO_NUMBERS]]'},undefined,[inc({class:'expression',data:'[[FOREACH_DATA]]'})]);
      }
      return {id:inserted.id,revision,count,extra,index,label};
    }
    const first=await edit(call,a,101,111);
    const untouched=await read(second,b,100);
    assert.equal(untouched.revision,initial.revision);
    assert.equal(Number(value(untouched.action.fields,'SetVariableValue')),42);
    await assert.rejects(second('bas_worker_action',{...target(a),mode:'update',id:100,fields:{SetVariableValue:999}}));
    const other=await edit(second,b,202,222);
    const live=await call('bas_worker_status',{project});
    for (const [w,plan] of [[a,first],[b,other]]) {
      const current=live.workers.find(row=>row.worker===w.worker);
      assert.equal(current?.blockId,101,'Edits must commit during the same sleep');
      assert.equal(current.phase,'before');
      assert.equal(current.revision,plan.revision);
    }
    assert.equal(child.exitCode,null);
    console.log('Both plans committed during the same sleep in process',child.pid);
    const exports=[];
    for (const [client,w,plan] of [[second,a,first],[call,b,other]]) {
      const current=await read(client,w,100);
      assert.equal(current.revision,plan.revision);
      assert.equal(Number(value(current.action.fields,'SetVariableValue')),plan.count);
      const inserted=await read(client,w,plan.id);
      assert.equal(inserted.action.action,'setvariable');
      assert.equal(value(inserted.action.fields,'SetVariableName'),'EXTRA');
      assert.equal(Number(value(inserted.action.fields,'SetVariableValue')),plan.extra);
      const output=await client('bas_worker_export',target(w,plan.revision));
      assert.notEqual(output.project,project);
      const saved=await readFile(output.project,'utf8');
      assert.doesNotMatch(saved,/__basMcp(?:Changed|Before|After)|BAS_MCP_RUNTIME_V1/);
      const rows=parseWorkerXml(saved);
      assert.deepEqual(rows.slice(0,3).map(r=>r.id),[101,100,plan.id]);
      assert.deepEqual(rows.slice(3).map(r=>r.action),['find_substring','JsonGetValue','sleep','if','setvariable',
        ...(library?[]:['setvariable','for','incvariable','while','incvariable','CreateList','foreach','incvariable']),'raw']);
      assert.equal(rows[7].parentId,rows[6].id);
      assert.notEqual(rows[7].id,202);
      assert.equal(value(rows[3].dat.d,'substring'),'abcde'[plan.index]);
      assert.equal(Number(value(rows[1].dat.d,'SetVariableValue')),plan.count);
      assert.equal(Number(value(rows[2].dat.d,'SetVariableValue')),plan.extra);
      assert.equal(value(rows[2].dat.d,'SetVariableName'),'EXTRA');
      exports.push(output.project);
    }
    assert.notEqual(exports[0],exports[1]);
    const results=await Promise.all([resultFile(1),resultFile(2)]);
    for (const [i,row] of results.entries()) {
      const plan=[first,other][i];
      assert.equal(Number(row.pid),child.pid);
      assert.equal(Number(row.thread),i+1);
      assert.equal(row.count,plan.count);
      assert.equal(row.extra,plan.extra);
      assert.equal(row.index,plan.index);
      assert.equal(row.label,plan.label);
      assert.equal(row.branch,i===0?123:null);
      if (!library) {
        console.log('Native control flow, thread',i+1,'TOTAL',row.total);
        assert.equal(row.total,10+i);
      }
      console.log('Thread',i+1,'COUNT',row.count,'EXTRA',row.extra,'POS',row.index,'LABEL',row.label,'BRANCH',row.branch);
    }
    assert.deepEqual(await naturalExit(),{code:0,signal:null});
    assert.equal(await readFile(input,'utf8'),xml);
    assert.deepEqual(await readFile(project),bytes);
    console.log('PASS. One compiled run, two independent workers and clients, stale write rejected, separate native exports.');
  }));
} finally {
  if (exit && child.exitCode===null && child.signalCode===null) {
    try { await naturalExit(); }
    catch (error) { child.unref(); throw error; }
  }
  if (installed) {
    const now=await lstat(entry);
    assert.ok(now.isFile() && now.dev===installed.dev && now.ino===installed.ino,'Lab entry was replaced. Keeping it.');
    assert.deepEqual(await readFile(entry),bytes,'Lab entry was modified. Keeping it.');
    await unlink(entry);
  }
}
