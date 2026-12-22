import test from 'node:test';
import assert from 'node:assert/strict';
import {basename} from 'node:path';
import {runtime} from '../connection.mjs';
import {nativeCatalog,nativeIds} from '../native-catalog.mjs';
import {workerInventory} from '../worker-inventory.mjs';

const root=await runtime();
const rows=await workerInventory();
const basTest=(name,body)=>test(name,{skip:basename(root)!=='31.3.4'},body);

test('Worker inventory is a read-only description of the entire native catalog',async()=>{
  const ids=await nativeIds();
  assert.ok(rows instanceof Map);
  assert.deepEqual(new Set(rows.keys()),new Set(ids.all));
  for (const [key,row] of rows) {
    assert.equal(row.id,key);
    assert.equal(row.module,ids.modules[key]);
    assert.equal(row.registered,ids.available.includes(key));
    assert.deepEqual(Object.keys(row).sort(),['category','en','fields','id','module','registered','ru']);
    assert.ok(row.en && row.ru && row.category);
    assert.equal(new Set(row.fields.map(f=>f.id)).size,row.fields.length);
    for (const field of row.fields) {
      assert.deepEqual(Object.keys(field).sort(),['id','type']);
      assert.match(field.type,/^(constr|var|check|selector|text|filter|select)$/);
      assert.doesNotMatch(field.id,/password|passwd|secret|credential|captcha|cookie|api_?key|token|proxy|session|authorization|customcode|javascript|shell|command/i);
    }
  }
  const another=await workerInventory();
  another.clear();
  assert.equal((await workerInventory()).size,ids.all.length);
  assert.throws(()=>rows.get('log').fields.push({id:'extra'}));
});

basTest('BAS 31.3.4 distinguishes registered forms and manifest-only entries',async()=>{
  const {counts}=await nativeCatalog();
  assert.equal(rows.size-counts.preparedOnly,499);
  assert.equal([...rows.values()].filter(r=>r.registered).length-counts.preparedOnly,405);
  assert.equal([...rows.values()].filter(r=>!r.registered).length,94);
  assert.equal(rows.get('Excel_ReadCell').registered,false);
  assert.deepEqual(rows.get('Excel_ReadCell').fields,[
    {id:'FilePath',type:'constr'},{id:'SheetIndexOrName',type:'constr'},
    {id:'CellAddress',type:'constr'},{id:'Save',type:'var'}
  ]);
  assert.deepEqual(rows.get('text').fields,[{id:'Selector',type:'selector'},{id:'SaveText',type:'var'}]);
  assert.deepEqual(rows.get('log').fields,[{id:'LogText',type:'constr'}]);
  assert.ok(rows.get('sleep').fields.some(f=>f.id==='sleeprandom' && f.type==='check'));
  assert.ok(rows.get('Database_CountRecords').fields.some(f=>f.id==='Table' && f.type==='select'));
  assert.ok(rows.get('JsonCreateObject').fields.some(f=>f.id==='Key3'));
  assert.ok(rows.get('ThreadSync_Semaphore').fields.some(f=>f.id==='logInterval'));
  assert.ok(rows.get('ResourceLength').fields.some(f=>f.id==='ResourceName' && f.type==='var'));
});

basTest('Sensitive operations expose names only, with no fields or executable payloads',()=>{
  const privateActions=['custom','httpauth','httpclientgetcookiesforurl','httpclientproxy','browserscript',
    'get_2fa_code','proxy','javascript','ExecuteProcess','FingerprintSwitcher_Apply','captcha',
    'Archive_Unpack','parse_url','parse_ua','get_system_path','EmbeddedLanguagesNodeJs','SQL_Query'];
  for (const id of privateActions) assert.deepEqual(rows.get(id)?.fields,[],id);
  for (const r of rows.values()) {
    if (/cookie|session|captcha|fingerprint|proxy|credential|token|login|javascript/i.test(r.id))
      assert.deepEqual(r.fields,[],r.id);
    assert.doesNotMatch(JSON.stringify(r),/<%|%>|\{\{|\[\[|https?:\/\/|data-preserve|BrowserAutomationStudio_Append/);
  }
});
