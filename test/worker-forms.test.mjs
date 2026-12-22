import test from 'node:test';
import assert from 'node:assert/strict';
import {runInNewContext} from 'node:vm';
import {workerForms,compileWorkerBlock,runWorkerBlock} from '../worker-forms.mjs';

const expr=data=>({class:'expression',data});
function worker(thread=1) {
  const values={},logs=[];
  // Only install the trusted ES5 runner, not the generated BAS source or input.
  const runner=runInNewContext('('+runWorkerBlock.toString()+')',{
    GLOBAL:values,log:s=>logs.push(s),thread_number:()=>thread,success_number:()=>7,fail_number:()=>0,_is_record:()=>false,
    _to_upper_case:s=>s.toUpperCase(),_to_lower_case:s=>s.toLowerCase(),_string_length:s=>s.length,
    _format_date:(value,fmt)=>String(fmt==='yyyy'?new Date(value).getUTCFullYear():1),
    _parse_date:value=>new Date(value),_datetime_unix_time:n=>1700000000+(n||0),
    base64_encode:s=>Buffer.from(s).toString('base64'),base64_decode:s=>Buffer.from(s,'base64').toString('utf8')
  });
  const run=(action,fields)=>runner(JSON.parse(JSON.stringify(compileWorkerBlock(action,fields).op)));
  return {values,logs,run,runner};
}

test('every advertised form emits a real native Dat, code and a JSON-only operation',()=>{
  const ids=new Set();
  for (const {action,fields} of workerForms) {
    assert.ok(!ids.has(action));
    ids.add(action);
    const input=Object.fromEntries(fields.filter(x=>x.type==='var'&&!x.data).map(f=>[f.id,'DATA']));
    const {dat,op,code}=compileWorkerBlock(action,input);
    assert.equal(dat.s,action);
    assert.equal(op.action,action);
    assert.equal(dat.v,1);
    assert.deepEqual(dat.d.map(f=>f.id),fields.map(f=>f.id));
    assert.deepEqual(JSON.parse(JSON.stringify(op)),op);
    assert.ok(code.trim());
    assert.doesNotMatch(code,/undefined|\/\*Dat:|\]\]>|section_(?:start|end|insert)\s*\(/);
    assert.deepEqual(compileWorkerBlock(action,{},dat),{dat,op,code});
  }
  assert.equal(ids.has('custom'),false);
  assert.doesNotMatch(runWorkerBlock.toString(),/\b(?:eval|Function|native|require|import|const|let)\b|=>/);
});

test('native edits inherit existing values, preserve expression mode, and do not mutate the source',()=>{
  const original={s:'setvariable',v:1,d:[
    {id:'SetVariableName',type:'text',data:'COUNT'},
    {id:'SetVariableValue',type:'constr',class:'expression',data:'42'}
  ]};
  const {dat,code,op}=compileWorkerBlock('setvariable',{SetVariableValue:'([[COUNT]] + 1) * 2'},original);
  assert.equal(original.d[1].data,'42');
  assert.equal(dat.d[1].class,'expression');
  assert.equal(code,'VAR_COUNT = ((VAR_COUNT + 1) * 2)');
  const a=worker(1),b=worker(2);
  assert.throws(()=>a.runner(op));
  assert.equal(Object.hasOwn(a.values,'VAR_COUNT'),false);
  a.values.VAR_COUNT=20;
  b.values.VAR_COUNT=10;
  a.runner(op);
  assert.equal(a.values.VAR_COUNT,42);
  assert.equal(b.values.VAR_COUNT,10);
  assert.equal(a.run('incvariable',{SetVariableName:'COUNT'}),null);
  a.run('getthreadnumber');
  b.run('getthreadnumber');
  a.run('log',{LogText:'Поток [[THREAD_INDEX]] = [[COUNT]]'});
  b.run('log',{LogText:'Поток [[THREAD_INDEX]] = [[COUNT]]'});
  assert.deepEqual(a.logs,['Поток 1 = 43']);
  assert.deepEqual(b.logs,['Поток 2 = 10']);
});

test('arithmetic is bounded, follows precedence, and cannot call methods or evaluate source',()=>{
  const w=worker();
  w.values.VAR_N=9;
  for (const [data,expected] of [['-VAR_N + 6 * (2+3) % 8',-3],['10 - 2 - 3',5],['[[N]] / 3 - 1',2],['0.5 * 4',2]]) {
    w.run('log',{LogText:expr(data)});
    assert.equal(w.logs.at(-1),expected);
  }
  for(const s of ['','f(1)','VAR_N.member','GLOBAL["VAR_N"]','[[A.B]]','2;3','3 +','[]','(4','1e999','('.repeat(80)+'1'+')'.repeat(80)])
    assert.throws(()=>compileWorkerBlock('log',{LogText:expr(s)}));
  assert.throws(()=>w.run('log',{LogText:expr('VAR_N / 0')}));
  const text='quotes " and </Script> ]]> escaped )! \u2028 ';
  const block=compileWorkerBlock('log',{LogText:text});
  assert.equal(JSON.parse(block.code.slice(4,-1)),text);
  assert.doesNotMatch(block.code,/]]>|<\/Script>|\)!|\u2028/);
  w.runner(block.op);
  assert.equal(w.logs.at(-1),text);
});

test('sleep returns the delay to the scheduler; other native blocks are synchronous',()=>{
  const w=worker();
  assert.equal(w.run('sleep',{sleepfromto:73}),73);
  assert.equal(w.run('sleep',{sleeprandom:true,sleepfrom:42,sleepto:42}),42);
  assert.equal(compileWorkerBlock('sleep',{sleepfromto:25}).code,'sleep(25)!');
  assert.equal(w.run('randomint',{MinValue:17,MaxValue:17}),null);
  assert.equal(w.values.VAR_RANDOM_NUMBER,17);
  for (const input of [{sleepfromto:0},{sleepfromto:-1},{sleepfromto:1.5},{sleeprandom:1},
    {sleeprandom:true,sleepfrom:12,sleepto:1}]) assert.throws(()=>compileWorkerBlock('sleep',input));
});

test('List blocks act on local BAS variables in the order received',()=>{
  const w=worker();
  const variable={Variable:'L'};
  w.run('CreateList',{...variable,Value1:'c',Value2:'a'});
  w.run('AddElement',{...variable,Value:'b'});
  w.run('ListSort',variable);
  w.run('ListJoin',{...variable,Separator:'/'});
  assert.equal(w.values.VAR_JOIN_RESULT_STRING,'a/b/c');
  w.run('GetElementByIndex',{...variable,Index:1,Check:true});
  assert.equal(w.values.VAR_LIST_ELEMENT,'b');
  w.run('ListLength',variable);
  assert.equal(w.values.VAR_LIST_LENGTH,2);
  w.run('CopyList',variable);
  w.run('ListCompare',{...variable,VariableSecond:'NEW_LIST'});
  assert.equal(w.values.VAR_LIST_COMPARE_RESULT,true);
  w.run('ListContains',{...variable,Value:'b'});
  assert.equal(w.values.VAR_LIST_CONTAINS,false);
  assert.throws(()=>w.run('AddElement',{Variable:'UNKNOWN',Value:'x'}));
});

test('String, DateTime, and ScriptStats use the matching built-in BAS helpers',()=>{
  const w=worker();
  w.run('to_upper_case',{string:'тест'});
  w.run('base64',{Value:'[[UPPERCASE_STRING]]',Save:'ENCODED'});
  w.run('base64',{Value:'[[ENCODED]]',Select:'decode',Save:'DECODED'});
  assert.equal(w.values.VAR_DECODED,'ТЕСТ');
  w.run('datetime_year',{String:'2026-01-02'});
  assert.equal(w.values.VAR_YEAR,2026);
  w.run('datetime_unixtime',{time_offset:15});
  assert.equal(w.values.VAR_UNIX_TIME,1700000015);
  w.run('script_stats_success_number');
  assert.equal(w.values.VAR_SUCCESS_NUMBER,7);
});

test('runtime rechecks operation kinds, target names, integer bounds and selectors',()=>{
  const w=worker();
  for (const [action,f] of [
    ['custom',{}],['__proto__',{}],['log',{LogText:['ref','bad.name']}],
    ['sleep',{sleeprandom:false,sleepfromto:2147483648}],
    ['setvariable',{SetVariableName:'bad.name',SetVariableValue:'x'}],
    ['log',{LogText:['unknown',1,2]}],['base64',{Value:'x',Select:'bad',Save:'X'}]
  ]) assert.throws(()=>w.runner({action,f}));
  for (const [action,fields] of [['custom',{}],['constructor',{}],['log',{Unknown:true}],
    ['log',{LogText:'section_start("a",1)!'}],['log',{LogText:{class:'string',data:'x',other:1}}],
    ['log',{LogText:'{{RESOURCE}}'}],['log',{LogText:'[[bad]]'}],['log',{LogText:'x'.repeat(16385)}],
    ['base64',{Value:'x',Select:'bad'}],['setvariable',{SetVariableName:'__proto__'}]])
    assert.throws(()=>compileWorkerBlock(action,fields));
  assert.equal(w.logs.length,0);
  assert.deepEqual(w.values,{});
});

test('secret field names, references and credential literals stay out of plans and logs',()=>{
  const w=worker();
  for (const text of ['[[PASSWORD]]','[[API_TOKEN]]','token=EXAMPLE','Bearer EXAMPLE','https://user:pass@example.test/'])
    assert.throws(()=>compileWorkerBlock('log',{LogText:text}),/секрет/);
  assert.throws(()=>compileWorkerBlock('setvariable',{SetVariableName:'API_KEY',SetVariableValue:'x'}),/секрет/);
  assert.throws(()=>compileWorkerBlock('log',{LogText:expr('VAR_SECRET + 1')}),/секрет/);
  assert.throws(()=>w.runner({action:'log',f:{LogText:['ref','PASSWORD']}}));
  assert.throws(()=>w.runner({action:'log',f:{LogText:'token=EXAMPLE'}}));
  w.values.VAR_TEXT='secret=EXAMPLE';
  assert.throws(()=>w.run('log',{LogText:'[[TEXT]]'}));
  assert.deepEqual(w.logs,[]);
});
