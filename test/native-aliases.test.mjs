import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { nativeAliases, resolveNativeName } from '../native-aliases.mjs';
import { nativeCatalog } from '../native-catalog.mjs';
import { catalog } from '../catalog.mjs';

test('native names and aliases select only an unambiguous listed ID',()=>{
  const ids=['text','typeelement','JsonGetValue','JsonGetAllValues','httpclientstatus','getallcache','load'];
  assert.equal(resolveNativeName('text',ids),'text');
  assert.equal(resolveNativeName(' LOAD ',ids),'load');
  assert.equal(resolveNativeName('element_get_text',ids),'text');
  assert.equal(resolveNativeName('element_move_click_and_type',ids),'typeelement');
  assert.equal(resolveNativeName('JSONGET',ids),'JsonGetValue');
  assert.equal(resolveNativeName('JsonGetAll',ids),'JsonGetAllValues');
  assert.equal(resolveNativeName('HttpGetStatus',ids),'httpclientstatus');
  assert.equal(resolveNativeName('getCapturedBrowserNetworkEntries',ids),'getallcache');
  assert.equal(resolveNativeName('element_get_text',[...ids,'element_get_text']),'element_get_text');
  assert.equal(resolveNativeName('text',['Text','text']),'text');
  assert.equal(resolveNativeName('TEXT',['Text','text']),undefined);
  assert.equal(resolveNativeName('element_get_text',['Text','TEXT']),undefined);
  for(const name of ['element-get-text','get_text','get','HttpGet','Json','value','__proto__','toString',null,42,''])
    assert.equal(resolveNativeName(name,ids),undefined);
});

test('disabled module aliases are usable only if the caller explicitly includes those forms',()=>{
  assert.equal(resolveNativeName('readExcelSheet',['read_file','Excel_ReadCell']),undefined);
  assert.equal(resolveNativeName('readExcelSheet',['Excel_ReadSheet']),'Excel_ReadSheet');
  assert.equal(resolveNativeName('read_file',['filesystem_readfile']),'filesystem_readfile');
  assert.equal(resolveNativeName('read_binary_file_to_base64',['filesystem_readfile']),'filesystem_readfile');
});

test('every configured spelling maps a documented BAS Agent function to a real Studio form',async t=>{
  const docs=JSON.parse(await readFile(new URL('../catalog/actions.json',import.meta.url),'utf8'));
  const names=new Set(docs.modules.flatMap(m=>m.actions.map(a=>a.name)));
  const all=[],available=[];
  for(let offset=0;offset!==null;) {
    const page=await nativeCatalog({offset,limit:100});
    if(page.runtime!=='31.3.4') {t.skip('Reference installation is BAS 31.3.4'); return;}
    for(const row of page.rows) {
      all.push(row.id);
      if (row.available) available.push(row.id);
    }
    offset=page.nextOffset;
  }
  for(const [name,id] of Object.entries(nativeAliases)) {
    assert.ok(names.has(name),name);
    assert.ok(all.includes(id),id);
    assert.equal(resolveNativeName(name,all),id);
    assert.equal(resolveNativeName(name,available),available.includes(id)?id:undefined);
  }
  for(const id of all) assert.equal(resolveNativeName(id,all),id);
  for(const name of names) {
    const entry=await catalog({name});
    assert.equal(entry.nativeAction,resolveNativeName(name,all)??null,name);
    if (entry.nativeAction) {
      assert.equal(entry.manifestOnly,!available.includes(entry.nativeAction));
      assert.match(entry.schemaHint,/bas_native_schema/);
      assert.ok(entry.schemaHint.includes('"'+entry.nativeAction+'"'));
    } else assert.equal(entry.schemaHint,undefined);
  }
  assert.equal([...names].filter(n=>resolveNativeName(n,available)).length,354);
  assert.deepEqual([...names].filter(n=>!resolveNativeName(n,all)),[
    'rotate_mouse_wheel_down','rotate_mouse_wheel_up','solve_turnstile','global_variable_get','ResourceGet'
  ]);
});

test('Agent reference stays readable when the Studio inventory is missing',async t=>{
  const old=process.env.BAS_RUNTIME;
  t.after(()=>{if(old===undefined) delete process.env.BAS_RUNTIME; else process.env.BAS_RUNTIME=old;});
  process.env.BAS_RUNTIME=fileURLToPath(new URL('.',import.meta.url));
  const result=await catalog({name:'element_get_text'});
  assert.equal(result.action.name,'element_get_text');
  assert.equal(result.nativeAction,null);
  assert.equal(result.nativeCatalogUnavailable,true);
  assert.equal(result.schemaHint,undefined);
});
