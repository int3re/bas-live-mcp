import test from 'node:test';
import assert from 'node:assert/strict';
import {runInNewContext} from 'node:vm';
import {compileNetworkBlock,runNetworkBlock,networkForms} from '../worker-network.mjs';

// No browser or socket is involved. Mimic the native actions and execute their
// captured continuations independently, just as a BAS worker does.
function fakeWorker(exists=false,thread=1) {
  const calls=[];
  let completions=0;
  const env={_get_application_process_id:()=>42,thread_number:()=>thread,
    __basMcpNetworkDone:()=>{completions++;}, native:(module,action)=>{
    assert.equal(module,'filesystem');assert.equal(action,'fileinfo');return JSON.stringify({exists});
  }};
  for (const name of ['_load','_popupcreate2','_switch_http_client_main','http_client_get2','http_client_get_no_redirect2',
    'http_client_post','http_client_post_no_redirect','http_client_download']) env[name]=(...args)=>calls.push({name,args});
  const run=runInNewContext('('+runNetworkBlock.toString()+')',env);
  return {calls,run,done:()=>completions};
}
const url='http://127.0.0.1:8123/check?q=simple';
const literal=data=>({class:'string',data});

test('download uses a worker-specific destination, preserves updates and completes once',()=>{
  const action='httpclientdownload',File='data/output/mcp-dl-demo-1.txt';
  const initial=compileNetworkBlock(action,{Value:url,File});
  const edited=compileNetworkBlock(action,{Value:url+'2',File:File.replace('.txt','.json')},initial.dat);
  assert.equal(edited.dat.s,action);
  assert.equal(initial.op.file,File);
  assert.deepEqual(compileNetworkBlock(action,{},edited.dat),edited);
  assert.match(edited.code,/http_client_download\(.+\)!$/);
  const ctx=fakeWorker();
  ctx.run(edited.op);
  assert.deepEqual(ctx.calls.map(c=>c.name),['_switch_http_client_main','http_client_download']);
  const args=ctx.calls[1].args;
  assert.deepEqual(args.slice(0,2),[url+'2','data/output/mcp-dl-42-1-demo-1.json']);
  const other=fakeWorker(false,2);
  other.run(edited.op);
  assert.equal(other.calls[1].args[1],'data/output/mcp-dl-42-2-demo-1.json');
  assert.throws(()=>fakeWorker(false,0).run(edited.op));
  const saved=[];
  runInNewContext(edited.code.slice(0,-1),{_get_application_process_id:()=>42,thread_number:()=>1,
    native:()=>'{ "exists":false }',_switch_http_client_main:()=>{},http_client_download:(...a)=>saved.push(...a)});
  assert.deepEqual(saved,args.slice(0,2));
  assert.equal(ctx.done(),0);
  args[2]();
  assert.equal(ctx.done(),1);
  const occupied=fakeWorker(true);
  assert.throws(()=>occupied.run(initial.op),/существует/);
  assert.deepEqual(occupied.calls,[]);
});

test('download rejects unsafe names, extra fields and nonliteral input before opening a file',()=>{
  const action='httpclientdownload',File='data/output/mcp-dl-example.txt';
  const ctx=fakeWorker();
  for (const file of [undefined,'','../a.txt','data/output/mcp-dl-../a.txt','data/output/mcp-dl-x.exe',
    'data/output/mcp-dl-x.txt\n','data/output/x.json','C:/tmp/file.txt','data/output/mcp-dl-[[NAME]].txt']) {
    assert.throws(()=>compileNetworkBlock(action,{Value:url,File:file}));
    assert.throws(()=>ctx.run({action,url,file}));
  }
  for (const extra of [{Value:'https://example.test/?api_key=MASK'},{Headers:'custom'},
    {File:{class:'expression',data:'VAR_PATH'}},{Value:{class:'expression',data:'VAR_URL'}}])
    assert.throws(()=>compileNetworkBlock(action,{Value:url,File,...extra}));
  assert.throws(()=>compileNetworkBlock(action,{Value:url}));
  assert.throws(()=>ctx.run({action,url,file:File,headers:'raw'}));
  assert.deepEqual(ctx.calls,[]);
});

test('worker network forms use native IDs and fixed GET / POST methods',()=>{
  assert.deepEqual(networkForms.map(x=>x.action),['httpclientget','httpclientpost','load','addtab','httpclientdownload']);
  const get=compileNetworkBlock('httpclientget',{Value:literal(url),Check:false});
  assert.equal(get.dat.s,'httpclientget');
  assert.equal(get.dat.d.find(x=>x.id==='Check').data,false);
  assert.match(get.code,/^_switch_http_client_main\(\)\nhttp_client_get_no_redirect2\(/);
  assert.doesNotMatch(get.code,/Dat:/);
  const updated=compileNetworkBlock('httpclientget',{Check:true},get.dat);
  assert.equal(updated.op.url,url);
  assert.ok(updated.op.follow);
  assert.equal(get.op.follow,false);
  const post=compileNetworkBlock('httpclientpost',{Value:url,ContentTypeRaw:'application/json',PostDataRaw:'{"ok":true}'});
  assert.equal(post.dat.d.find(x=>x.id==='Check2').data,false);
  assert.equal(post.dat.d.find(x=>x.id==='ContentTypeRaw').data,'application/json');
  assert.deepEqual(compileNetworkBlock('httpclientpost',{},post.dat),post);
  assert.match(post.code,/http_client_post\(.+"data".+"custom\/".+application\/json.+UTF-8.+POST.+\)!$/);
});

test('serialized network actions invoke only one asynchronous continuation, with the supplied literal data',()=>{
  for (const follow of [true,false]) for (const method of ['GET','POST']) {
    const post=method==='POST';
    const ctx=fakeWorker();
    const body='message "один"\nline ! ]]> \\';
    const row=compileNetworkBlock(post?'httpclientpost':'httpclientget',{Value:url,Check:follow,...(post?{PostDataRaw:body}:{})});
    assert.ok(!row.code.includes(']]>'));
    ctx.run(row.op);
    assert.deepEqual(ctx.calls.map(x=>x.name),['_switch_http_client_main',post?
      (follow?'http_client_post':'http_client_post_no_redirect'):(follow?'http_client_get2':'http_client_get_no_redirect2')]);
    const {args}=ctx.calls.at(-1);
    assert.equal(args[0],url);
    assert.equal(args.at(-2).method,method);
    assert.equal(args.at(-2).headers,'');
    if (post) {
      assert.deepEqual(Array.from(args[1]),['data',body]);
      assert.equal(args.at(-2)['content-type'],'custom/text/plain');
      assert.equal(args.at(-2).encoding,'UTF-8');
    }
    assert.equal(ctx.done(),0);
    args.at(-1)();
    assert.equal(ctx.done(),1);
  }
});

test('new tabs keep silent mode and use only validated HTTP(S) addresses',()=>{
  const row=compileNetworkBlock('addtab',{Url:url,IsSilent:'true'});
  const ctx=fakeWorker();
  ctx.run(row.op);
  const {name,args}=ctx.calls[0];
  assert.equal(name,'_popupcreate2');
  assert.deepEqual(args.slice(0,4),[true,url,'',false]);
  args[4]();
  assert.equal(ctx.done(),1);
  assert.equal(compileNetworkBlock('addtab',{IsSilent:'false'},row.dat).op.silent,false);
  assert.throws(()=>compileNetworkBlock('addtab',{Url:'file:///test'}));
  assert.throws(()=>compileNetworkBlock('addtab',{Url:url,IsSilent:'1'}));
});

test('browser load preserves the original wait mode and validates optional referrer',()=>{
  const row=compileNetworkBlock('load',{LoadUrl:url,Referrer:'https://example.test/'});
  assert.equal(row.dat.uw,'1');
  const next=compileNetworkBlock('load',{LoadUrl:'https://new.test/'},{...row.dat,uw:'0'});
  assert.equal(next.code,'_load("https://new.test/", "https://example.test/", true)!');
  const ctx=fakeWorker();
  ctx.run(next.op);
  assert.equal(ctx.calls.length,1);
  assert.equal(ctx.calls[0].name,'_load');
  assert.deepEqual(ctx.calls[0].args.slice(0,3),['https://new.test/','https://example.test/',true]);
  ctx.calls[0].args[3]();
  assert.equal(ctx.done(),1);
  assert.throws(()=>compileNetworkBlock('load',{LoadUrl:url,Referrer:'file:///tmp'}));
});

test('invalid network plans are rejected before dispatch and secrets are not echoed',()=>{
  const ctx=fakeWorker();
  for (const Value of ['','/path','ftp://example.test','https://name:MASK@host.test/',
    'https://host.test:0','https://host.test:99999','https://host.test/?api%5Fkey=MASK',
    'https://host.test/token/MASK','https://host.test/[[V]]','https://host.test/{{R}}',
    'https://host.test/path%0d%0a','https://example.test/%zz','https://host.test/a\nb']) {
    assert.throws(()=>compileNetworkBlock('httpclientget',{Value}),e=>!e.message.includes('MASK'));
    assert.throws(()=>ctx.run({action:'httpclientget',url:Value,follow:true}));
  }
  for (const body of ['{broken','{"x":{"access_token":"MASK"}}','{"\\u0070assword":"MASK"}','{"name":"Bearer MASK"}']) {
    assert.throws(()=>compileNetworkBlock('httpclientpost',{Value:url,PostDataRaw:body,ContentTypeRaw:'application/json'}));
    assert.throws(()=>ctx.run({action:'httpclientpost',url,follow:true,body,contentType:'application/json'}));
  }
  for (const extra of [{action:'custom'},{code:'bad'},{headers:'bad'},{method:'DELETE'},{follow:'yes'},{__extra:42}])
    assert.throws(()=>ctx.run({action:'httpclientget',url,follow:true,...extra}));
  assert.equal(ctx.calls.length,0);
});

test('network compiler refuses to discard existing expressions, raw headers and unsupported settings',()=>{
  for (const fields of [{Value:{class:'expression',data:'VAR_URL'}},{Value:url,Headers:'raw'},
    {Value:url,Check:1},{Value:url,Method:'PATCH'},{Value:url,Check2:true},
    {Value:url,PostDataRaw:'base64:abc'},{Value:url,ContentTypeRaw:'multipart/form-data'}])
    assert.throws(()=>compileNetworkBlock('httpclientpost',fields));
  const {dat}=compileNetworkBlock('httpclientget',{Value:url});
  assert.throws(()=>compileNetworkBlock('httpclientget',{}, {...dat,uto:'1',uti:'10'}));
  assert.throws(()=>compileNetworkBlock('httpclientget',{}, {...dat,d:[...dat.d,dat.d[0]]}));
  const custom=structuredClone(dat);
  custom.d.find(f=>f.id==='Headers').data='custom';
  assert.throws(()=>compileNetworkBlock('httpclientget',{},custom));
  custom.d.find(f=>f.id==='Headers').data='';
  custom.d.find(f=>f.id==='Value').class='expression';
  assert.throws(()=>compileNetworkBlock('httpclientget',{Value:url},custom));
});
