// Optional, isolated SMTP + IMAP workflow for local application QA.
// Mail goes only to the same worker's disposable .invalid mailbox. No
// address, login, proxy, attachments or server may be supplied by a plan.
import {reviewedModules} from './worker-reviewed.mjs';
import {localAiForm} from './worker-local-ai.mjs';
import {clipboardForm} from './worker-clipboard.mjs';
import {regionalActions,regionalForm,webMarkForm} from './worker-regionalforms.mjs';

const str=(id,data,choices)=>({id,type:'constr',class:'string',classes:['string'],data,required:true,
  ...(choices?{literalChoices:choices}:{})});
const integer=(id,data)=>({id,type:'constr',class:'int',classes:['int'],data:String(data),required:true});
const save=(id,data)=>({id,type:'var',data,required:true});
const flag=(id,data)=>({id,type:'check',data});
const uid=id=>({id,type:'constr',class:'expression',classes:['expression'],data:'[[MAIL_UID]]',required:true,
  label:'UID из InMail_GetLastMessage или InMail_FindMessage для тестового письма этого потока.'});
const subject=str('subject','Demo');
const view=[save('saveUid','MAIL_UID'),save('saveSubject','MAIL_SUBJECT')];
const box=(id='name',value='Demo')=>str(id,value);
const flags=str('flags','\\Flagged',['\\Flagged','\\Seen','\\Answered']);
const legacyUid={...uid('Value'),data:'[[MAIL_FIRST_UID]]',label:'UID тестового письма из emailsearchfirst этого потока.'};
const definitions={
  emailsettings:[integer('Port',4143)],
  emaillength:[save('Save','MAIL_TOTAL')],
  emailsearchall:[str('Subject','Demo'),save('Save','MAIL_MATCHES')],
  emailsearchfirst:[str('Subject','Demo'),save('MailId','MAIL_FIRST_UID'),save('Save','MAIL_SUBJECT')],
  emailpull:[legacyUid,save('Save','MAIL_READ')],
  emailremove:[legacyUid],
  smtp_set_settings:[integer('Port',4525)],
  smtp_enable_debug:[str('EnableDebug','disable',['enable','disable'])],
  smtp_send_mail:[str('Subject','Demo'),str('MailBody','Local message')],
  InMail_Configure:[integer('connectTimeout',15),integer('resetTimeout',60)],
  InMail_SetDebug:[str('enable','false',['true','false'])],
  InMail_GetBoxes:[save('Save','MAIL_BOXES'),str('format','Objects list',['Objects list','CSV list','CSV string'])],
  InMail_AddBox:[box()],InMail_RenameBox:[box('oldName'),box('newName','Renamed')],InMail_DelBox:[box()],
  InMail_Status:[box('name','INBOX'),save('total','MAIL_TOTAL'),save('recent','MAIL_RECENT'),save('unseen','MAIL_UNSEEN')],
  InMail_SearchLast:[save('Save','MAIL_LAST_UID')],
  InMail_Search:[subject,save('Save','MAIL_MATCHES')],
  InMail_SearchOne:[subject,save('Save','MAIL_FIRST_UID')],
  InMail_Count:[subject,save('Save','MAIL_COUNT')],
  InMail_GetLastMessage:view,InMail_FindMessage:[subject,...view],
  InMail_GetMessage:[uid('uid'),save('saveSubject','MAIL_READ')],
  InMail_GetFlags:[uid('uid'),save('Save','MAIL_FLAGS')],
  InMail_SetFlags:[uid('uids'),flags,flag('add',true)],
  InMail_DelFlags:[uid('uids'),flags],
  InMail_CopyMessages:[uid('uids'),box('toBox')],
  InMail_MoveMessages:[uid('uids'),box('toBox')],
  InMail_DelMessages:[uid('uids')],
  InMail_Close:[]
};
const literal=(id,data,kind='string')=>({id,type:'constr',class:kind,data,is_def:false});
const fixed=(id,data)=>({id,type:'check',data,is_def:false});
function hidden(action) {
  switch(action) {
    case 'emailsettings':return [literal('Host','127.0.0.1'),literal('Username','"worker" + thread_number()','expression'),
      literal('Password','fixture'),literal('Inbox','INBOX'),{id:'Select',type:'select',data:'none',is_def:false}];
    case 'emailsearchall':case 'emailsearchfirst':return [literal('Sender',''),literal('Body',''),literal('To',''),
      ...(action==='emailsearchfirst'?hidden('emailpull'):[])];
    case 'emailpull':return [{id:'VariablesList',type:'var',data:'',is_def:false}];
    case 'smtp_set_settings':return [literal('Host','127.0.0.1'),literal('Username',''),literal('Password',''),
      {id:'Select',type:'select',data:'none',is_def:false}];
    case 'smtp_send_mail':return [literal('MailFrom','local@example.invalid'),
      literal('MailTo','"worker" + thread_number() + "@example.invalid"','expression'),literal('CC',''),
      fixed('Check',false),literal('Attachments','')];
    case 'InMail_Configure':return [literal('protocol','imap'),literal('autoConfig','false'),literal('host','127.0.0.1'),
      literal('port','4143'),literal('encrypt','none'),literal('username','"worker" + thread_number()','expression'),
      literal('authMethod','Password'),literal('password','fixture'),literal('oauth2Token',''),literal('box','INBOX')];
    case 'InMail_GetLastMessage':case 'InMail_FindMessage':return [fixed('getUid',true),fixed('getSubject',true),literal('box','INBOX')];
    case 'InMail_GetMessage':return [fixed('getSubject',true),literal('box','INBOX')];
    default:return [];
  }
}
export function exactMailControls(form,dat) {
  const values=hidden(form.action);
  return dat.d?.length===form.fields.length+values.length && values.every(v=>
    dat.d.some(d=>d.id===v.id && d.type===v.type && d.class===v.class && d.data===v.data));
}

// Used before publishing a revision and again in the generated ES5 worker.
function checkMail(action,f,live) {
  function check(ok){if(!ok) throw Error("Invalid local mail control");}
  if(action==="emailsettings") check(f.Port===4143 || f.Port===14143);
  if(action==="smtp_set_settings") check(f.Port===4525 || f.Port===14525);
  if(action==="smtp_enable_debug") check(f.EnableDebug==="enable" || f.EnableDebug==="disable");
  if(action==="InMail_SetDebug") check(f.enable==="true" || f.enable==="false");
  if(action==="InMail_Configure") {
    check(f.connectTimeout>=3 && f.connectTimeout<=60 && Math.floor(f.connectTimeout)===f.connectTimeout);
    check(f.resetTimeout>=5 && f.resetTimeout<=300 && Math.floor(f.resetTimeout)===f.resetTimeout);
  }
  for(var k in f) if(Object.prototype.hasOwnProperty.call(f,k)) {
    var v=f[k];
    if(k==="Subject" || k==="subject" || k==="MailBody") {
      check(typeof v==="string" && /^[A-Za-z0-9][A-Za-z0-9 .,!?_-]{0,119}$/.test(v) &&
        !/[\n\r]|password|credential|bearer|cookie|secret|token/i.test(v));
    }
    if(k==="name" || k==="oldName" || k==="newName" || k==="toBox") {
      check(typeof v==="string" && /^[a-zA-Z][a-zA-Z0-9]{0,23}$/.test(v) && !/[\r\n]/.test(v));
      if(v.toLowerCase()==="inbox") check(action==="InMail_Status" && v==="INBOX");
    }
    if(k==="uid" || k==="uids" || k==="Value") {
      if(live) check((typeof v==="string" || typeof v==="number") && /^[1-9]\d{0,9}$/.test(String(v)));
      else check(Array.isArray(v) && v.length===2 && v[0]==="ref");
    }
    if(k==="format") check(v==="Objects list" || v==="CSV list" || v==="CSV string");
    if(k==="flags") check(v==="\\Seen" || v==="\\Flagged" || v==="\\Answered");
    if(k==="add") check(typeof v==="boolean");
  }
  if(action==="InMail_RenameBox") check(f.oldName.toLowerCase() !== f.newName.toLowerCase());
  return f;
}
export function validateMail(form,f,dat) {
  if(!form.localMail) return;
  checkMail(form.action,f,false);
  if(form.action==='emailsearchfirst' && f.MailId===f.Save) throw Error('Для UID и письма нужны разные переменные.');
  dat.d.push(...hidden(form.action));
}

function startMail(action,f,validate) {
  validate(action,f,true);
  var t=Number(thread_number()),p=Number(_get_application_process_id());
  if(!(t>0 && t<1000000 && p>0 && p<=4294967295 && t===Math.floor(t) && p===Math.floor(p))) throw Error("Invalid test worker");
  var s=GLOBAL._basMailDemo;
  if(!s) {
    s=GLOBAL._basMailDemo={t:t,p:p,user:"worker"+t,count:0,boxes:{},validate:validate,
      prefix:"Mcp"+p+"t"+t+"r"+new Date().getTime()};
  }
  if(s.t !== t || s.p !== p) throw Error("Foreign mail worker");
  if(action==="smtp_set_settings") {
    if(typeof _SMTP_SETTINGS !== "undefined" && _SMTP_SETTINGS !== s.smtp) throw Error("SMTP already in use");
    smtp_client_set_config("127.0.0.1",f.Port,"","","none");
    s.smtp=_SMTP_SETTINGS;
    s.port=f.Port;
    _SMTP_DEBUG=false;
  } else {
    if(_InMail.proxy || (_InMail.api && _InMail.api !== s.api)) throw Error("IMAP already in use");
    var legacy=action==="emailsettings";
    s.legacyPort=legacy?f.Port:null;
    s.legacyId=null;
    _InMail.configure("imap","false","127.0.0.1",legacy?String(f.Port):"4143","none",s.user,"password","fixture","","INBOX",
      legacy?15:f.connectTimeout,legacy?60:f.resetTimeout);
    s.api=_InMail.api;
    _InMail.setDebug(false);
  }
}
function beforeMail(action,f) {
  var s=GLOBAL._basMailDemo;
  function check(ok){if(!ok) throw Error("Expected this worker's local mail fixture");}
  check(s && s.t===Number(thread_number()) && s.p===Number(_get_application_process_id()));
  s.validate(action,f,true);
  if(action.indexOf("smtp_")===0) {
    check(s.smtp && s.smtp===_SMTP_SETTINGS);
    var o=s.smtp.options;
    check(o && o.CURLOPT_URL==="smtp://127.0.0.1/pc" && o.CURLOPT_PORT===s.port &&
      (s.port===4525 || s.port===14525) && !o.CURLOPT_PROXY && !o.CURLOPT_USERNAME && !o.CURLOPT_PASSWORD);
    if(action==="smtp_send_mail") {
      check(++s.count<=32);
      s.subject=s.prefix+"n"+s.count+" "+f.Subject;
      s.legacyId=null;
      s.body=f.MailBody;
      s.uid=null;
      f.Subject=s.subject;
      f.to=s.user+"@example.invalid";
    }
    return f;
  }
  check(s.api && s.api===_InMail.api && !_InMail.proxy && s.api.protocol==="imap" && s.api.box==="INBOX");
  var legacy=action.indexOf("email")===0,port=legacy?s.legacyPort:4143;
  check((port===4143 || port===14143) && s.user==="worker"+Number(thread_number()));
  var c=s.api.config,opts=s.api.curlOpts;
  check(c.host==="127.0.0.1" && Number(c.port)===port && c.username===s.user && c.password==="fixture" &&
    c.authMethod==="password" && !c.oauth2Token && c.encrypt==="none" && opts && !opts.CURLOPT_PROXY &&
    opts.CURLOPT_URL==="imap://127.0.0.1" && Number(opts.CURLOPT_PORT)===port && opts.CURLOPT_USERNAME===s.user);
  if(legacy) {
    if("Subject" in f) {
      f.Subject=s.prefix+"n"+s.count+" "+f.Subject;
      check(s.subject===f.Subject);
    }
    if("Value" in f) check(s.legacyId && s.legacyId===String(f.Value) && s.legacySubject===s.subject);
    return f;
  }
  if("uid" in f || "uids" in f) check(s.uid && String(f.uid || f.uids)===s.uid);
  if("subject" in f) f.subject=s.prefix+"n"+s.count+" "+f.subject;
  if("name" in f && f.name !== "INBOX") {
    f.name=s.prefix+f.name;
    check(action==="InMail_AddBox" ? !s.boxes[f.name] : s.boxes[f.name]===true);
  }
  if("toBox" in f) {f.toBox=s.prefix+f.toBox;check(s.boxes[f.toBox]===true);}
  if("oldName" in f) {
    f.oldName=s.prefix+f.oldName;
    f.newName=s.prefix+f.newName;
    check(s.boxes[f.oldName]===true && !s.boxes[f.newName]);
  }
  return f;
}
function messageSubject(message) {
  var s=GLOBAL._basMailDemo;
  if(!s.subject || !message || !message.headers || message.headers.subject !== s.subject ||
     !/^[1-9]\d{0,9}$/.test(String(message.uid))) throw Error("Expected a message from this test worker");
  s.uid=String(message.uid);
  return s.subject.slice(s.subject.indexOf(" ")+1);
}

// Only accept the most recent synthetic message of this worker. Do not copy
// arbitrary server responses, attachments or links into output variables.
function legacySearch(ids) {
  if(!Array.isArray(ids) || ids.length !== 1 || !/^[1-9]\d{0,9}$/.test(String(ids[0])))
    throw Error("Expected one local test message");
  return [String(ids[0])];
}
function legacyRead(message) {
  var s=GLOBAL._basMailDemo;
  if(!s.subject || !s.body || !message || String(message.uid) !== s.legacyId ||
     !message.headers || message.headers.subject !== s.subject || !message.body || message.body.plain !== s.body)
    throw Error("Expected this worker's local message");
  return message.body.plain;
}

// The selector is a fixed BAS function name. Only validated arguments are
// read from the plan. BAS compiles each asynchronous continuation once.
function render(action,fields,source) {
  const values=fields.filter(d=>d.type!=='var').map(d=>d.id+':{{'+d.id+'}}').join(',');
  const f='{'+values+'}',key=JSON.stringify(action);
  if (['smtp_set_settings','InMail_Configure','emailsettings'].includes(action))
    return '('+startMail.toString()+')('+key+','+f+','+checkMail.toString()+');';
  const lines=['GLOBAL._basMailInput=('+beforeMail.toString()+')('+key+','+f+');'];
  const take='GLOBAL._basMailInput.',local='GLOBAL._basMailDemo.';
  const call=(method,params,after='')=>{
    lines.push('_call_function(_InMail.'+method+', {'+params+(params?',':'')+'timeout:15000})!');
    if(after) lines.push(after);
  };
  // BAS 31.3.4's deprecated Qt IMAP client can terminate a compiled
  // worker at the first read. Keep Studio's old controls and use BAS InMail
  // for the IMAP transport in both the live plan and the exported block.
  if(action.startsWith('email')) {
    const criteria='box:"INBOX",criteria:{subject:'+local+'subject},sorts:{type:"no sorting",field:"from"}';
    const get='box:"INBOX",headers:["subject"],body:["plain"],uid:'+local+'legacyId';
    const checked='('+legacySearch.toString()+')(_result_function())';
    const text='('+legacyRead.toString()+')(_result_function())';
    switch(action) {
      case 'emaillength':call('status','name:"INBOX"','{{Save}}=_result_function().messages.total;');break;
      case 'emailsearchall':call('search',criteria,'{{Save}}='+checked+';');break;
      case 'emailsearchfirst':
        lines.push(local+'legacyId=null;',local+'legacySubject=null;');
        call('search',criteria,local+'legacyId='+checked+'[0];');
        call('getMessage',get,'{{Save}}='+text+';\n'+local+'legacySubject='+local+'subject;\n{{MailId}}='+local+'legacyId;');break;
      case 'emailpull':call('getMessage',get,'{{Save}}='+text+';');break;
      case 'emailremove':
        call('api.makeRequest','box:"",query:"CAPABILITY"',
          'if(!/\\bUIDPLUS\\b/i.test(String(_result_function()))) throw Error("Test server requires UIDPLUS");');
        call('status','name:"INBOX"','if(Number(_result_function().messages.total) !== 1) throw Error("Expected an isolated mailbox");');
        call('getMessage',get,text+';');
        call('addFlags','box:"INBOX",flags:"\\\\Deleted",uids:'+local+'legacyId');
        // InMail.delMessages may fall back to a mailbox-wide expunge.
        call('api.makeRequest','box:"INBOX",query:"UID EXPUNGE "+'+local+'legacyId',local+'legacyId=null;');break;
      default:throw Error('Unknown legacy mail form');
    }
    return lines.join('\n');
  }
  const filter='criteria:{subject:'+take+'subject}';
  const sort=',sorts:{type:"no sorting",field:"from"}';
  const save='{{Save}} = _result_function();';
  const show='var msg = _result_function();\n{{saveSubject}} = ('+messageSubject.toString()+')(msg);'+
    (action==='InMail_GetMessage'?'':'\n{{saveUid}} = msg.uid;');
  const box='box:"INBOX"',read=box+',headers:["subject"],body:[]';
  const ids='uids:'+take+'uids,'+box;
  const flags=ids+',flags:'+take+'flags';
  switch(action) {
    case 'smtp_enable_debug':lines.push('_SMTP_DEBUG=('+take+'EnableDebug==="enable");');break;
    case 'smtp_send_mail': {
      const slots={mailfrom:'"local@example.invalid"',mailto:take+'to',mailcc:'""',mailsubject:take+'Subject',
        mailbody:take+'MailBody',is_html:'false',attachments:'""'};
      lines.push(source.replace(/<%= (\w+) %>/g,(_,name)=>slots[name]));
      break;
    }
    case 'InMail_SetDebug':lines.push('_InMail.setDebug('+take+'enable);');break;
    case 'InMail_Close':lines.push('_InMail.close();','_InMail.setDebug(false);','_InMail.api=null;',local+'api=null;');break;
    case 'InMail_GetBoxes':call('getBoxes','format:'+take+'format',save);break;
    case 'InMail_Status':call('status','name:'+take+'name',
      'var counts=_result_function().messages;\n{{total}}=counts.total;\n{{recent}}=counts["new"];\n{{unseen}}=counts.unseen;');break;
    case 'InMail_AddBox':call('addBox','name:'+take+'name',local+'boxes['+take+'name]=true;');break;
    case 'InMail_RenameBox':call('renameBox','oldName:'+take+'oldName,newName:'+take+'newName',
      'delete '+local+'boxes['+take+'oldName];\n'+local+'boxes['+take+'newName]=true;');break;
    case 'InMail_DelBox':call('delBox','name:'+take+'name','delete '+local+'boxes['+take+'name];');break;
    case 'InMail_SearchLast':call('searchLast',box,save);break;
    case 'InMail_Search':call('search',box+','+filter+sort,save);break;
    case 'InMail_SearchOne':call('searchOne',box+','+filter+sort,save);break;
    case 'InMail_Count':call('count',box+','+filter,save);break;
    case 'InMail_GetLastMessage':call('getLastMessage',read,show);break;
    case 'InMail_FindMessage':call('findMessage',read+','+filter+sort,show);break;
    case 'InMail_GetMessage':call('getMessage',read+',uid:'+take+'uid',show);break;
    case 'InMail_GetFlags':call('getFlags',box+',uid:'+take+'uid',save);break;
    case 'InMail_SetFlags':
      lines.push('_if_else('+take+'add,function(){');
      call('addFlags',flags);
      lines.push('},function(){');
      call('setFlags',flags);
      lines.push('})!');break;
    case 'InMail_DelFlags':call('delFlags',flags);break;
    case 'InMail_CopyMessages':call('copyMessages',ids+',toBox:'+take+'toBox');break;
    case 'InMail_MoveMessages': {
      // Some local IMAP servers implement COPY and EXPUNGE but lack MOVE.
      // In that case the copy must finish before the source is removed.
      const dest=ids+',toBox:'+take+'toBox';
      lines.push('_call_function(_InMail.api.capability,{timeout:15000})!',
        local+'moveKind=_InMail.api.serverSupports("MOVE")?"MOVE":"COPY+DELETE";',
        '_if_else(_InMail.api.serverSupports("MOVE"),function(){');
      call('moveMessages',dest);
      lines.push('},function(){');
      call('copyMessages',dest);
      call('delMessages',ids);
      lines.push('})!',local+'uid=null;');break;
    }
    case 'InMail_DelMessages':call('delMessages',ids,local+'uid=null;');break;
    default:throw Error('Unknown local mail action');
  }
  lines.push('GLOBAL._basMailInput=null;');
  return lines.join('\n');
}

export async function reviewedForms(root) {
  const result=[];
  const approved=await reviewedModules(root);
  const transport=['InMail_Configure','InMail_Status','InMail_Search','InMail_GetMessage','InMail_SetFlags']
    .every(id=>approved.some(a=>a.module==='InMail' && a.action===id));
  for(const {module,action,source} of approved) {
    if(module==='MailDeprecated' && !transport) continue;
    const fields=definitions[action];
    if(fields) {
      const code=render(action,fields,source);
      result.push({action,module,fields:structuredClone(fields),code,requiresModule:true,localMail:true,
        trustedCall:module==='InMail' || module==='MailDeprecated'});
    } else if(module==='IdleEmulation') {
      // Only clear local settings or switch tracing. Neither action starts input.
      if(action==='IdleEmulationResetGeneralSettings') {
        result.push({action,module,requiresModule:true,fields:[],
          code:source+'\nif(_Idle._general.time !== 0) throw Error("Idle settings not reset");'});
      } else if(action==='IdleEmulationSetDebug') {
        const enable={...str('enable','false',['false','true']),literalText:true};
        const code=source.replace('<%= enable %>','{{enable}}')+
          '\nif(_Idle._debug !== ({{enable}}==="true")) throw Error("Debug update failed");';
        result.push({action,module,requiresModule:true,fields:[enable],code});
      }
    } else if(module==='Clipboard') {
      result.push(clipboardForm(action));
    } else if(module==='AI') {
      result.push(localAiForm(action));
    } else if(regionalActions.includes(action)) {
      result.push(regionalForm(action));
    } else if(action==='user_notification_web_interface_eval') {
      result.push(webMarkForm(action,source));
    } else if (module==='UserNotification') {
      const input=action==='user_notification_user_input';
      const labels=input?['Select a report name','Choose a display color','Enter a test label']:
        ['Review the test page','Check the page layout','Review the preview'];
      const code='if('+JSON.stringify(labels)+'.indexOf({{Label}})<0) throw Error("Unsupported prompt");\n'+
        source.replace('<%= label %>','{{Label}}').replace('<%= variable %>','{{Variable}}');
      result.push({module,action,code,fields:[str('Label',labels[0],labels),...(input?[save('Variable','ANSWER')]:[])]});
    } else if(action==='timezones_set_timezone') {
      const zones=['UTC','Europe/Paris','Asia/Tokyo','America/New_York','Europe/Moscow'];
      const code='if('+JSON.stringify(zones)+'.indexOf({{TimezoneName}})<0) throw Error("Invalid time zone");\n'+
        source.replaceAll('<%= value %>','""').replaceAll('<%= timezonename %>','{{TimezoneName}}');
      result.push({action,module,code,fields:[str('TimezoneName','UTC',zones)]});
    }
  }
  return result;
}
