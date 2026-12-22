import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir,mkdtemp,writeFile,rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename,dirname,join,resolve } from 'node:path';
import { nativeCatalog } from '../native-catalog.mjs';

test('installed catalog counts built-ins, prepared and manifest-only definitions once',async t=>{
  const result = await nativeCatalog();
  assert.equal(result.total,result.counts.available+result.counts.manifestOnly);
  assert.equal(result.counts.available,result.counts.builtin+result.counts.inPrepared-result.counts.builtinAndPrepared);
  assert.equal(result.categories.reduce((n,r)=>n+r.count,0),result.total);
  if(result.runtime!=='31.3.4') {t.diagnostic('Installation-specific assertions apply only to 31.3.4'); return;}
  // The prepared editor can include extensions with no installed manifest.
  // Count these independently, including additions since the 524-ID snapshot.
  const prepared = [];
  let offset = 0;
  do {
    const page = await nativeCatalog({category:'prepared',offset,limit:100});
    prepared.push(...page.rows);
    offset = page.nextOffset;
  } while (offset !== null);
  const extra = prepared.filter(r=>!r.builtin && !r.inManifest);
  assert.equal(new Set(extra.map(r=>r.id)).size,extra.length);
  assert.ok(extra.every(r=>r.available && r.inPrepared));
  assert.equal(result.total,499+extra.length);
  assert.deepEqual(result.counts,{builtin:151,inPrepared:255+extra.length,inManifest:349,available:405+extra.length,manifestOnly:94,
    modules:48,builtinAndPrepared:1,preparedOnly:extra.length});
  const {action,matched} = await nativeCatalog({name:'GETTHREADNUMBER'});
  assert.equal(matched,1);
  assert.equal(action.id,'getthreadnumber');
  assert.ok(action.builtin && action.inPrepared && action.inManifest);
  assert.equal(action.module,'ScriptStats');
});

test('fields come from prop tags and placeholders, without executable payloads',async()=>{
  const get=(await nativeCatalog({name:'httpclientget'})).action;
  assert.equal(get.category,'httpclient');
  assert.equal(get.en,'Get');
  assert.match(get.ru,/запрос/i);
  assert.ok(get.fields.includes('Headers') && get.fields.includes('Method'));
  const entry=(await nativeCatalog({name:'filesystem_createdir'})).action;
  assert.equal(entry.module,'FileSystem');
  assert.ok(entry.fields.includes('Value'));
  assert.equal(entry.files.interface,'modules/FileSystem/createdir_interface.js');
  assert.doesNotMatch(JSON.stringify(entry),/testSelect|testTemplates|<prop |developer_email|function\(/);
  const missing=await nativeCatalog({name:'not_a_real_action'});
  assert.equal(missing.matched,0);
  assert.equal(missing.action,null);
});

test('search accepts English and Russian group labels, action names and module names',async()=>{
  const en = await nativeCatalog({query:'Write File',category:'Filesystem'});
  const ru = await nativeCatalog({query:'запись в файл',category:'Файловая система'});
  assert.equal(en.rows[0].id,'filesystem_writefile');
  assert.equal(ru.rows[0].id,en.rows[0].id);
  const group = await nativeCatalog({query:'GET',category:'HTTP-клиент'});
  assert.ok(group.rows.some(row=>row.id === 'httpclientget'));
  const module = await nativeCatalog({query:'FileSystem'});
  assert.ok(module.rows.some(row=>row.module === 'FileSystem'));
  const disabled = await nativeCatalog({name:'Excel_CreateFile'});
  assert.equal(disabled.action.manifestOnly,true);
  assert.equal(disabled.action.available,false);
});

test('categories and pages expose precise continuation offsets',async()=>{
  const first=await nativeCatalog({category:'manifestOnly',limit:7});
  assert.equal(first.nextOffset,7);
  assert.equal(first.matched,first.counts.manifestOnly);
  const rest=await nativeCatalog({category:'manifestOnly',offset:first.nextOffset,limit:100});
  assert.equal(rest.nextOffset,null);
  assert.equal(new Set([...first.rows,...rest.rows].map(r=>r.id)).size,first.matched);
  assert.ok(rest.rows.every(r=>r.inManifest && !r.builtin && !r.inPrepared));
  await assert.rejects(nativeCatalog({limit:101}),/limit/);
  await assert.rejects(nativeCatalog({offset:-1}),/offset/);
});

test('parser never executes installed JavaScript or discloses code in errors',async t=>{
  const root=await mkdtemp(join(tmpdir(),'bas-native-catalog-'));
  const old=process.env.BAS_RUNTIME;
  t.after(async()=>{
    if(old===undefined) delete process.env.BAS_RUNTIME;
    else process.env.BAS_RUNTIME=old;
    delete globalThis.__basNativeProbe;
    assert.equal(dirname(resolve(root)),resolve(tmpdir()));
    assert.match(basename(root),/^bas-native-catalog-[a-zA-Z0-9]+$/);
    await rm(root,{recursive:true,force:true});
  });
  process.env.BAS_RUNTIME=root;
  for(const name of ['html/actions','html/scenario','modules']) await mkdir(join(root,name),{recursive:true});
  const actions=join(root,'html/actions/actions.js');
  const data = [
    '_A = {','  "probe":{"group":"tools","name":"Probe","template":"{{Control}}"},','}',
    '_G = {','  "tools":{icon:"probe.png"}','}',
    '_AL = {','  "Probe":{"ru":"Проверка"}','}',
    'globalThis.__basNativeProbe = true;'
  ].join('\n');
  await writeFile(actions,data);
  const prepared={test:{name:'Example',group:'tools',testSelect:'globalThis.__basNativeProbe=true;DO_NOT_EXPOSE'}};
  await writeFile(join(root,'html/scenario/index_prepared.html'),'_A = $.extend(_A,'+JSON.stringify(prepared)+');_G = $.extend(_G,{});');
  const page=await nativeCatalog();
  assert.equal(page.total,2);
  assert.doesNotMatch(JSON.stringify(page),/DO_NOT_EXPOSE|__basNativeProbe/);
  await writeFile(actions,data.replace('"Probe"','(globalThis.__basNativeProbe=true,"DO_NOT_EXPOSE")'));
  await assert.rejects(nativeCatalog(),e=>!e.message.includes('DO_NOT_EXPOSE'));
  assert.equal(globalThis.__basNativeProbe,undefined);
});
