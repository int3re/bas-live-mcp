import test from 'node:test';
import assert from 'node:assert/strict';
import {installed,compileTemplate,projectTemplates} from '../worker-templates.mjs';
import {ruleSite,ruleDigests} from '../worker-localrules.mjs';

const {forms,ids}=await installed();

test('Idle diagnostics and reset preserve types when preparing an exported project',()=>{
  const debug=forms.find(f=>f.action==='IdleEmulationSetDebug');
  const reset=forms.find(f=>f.action==='IdleEmulationResetGeneralSettings');
  assert.deepEqual(reset.fields,[]);
  for (const [form,fields] of [[reset,{}],[debug,{enable:'true'}],[debug,{enable:'false'}]]) {
    const {dat,code}=compileTemplate(form,fields);
    const bind=source=>projectTemplates([{id:100,dat,code:source,action:form.action}],'p',ids,forms);
    assert.equal(bind(code).length,1);
    assert.equal(bind(code+'\nother()').length,0);
  }
  assert.throws(()=>compileTemplate(debug,{enable:'[[DEBUG]]'}));
  assert.throws(()=>compileTemplate(debug,{enable:{class:'expression',data:1}}));
  assert.throws(()=>compileTemplate(reset,{enable:'true'}));
});

for (const action of Object.keys(ruleDigests)) test(action+' keeps a single exact local filter in BAS and at runtime',()=>{
  const form=forms.find(t=>t.action===action);
  assert.ok(form?.localRule);
  const route=action==='redirectrequests'?'start':action==='replacerequestcontent'?'input':'output';
  const prefix=route==='start'?ruleSite+'page/':'';
  const newValue=prefix+'Worker_2';
  const {dat,code}=compileTemplate(form,{newValue,Save:'MY_RULE'});
  const data=id=>dat.d.find(d=>d.id===id).data;
  const bind=(dat,body=code)=>projectTemplates([{id:100,dat,code:body,action}],'p',ids,forms);
  assert.equal(bind(dat).length,1);
  assert.equal(bind(dat,code+'\nother()').length,0);
  const mismatch=structuredClone(dat);
  mismatch.d.find(f=>f.id==='urlFilters').data=[];
  assert.equal(bind(mismatch).length,0);
  assert.equal(data('newValue'),newValue);
  assert.equal(data('methods'),route==='input'?'POST':'GET');
  assert.equal(data('limit'),'1');
  assert.equal(data('replaceMode'),'all');
  assert.deepEqual(data('urlFilters'),[{match:true,type:'Equals',value:{class:'string',data:ruleSite+route}}]);
  assert.ok(code.includes(JSON.stringify(ruleSite+route)));
  assert.doesNotMatch(code,/\)!==/);
  for(const bad of ['https://example.test/','[[NAME]]','{{NAME}}','x\n','../alt','a'.repeat(49),'x?y','*.test',''])
    assert.throws(()=>compileTemplate(form,{newValue:prefix+bad}));
  for(const field of ['limit','urlFilters','contentFilters','methods','replaceMode'])
    assert.throws(()=>compileTemplate(form,{[field]:'x'}));
});
