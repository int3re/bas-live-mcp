import test from 'node:test';
import assert from 'node:assert/strict';
import {runInNewContext} from 'node:vm';
import {workerBridge} from '../worker-bridge.mjs';
import {domValue,domResponse,textContent,validateDomRequest} from '../worker-dom.mjs';
import {installed,templateSource,projectTemplates,compileTemplate} from '../worker-templates.mjs';

const route='http://127.0.0.1:8517/index';
const request={browserPid:111,route,action:'text',selector:'>CSS>h1'};
const form={action:'text',selectorId:'Selector'};
const text=nodeValue=>({nodeType:3,nodeName:'#text',nodeValue});
const node={nodeType:1,nodeName:'H1',children:[text('  Привет '),
  {nodeName:'SPAN',children:[text('BAS')]},{nodeName:'SCRIPT',children:[text('hidden')]}],
  attributes:['title','Demo','href','/help']};
function page(href=route) {
  const calls=[];
  return {calls, async call(method,p) {
    calls.push(method);
    switch(method) {
      case 'DOM.enable':case 'CSS.enable':return {};
      case 'DOM.getDocument':return {root:{documentURL:href,nodeId:7}};
      case 'DOM.querySelectorAll':assert.equal(p.nodeId,7);return {nodeIds:p.selector==='.missing'?[]:[42]};
      case 'DOM.describeNode':return {node};
      case 'DOM.getOuterHTML':return {outerHTML:'<html>body</html>'};
      case 'CSS.getComputedStyleForNode':return {computedStyle:[{name:'color',value:'red'}]};
      case 'DOM.getBoxModel':return {model:{width:10,height:20}};
      default:throw Error('Unexpected method '+method);
    }
  }};
}

test('DOM requests are constrained by action, document, property, worker and CSS selector',()=>{
  validateDomRequest(request,form);
  for (const patch of [{browserPid:-1},{action:'script'},{route:'file:///x'},{route:'https://test:pwd@site/'},
    {selector:'>XPATH>//h1'},{selector:'>CSS>[[X]]'},{selector:'>CSS>'}])
    assert.throws(()=>validateDomRequest({...request,...patch},form));
  for (const property of ['value','onclick','password','accessToken','data-secret']) {
    assert.throws(()=>validateDomRequest({...request,action:'attr',property},{...form,action:'attr'}));
  }
});

test('read-only DOM handles absence, text nodes, links and navigation without executing any page script',async()=>{
  assert.equal(textContent(node),'Привет BAS');
  const c=page();
  const read=(action,options={})=>domValue(c,{...request,action,...options},Date.now()+1000);
  assert.equal(await read('text'),'Привет BAS');
  assert.equal(await read('attr',{property:'title'}),'Demo');
  assert.equal(await read('style',{property:'color'}),'red');
  assert.equal(await read('length'),1);
  assert.equal(await read('exist',{check:true}),true);
  assert.equal(await read('exist',{selector:'>CSS>.missing'}),false);
  assert.equal(await read('linkurl'),'http://127.0.0.1:8517/help');
  assert.match(await read('html'),/body/);
  assert.ok(c.calls.every(name=>/^(?:DOM|CSS)\./.test(name)));
  const other=page('http://127.0.0.1:8517/other');
  await assert.rejects(domValue(other,request,Date.now()+500));
  assert.ok(!other.calls.includes('DOM.querySelectorAll'));
});

test('visibility checks consider later matches and skip hidden descendants',async()=>{
  for (const attributes of [['hidden',''],['style','color:red; display: none !important;']]) {
    const n={nodeName:'SPAN',children:[text('ignored')],attributes};
    assert.equal(textContent({...node,children:[n,...node.children]}),'Привет BAS');
  }
  const c=page(),base=c.call;
  c.call=(method,args)=>{
    if (method==='DOM.querySelectorAll') return {nodeIds:[5,9]};
    if (method==='DOM.getBoxModel' && args.nodeId===5) return {model:null};
    return base(method,args);
  };
  for (const action of ['exist','waitelement'])
    assert.equal(await domValue(c,{...request,action,check:true},Date.now()+1000),true);
});

test('response limits apply after JSON escaping and fail without returning content',()=>{
  assert.deepEqual(domResponse('read','"'.repeat(1100000)),{id:'read',ok:false});
  assert.deepEqual(domResponse('read',false),{id:'read',ok:true,value:false});
  assert.deepEqual(domResponse('read','hello'),{id:'read',ok:true,value:'hello'});
});

test('ordinary Studio CSS strings match the adapter, altered statements and nonstandard settings do not',async()=>{
  const {forms,ids}=await installed();
  const {dat,code}=compileTemplate(forms.find(t=>t.action==='text'),{Selector:'>CSS>h1',SaveText:'HEADING'});
  const studio=code.replaceAll('\\u003e','>').replace('_SELECTOR = ','_SELECTOR=');
  const match=(source,extra={})=>projectTemplates([{id:100,dat:{...dat,uw:'1',...extra},action:'text',code:source}], 'p',ids,forms)[0]?.dom;
  assert.equal(match(studio),true);
  assert.ok(!match(studio.replace('h1','h2')));
  assert.ok(!match(studio.replace('.text()', '.xml()')));
  assert.ok(!match(studio+'\nVAR_DIFFERENT=1'));
  assert.ok(!match(studio,{ut:'1'}));
});

test('failed original reads preserve BAS fallback, invalid adapter replies cannot confirm edits',()=>{
  const server='online-00000000-0000-0000-0000-000000000000';
  for (const original of [true,false]) {
    const GLOBAL={},timers=[],files=new Map(),lease={until:Date.now()+9000,servers:[server]};
    const op={action:'__template',key:'a12',f:{Selector:'>CSS>.sample',Check:true}};
    const worker='123-1-'+Date.now()+'-11';
    const root='root/';
    files.set(root+'dom/ready.json',JSON.stringify(lease));
    files.set(root+'dom/'+server+'.json',JSON.stringify(lease));
    if (!original) files.set(root+'plan-'+worker+'-1.json',JSON.stringify({format:1,worker,version:1,
      ops:[{id:11,anchor:11,mode:'update',op,version:1}]}));
    const native=(_,command,arg)=>{
      if (command==='fileinfo') return JSON.stringify({exists:files.has(arg)});
      if (command==='removefile') return files.delete(arg);
      const data=JSON.parse(arg);
      if (command==='readfile') return files.get(data.value);
      assert.equal(command,'writefile');
      files.set(data.path,data.value);
    };
    const env={GLOBAL,native,_get_browser_process_id:()=>321,_get_function_body:cb=>cb,
      ScriptWorker:{Sleep:(ms,cb)=>timers.push(cb)}};
    runInNewContext('('+workerBridge.toString()+')',env)(root,worker,1,123,20);
    GLOBAL.__basMcpLibrary={a12:()=>assert.fail('wrong dispatch')};
    GLOBAL.__basMcpDomTypes={a12:'waitelement'};
    GLOBAL.__basMcpDomDefaults=original?{11:op}:{};
    GLOBAL.__basMcpDomUrl=()=>GLOBAL.__basMcpDomSend(route);
    let resumed=0;
    GLOBAL.__basMcpBefore(11,()=>resumed++);
    assert.equal(timers.shift(),'__basMcpDomPoll()');
    const status=()=>JSON.parse(files.get(root+'worker-'+worker+'.json'));
    const id=status().dom;
    assert.ok(id);
    files.set(root+'dom/reply-'+id+'.json',JSON.stringify({id,ok:true,value:false}));
    GLOBAL.__basMcpDomPoll();
    timers.shift()();
    assert.equal(resumed,1);
    assert.equal(GLOBAL.__basMcpChanged(11),!original);
    assert.equal(status().fault.kind,'dom');
    assert.equal(status().applied.length,0);
  }
});

test('only registered read forms are routed to DevTools',async()=>{
  const {forms}=await installed();
  const js=templateSource(forms,'cdp');
  const map=JSON.parse(/GLOBAL\.__basMcpDomTypes=(.*);/.exec(js)[1]);
  assert.equal(map[forms.find(t=>t.action==='text').key],'text');
  for(const name of ['typeelement','click','set_attr','clear']) assert.ok(!Object.values(map).includes(name));
});
