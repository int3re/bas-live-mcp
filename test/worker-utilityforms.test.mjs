import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {runInNewContext} from 'node:vm';
import {installed,compileTemplate,projectTemplates,templateSource} from '../worker-templates.mjs';
import {exportWorkerXml,parseWorkerXml} from '../worker-xml.mjs';
import {samplePem} from './worker-public-key.mjs';

const {ids,forms}=await installed();
const path=forms.find(f=>f.action==='get_system_path');
const template=forms.find(f=>f.action==='template');
const demo=await readFile(new URL('../examples/BAS-MCP-Demo.xml',import.meta.url),'utf8');

test('Checksum uses an explicit public PEM, the installed OAEP profile and strict rebind',async()=>{
  const f=(await installed()).optional.find(f=>f.action==='Checksum_RSAEncrypt');
  assert.ok(f.requiresModule);
  const input={key:samplePem,data:'Sample'};
  const block=compileTemplate(f,input);
  const xml=exportWorkerXml(demo,[{mode:'before',id:709,anchor:100,...block}]);
  const [row]=parseWorkerXml(xml);
  assert.equal(row.action,'Checksum_RSAEncrypt');
  assert.equal(projectTemplates([row],'p',ids,[f]).length,1);
  assert.equal(projectTemplates([{...row,code:row.code+'\nextra()'}],'p',ids,[f]).length,0);
  for(const bad of [{data:'[[X]]'},{key:'[[K]]'},{key:samplePem.replaceAll('PUBLIC','PRIVATE')},
    {key:samplePem.replace(/\n.{64}\n/,'\nINVALID\n')},{key:samplePem+'\n'+samplePem},
    {preset:'x'},{padding:'none'},{data:'x'.repeat(81)}])
    assert.throws(()=>compileTemplate(f,{...input,...bad}));
  const ctx={Checksum_RSAEncrypt(data,pem,options) {
    assert.equal(data,'Sample');
    assert.equal(pem,samplePem);
    assert.equal(options.padding,'oaep-sha256');
    return 'result';
  }};
  runInNewContext(block.code,ctx);
  assert.equal(ctx.VAR_ENCRYPTED_RESULT,'result');
  assert.throws(()=>runInNewContext(block.code.replaceAll('PUBLIC KEY','PRIVATE KEY'),ctx));
});

test('path and text template retain native controls through XML and require the complete installed implementation',()=>{
  const changes=[path,template].map((form,i)=>({mode:'before',anchor:100,id:501+i,...compileTemplate(form,
    i?{Template:'color {red|blue}',Save:'COLOR'}:{name:'Temp',Save:'TMP'})}));
  const rows=parseWorkerXml(exportWorkerXml(demo,changes)).slice(0,2);
  assert.deepEqual(rows.map(r=>r.action),['get_system_path','template']);
  const field=rows[1].dat.d.find(f=>f.id==='Template');
  assert.equal(field.class,'expression');
  assert.equal(field.data,'color {red|blue}');
  const rebound=projectTemplates(rows,'p',ids,forms);
  assert.equal(rebound.length,2);
  const updated=compileTemplate(rebound[1],{Template:'{up|down}',Check2:false});
  assert.equal(updated.op.f.Save,'COLOR');
  assert.equal(updated.op.f.Template,'{up|down}');
  assert.deepEqual(projectTemplates(rows.map(r=>({...r,code:r.code+'\nextra()'})),'p',ids,forms),[]);
});

test('literal template and path forms reject substitutions, unlisted locations and template processing flags',()=>{
  for(const name of ['User Name','Computer Name','[[OTHER]]','..',''])
    assert.throws(()=>compileTemplate(path,{name}));
  for(const fields of [{Template:'[[X]]'},{Template:'{{R}}'},{Template:'{a|{b|c}}'},
    {Template:'{a|}'},{Template:'{a|b}'.repeat(33)},{Check:true},{Check3:true}])
    assert.throws(()=>compileTemplate(template,fields));
  const GLOBAL={};
  let spins=0;
  let fields={...compileTemplate(template,{Template:'{a|b}'}).op.f};
  runInNewContext(templateSource([template]),{GLOBAL,__basMcpNetworkDone(){},
    __basMcpParam:(k,v)=>v?'VAR_'+fields[k]:fields[k],
    _spintax:s=>{spins++;assert.equal(s,'{a|b}');return 'a';}});
  const run=GLOBAL.__basMcpLibrary[template.key];
  run();
  assert.equal(GLOBAL.VAR_TEMPLATE_RESULT,'a');
  fields.Check2=false;
  run();
  assert.equal(GLOBAL.VAR_TEMPLATE_RESULT,'{a|b}');
  fields.Check=true;
  assert.throws(run);
  assert.equal(spins,1);
});
