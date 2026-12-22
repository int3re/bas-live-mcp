import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {parseWorkerXml,prepareWorkerXml,exportWorkerXml} from '../worker-xml.mjs';

const demo=await readFile(new URL('../examples/BAS-MCP-Demo.xml',import.meta.url),'utf8');
const logData=data=>({s:'log',v:1,d:[{id:'LogText',type:'constr',class:'string',data}]});
const tag=dat=>'/*Dat:'+Buffer.from(JSON.stringify(dat)).toString('base64')+'*/';
const label=String.raw`"\u007b\u0022n\u0022:\u0022Привет\u0022,\u0022c\u0022:\u00223\u0022,\u0022e\u0022:true\u007d"`;
const nested=demo.replace(/section_start\("",100\)![\s\S]*?section_end\(\)!/,[
  'section_start("TestFunction", 101)!',
  'function TestFunction()',
  '{',
  'section_insert()',
  '   section_start("", 102)!',
  '   '+tag({s:'if',d:[{id:'IfExpression',data:'true'}]}),
  '   _if(true,function(){',
  '   section_insert()',
  '      _set_goto_label("_internal_123")!section_start('+label+',103)!',
  '      '+tag(logData('original')),
  '      log("original")',
  '      section_end()!',
  '   })!',
  '   section_end()!',
  '}',
  'section_end()!',
  '_call(_on_start, null)!',
  'section_start("", 104)!',
  '/*',
  'section_start("ignore", 777)!',
  'section_end()!',
  '*/',
  'log("section_insert()")',
  'section_end()!',
  'section_start("", 105)!',
  tag(logData('end')),
  'log("end")',
  'section_end()!'
].join('\n')).replace(/\r?\n/g,'\r\n');
const change=(id,mode,anchor,value,comment)=>({id,mode,anchor,dat:logData(value),code:'log('+JSON.stringify(value)+')',comment});

test('native and raw sections retain nested function ancestry, metadata and source order',()=>{
  const rows=parseWorkerXml(nested);
  assert.deepEqual(rows.map(r=>[r.id,r.action,r.parentId,r.functionId,r.container]),[
    [102,'if',101,101,true],[103,'log',102,101,false],[104,'raw',0,0,false],[105,'log',0,0,false]
  ]);
  assert.equal(rows[1].functionName,'TestFunction');
  assert.equal(rows[1].comment,'Привет');
  assert.equal(rows[1].code,'log("original")');
  assert.equal(rows[2].dat,null);
  assert.equal(rows[3].functionName,'Main');
  assert.deepEqual(rows[1].dat,logData('original'));
  assert.equal(parseWorkerXml(demo)[0].action,'setvariable');
});

test('instrumentation surrounds each native/raw body without touching function, initializer or Main startup',()=>{
  const live=prepareWorkerXml(nested,[103]);
  assert.deepEqual([...live.matchAll(/__basMcpBefore\((\d+)\)!/g)].map(m=>+m[1]),[102,103,104,105]);
  assert.deepEqual([...live.matchAll(/__basMcpAfter\((\d+)\)!/g)].map(m=>+m[1]),[103,102,104,105]);
  assert.deepEqual([...live.matchAll(/__basMcpChanged\((\d+)\)/g)].map(m=>+m[1]),[103]);
  assert.ok(live.includes('_call(_on_start, null)!\r\nsection_start("", 104)!'));
  assert.ok(live.includes(tag(logData('original'))+'\r\n      __basMcpBefore(103)!\r\n      _if(!__basMcpChanged(103),function(){\r\n      log("original")\r\n      })!\r\n      __basMcpAfter(103)!\r\n      section_end()!'));
  assert.equal(live.split('section_start("", 102)!')[0],nested.split('section_start("", 102)!')[0]);
  assert.deepEqual(parseWorkerXml(live).map(r=>r.id),[102,103,104,105]);
  assert.throws(()=>prepareWorkerXml(live,[103]));
  for (const id of [0,101,102,104,999]) assert.throws(()=>prepareWorkerXml(nested,[id]));
});

test('export preserves labels, hidden settings, comments, concurrent inserts and unrelated XML',()=>{
  const comment='Комментарий "✓" > ]]> \\ end';
  const changes=[
    change(201,'before',103,'one','first'),
    change(202,'after',103,'two'),
    change(103,'update',103,'changed',comment),
    change(203,'before',103,'three'),
    change(204,'after',103,'four'),
    change(205,'before',104,'five'),
    change(206,'after',102,'six')
  ];
  const out=exportWorkerXml(nested,changes);
  const rows=parseWorkerXml(out);
  assert.deepEqual(rows.map(r=>r.id),[102,201,203,103,202,204,206,205,104,105]);
  assert.deepEqual(rows.filter(r=>r.parentId===102).map(r=>r.dat.d[0].data),['one','three','changed','two','four']);
  assert.equal(rows.find(r=>r.id===206).parentId,101);
  assert.equal(rows.find(r=>r.id===205).parentId,0);
  const updated=rows.find(r=>r.id===103);
  assert.deepEqual(updated.metadata,{n:comment,c:'3',e:true});
  assert.equal(updated.code,'log("changed")');
  assert.equal(rows[1].comment,'first');
  assert.ok(out.includes('_set_goto_label("_internal_123")!section_start('));
  assert.equal(out.slice(out.indexOf('</Script>')),nested.slice(nested.indexOf('</Script>')));
  assert.equal(exportWorkerXml(nested,[]),nested);
  const preserved=exportWorkerXml(nested,[change(103,'update',103,'new')]);
  assert.ok(preserved.includes('section_start('+label+',103)!'));
  assert.equal(parseWorkerXml(exportWorkerXml(nested,[change(103,'update',103,'new','')]))[1].comment,'');
});

test('handles legacy entity-encoded scripts and keeps exported XML self-contained',()=>{
  const legacy=demo.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/,(_,s)=>s.replaceAll('"','&quot;'));
  const out=exportWorkerXml(legacy,[change(209,'after',100,'x < y && y > z')]);
  assert.ok(out.includes('x &lt; y &amp;&amp; y &gt; z'));
  assert.equal(parseWorkerXml(out)[1].code,'log("x < y && y > z")');
  const prepared=prepareWorkerXml(legacy,[100]);
  assert.ok(prepared.includes('<Script><![CDATA['));
  assert.equal(parseWorkerXml(prepared)[0].id,100);
});

test('malformed, incomplete or ambiguous sections are rejected before writing',()=>{
  for (const broken of [
    nested.replace('section_start("", 105)!','section_start("", 104)!'),
    nested.replace('section_start("", 105)!','section_start("", -12)!'),
    nested.replace('section_start("", 105)!','section_start("", nope)!'),
    nested.replace('section_insert()',''),
    nested.replace('section_insert()','section_insert() section_insert()'),
    nested.replace('section_end()!',''),
    nested.replace('section_end()!','section_end()!\r\nsection_end()!'),
    nested.replace('/*Dat:','/*Dat:%'),
    nested.replace('/*Dat:','/*Dat:YQ==*/ /*Dat:'),
    nested.replace('</Script>','</Script><Script></Script>'),
    nested.replace('section_start("", 105)!','x();section_start("", 105)!')
  ]) assert.throws(()=>parseWorkerXml(broken),/XML BAS/);
});

test('export refuses unmatched anchors, duplicate IDs, raw script inputs and structural edits',()=>{
  const base=change(200,'after',103,'x');
  for (const changes of [
    [base,base],[{...base,id:101}],[{...base,id:102}],[{...base,id:0}],
    [base,{...base,id:201,anchor:200}],[{...base,anchor:0}],[{...base,anchor:101}],
    [change(102,'update',102,'bad')],[change(104,'update',104,'bad')],
    [{...base,mode:'update'}],[{...base,mode:'unknown'}],
    [{...base,dat:{s:'custom',d:[]}}],[{...base,code:'section_end()!'}],
    [{...base,code:'/*Dat:YQ==*/'}],[{...base,code:']]>'}]
  ]) assert.throws(()=>exportWorkerXml(nested,changes),/XML BAS/);
});
