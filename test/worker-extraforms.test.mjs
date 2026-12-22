import test from 'node:test';
import assert from 'node:assert/strict';
import {appendFile,cp,mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {basename,dirname,join,resolve} from 'node:path';
import {Script} from 'node:vm';
import {runtime} from '../connection.mjs';
import {autoForms} from '../worker-autoforms.mjs';
import {extraForms,validateWorkbook} from '../worker-extraforms.mjs';
import {typedControls,workerForms} from '../worker-forms.mjs';
import {compileTemplate,installed,projectFormsForModules} from '../worker-templates.mjs';

const root=await runtime();
const basTest=(name,body)=>test(name,{skip:basename(root)!=='31.3.4'},body);
const forms=await extraForms(root);
const byName=new Map(forms.map(f=>[f.action,f]));
const code=name=>byName.get(name).code;
basTest('Additional forms have complete stock bindings and mark optional modules',async()=>{
  assert.equal(byName.size,71);
  assert.equal(forms.filter(f=>f.requiresModule).length,42);
  const known=new Set([...(await autoForms(root)),...workerForms].map(f=>f.action));
  for (const f of forms) {
    assert.equal(known.has(f.action),false,f.action);
    assert.deepEqual(new Set(Array.from(f.code.matchAll(/\{\{(\w+)\}\}/g),m=>m[1])),new Set(f.fields.map(k=>k.id)),f.action);
    assert.doesNotMatch(f.code,/<%|%>|\beval\b|\bFunction\b|\.script\(|_get_function_body/);
    assert.equal(!!f.requiresModule,['Excel','Archive','Checksum'].includes(f.module));
    assert.equal(!!f.trustedCall,/\b_call_function\b|ScriptWorker\.GetTotalLength/.test(f.code));
    if (f.trustedCall && f.action!=='ResourceLength') {
      if (f.action==='Excel_ImportToResources') {
        assert.ok(f.code.startsWith('_call_function(Excel_ReadSheet,'));
        assert.ok(f.code.includes('\n_call_function(Excel_ImportToResources,'));
      } else assert.ok(f.code.startsWith('_call_function('+f.action+','),f.action);
    }
    const fields=f.fields.map(field=>field.type!=='constr'?field:{...field,classes:field.classes||[field.class],
      optionalEmpty:!field.required && field.data==='' && field.class!=='string'});
    const values=Object.fromEntries(fields.filter(x=>x.required && x.data==='').map(x=>[x.id,
      x.workbook?'data/output/example.xlsx':x.dataFile?'data/example.'+x.dataFile[0]:x.class==='string'?'demo':'1']));
    const {dat}=typedControls(f.action,fields,values);
    assert.equal(dat.d.length,f.fields.length,f.action);
  }
});

basTest('Only pinned Excel writers have an output path. Other file actions stay read-only',()=>{
  assert.equal(forms.filter(f=>f.module==='Excel').length,38);
  for (const f of forms) {
    for (const field of f.fields) {
      assert.doesNotMatch(field.id,/^(username|password|token)$/i);
      if (field.dataFile) {
        assert.match(f.code,/Invalid data file/);
        assert.equal(field.required,true);
        assert.deepEqual(field.classes,['string']);
      }
    }
    if (f.fields.some(x=>x.outputBook)) {
      assert.equal(f.module,'Excel');
      assert.ok(f.requiresModule && f.trustedCall);
      assert.match(f.code,/Invalid workbook parameter/);
      assert.ok(!f.fields.some(x=>x.classes?.includes('expression')));
    }
    if (/^Excel_(Delete|Clear|SetFormula|Create|ConvertFromJSON|Close|Export|Import)/.test(f.action))
      assert.ok(f.fields.some(x=>x.generatedBook && x.outputBook),f.action);
    assert.doesNotMatch(f.action,/writefile|RemoveFile|ExecuteProcess|Archive_(Archive|Unpack)|ArrayToResource/i);
  }
  assert.ok(byName.get('ResourceLength').fields.find(f=>f.id==='ResourceName').resourceName);
  assert.match(code('ResourceLength'),/ScriptWorker\.GetTotalLength\(\{\{ResourceName\}\}\)/);
  assert.doesNotMatch(code('create_qr_code'),/filepath/i);
  assert.equal(byName.has('get_system_path'),false);
  assert.deepEqual(byName.get('url_component').fields.find(f=>f.id==='Select').choices.map(c=>c.value),['encode','decode']);
});

const bookPath='data/output/Учебная книга.xlsx';
const cases={
  Excel_WriteToCell:{CellAddress:'B2',Data:'Русский текст',Check:false,Check2:true},
  Excel_InsertRows:{FromRow:-1,Data:'Pens:4\nBooks:2'},
  Excel_WriteToSheet:{Data:'Item:Qty\nPens:12'},
  Excel_WriteToCellsRange:{FromCell:'B3',ToCell:'C3',Data:'Pens:12'},
  Excel_AddSheet:{SheetName:'Итоги'},
  Excel_RenameSheet:{SheetIndexOrName:{class:'string',data:'Итоги'},NewSheetName:'Итоги 2'},
  Excel_MoveSheet:{NewSheetIndex:1},
  Excel_SetStyleToCell:{CellAddress:'0*0',StyleName:'bold',StyleValue:'true'},
  Excel_SetStylesToCell:{Styles:'{"bold":true,"fontSize":14}'},
  Excel_SetStyleToCellsRange:{FromCell:'A1',ToCell:'B2',StyleName:'italic',StyleValue:'false'},
  Excel_SetStylesToCellsRange:{FromCell:'A1',ToCell:'B2',Styles:'{"italic":true,"fontColor":"AA0000"}'},
  Excel_SetColumnWidth:{ColumnIndexOrName:{class:'string',data:'B'},Width:18},
  Excel_SetRowHeight:{RowIndex:0,Height:16}
};

async function workbookForms() {
  const index=await installed();
  const enabled=projectFormsForModules('<ModulesMetaJson>{"Excel":true}</ModulesMetaJson>',index);
  return new Map(enabled.filter(f=>f.module==='Excel').map(f=>[f.action,f]));
}

basTest('Native Excel writes preserve BAS controls, synchronous wait flag and checked values',async()=>{
  const excel=await workbookForms();
  assert.deepEqual(new Set([...excel.values()].filter(f=>f.fields.some(x=>x.outputBook && !x.generatedBook)).map(f=>f.action)),
    new Set(Object.keys(cases)));
  for (const [action,input] of Object.entries(cases)) {
    const form=excel.get(action);
    const values={FilePath:bookPath,...input};
    const {dat,op,code}=compileTemplate(form,values);
    assert.equal(dat.s,action);
    assert.equal(dat.uw,'1');
    assert.equal(op.f.FilePath,bookPath);
    assert.equal(dat.d.find(x=>x.id==='FilePath').data,bookPath);
    assert.deepEqual(dat.d.map(d=>d.id),form.fields.map(d=>d.id));
    for (const [key,value] of Object.entries(values)) {
      const field=dat.d.find(f=>f.id===key);
      if (typeof value==='object') assert.equal(field.class,value.class);
      const raw=typeof value==='object'?value.data:value;
      assert.equal(field.data,typeof raw==='number'?String(raw):raw);
      assert.equal(op.f[key],raw);
    }
    assert.ok(code.includes('"Sync":(true)'));
    assert.ok(code.includes('"Timeout":(60000)'));
    assert.doesNotMatch(code,/<%|%>|\{\{\w+\}\}|\)!==/);
    // Parse only. No BAS code is run and no book is opened.
    assert.ok(code.endsWith(')!'));
    new Script(code.slice(0,-1),{filename:action});
  }
  assert.equal(compileTemplate(excel.get('Excel_ReadCell'),{FilePath:bookPath}).dat.uw,'0');
});

basTest('Excel validation rejects paths outside output, nonliteral writes, links, formulas and unsafe styles',async()=>{
  const excel=await workbookForms();
  const write=excel.get('Excel_WriteToCell');
  for (const FilePath of ['data/in.xlsx','data/output/../in.xlsx','data/output/a.xlsm','data/output/NUL.xlsx',
    'data/output/COM1.xlsx','data/output/[[NAME]].xlsx','C:/data/output/a.xlsx','data/output/a/b.xlsx','data/output/a.xlsx:stream'])
    assert.throws(()=>compileTemplate(write,{FilePath,Data:'Example'}),FilePath);
  for (const Data of ['=1+1','+A1','@A1','A: =1+1','A\n=1+1','https://example.test/','[[NUMBER]]',{class:'expression',data:'13'}])
    assert.throws(()=>compileTemplate(write,{FilePath:bookPath,Data}));
  const bad=[
    ['Excel_WriteToCellsRange',{FromCell:'C4',ToCell:'B2'}],
    ['Excel_WriteToCell',{CellAddress:'XFE1'}],
    ['Excel_AddSheet',{SheetName:'Bad/Name'}],
    ['Excel_SetStylesToCell',{Styles:'{"hyperlink":"https://example.test"}'}],
    ['Excel_SetStylesToCell',{Styles:'{"__proto__":{}}'}],
    ['Excel_SetStyleToCell',{StyleName:'formula',StyleValue:'1'}],
    ['Excel_SetRowHeight',{RowIndex:-1}]
  ];
  for (const [action,extra] of bad)
    assert.throws(()=>compileTemplate(excel.get(action),{FilePath:bookPath,...cases[action],...extra}));
  const dat={uw:'0'};
  assert.throws(()=>validateWorkbook(write,{FilePath:bookPath,Data:['ref','NUMBER']},dat));
  assert.equal(dat.uw,'0');
});

basTest('Array outputs keep every match or column when a single named output is requested',()=>{
  assert.match(code('RegexpFirst'),/\{\{GroupsAsList\}\} = regexp_result/);
  assert.match(code('RegexpFirst'),/\{\{Result\}\} = regexp_result\[0\]/);
  assert.match(code('parse_csv_string'),/\{\{ResultAsList\}\} = csv_res/);
  assert.match(code('split_to_lines'),/\\r\?\\n/);
  assert.match(code('ThreadSync_SemaphoreInfo'),/\{\{queueSave\}\} = syncInfo\["queue"\]/);
});

basTest('Prepared projects apply module flags, path constraints and BAS resource metadata',async()=>{
  const index=await installed();
  const enabled=projectFormsForModules('<ModulesMetaJson>{&quot;Excel&quot;:true,&quot;Archive&quot;:true,&quot;Checksum&quot;:true}</ModulesMetaJson>',index);
  const disabled=projectFormsForModules('<ModulesMetaJson>{"Excel":false,"Archive":false,"Checksum":false}</ModulesMetaJson>',index);
  for (const f of forms) {
    assert.ok(enabled.some(t=>t.action===f.action),f.action);
    assert.equal(disabled.some(t=>t.action===f.action),!f.requiresModule,f.action);
  }
  const get=action=>enabled.find(t=>t.action===action);
  const {dat,op}=compileTemplate(get('ResourceLength'),{ResourceName:'Inventory'});
  const resource=dat.d.find(d=>d.id==='ResourceName');
  assert.equal(resource.type,'var');
  assert.equal(resource.class,undefined);
  assert.equal(op.f.ResourceName,'Inventory');
  assert.equal(compileTemplate(get('Excel_ReadCell'),{FilePath:'data/test.xlsx'}).op.f.FilePath,'data/test.xlsx');
  for (const FilePath of ['data/test.csv','data/../test.xlsx','C:/test.xlsx','data/[[SHEET]].xlsx'])
    assert.throws(()=>compileTemplate(get('Excel_ReadCell'),{FilePath}));
  assert.throws(()=>compileTemplate(get('url_component'),{string:'hello',Select:'unsafe'}));
});

basTest('Pinned element QR reader uses a native CSS selector and guards the decoded result',async()=>{
  const {forms:active}=await installed();
  const form=active.find(f=>f.action==='read_qr_code_element');
  const {dat,op,code}=compileTemplate(form,{Selector:'>CSS>.product-qr',Save:'PRODUCT_LABEL'});
  assert.equal(dat.p.css,'>CSS>.product-qr');
  assert.equal(dat.p.is_image,false);
  assert.equal(op.f.Selector,dat.p.css);
  assert.deepEqual(dat.d.map(d=>d.id),['Save']);
  assert.match(code,/get_element_selector\(_SELECTOR, false\)\.render_base64\(\)!/);
  assert.match(code,/Unsupported QR payload/);
  assert.ok(code.includes(':\\/\\/[^\\/?#]*@'));
  assert.match(code,/_qr\.read\(_result\(\)\)/);
  assert.throws(()=>compileTemplate(form,{Selector:'[[USER_INPUT]]'}));
  assert.throws(()=>compileTemplate(form,{Selector:'>CSS>.product-qr',script:'ignored'}));
});

basTest('Changing one module template disables only that action',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'bas-extraforms-'));
  t.after(async()=>{
    assert.equal(dirname(resolve(dir)),resolve(tmpdir()));
    assert.ok(basename(dir).startsWith('bas-extraforms-'));
    await rm(dir,{recursive:true,force:true});
  });
  assert.deepEqual(await extraForms(dir),[]);
  const folder=join(dir,'modules','URL');
  await cp(join(root,'modules','URL'),folder,{recursive:true});
  assert.equal((await extraForms(dir)).length,6);
  await appendFile(join(folder,'url_component_select.js'),'\n/* alternate select */');
  const remaining=await extraForms(dir);
  assert.equal(remaining.length,5);
  assert.equal(remaining.some(f=>f.action==='url_component'),false);
  const excel=join(dir,'modules','Excel');
  await cp(join(root,'modules','Excel'),excel,{
    recursive:true,filter:src=>basename(src)==='Excel' || /\.(?:js|json)$/i.test(src)
  });
  assert.equal((await extraForms(dir)).filter(f=>f.module==='Excel').length,38);
  await appendFile(join(excel,'engine.js'),'\n/* alternate local engine */');
  assert.ok(!(await extraForms(dir)).some(f=>f.module==='Excel'));
});
