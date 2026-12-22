import test from 'node:test';
import assert from 'node:assert/strict';
import {runInNewContext} from 'node:vm';
import {installed,projectFormsForModules,projectTemplates,compileTemplate,templateSource} from '../worker-templates.mjs';

const inventory=await installed();
const select=(on,flags={})=>projectFormsForModules('<ModulesMetaJson>'+JSON.stringify(flags)+'</ModulesMetaJson>',inventory,false,on);
const forms=select(true);
const find=name=>forms.find(f=>f.action===name);
const build=(name,fields)=>compileTemplate(find(name),fields);
const marks='user_notification_web_interface_eval',geo='timezones_set_geolocation',zone='timezones_set_timezone_and_geolocation_by_ip';
const ip='timezones_ip_info',read='clipboard_getclipboard',write='clipboard_setclipboard';

test('location and clipboard forms round trip only with unchanged native configuration',()=>{
  const bind=row=>projectTemplates([row],'p',inventory.ids,forms);
  for(const action of [marks,geo,ip,zone,read,write]) {
    const row={...build(action),action,id:10};
    assert.equal(bind(row).length,1,action);
    assert.equal(bind({...row,code:row.code+'\nother()'}).length,0);
    for(const fixed of row.dat.d.filter(d=>!find(action).fields.some(def=>def.id===d.id))) {
      const bad=structuredClone(row);
      bad.dat.d.find(x=>x.id===fixed.id).data='other';
      assert.equal(bind(bad).length,0);
    }
  }
});

test('the offline IP lookup accepts a literal IPv4 only and never calls a network provider',()=>{
  for(const Value of ['1.2.3','1.2.3.4:80','1.2.3.4\n','01.1.1.1','256.0.0.0','[[IP]]','example.org'])
    assert.throws(()=>build(ip,{Value}));
  for(const args of [{IpInfoMethod:'url'},{SaveCity:'IP_COUNTRY'},{IpApiKey:'x'}]) assert.throws(()=>build(ip,args));
  const row=build(ip,{Value:'192.0.2.12'});
  const calls=[];
  const ctx={native(...args){calls.push(args);return JSON.stringify({valid:true,city:'Sample'});}};
  runInNewContext(row.code,ctx);
  assert.deepEqual(calls,[['timezones','ipinfo','192.0.2.12']]);
  assert.equal(ctx.VAR_IP_CITY,'Sample');
});

test('geolocation changes only run on a local test page with validated coordinates',()=>{
  for(const args of [{Latitude:91},{Longitude:-181},{Latitude:'[[LAT]]'},{Longitude:'1+2'},{Latitude:'1e2'}])
    assert.throws(()=>build(geo,args));
  for(const args of [{ChangeTimezone:'false'},{ChangeBrowserLanguage:'true'},{ChangeWebrtcIp:'true'}])
    assert.throws(()=>build(zone,args));
  const row=build(geo,{Latitude:'-33.8688',Longitude:'151.2093'});
  const points=[];
  const run=url=>runInNewContext(row.code.replace(/\)!/g,');'),{
    url(){},_result:()=>url,geolocation:(x,y)=>points.push([x,y]),geolocation_object(){},sleep(){}});
  for(const url of ['https://outside.test/','http://127.0.0.1.test/','http://127.0.0.1:12@outside.test/'])
    assert.throws(()=>run(url),/local test page/);
  run('http://127.0.0.1:8123/test');
  assert.deepEqual(points,[[-33.8688,151.2093]]);
});

test('web interface mark is a fixed choice and the worker only accepts an index',()=>{
  assert.throws(()=>build(marks,{Code:'other()'}));
  const seen=[];
  let index=1;
  const f=find(marks);
  const ctx={GLOBAL:{},__basMcpNetworkDone(){},__basMcpParam:()=>index,_web_interface_eval:v=>seen.push(v)};
  runInNewContext(templateSource([f]),ctx);
  ctx.GLOBAL.__basMcpLibrary[f.key]();
  index='other()';
  assert.throws(()=>ctx.GLOBAL.__basMcpLibrary[f.key]());
  assert.deepEqual(seen,['performance.mark("BAS_render")']);
});

test('clipboard needs a dedicated opt-in, a semaphore, and a matching single-use sample',()=>{
  for(const flags of [{Clipboard:false},{ThreadSync:false}]) assert.ok(!select(true,flags).some(f=>f.localClipboard));
  assert.ok(!select(false,{Clipboard:true}).some(f=>f.localClipboard));
  for(const fields of [{Value:'[[INPUT]]'},{Check:true},{MimeType:'text/html'}]) assert.throws(()=>build(write,fields));
  let clip,reads=0,locked=false;
  const worker=t=>{
    const ctx={GLOBAL:{},thread_number:()=>t,_get_application_process_id:()=>700,_ThreadSync:{
      semaphore(name,max,options,fn) {
        assert.equal(max,1);
        assert.equal(locked,false);
        locked=true;
        try {fn();} finally {locked=false;}
      }},
      _set_clipboard(base64,mime,value){assert.ok(locked);clip=value;},
      _get_clipboard(){assert.ok(locked);reads++;return clip;}};
    return {ctx,run:(id,args)=>runInNewContext(build(id,args).code.replace(/\)!/g,');'),ctx)};
  };
  const a=worker(1),b=worker(2);
  assert.throws(()=>a.run(read));
  assert.equal(reads,0);
  a.run(write,{Value:'First'});
  b.run(write,{Value:'Second'});
  assert.throws(()=>a.run(read),/replaced/);
  assert.equal(a.ctx.VAR_CLIPBOARD_CONTENT,undefined);
  b.run(read);
  assert.equal(b.ctx.VAR_CLIPBOARD_CONTENT,'Second');
  assert.throws(()=>b.run(read));
  a.run(write);
  clip='unrelated';
  assert.throws(()=>a.run(read),/replaced/);
  assert.equal(a.ctx.VAR_CLIPBOARD_CONTENT,undefined);
});
