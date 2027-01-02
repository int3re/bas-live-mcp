import test from 'node:test';
import assert from 'node:assert/strict';
import { buildNative, inspectNative } from '../native-actions.mjs';

// Small, synthetic extracts of BAS 31.3.4 toolbox forms. No editor or project files.
const input = (id,data='',mode='string') => ({
  id,type:'constr',data,class:mode,classes:[mode,'expression']
});
const variable = (id,data) => ({id,type:'var',data});
const get = {
  action:'httpclientget',options:{timeout:null},
  fields:[input('Value'),input('Headers'),input('Method','GET'),{id:'Check',type:'check',data:true}]
};
const text = {
  action:'text',needsSelector:true,options:{timeout:null,waitElement:true,failAction:true},
  fields:[variable('SaveText','SAVED_TEXT')]
};
const cache = {
  action:'getallcache',options:{},filterTypes:['Equals','Starts'],
  fields:[{id:'urlFilters',type:'filter',data:[]},input('cacheLimit','0','int'),
    {id:'cachePayloadVersion',type:'text',data:'2'}]
};
const target={project:'C:/fixtures/unit.xml',revision:'revision-A',id:111};
const field = (fields,id) => fields.find(item=>item.id===id);

function offline(form,{dat,comment,ids=[form.action],revision=target.revision,busy=false}={}) {
  const reads=[], renders=[];
  return {
    reads,renders,
    async request(op,args) {
      assert.equal(op,'nativeInfo');
      assert.equal(args.project,target.project);
      reads.push(args);
      if (args.revision && args.revision!==revision) throw Error('Версия сценария изменилась');
      return {ids,revision,busy,...(args.id ? {dat,comment} : {})};
    },
    async form(args) {
      renders.push(args);
      return structuredClone(form);
    }
  };
}

test('new HTTP block serializes supplied fields only, preserving types and BAS switch flags',()=>{
  const result=buildNative({...target,mode:'after',comment:'Проверка',fields:{
    Value:'https://example.test/items',Method:{class:'expression',data:'[[METHOD]]'},Check:false
  },options:{timeout:12000}},get);
  assert.deepEqual(result.dat,{
    s:'httpclientget',v:1,f:[],uw:'0',ut:'0',um:'0',ue:'0',usp:'0',uto:'1',uti:'12000',
    d:[
      {id:'Value',type:'constr',class:'string',data:'https://example.test/items'},
      {id:'Method',type:'constr',class:'expression',data:'[[METHOD]]'},
      {id:'Check',type:'check',data:false}
    ]
  });
  assert.deepEqual(result.checkKeys,['Value','Method','Check']);
  assert.deepEqual(result.checkOptions,['uto']);
  assert.equal(result.checkSelector,false);
  assert.equal(result.comment,'Проверка');
});

test('partial update preserves unedited data, legacy metadata and field mode without mutating its input',async()=>{
  const original={s:get.action,v:1,uto:'1',uti:'8000',uw:'1',f:[{type:'Equals'}],d:[
    {id:'Method',type:'constr',class:'expression',data:'[[OLD]]',is_def:false},
    {id:'Check',type:'check',data:false,is_def:false},
    {id:'Legacy',type:'text',data:'older BAS'},
    {id:'Value',type:'constr',class:'string',data:'https://example.test/'}
  ]};
  const before=structuredClone(original);
  const c=offline(get,{dat:original});
  const update=await inspectNative(c,{...target,mode:'update',fields:{Method:'[[NEW]]',Check:true}},true);
  assert.deepEqual(c.reads,[target]);
  assert.deepEqual(update.checkKeys,['Method','Check','Value']);
  assert.deepEqual(update.dat,{...before,d:[
    {...before.d[0],data:'[[NEW]]'},{...before.d[1],data:true,is_def:true},...before.d.slice(2)
  ]});
  assert.notEqual(update.dat.f,original.f);
  assert.deepEqual(original,before);
  const cleared=buildNative({options:{timeout:null}},get,original);
  assert.equal(cleared.dat.uto,'0');
  assert.equal(Object.hasOwn(cleared.dat,'uti'),false);
  assert.deepEqual(cleared.dat.d,original.d);
});

test('CSS selectors, optional flags and output variables survive partial edits',async()=>{
  const css='>CSS>main h1';
  const c=offline(text);
  const inserted=await inspectNative(c,{...target,action:'element_get_text',mode:'after',
    selector:css,fields:{SaveText:'TITLE'},options:{waitElement:false}},true);
  assert.equal(c.reads[0].id,undefined);
  assert.deepEqual(c.renders,[{action:'text',image:false,functionName:undefined}]);
  assert.deepEqual(inserted.dat.p,{is_image:false,version:'1.0',current:'css',css,
    css1:'',css2:'',css3:'',match:'',xpath:'',at:'0, 0',we:false,fa:true});
  assert.deepEqual(inserted.dat.d,[variable('SaveText','TITLE')]);
  assert.ok(inserted.checkSelector);
  const updated=buildNative({options:{failAction:false}},text,inserted.dat);
  assert.deepEqual(updated.dat.p,{...inserted.dat.p,fa:false});
  assert.deepEqual(updated.checkOptions,['fa']);
  assert.equal(updated.checkSelector,false);
  const schema=await inspectNative(offline(text,{dat:updated.dat}),target);
  assert.equal(schema.selector,css);
  assert.deepEqual(schema.options,{timeout:null,waitElement:false,failAction:false});
});

test('image mode requires image data and drops image-only controls when returning to a CSS selector',()=>{
  const image={...text,fields:[...text.fields,input('ImageBase64'),input('Threshold','90','int'),input('Scroll')]};
  const fields={ImageBase64:'AA==',Threshold:85,Scroll:'true',SaveText:'TITLE'};
  const created=buildNative({image:true,fields},image,undefined,true);
  assert.deepEqual(created.dat.p,{is_image:true,we:true,fa:true});
  assert.equal(field(created.dat.d,'Threshold').data,'85');
  const changed=buildNative({selector:'>CSS>.headline'},text,created.dat,false);
  assert.deepEqual(changed.dat.d,[variable('SaveText','TITLE')]);
  assert.equal(changed.dat.p.is_image,false);
  assert.throws(()=>buildNative({},image,undefined,true),/ImageBase64/);
  assert.throws(()=>buildNative({selector:'>CSS>h1',fields},image,undefined,true),/без selector/);
  assert.throws(()=>buildNative({},text),/selector/);
  assert.throws(()=>buildNative({selector:'  '},text),/Пустой селектор/);
  assert.throws(()=>buildNative({selector:'>CSS>h1'},get),/нет селектора/);
});

test('switches map to the editor metadata and only explicit options override existing flags',()=>{
  const form={action:'focus',fields:[],needsSelector:true,options:{scroll:false,emulation:false,timeout:null}};
  const block=buildNative({selector:'>CSS>footer',options:{scroll:true,emulation:true}},form);
  assert.deepEqual(block.checkOptions,['usp','ue']);
  assert.equal(block.dat.usp,'1');
  assert.equal(block.dat.ue,'1');
  const next=buildNative({options:{scroll:false}},form,block.dat);
  assert.equal(next.dat.usp,'0');
  assert.equal(next.dat.ue,'1');
  const load={action:'load',fields:[input('LoadUrl')],options:{wait:true,timeout:null}};
  const initial=buildNative({},load);
  assert.equal(initial.dat.uw,'1');
  assert.equal(buildNative({options:{wait:false}},load,initial.dat).dat.uw,'0');
});

test('cache filters retain BAS shape and only new blocks get the current cachePayloadVersion',()=>{
  const filters=[{type:'Starts',value:{class:'string',data:'https://example.test/',unused:42}}];
  const block=buildNative({fields:{urlFilters:filters,cacheLimit:15}},cache);
  assert.deepEqual(block.dat.d,[
    {id:'urlFilters',type:'filter',data:[{type:'Starts',value:{class:'string',data:'https://example.test/'}}]},
    {id:'cacheLimit',type:'constr',class:'int',data:'15'},
    {id:'cachePayloadVersion',type:'text',data:'2'}
  ]);
  const legacy={s:cache.action,v:1,d:[],f:[]};
  const changed=buildNative({fields:{urlFilters:[]}},cache,legacy);
  assert.deepEqual(changed.dat.d,[{id:'urlFilters',type:'filter',data:[]}]);
  assert.throws(()=>buildNative({fields:{urlFilters:'Starts'}},cache),/массив/);
  assert.throws(()=>buildNative({fields:{urlFilters:[{type:'Bogus'}]}},cache),/тип фильтра/);
  assert.throws(()=>buildNative({fields:{urlFilters:[{type:'Equals',value:{class:'string',data:'/*Dat:bad*/'}}]}},cache),/Dat/);
});

test('changing a project function replaces stale parameter and result controls',async()=>{
  const original={s:'executefunction',d:[
    {id:'FunctionName',type:'text',data:'Before'},variable('Save','RESULT'),
    {id:'ParamId_78',type:'constr',class:'string',data:'old'}
  ]};
  const form={action:original.s,fields:[{id:'FunctionName',type:'text',data:''},input('ParamId_79')],options:{}};
  const c=offline(form,{dat:original});
  const updated=await inspectNative(c,{...target,mode:'update',fields:{FunctionName:'After',ParamId_79:'new'}},true);
  assert.equal(c.renders[0].functionName,'After');
  assert.deepEqual(updated.dat.d,[
    {id:'FunctionName',type:'text',data:'After'},{id:'ParamId_79',type:'constr',class:'string',data:'new'}
  ]);
});

test('unknown controls, illegal classes, malformed values and embedded BAS metadata are rejected',()=>{
  const timeout={action:'timeout',options:{},fields:[input('Value','60000','int'),
    {id:'Type',type:'select',data:'general',choices:[{value:'general'},{value:'fullpageload'},{value:'solver'}]}]};
  assert.equal(field(buildNative({fields:{Type:'fullpageload'}},timeout).dat.d,'Type').data,'fullpageload');
  assert.throws(()=>buildNative({fields:{Type:'other'}},timeout),/списке Type/);
  for (const data of ['','  ','NaN','Infinity','[[DELAY]]']) {
    assert.throws(()=>buildNative({fields:{Value:data}},timeout),/требуется число/);
  }
  const expression={class:'expression',data:'[[DELAY]]'};
  assert.deepEqual(buildNative({fields:{Value:expression}},timeout).dat.d,[{id:'Value',type:'constr',...expression}]);
  assert.throws(()=>buildNative({fields:{Unknown:'unused'}},get),/Неизвестное поле/);
  assert.throws(()=>buildNative({options:{target:true}},get),/не поддерживает/);
  assert.throws(()=>buildNative({fields:{Check:'false'}},get),/true или false/);
  assert.throws(()=>buildNative({fields:{Check:expression}},get),/class недопустим/);
  assert.throws(()=>buildNative({fields:{Method:{class:'int',data:1}}},get),/Неизвестный класс/);
  assert.throws(()=>buildNative({fields:{Value:[]}},get),/формат/);
  for (const data of ['/*Dat:abc*/','section_start(1)','section_insert (2)','section_end()','a\0b']) {
    assert.throws(()=>buildNative({fields:{Value:data}},get),/Dat/);
  }
  assert.throws(()=>buildNative({fields:{Headers:'x'.repeat(1024*1024)}},get),/1 МБ/);
});

test('schema masks sensitive values and query strings and returns only controls present in this form',async()=>{
  const dat={s:get.action,uto:'1',uti:'7000',d:[
    {id:'Value',type:'constr',class:'string',data:'https://example.test/path?name=MASK_QUERY'},
    {id:'Headers',type:'constr',class:'string',data:'X-Private: MASK_HEADER'},
    {id:'Method',type:'constr',class:'expression',data:'[[METHOD]]'},
    {id:'Legacy',type:'text',data:'MASK_OLD'}
  ]};
  const c=offline(get,{dat,comment:'Проверка token=MASK_COMMENT',busy:true});
  const info=await inspectNative(c,target);
  assert.deepEqual(c.reads,[{...target,readHeader:true},{project:target.project,revision:target.revision}]);
  assert.equal(info.busy,true);
  assert.equal(info.options.timeout,7000);
  assert.equal(field(info.fields,'Value').data,'https://example.test/path');
  assert.equal(field(info.fields,'Headers').data,'[redacted]');
  assert.equal(field(info.fields,'Method').class,'expression');
  assert.equal(field(info.fields,'Check').data,true);
  assert.equal(field(info.fields,'Legacy'),undefined);
  assert.doesNotMatch(JSON.stringify(info),/MASK_/);
  assert.match(field(dat.d,'Headers').data,/MASK_HEADER/);
});

test('custom has a readable schema but only bas_edit may write it',async()=>{
  const custom=offline(get,{ids:['custom'],dat:{s:'custom',d:[{id:'Code',data:'log(123)'}]}});
  const schema=await inspectNative(custom,target);
  assert.equal(schema.fields[0].data,'log(123)');
  assert.equal(schema.editTool,'bas_edit');
  await assert.rejects(inspectNative(custom,{...target,mode:'update',action:'CUSTOM'},true),/bas_edit/);
  assert.equal(custom.renders.length,0);
});

test('schema and edits reject disabled actions, unsupported aliases and mismatched types',async()=>{
  const c=offline(get,{ids:['custom',get.action,'load'],dat:{s:get.action,d:[]}});
  for (const editing of [false,true]) {
    for (const action of ['Excel_CreateFile','createOrClearExcelFile','missing']) {
      await assert.rejects(inspectNative(c,{project:target.project,action},editing),/отсутствует/);
    }
    await assert.rejects(inspectNative(c,{...target,mode:'update',action:'load'},editing),/replace/);
  }
  assert.equal(c.renders.length,0);
  await assert.rejects(inspectNative(offline(get,{ids:['load']}),{project:target.project,action:'load'}),/не подтвердил/);
});

test('database criteria use a separate collection and cannot migrate across tables implicitly',async()=>{
  const pred={tableid:'1',columnid:'2',type:'StringEquals',id:1,val:'"hello"'};
  const form={action:'Database_CountRecords',options:{},databaseTables:[{id:'1'},{id:'3'}],
    fields:[{id:'Table',data:'1',type:'select',choices:[{value:'1'},{value:'3'}]}]};
  const orig={s:form.action,f:[pred],d:[{id:'Table',data:'1',type:'select'}]};
  const c=offline(form,{dat:orig});
  const schema=await inspectNative(c,target);
  assert.deepEqual(schema.databaseFilters,[{tableId:'1',columnId:'2',type:pred.type,value:{class:'expression',data:pred.val}}]);
  assert.throws(()=>buildNative({fields:{Table:'3'}},form,orig),/одной таблице/);
  assert.throws(()=>buildNative({databaseFilters:[]},get),/не поддерживает/);
  const added=buildNative({fields:{Table:'1'},databaseFilters:schema.databaseFilters},{...form,preparedFilters:[pred]});
  assert.deepEqual(added.dat.f,orig.f);
  const cleared=buildNative({databaseFilters:[],fields:{Table:'3'}},{...form,preparedFilters:[]},orig);
  assert.deepEqual(cleared.dat.f,[]);
  assert.deepEqual(orig.f,[pred]);
});

test('schema rechecks the revision after rendering and refuses stale results',async()=>{
  const c=offline(get);
  const read=c.request;
  c.request=async(op,args)=>{
    if (c.renders.length) {
      assert.equal(args.revision,target.revision);
      throw Error('Версия сценария изменилась');
    }
    return read(op,args);
  };
  await assert.rejects(inspectNative(c,{project:target.project,action:get.action}),/Версия/);
});
