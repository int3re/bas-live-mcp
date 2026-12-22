import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {Script} from 'node:vm';
import {basename} from 'node:path';
import {runtime} from '../connection.mjs';
import {compileTemplate,installed,projectFormsForModules,templateSource} from '../worker-templates.mjs';
import {exportWorkerXml,parseWorkerXml} from '../worker-xml.mjs';

const bas=basename(await runtime())==='31.3.4';
const basTest=(name,body)=>test(name,{skip:!bas},body);
const index=await installed();
const enabled=projectFormsForModules('<ModulesMetaJson>{"Excel":true}</ModulesMetaJson>',index);
const forms=new Map(enabled.filter(f=>f.module==='Excel').map(f=>[f.action,f]));
const FilePath='data/output/mcp-example.xlsx';
const cases={
  Excel_CreateFile:{},
  Excel_ExportFromResources:{ResourceList:'Example'},
  Excel_ImportToResources:{SheetList:'Example'},
  Excel_ConvertFromJSON:{Data:'{"sheets":[{"name":"Sheet1","data":[ ["Item",2],["Other",1] ]}]}'},
  Excel_SetFormulaToCell:{CellAddress:'B3',Formula:'(2+3)*4'},
  Excel_ClearCell:{CellAddress:'B2'},
  Excel_ClearCellsRange:{FromCell:'B1',ToCell:'C3'},
  Excel_DeleteRows:{FromRow:0,ToRow:1},
  Excel_ClearSheet:{SheetIndexOrName:0},
  Excel_DeleteSheet:{SheetIndexOrName:1},
  Excel_CloseFile:{}
};
const block=(action,fields={})=>compileTemplate(forms.get(action),{FilePath,...cases[action],...fields});

basTest('generated-book actions are native Excel sections with the original input controls',async()=>{
  const generated=[...forms.values()].filter(f=>f.fields.some(d=>d.generatedBook));
  assert.deepEqual(new Set(generated.map(f=>f.action)),new Set(Object.keys(cases)));
  const demo=await readFile(new URL('../examples/BAS-MCP-Demo.xml',import.meta.url),'utf8');
  const changes=Object.keys(cases).map((action,i)=>{
    const built=block(action);
    assert.equal(built.dat.s,action);
    const sync=action!=='Excel_CloseFile' && action!=='Excel_ImportToResources';
    assert.equal(built.dat.uw,sync?'1':'0');
    assert.equal(built.dat.d.find(x=>x.id==='FilePath').data,FilePath);
    assert.deepEqual(built.dat.d.map(x=>x.id),forms.get(action).fields.map(x=>x.id));
    assert.equal(built.code.includes('"Sync":(true)'),sync);
    assert.doesNotMatch(built.code,/<%|%>|\{\{\w+\}\}|__basMcp|\)!==/);
    return {...built,id:1200+i,mode:'after',anchor:100};
  });
  const xml=exportWorkerXml(demo,changes);
  const rows=parseWorkerXml(xml).slice(1);
  assert.deepEqual(rows.map(r=>r.action),Object.keys(cases));
  assert.deepEqual(rows.map(r=>r.dat),changes.map(c=>c.dat));
});

// Stub the BAS continuation and filesystem in memory. Both generated programs
// must check ownership before calling the Excel module, on each invocation.
function simulator(live) {
  const files=new Set(), calls=[], GLOBAL={};
  const state={thread:1,fail:false};
  const resources=new Map([['Example',['private']]]), sheets=new Map();
  const context={
    GLOBAL,_get_application_process_id:()=>321,thread_number:()=>state.thread,
    RCreate:id=>{assert.ok(!resources.has(id));resources.set(id,[]);},
    RInsert:(id,value)=>resources.get(id).push(value),
    RSync:()=>{},
    RMap:id=>({toList:()=>[...resources.get(id)]}),
    native:(module,action,file)=>{
      assert.equal(module,'filesystem');
      assert.equal(action,'fileinfo');
      return JSON.stringify({exists:files.has(file)});
    },
    _call_function:(action,params)=>{
      if (state.fail) throw Error('simulated Excel failure');
      const file=params.FilePath;
      if (action==='Excel_CreateFile') {
        assert.ok(!files.has(file));
        files.add(file);
      }
      if (action==='Excel_ExportFromResources') {
        assert.equal(params.ResourceList.length,1);
        const [id]=params.ResourceList;
        assert.match(id,/^BAS_LOCAL_\d+_[0-9A-Z]{13}$/);
        assert.ok(id.length<=31);
        sheets.set(file+':'+id,[...resources.get(id)]);
      }
      if (action==='Excel_ReadSheet') {
        assert.equal(params.DataFormat,'CSV list');
        state.read=sheets.get(file+':'+params.SheetIndexOrName);
      }
      if (action==='Excel_ImportToResources') {
        assert.equal(params.SheetList.length,1);
        const [id]=params.SheetList;
        assert.notEqual(id,'Example');
        assert.ok(resources.has(id));
        resources.set(id,[...sheets.get(file+':'+id)]);
      }
      calls.push({action,file});
    },
    _result_function:()=>state.read,
    __basMcpNetworkDone:()=>{},
    __basMcpParam:(name,variable)=>variable?'VAR_'+state.op.f[name]:state.op.f[name]
  };
  const selected=[...Object.keys(cases),'Excel_ReadCell','Excel_WriteToCell','Excel_ReadSheet'];
  const locals=enabled.filter(f=>['CreateResource','ResourceAddElement'].includes(f.action));
  for (const action of selected) context[action]=action;
  const run=source=>new Script(source.replace(/\)!\r?$/gm,');')).runInNewContext(context,{timeout:1000});
  if (live) run(templateSource([...selected.map(action=>forms.get(action)),...locals]));
  function invoke(action,overrides={},tamper={}) {
    const local=locals.find(f=>f.action===action);
    const {code,op}=local?compileTemplate(local,overrides):block(action,overrides);
    state.op=op;
    Object.assign(op.f,tamper);
    if (live) GLOBAL.__basMcpLibrary[op.key]();
    else run(code);
  }
  return {state,invoke,files,calls,resources,sheets,GLOBAL};
}

for (const live of [false,true]) basTest((live?'live':'export')+' guards isolate aliases by process and thread and refuse pre-existing books',()=>{
  const {state,invoke,files,calls}=simulator(live);
  const first='data/output/mcp-321-1-example.xlsx', second='data/output/mcp-321-2-example.xlsx';
  files.add(first);
  assert.throws(()=>invoke('Excel_CreateFile'),/already exists/);
  assert.throws(()=>invoke('Excel_ClearSheet'),/this thread first/);
  files.delete(first);
  state.fail=true;
  assert.throws(()=>invoke('Excel_CreateFile'),/simulated/);
  state.fail=false;
  files.add(first);
  assert.throws(()=>invoke('Excel_DeleteRows'),/this thread first/);
  files.delete(first);
  assert.equal(calls.length,0);
  invoke('Excel_CreateFile');
  assert.throws(()=>invoke('Excel_CreateFile'),/already exists/);
  invoke('Excel_WriteToCell',{Data:'Example'});
  invoke('Excel_ReadCell');
  invoke('CreateResource',{Name:'Example'});
  invoke('ResourceAddElement',{ResourceName:'Example',Data:'blue'});
  for (const action of Object.keys(cases).slice(1)) invoke(action);
  assert.ok(calls.every(call=>call.file===first));
  state.thread=2;
  assert.throws(()=>invoke('Excel_WriteToCell',{Data:'Example'}),/missing/);
  invoke('Excel_CreateFile');
  invoke('Excel_ClearCell');
  assert.equal(calls.at(-1).file,second);
  files.delete(second);
  assert.throws(()=>invoke('Excel_ClearCell'),/missing/);
  state.thread=1;
  invoke('Excel_ClearCell');
  assert.equal(calls.at(-1).file,first);
});

for (const live of [false,true]) basTest((live?'live':'export')+' transfers only one locally owned resource and its matching sheet',()=>{
  const {invoke,resources,sheets,GLOBAL,state,calls}=simulator(live);
  invoke('Excel_CreateFile');
  assert.throws(()=>invoke('Excel_ExportFromResources'),/worker-local/);
  invoke('CreateResource',{Name:'Example'});
  assert.throws(()=>invoke('Excel_ExportFromResources'),/nonempty/);
  invoke('ResourceAddElement',{ResourceName:'Example',Data:'blue'});
  assert.throws(()=>invoke('Excel_ImportToResources'),/Export this/);
  invoke('Excel_ExportFromResources');
  const entry=GLOBAL._basLocalResources.aliases.r_Example;
  assert.deepEqual([...sheets.values()][0],['blue']);
  const key=[...sheets.keys()][0];
  assert.equal(key,'data/output/mcp-321-1-example.xlsx:'+entry.id);
  assert.throws(()=>invoke('Excel_ImportToResources',{Interval:0}),/matching/);
  for (const SheetList of ['', 'Example,Other', '[[NAME]]','{{NAME}}','Demo','0']) {
    assert.throws(()=>invoke('Excel_ImportToResources',{SheetList}));
    if (live) assert.throws(()=>invoke('Excel_ImportToResources',{}, {SheetList}));
  }
  sheets.set(key,['=INVALID']);
  assert.throws(()=>invoke('Excel_ImportToResources'));
  assert.equal(calls.filter(c=>c.action==='Excel_ImportToResources').length,0);
  assert.deepEqual(resources.get(entry.id),['blue']);
  sheets.set(key,['green','red']);
  invoke('Excel_ImportToResources');
  assert.deepEqual(resources.get(entry.id),['green','red']);
  assert.deepEqual([...entry.items],['green','red']);
  invoke('Excel_ExportFromResources');
  state.thread=2;
  invoke('Excel_CreateFile');
  assert.throws(()=>invoke('Excel_ExportFromResources'),/worker-local/);
  invoke('CreateResource',{Name:'Example'});
  invoke('ResourceAddElement',{ResourceName:'Example',Data:'yellow'});
  assert.throws(()=>invoke('Excel_ImportToResources'),/Export this/);
  invoke('Excel_ExportFromResources');
  assert.deepEqual([...sheets.values()],[['green','red'],['yellow']]);
  assert.deepEqual(resources.get('Example'),['private']);
});

basTest('Excel arithmetic, bounded row ranges, sheet data and workbook names are verified offline and at runtime',()=>{
  const {invoke,calls}=simulator(true);
  invoke('Excel_CreateFile');
  const reject=(action,fields)=>{
    const count=calls.length;
    assert.throws(()=>block(action,fields));
    assert.throws(()=>invoke(action,{},fields));
    assert.equal(calls.length,count);
  };
  const document={sheets:[{name:'Лист',data:[['Цена',1.25],['Доступен',true]]}]};
  const converted=block('Excel_ConvertFromJSON',{Data:JSON.stringify(document)});
  assert.deepEqual(JSON.parse(converted.op.f.Data),document);
  assert.ok(!converted.op.f.Data.includes('[['));
  invoke('Excel_ConvertFromJSON',{Data:JSON.stringify(document)});
  for (const action of Object.keys(cases)) {
    for (const path of ['data/in.xlsx','data/output/example.xlsx','data/output/mcp-321-2-example.xlsx',
        'data/output/mcp-example.xlsm','data/output/mcp-../demo.xlsx','data/output/mcp-[[NAME]].xlsx'])
      reject(action,{FilePath:path});
  }
  for (const Formula of ['32','3.14*(8-1)','1/(-2)',' (2+3)*4 ']) invoke('Excel_SetFormulaToCell',{Formula});
  for (const Formula of ['=1+2','1e9','A1','1+','()','1 2','2(1)','(1','[[VAR]]','SUM(1,2)',
      '2;3','3,5','1\n2','1/0+External!A1','1|2','1'.repeat(16),'2+'.repeat(130)+'1'])
    reject('Excel_SetFormulaToCell',{Formula});
  for (const fields of [{FromRow:-1},{FromRow:2,ToRow:1},{ToRow:65536},{ToRow:1048576}])
    reject('Excel_DeleteRows',fields);
  reject('Excel_ClearCellsRange',{FromCell:'A1',ToCell:'XFD100'});
  reject('Excel_ClearSheet',{SheetIndexOrName:-1});
  for (const Data of ['{}','{"sheets":[]}','{"sheets":[{"name":"Demo","data":[]}]}',
      '{"sheets":[{"name":"Demo","data":[ [1],[1,2] ]}]}',
      '{"sheets":[{"name":"Demo","data":[ [1] ]},{"name":"demo","data":[ [2] ]}]}',
      ...['=1+1','https://example.test/','@value','-1','www.example.test','[[X]]','{{X}}',
        {formula:'3*3'},{hyperlink:'file:///example'},null].map(cell=>
        '{"sheets":[{"name":"Demo","data":[ ['+JSON.stringify(cell)+'] ]}]}')])
    reject('Excel_ConvertFromJSON',{Data});
});
