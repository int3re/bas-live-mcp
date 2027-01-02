import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile,realpath} from 'node:fs/promises';
import {verifyWorkerRoot} from '../runtime-browser.mjs';
import {prepareWorker} from '../worker-project.mjs';
import {parseWorkerXml} from '../worker-xml.mjs';
import {installed,projectTemplates,projectFormsForModules,templateSource,compileTemplate} from '../worker-templates.mjs';

const path=await realpath(new URL('../examples/test_vidu_browser_fixed.xml',import.meta.url));
const xml=await readFile(path,'utf8');
const inventory=await installed();
const auto=projectFormsForModules(xml,inventory);
const parse=rows=>projectTemplates(rows,'p',inventory.ids,auto).filter(t=>t.dom);
const rows=parseWorkerXml(xml);
const forms=parse(rows);

test('Studio wait, nowait and folded exist become original DOM defaults without a library',async()=>{
  const keys=['28579173','429510061','144147404','505360618'];
  assert.deepEqual(forms.map(f=>String(f.sourceId)),keys);
  assert.doesNotMatch(templateSource(forms),/__basMcpDom/);
  const defaults=JSON.parse(templateSource(forms,'cdp').match(/GLOBAL\.__basMcpDomDefaults=(.*);/)[1]);
  assert.deepEqual(Object.keys(defaults).sort(),keys.slice().sort());
  assert.equal(defaults[28579173].domTimeoutMs,15000);
  assert.equal(defaults[429510061].domTimeoutMs,1000);
  assert.equal(defaults[144147404].f.Save,'TEST_DOM_FIRST');
  assert.equal(defaults[505360618].f.Save,'TEST_DOM_SECOND');
  assert.equal(defaults[144147404].f.Check,false);
  const preview=await prepareWorker(path,null,true);
  assert.equal(preview.domBlocks,4);
  assert.equal(preview.domSource,'native');
  assert.equal(preview.typed,12);
  assert.equal(preview.libraryTemplates,0);
});

test('export retains Studio flags and generates actions from the edited controls',()=>{
  const text=forms.find(f=>f.action==='text');
  const compiled=compileTemplate(text,{Selector:'>CSS> main',SaveText:'NEW_TITLE'});
  assert.deepEqual(compiled.dat.p,{...text.dat.p,css:'>CSS> main'});
  assert.equal(compiled.dat.uti,text.dat.uti);
  assert.match(compiled.code,/\.nowait\(\)\.text\(\)!/);
  assert.match(compiled.code,/VAR_NEW_TITLE = _result/);
  assert.equal(compiled.op.f.Selector,'>CSS> main');
  assert.equal(compiled.op.domTimeoutMs,1000);
  for (const original of forms) {
    const edited=original.action==='text'?compiled:compileTemplate(original,{Check:true});
    const row=rows.find(r=>r.id===original.sourceId);
    const [reloaded]=parse([{...row,dat:edited.dat,code:edited.code.replaceAll('\n','\r\n')}]);
    assert.deepEqual(compileTemplate(reloaded).op,edited.op);
  }
});

test('a selector and a matching action label alone do not claim a DOM default',()=>{
  const wait=rows.find(r=>r.action==='waitelement');
  const text=rows.find(r=>r.action==='text');
  const exist=rows.find(r=>r.action==='exist');
  for(const sample of [
    {...wait,code:wait.code.replace('15000','10000')},
    {...wait,dat:{...wait.dat,uto:'auto'}},
    {...text,code:text.code.replace('TEST_TITLE','OTHER')},
    {...text,code:text.code.replace('.nowait()','')},
    {...text,dat:{...text.dat,d:text.dat.d.concat(text.dat.d)}},
    {...text,dat:{...text.dat,p:{...text.dat.p,we:'false'}}},
    {...exist,code:exist.code+'\nlog("extra")'},
    {...exist,code:exist.code.replace('== 1','== 0')},
    {...exist,dat:{...exist.dat,p:{...exist.dat.p,css:'>CSS> main'}}}
  ]) assert.equal(parse([sample]).length,0,sample.action);
});

test('private Studio worker directory must match the active PID and exact manifest directory',async()=>{
  const host='C:/Apps/BAS',cwd='C:/Lab/Private/Apps/BAS';
  const live={background:true,pid:81,cwd};
  const check=(dir,state)=>verifyWorkerRoot(81,host,dir,async()=>state);
  assert.ok(await check('C:\\Apps\\BAS',null));
  assert.ok(await check(cwd.toLowerCase(),live));
  for (const state of [null,{...live,background:false},{...live,pid:82},{...live,cwd:host}])
    assert.equal(await check(cwd,state),false);
  assert.equal(await check(cwd+'/other',live),false);
  assert.equal(await check('relative',live),false);
});
