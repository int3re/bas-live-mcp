import test from 'node:test';
import assert from 'node:assert/strict';
import {runInNewContext} from 'node:vm';
import {installed,projectFormsForModules,compileTemplate,projectTemplates,templateSource} from '../worker-templates.mjs';

const inventory=await installed();
const forms=projectFormsForModules('',inventory).filter(f=>f.localAI);
const form=action=>forms.find(f=>f.action===action);
const compile=(id,f)=>compileTemplate(form(id),f);
const endpoint='http://127.0.0.1:18124/v1';

test('local AI forms round-trip only with the reviewed provider, endpoint and controls',()=>{
  assert.deepEqual(forms.map(f=>f.action).sort(),['AiChat','AiConfig']);
  assert.ok(!projectFormsForModules('<ModulesMetaJson>{"AI":false}</ModulesMetaJson>',inventory).some(f=>f.localAI));
  const bind=row=>projectTemplates([row],'p',inventory.ids,forms);
  for(const f of forms) {
    const row={...compile(f.action),action:f.action,id:10};
    assert.equal(bind(row).length,1);
    assert.equal(bind({...row,code:row.code+'\nother()'}).length,0);
    for(const fixed of row.dat.d.filter(d=>!f.fields.some(v=>v.id===d.id))) {
      const bad=structuredClone(row);
      bad.dat.d.find(x=>x.id===fixed.id).data='other';
      assert.equal(bind(bad).length,0);
    }
  }
  for(const fields of [{model:'../temp'},{token:'value'},{endpoint:'https://example.org/v1'},{endpoint:endpoint+'/other'}])
    assert.throws(()=>compile('AiConfig',fields));
  for(const fields of [{attachments:'file'},{prompt:'[[SOME_INPUT]]'},{prompt:'{{resource}}'},{prompt:' '},{saveChat:'AI_TEXT'}])
    assert.throws(()=>compile('AiChat',fields));
});

test('local chat refuses an existing provider, modified configuration or a different worker',()=>{
  let input,thread=1;
  const calls=[];
  const _AI={
    configure({service,model,endpoint:url,token}) {
      this.config={service:{id:service,url},model,token};
      this.api={config:this.config,url,token,model};
    },
    chat(data){calls.push(data.prompt);}
  };
  const ctx={_AI,GLOBAL:{},thread_number:()=>thread,_get_application_process_id:()=>8000,
    __basMcpNetworkDone(){},__basMcpParam:(k,v)=>v?'VAR_'+input[k]:input[k],
    _result_function:()=>({reply:'Local reply',success:true,error:null})};
  runInNewContext(templateSource(forms).replace(/\)!(?=\r?\n)/g,');'),ctx);
  const run=(action,args,override)=>{
    input={...compile(action,args).op.f,...override};
    ctx.GLOBAL.__basMcpLibrary[form(action).key]();
  };
  assert.throws(()=>run('AiChat'));
  _AI.api={};
  assert.throws(()=>run('AiConfig'));
  _AI.api=null;
  assert.throws(()=>run('AiConfig',{endpoint},{endpoint:'http://example.test/'}));
  run('AiConfig',{endpoint});
  run('AiChat',{prompt:'Hi'});
  assert.equal(ctx.GLOBAL.VAR_AI_TEXT,'Local reply');
  thread=2;
  assert.throws(()=>run('AiChat'));
  thread=1;
  _AI.api.url='https://example.test/';
  assert.throws(()=>run('AiChat'));
  assert.deepEqual(calls,['Hi']);
});
