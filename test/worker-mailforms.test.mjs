import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {runInNewContext} from 'node:vm';
import {installed,projectFormsForModules,compileTemplate,projectTemplates,templateSource} from '../worker-templates.mjs';
import {exportWorkerXml,parseWorkerXml} from '../worker-xml.mjs';

const inventory=await installed();
const select=(on,flags={})=>projectFormsForModules('<ModulesMetaJson>'+JSON.stringify(flags)+'</ModulesMetaJson>',inventory,on)
  .filter(form=>form.localMail);
const forms=select(true,{MailDeprecated:true});
const find=name=>forms.find(f=>f.action===name);
const compile=(action,fields)=>compileTemplate(find(action),fields);
const rebound=rows=>projectTemplates(rows,'p',inventory.ids,forms);

function worker(thread) {
  let input;
  const GLOBAL={},calls=[];
  const ctx={GLOBAL,thread_number:()=>thread,_get_application_process_id:()=>908,
    __basMcpNetworkDone(){},__basMcpParam:(k,v)=>v?'VAR_'+input[k]:input[k],
    _call_function:(fn,params)=>calls.push({fn,params}),
    _result_function:()=>({uid:22,headers:{subject:GLOBAL._basMailDemo.subject}}),
    smtp_client_set_config:(host,port)=>{ctx._SMTP_SETTINGS={options:{CURLOPT_URL:'smtp://'+host+'/pc',CURLOPT_PORT:port}};},
    smtp_client_send_mail:(from,to,cc,subject,body)=>{calls.push({from,to,cc,subject,body});return {};},
    native_async(){},_result:()=>'{"code":"CURLE_OK"}',
    _InMail:{api:null,proxy:null,addBox:'add',delBox:'delete',getLastMessage:'get',delMessages:'remove',setDebug(){},
      configure(protocol,auto,host,port,encrypt,username,authMethod,password,oauth2Token,box){
        this.api={protocol,box,config:{host,port,username,password,authMethod,oauth2Token,encrypt},
          curlOpts:{CURLOPT_URL:'imap://'+host,CURLOPT_PORT:port,CURLOPT_USERNAME:username}};
      }}};
  runInNewContext(templateSource(forms).replace(/\)!(?=\r?\n)/g,');'),ctx);
  return {ctx,calls,run(action,args={},overrides={}){
    input={...compile(action,args).op.f,...overrides};
    GLOBAL.__basMcpLibrary[find(action).key]();
  }};
}

test('local mail dispatch rejects foreign UIDs, paths, changed configuration and active project accounts',()=>{
  const a=worker(1),b=worker(2);
  for (const w of [a,b]) {
    assert.throws(()=>w.run('smtp_send_mail'));
    w.run('smtp_set_settings');
    assert.throws(()=>w.run('smtp_send_mail',{}, {Subject:'hello\r\nX-Header: test'}));
    w.run('smtp_send_mail');
    w.run('InMail_Configure');
    assert.throws(()=>w.run('InMail_DelMessages',{}, {uids:22}));
    assert.throws(()=>w.run('InMail_DelBox'));
  }
  assert.equal(a.calls[0].to,'worker1@example.invalid');
  assert.equal(b.calls[0].to,'worker2@example.invalid');
  assert.notEqual(a.calls[0].subject,b.calls[0].subject);
  a.run('InMail_AddBox');
  b.run('InMail_AddBox');
  assert.notEqual(a.calls[1].params.name,b.calls[1].params.name);
  a.run('InMail_GetLastMessage');
  assert.throws(()=>b.run('InMail_DelMessages',{}, {uids:22}));
  assert.throws(()=>a.run('InMail_DelMessages',{}, {uids:23}));
  a.run('InMail_DelMessages',{}, {uids:22});
  assert.throws(()=>a.run('InMail_DelMessages',{}, {uids:22}));
  a.ctx._InMail.api.curlOpts.CURLOPT_URL='imap://other.invalid';
  assert.throws(()=>a.run('InMail_DelBox'));
  a.ctx._SMTP_SETTINGS.options.CURLOPT_PROXY='other.invalid';
  assert.throws(()=>a.run('smtp_send_mail'));
  const existing=worker(3);
  existing.ctx._InMail.api={};
  existing.ctx._SMTP_SETTINGS={};
  assert.throws(()=>existing.run('smtp_set_settings'));
  assert.throws(()=>existing.run('InMail_Configure'));
});

test('legacy IMAP binds a UID to the exact synthetic subject, body and current worker',()=>{
  const w=worker(1);
  w.run('smtp_set_settings');
  w.run('smtp_send_mail',{Subject:'Title',MailBody:'Body'});
  w.run('emailsettings');
  const state=w.ctx.GLOBAL._basMailDemo;
  const msg={uid:22,headers:{subject:state.subject},body:{plain:'Body'}};
  const pending=[];
  w.ctx._result_function=()=>pending.shift();
  const read=()=>w.run('emailpull',{}, {Value:22});
  const remove=()=>w.run('emailremove',{}, {Value:22});
  assert.throws(read);
  assert.throws(()=>w.run('emailsearchall',{Subject:'Different'}));
  pending.push([22,23]);
  assert.throws(()=>w.run('emailsearchfirst',{Subject:'Title'}));
  pending.push([22],{...msg,headers:{subject:'Foreign'}});
  assert.throws(()=>w.run('emailsearchfirst',{Subject:'Title'}));
  assert.throws(read);
  pending.push([22],msg);
  w.run('emailsearchfirst',{Subject:'Title'});
  pending.push({...msg,body:{plain:'Other'}});
  assert.throws(read);
  pending.push(msg);
  read();
  assert.equal(w.ctx.GLOBAL.VAR_MAIL_READ,'Body');
  assert.throws(()=>w.run('emailremove',{}, {Value:23}));
  pending.push('IMAP4rev1');
  assert.throws(remove,/UIDPLUS/);
  pending.push('IMAP4rev1 UIDPLUS',{messages:{total:2}});
  assert.throws(remove,/isolated/);
  assert.equal(w.calls.filter(c=>c.params?.query?.includes('EXPUNGE')).length,0);
  pending.push('IMAP4rev1 UIDPLUS',{messages:{total:1}},msg);
  remove();
  assert.equal(w.calls.at(-1).params.query,'UID EXPUNGE 22');
  assert.throws(remove);
});

test('local mail requires project opt-in and respects explicitly disabled modules',()=>{
  assert.equal(forms.length,30);
  assert.equal(select(true,{MailDeprecated:false}).length,24);
  assert.equal(select(true,{MailDeprecated:true,InMail:false}).length,3);
  assert.deepEqual(select(true,{MailDeprecated:true,SmtpClient:false}).filter(f=>f.module==='MailDeprecated')
    .map(f=>f.action).sort(),['emaillength','emailsettings']);
  assert.equal(select(true).length,24);
  assert.equal(select(false,{MailDeprecated:true}).length,0);
  assert.equal(select(false).length,0);
  assert.equal(select(true,{InMail:false}).length,3);
  assert.equal(select(true,{SmtpClient:false}).length,21);
  assert.ok(forms.every(f=>f.requiresModule && !/proxy/i.test(f.action)));
  for (const f of forms) assert.ok(f.fields.every(v=>!/credential|password|token|username|host|address|auth|attachment|mailto/i.test(v.id)));
});

test('native local mail XML rebinds only the pinned configuration and generated source',async()=>{
  const demo=await readFile(new URL('../examples/BAS-MCP-Demo.xml',import.meta.url),'utf8');
  const xml=exportWorkerXml(demo,forms.map((form,i)=>({...compileTemplate(form),mode:'before',id:900+i,anchor:100})));
  const rows=parseWorkerXml(xml).slice(0,-1);
  assert.deepEqual(rebound(rows).map(f=>f.action),forms.map(f=>f.action));
  for (const row of rows) {
    assert.equal(rebound([{...row,code:row.code+'\nother()'}]).length,0);
    for(const f of row.dat.d.filter(d=>!find(row.action).fields.some(def=>def.id===d.id))) {
      const bad=structuredClone(row);
      bad.dat.d.find(x=>x.id===f.id).data='different';
      assert.equal(rebound([bad]).length,0,row.action+'.'+f.id);
    }
  }
});

test('mail forms reject foreign folders, raw UIDs and endpoints outside the test fixture',()=>{
  for (const [action,fields] of [
    ['emailsearchfirst',{MailId:'SAME',Save:'SAME'}],
    ['emailsettings',{Host:'other'}],['emailsettings',{Port:143}],['emailsearchfirst',{Body:'test'}],
    ['emailpull',{Value:1}],['emailremove',{Value:'1'}],['emailsearchall',{Subject:'invalid\nsubject'}],
    ['InMail_Configure',{host:'other'}],['InMail_Configure',{connectTimeout:0}],
    ['smtp_set_settings',{Port:25}],['smtp_set_settings',{Username:'different'}],
    ['smtp_send_mail',{MailTo:'example@example.com'}],['smtp_send_mail',{Attachments:'anything.txt'}],
    ['smtp_send_mail',{Subject:'Subject\nCC: other'}],['smtp_send_mail',{MailBody:'[[DATA]]'}],
    ['InMail_DelBox',{name:'INBOX'}],['InMail_RenameBox',{newName:'../demo'}],
    ['InMail_DelMessages',{uids:'1'}],['InMail_SetFlags',{flags:'\\Deleted'}],
    ['InMail_GetMessage',{uid:2}],['InMail_MoveMessages',{toBox:'a/b'}],
    ['InMail_SetFlags',{add:'yes'}],['InMail_SetDebug',{enable:'yes'}]
  ]) assert.throws(()=>compile(action,fields),action);
});
