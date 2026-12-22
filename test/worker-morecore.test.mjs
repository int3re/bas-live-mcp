import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdir,mkdtemp,readFile,rmdir,unlink,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {runInNewContext} from 'node:vm';
import {runtime} from '../connection.mjs';
import {workerForms} from '../worker-forms.mjs';
import {networkForms} from '../worker-network.mjs';
import {coreForms} from '../worker-coreforms.mjs';
import {selectorForms} from '../worker-selectorforms.mjs';
import {moreCore,allowedAttribute} from '../worker-morecore.mjs';
import {compileTemplate,installed} from '../worker-templates.mjs';

const root=await runtime();
const forms=await moreCore(root);
const byAction=new Map(forms.map(f=>[f.action,f]));
const selector='#fixture';

test('browser cache metadata removes addresses, headers and bodies and caps results',async()=>{
  const form=(await installed()).forms.find(f=>f.action==='getallcache');
  for(const fields of [{Value:'*'},{withoutBody:false},{Value:'*.html'},{Value:'*.css\n'}])
    assert.throws(()=>compileTemplate(form,fields));
  const row=compileTemplate(form,{Value:'*.css'});
  const items=Array.from({length:105},()=>({status:200,method:'GET',url:'private',headers:'private',body:'private'}));
  const ctx={_cache_get_all_without_body:filter=>assert.equal(filter.data[0].value,'*.css'),_result:()=>JSON.stringify(items)};
  runInNewContext(row.code.replaceAll(')!',');'),ctx);
  assert.equal(ctx.VAR_CACHE_META.length,100);
  assert.deepEqual(JSON.parse(JSON.stringify(ctx.VAR_CACHE_META[0])),{status:200,method:'GET'});
});

test('style cache reads plain CSS and disallows general URLs, references or binary mode',async()=>{
  const {forms}=await installed();
  const form=forms.find(f=>f.action==='getfromcache');
  for(const fields of [{Value:'*.png'},{Value:'*'},{Check:true},{waitItem:true}])
    assert.throws(()=>compileTemplate(form,fields));
  const run=value=>{
    const ctx={cache_get_string:filter=>assert.equal(filter.data[0].value,'*.css'),_result:()=>value};
    runInNewContext(compileTemplate(form).code.replaceAll(')!',');'),ctx);
    return ctx.VAR_CACHED_CSS;
  };
  assert.equal(run('h1{color:#111111}'),'h1{color:#111111}');
  for(const s of ['body{background:url(example)}','@import "style.css";','token:abc','x'.repeat(65537)])
    assert.throws(()=>run(s));
  assert.equal(compileTemplate(forms.find(f=>f.action==='reset')).code,'new_browser()!');
});

test('operator prompts and time zone use only declared choices and recheck them inside BAS',async()=>{
  const {forms}=await installed();
  for (const [action,id] of [['user_notification_user_input','Label'],['user_notification_manual_browser_control','Label'],
    ['timezones_set_timezone','TimezoneName']]) {
    const form=forms.find(f=>f.action===action);
    const choices=form.fields.find(f=>f.id===id).literalChoices;
    for (const value of choices) assert.equal(compileTemplate(form,{[id]:value}).op.f[id],value);
    assert.throws(()=>compileTemplate(form,{[id]:'not a listed choice'}));
    const source=compileTemplate(form).code.replaceAll(')!',');');
    const changed=source.replace('.indexOf('+JSON.stringify(choices[0])+')','.indexOf("invalid")');
    assert.throws(()=>runInNewContext(changed,{}),/Unsupported prompt|Invalid time zone/);
  }
});

test('the browser Accept form rejects other headers in the compiler and in the native guard',async()=>{
  const {forms}=await installed();
  const form=forms.find(r=>r.action==='setheader');
  const row=compileTemplate(form,{Value:'text/html'});
  assert.equal(row.op.f.Name,'Accept');
  assert.match(row.code,/header\("Accept", "text\\u002fhtml"\)!/);
  const calls=[];
  const execute=code=>runInNewContext(code.replaceAll(')!',');'),{sleep:()=>{},header:(...v)=>calls.push(v)});
  execute(row.code);
  assert.deepEqual(calls,[['Accept','text/html']]);
  for(const name of ['Authorization','Cookie','Other','[[NAME]]']) {
    assert.throws(()=>compileTemplate(form,{Name:name}));
    assert.throws(()=>execute(row.code.replaceAll('"Accept",','"'+name+'",').replace('if("Accept"','if("'+name+'"')),/Invalid Accept/);
  }
  assert.throws(()=>compileTemplate(form,{Value:'text/plain\r\nOther: x'}));
  assert.equal(calls.length,1);
  assert.match(compileTemplate(forms.find(r=>r.action==='cleardata'),{}).code,/cache_data_clear\(\)!/);
});

test('additional toolbox actions fill distinct native forms with no remaining template expressions',async()=>{
  const existing=[...workerForms,...networkForms,...await coreForms(root),...await selectorForms(root)];
  const known=new Set(existing.map(row=>row.action));
  assert.equal(forms.length,byAction.size);
  assert.ok(forms.length>=18);
  for (const {action,fields,code,module,selectorId} of forms) {
    assert.ok(!known.has(action),action);
    assert.equal(module,'BAS');
    assert.doesNotMatch(code,/<%|%>|\beval\b|\bFunction\b|solver_timeout\(|self\.value|\.script\(/);
    const ids=new Set([...code.matchAll(/\{\{(\w+)\}\}/g)].map(m=>m[1]));
    assert.deepEqual(ids,new Set(fields.map(f=>f.id)),action);
    if (selectorId) {
      assert.equal(selectorId,'Selector');
      if (action==='loopelement') {
        assert.match(code,/get_element_selector\(_SELECTOR, true\)\.length\(\)!/);
        assert.ok(code.includes('_do_with_params('));
        continue;
      }
      assert.ok(code.includes('_SELECTOR = {{Selector}};'));
      assert.match(code,action==='focus'||action==='set_attr' ? /wait_element\(_SELECTOR\)!/ : /wait_element_visible\(_SELECTOR\)!/);
    }
  }
  assert.match(byAction.get('moveelement').code,/\.clarify\(X,Y\)!/);
  assert.match(byAction.get('focus').code,/\.focus\(\)!/);
  assert.match(byAction.get('check').code,/mouse\(X,Y\)!/);
  assert.match(byAction.get('dragelement').code,/mouse_down\(X,Y\)!/);
  assert.match(byAction.get('dropelement').code,/mouse_up\(X,Y\)!/);
  assert.match(byAction.get('typeelement').code,/_type\(\{\{TypeData\}\},\{\{TypeInterval\}\}\)!/);
});

test('installed forms export native selector metadata and typed fields, including dropdown choices',async()=>{
  const {forms:available}=await installed();
  for (const {action,fields,selectorId} of forms) {
    const form=available.find(f=>f.action===action);
    assert.ok(form,action);
    if (form.body) continue;
    const input=Object.fromEntries(fields.filter(x=>x.required && x.data==='').map(({id})=>
      [id,id===selectorId?selector:id==='Name'?'title':'fixture']));
    const {dat,op,code}=compileTemplate(form,input);
    assert.equal(dat.s,action);
    assert.equal(op.key,form.key);
    assert.equal(Object.hasOwn(op,'code'),false);
    assert.doesNotMatch(code,/\{\{\w+\}\}|<%|%>|__basMcp|\/\*Dat:/);
    assert.deepEqual(dat.d.map(f=>f.id),fields.filter(f=>f.id!==selectorId).map(f=>f.id));
    if (selectorId) {
      assert.equal(dat.p.css,'>CSS>'+selector);
      assert.equal(dat.p.current,'css');
      assert.equal(op.f.Selector,dat.p.css);
      assert.throws(()=>compileTemplate(form,{...input,Selector:'>XPATH>//button'}));
    }
    const dropdown=fields.find(f=>f.type==='select');
    if (dropdown) {
      assert.throws(()=>compileTemplate(form,{...input,[dropdown.id]:'unregistered'}));
      for (const {value} of dropdown.choices) {
        const selected=compileTemplate(form,{...input,[dropdown.id]:value});
        assert.equal(selected.op.f[dropdown.id],value);
        assert.equal(selected.dat.d.find(f=>f.id===dropdown.id).data,value);
      }
    }
  }
});

test('the DOM attribute allowlist is identical in validation and the generated worker',async()=>{
  const form=(await installed()).forms.find(f=>f.action==='set_attr');
  assert.ok(form);
  assert.ok(byAction.get('set_attr').code.includes(allowedAttribute.toString()));
  const input={Selector:selector,Value:'example'};
  for (const Name of ['title','placeholder','alt','aria-label','aria-description','aria-checked','aria-expanded']) {
    assert.ok(allowedAttribute.test(Name));
    assert.equal(compileTemplate(form,{...input,Name}).op.f.Name,Name);
  }
  for (const Name of ['onclick','href','src','srcdoc','style','[[NAME]]','title\n','data-title']) {
    assert.equal(allowedAttribute.test(Name),false);
    assert.throws(()=>compileTemplate(form,{...input,Name}));
  }
});

test('any modification of the interface, shared click settings or code disables affected forms only',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'bas-worker-interactions-'));
  const path=join(dir,'html','toolbox');
  const target=join(path,'index_prepared.html');
  await mkdir(path,{recursive:true});
  t.after(async()=>{
    await unlink(target);
    await rmdir(path);
    await rmdir(join(dir,'html'));
    await rmdir(dir);
  });
  const html=await readFile(join(root,'html','toolbox','index_prepared.html'),'utf8');
  const get=id=>new RegExp('<script\\s+type="text/template"\\s+id="'+id+'"\\s*>[\\s\\S]*?</script>').exec(html)[0];
  const selected=['moveandclick','moveandclick_code','mouseclicksettings','clear','clear_code'];
  for (const changed of ['moveandclick','mouseclicksettings','moveandclick_code']) {
    const content=selected.map(id=>id===changed?get(id).replace('</script>','<%= unknown() %></script>'):get(id));
    await writeFile(target,content.join('\n'));
    assert.deepEqual((await moreCore(dir)).map(f=>f.action),['clear']);
  }
});
