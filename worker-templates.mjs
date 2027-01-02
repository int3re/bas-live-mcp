// Static native BAS templates. The generated JS is compiled by BAS as part
// of the project's Initialize section. A revision carries typed values only.
import {typedControls} from './worker-forms.mjs';
import {domSignature,studioDom} from './studio-dom.mjs';
import {validateAi,exactAiControls} from './worker-local-ai.mjs';
import {validateClipboard} from './worker-clipboard.mjs';
import {regionalActions,validateRegion,exactRegionControls} from './worker-regionalforms.mjs';
import {reviewedForms,validateMail,exactMailControls} from './worker-mailforms.mjs';
import {compileBody,liveBody,syncForms} from './worker-controls.mjs';
import {runtime} from './connection.mjs';
import {nativeIds} from './native-catalog.mjs';
import {coreForms} from './worker-coreforms.mjs';
import {autoForms} from './worker-autoforms.mjs';
import {selectorForms} from './worker-selectorforms.mjs';
import {moreCore,allowedAttribute} from './worker-morecore.mjs';
import {validateRule,ruleDigests} from './worker-localrules.mjs';
import {browserActions} from './worker-browserforms.mjs';
import {endMessage,matchEnding} from './worker-endforms.mjs';
import {extraForms,validateWorkbook} from './worker-extraforms.mjs';
import {pureForms,validatePure,matchesPure} from './worker-pureforms.mjs';
import {dataForms,validateData} from './worker-dataforms.mjs';
import {resourceForms,validateResource,isLocalDatabaseProject} from './worker-resourceforms.mjs';
import {localFileForms,validateLocalFiles} from './worker-localfiles.mjs';
import {domActions} from './worker-dom.mjs';
import {sqlForms,validateSql} from './worker-sqlforms.mjs';
import {ftpForms,validateFtp,exactFtpControls} from './worker-ftpforms.mjs';
import {utilityForms,validateUtility} from './worker-utilityforms.mjs';
import {databaseForms,validateDatabase,isDemoDatabaseProject} from './worker-databaseforms.mjs';
import {functionForms,validateFunction,matchesNativeFunction} from './worker-functionforms.mjs';

import {taskActions,validateTask} from './worker-tasks.mjs';
export const projectCalls=['executefunction',...taskActions];

const own=(o,k)=>Object.hasOwn(o,k);
const localQueueActions=['ResourceReload','DeleteCurrentElement'];
const control=/^[a-zA-Z_][\w.-]{0,127}$/;
const protectedName=/password|passwd|secret|token|key$|cookie|credential|authorization|session|code$|script|headers|^auth|^proxy/i;
const dangerous=/\b(?:eval|Function|require|execute_script|execute_code|_execute_code|_call_function|_goto|_set_goto_label|_get_function_body|ScriptWorker|__basMcp\w*)\b|\/\*BAS_MCP_RUNTIME|\]\]>|\0/;
const independent=/^(?:custom|javascript|browserjavascript|onloadjavascript|script|browserscript|executefunctioninseveralthreads|goto|label|return|break|continue|die|success|fail|proxy|httpauth|httpclientproxy|httpclientfingerprints|setheader|replacerequestcontent|replaceresponsecontent|redirectrequests)$/i;
const excludedModule=/^(?:Processes|EmbeddedLanguages|2FA|FingerprintSwitcher|SmsReceive|PhoneVerification|Profiles|CurlWrapper|MailDeprecated|InMail|SmtpClient|FTP|Telegram|SQL|CommonCode)$|captcha/i;
export function templateAllowed(action,module) {
  // Child launches require a verified BAS dispatcher and project targets.
  if (taskActions.includes(action) || browserActions.includes(action)) return false;
  return !independent.test(action) && !/captcha|cookie|password|credential|token|authorization/i.test(action) &&
    !excludedModule.test(module);
}

function normalize(f,installed=false,reviewedBrowser=false) {
  const choice=installed && f.type==='select' && Array.isArray(f.choices) &&
    f.choices.length && f.choices.every(c=>typeof c.value==='string') && f.choices.some(c=>c.value===f.data);
  if (!control.test(f.id) || ['constructor','prototype','__proto__'].includes(f.id) ||
      (!choice && !['var','constr','check'].includes(f.type)) ||
      (protectedName.test(f.id) && !(installed && f.id==='Description' && f.demoDescription===true) &&
       !(installed && f.id==='key' && f.rsaPublic===true) &&
       !(reviewedBrowser && (f.metricIndex || (f.id==='SaveScript' && f.type==='var')))))
    throw Error('Неподдерживаемое поле BAS.');
  if (f.type!=='constr') return f;
  if (!['int','string','expression'].includes(f.class)) throw Error('Неизвестный тип конструктора.');
  return {...f,classes:f.classes || [...new Set([f.class,'expression'])],
    optionalEmpty:!f.required && f.data==='' && f.class!=='string'};
}
function fromInstalled(row,key) {
  const fields=row.fields.map(f=>normalize(f,true,row.reviewedBrowser));
  const parts=[], used=new Set();
  let i=0;
  for (const match of row.code.matchAll(/\{\{([\w.-]+)\}\}/g)) {
    const field=fields.find(f=>f.id===match[1]);
    if (!field) throw Error('Неизвестное поле шаблона.');
    parts.push(row.code.slice(i,match.index),{id:field.id,variable:field.type==='var'});
    used.add(field.id);
    i=match.index+match[0].length;
  }
  parts.push(row.code.slice(i));
  const checked=row.trustedCall ? row.code.replace(/\b(?:_call_function|ScriptWorker\.GetTotalLength)\s*\(/g,'(') :
    row.action==='ignoreerrors' && row.body?row.code.replace('ScriptWorker.GetCurrentAction()','0'):row.code;
  if (fields.length!==used.size || !row.code.trim() || /<%|%>|\bsection_(?:insert|start|end)\s*\(/.test(row.code) ||
      dangerous.test(checked)) throw Error('Неполный шаблон BAS.');
  return {key,action:row.action,module:row.module,fields,parts,selectorId:row.selectorId,requiresModule:row.requiresModule,
    ...(row.memorySql?{memorySql:true}:{}),
    ...(row.endAction?{endAction:true}:{}),
    ...(row.localFtp?{localFtp:true}:{}),
    ...(row.localMail?{localMail:true}:{}),
    ...(row.localClipboard?{localClipboard:true}:{}),
    ...(row.localAI?{localAI:true}:{}),
    ...(row.regional?{regional:true}:{}),
    ...(row.localRule?{localRule:true}:{}),
    ...(row.taskDispatch?{taskDispatch:true}:{}),
    ...(row.body?{container:true,body:true}:{}),...(row.loopExits?{loopExits:true}:{}),
    ...(row.loopJumps?{loopJumps:true}:{}),dom:domActions.includes(row.action)};
}
let cache;
export async function installed() {
  const root=await runtime();
  if (!cache || cache.root!==root || cache.until<Date.now()) {
    const value=Promise.all([nativeIds(),autoForms(root),coreForms(root),selectorForms(root),moreCore(root,true),
      extraForms(root),pureForms(root),dataForms(root),syncForms(root),resourceForms(root),localFileForms(root),
      databaseForms(root),sqlForms(root),utilityForms(root),ftpForms(root),reviewedForms(root)]).then(([ids,...sets])=>{
      const forms=[],optional=[],seen=new Set();
      for (const row of sets.flat()) {
        if (!(row.requiresModule ? ids.all : ids.available).includes(row.action) || seen.has(row.action) ||
            (!row.memorySql && !row.localFtp && !row.localMail && !row.safeAccept && !row.reviewedBrowser && !row.endAction &&
              !templateAllowed(row.action,row.module))) continue;
        try {
          const target=row.localClipboard || row.localMail || (row.requiresModule && !ids.available.includes(row.action))?optional:forms;
          target.push(fromInstalled(row,'a'+seen.size));
          seen.add(row.action);
        } catch { /* Leave unrecognised shapes to the trusted XML library. */ }
      }
      return {forms,optional,ids};
    });
    cache={root,value,until:Date.now()+30000};
    value.catch(()=>{if(cache?.value===value) cache=undefined;});
  }
  return cache.value;
}

export async function projectFunctionForms(text,rows) {
  const declarations=await functionForms(await runtime(),text,rows);
  return declarations.map((row,i)=>row.action==='return' ?
    {...fromInstalled(row,'p'+row.sourceId),sourceId:row.sourceId,updateOnly:true} :
    fromInstalled(row,'a'+(10000+i)));
}

export function projectFormsForModules(text,{forms,optional},localMail=false,localClipboard=false) {
  if (!isDemoDatabaseProject(text)) {
    const allowed=t=>!t.fields.some(field=>field.demoTable);
    forms=forms.filter(allowed);
    optional=optional.filter(allowed);
  }
  if (!isLocalDatabaseProject(text)) {
    const allowed=t=>!t.fields.some(field=>field.tableId);
    forms=forms.filter(allowed);
    optional=optional.filter(allowed);
  }
  const raw=/<ModulesMetaJson>([\s\S]*?)<\/ModulesMetaJson>/.exec(text)?.[1];
  let flags={};
  if (raw?.trim()) {
    try { flags=JSON.parse(raw.trim().replace(/^<!\[CDATA\[([\s\S]*)\]\]>$/,'$1').replaceAll('&quot;','"').replaceAll('&amp;','&')); }
    catch { return forms.filter(t=>!t.requiresModule); }
  }
  return [...forms.filter(t=>!t.requiresModule || flags?.[t.module]!==false),
    ...optional.filter(t=>{
      if(t.localClipboard)
        return localClipboard && flags?.Clipboard!==false && flags?.ThreadSync!==false &&
          forms.some(f=>f.action==='ThreadSync_Semaphore');
      if(t.module==='MailDeprecated')
        return localMail && flags?.MailDeprecated===true && flags?.InMail!==false &&
          (flags?.SmtpClient!==false || ['emailsettings','emaillength'].includes(t.action));
      return flags?.[t.module]===true || (localMail && t.localMail && flags?.[t.module]!==false);
    })];
}

// Bind a literal or a VAR_ identifier only if both the field and the
// token identify each other uniquely. Never replace a substring, a comment,
// a method name, an object key or a field embedded in a JS string.
function bind(code,dat) {
  const tokens=[];
  const lexer=/\/\/[^\r\n]*|\/\*[\s\S]*?\*\/|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[A-Za-z_$][\w$]*|\d+(?:\.\d+)?/g;
  for (const m of code.matchAll(lexer)) {
    const raw=m[0],at=m.index,end=at+raw.length;
    if (/^\s*:/.test(code.slice(end)) || /[\w$.]$/.test(code.slice(0,at)) || /^[\w$]/.test(code.slice(end))) continue;
    if (/^VAR_[A-Z_][A-Z_0-9]*$/.test(raw)) tokens.push({at,end,ref:raw.slice(4)});
    else if (/^(?:"|[0-9]|true$|false$)/.test(raw)) {
      try { tokens.push({at,end,value:JSON.parse(raw)}); } catch { /* opaque */ }
    }
  }
  const matches=[];
  for (const item of dat.d || []) {
    if (!item || typeof item.id!=='string' || (dat.d||[]).filter(f=>f?.id===item.id).length!==1) continue;
    try {
      const field=normalize({id:item.id,type:item.type,data:item.data,...(item.class?{class:item.class}:{})});
      const {f}=typedControls(dat.s,[field]);
      const value=f[field.id];
      const found=tokens.filter(t=>field.type==='var' ? t.ref===value :
        Array.isArray(value) ? value[0]==='ref' && t.ref===value[1] : own(t,'value') && t.value===value);
      if (found.length===1) matches.push({...found[0],field});
    } catch { /* The unchanged source is authoritative for opaque controls. */ }
  }
  const fields=[],parts=[];
  let i=0;
  for (const m of matches.sort((a,b)=>a.at-b.at)) {
    if (matches.filter(x=>x.at===m.at).length!==1) continue;
    fields.push(m.field);
    parts.push(code.slice(i,m.at),{id:m.field.id,variable:m.field.type==='var'});
    i=m.end;
  }
  parts.push(code.slice(i));
  return {fields,parts};
}


function compatibleForm(installed,dat,code) {
  const moduleCall=installed && (browserActions.includes(installed.action) || localQueueActions.includes(installed.action) ||
    installed.fields.some(d=>d.acquireResource) || installed.action==='Checksum_RSAEncrypt' ||
    ['Excel','Archive','SQL','FTP','InMail','SmtpClient','MailDeprecated','AI'].includes(installed.module) ||
    installed.localRule || installed.module==='IdleEmulation' || installed.localClipboard || installed.regional || installed.action==='user_notification_web_interface_eval' ||
    ['get_system_path','template','user_notification_user_input','user_notification_manual_browser_control','timezones_set_timezone',...projectCalls].includes(installed.action));
  if (!installed || dat.f?.length || (dat.p && !installed.selectorId) ||
      (dat.uw==='1' && !installed.dom && !moduleCall) || ['ut','um','ue','usp'].some(k=>dat[k]==='1')) return;
  const studio=installed.dom && installed.selectorId && ['waitelement','text','exist','xml','linkurl','attr','style'].includes(installed.action);
  const timed=dat.uto==='1';
  if (timed && (!studio || installed.action==='exist')) return;
  if (installed.dom && (dat.d?.length!==installed.fields.length-(installed.selectorId?1:0) ||
      dat.d.some(d=>d.type==='check' && typeof d.data!=='boolean'))) return;
  if (moduleCall && !installed.localRule && (installed.localFtp?!exactFtpControls(installed,dat):
      installed.regional?!exactRegionControls(installed,dat):
      installed.localAI?!exactAiControls(installed,dat):
      installed.localMail?!exactMailControls(installed,dat):dat.d?.length!==installed.fields.length-(installed.selectorId?1:0))) return;
  const fields=[];
  for (const def of installed.fields) {
    if (def.id===installed.selectorId) {
      if (!dat.p || dat.p.is_image || dat.p.current!=='css') return;
      fields.push({...def,data:dat.p.css});
      continue;
    }
    const old=dat.d?.find(d=>d.id===def.id);
    if (!old || old.type!==(def.pureName || def.resourceName?'var':def.tableId || def.demoTable?'select':
        def.functionName?'text':def.type) ||
        (old.class && !def.classes?.includes(old.class))) return;
    fields.push({...def,data:old.data,...(old.class?{class:old.class}:{})});
  }
  try {
    const candidate={...installed,fields,dat};
    const normalize=s=>s.split(/\r?\n/).map(line=>line.trim()).filter(Boolean).join('\n');
    if (moduleCall) {
      // Reconstruct from the installed form, including its Sync setting and
      // guards. No line of the incoming project code becomes a callback.
      const expected=compileTemplate({...installed,fields});
      if (installed.localRule) {
        const fixed=controls=>controls.filter(d=>!fields.some(f=>f.id===d.id));
        if (dat.d.length!==expected.dat.d.length || JSON.stringify(fixed(dat.d))!==JSON.stringify(fixed(expected.dat.d))) return;
      }
      if (dat.uw!==expected.dat.uw || (normalize(expected.code)!==normalize(code) && !matchesNativeFunction(candidate,dat,code))) return;
      return candidate;
    }
    const compiled=compileTemplate(candidate).code;
    if (studio) {
      const folded={...candidate,studioDom:true};
      const source=compileTemplate(folded).code;
      if (normalize(source)===normalize(code)) return folded;
      const signature=domSignature(source);
      if (signature && signature===domSignature(code)) return folded;
    }
    if (timed) return;
    if (normalize(compiled)===normalize(code)) return candidate;
    if (installed.fields.some(f=>f.pureName) && matchesPure(candidate,code)) return candidate;
    if (installed.dom) {
      const expected=domSignature(compiled);
      if (expected && expected===domSignature(code)) return candidate;
    }
  } catch { /* Leave nonstandard variants intact. */ }
}
// A condition can be rebound without ever copying a branch, a linked Else,
// a break/return or an unrecognised child into the callable library.
function conditionHeader(row,head) {
  const {action,dat,id}=row;
  const fieldId=action==='if'?'IfExpression':'WhileExpression';
  if (!['if','while'].includes(action) || dat.role==='slave' || dangerous.test(head) ||
      !dat.d?.some(d=>d.id===fieldId && d.type==='constr' && d.class==='expression')) return;
  const pattern=action==='while' ? /^([ \t]*BREAK_CONDITION\s*=\s*)([^;\r\n]+)(;[ \t]*\r?$)/m :
    dat.role==='master' ? /^([ \t]*_cycle_params\(\)\.if_else\w*\s*=\s*)([^;\r\n]+)(;[ \t]*\r?$)/m :
      /^([ \t]*_if\()([^;\r\n]+)(,\s*function\s*\(\)\s*\{\s*$)/m;
  const match=pattern.exec(head);
  if (!match || /\/\*|\/\/|\bfunction\b/.test(match[2])) return;
  const start=match.index+match[1].length;
  return {action,key:'p'+id,sourceId:id,module:'BAS',container:true,condition:true,updateOnly:true,
    dat,fields:[{id:fieldId,type:'constr',data:'',class:'expression',classes:['expression'],required:true}],
    parts:[head.slice(0,start),{id:fieldId,original:match[2]},head.slice(start+match[2].length)],
    tail:'section_insert()',children:[]};
}

export function projectTemplates(rows,prefix,ids,auto=[]) {
  const forms=[];
  for (const row of rows) {
    const {id,dat,action,container,code}=row;
    if (!dat || !ids.all.includes(action) || !code ||
        (dat.d && !Array.isArray(dat.d))) continue;
    if (action==='success' || action==='fail') {
      const ending=prefix==='p' && auto.find(f=>f.action===action && f.endAction);
      const matched=ending && matchEnding(ending,row);
      if (matched) forms.push(matched);
      continue;
    }
    const strictCall=Object.hasOwn(ruleDigests,action) || ['IdleEmulationResetGeneralSettings','IdleEmulationSetDebug'].includes(action) ||
      browserActions.includes(action) || localQueueActions.includes(action) || action==='Checksum_RSAEncrypt' ||
      ['SQL','FTP','InMail','SmtpClient','MailDeprecated','Clipboard'].includes(ids.modules[action]) ||
      ['AiConfig','AiChat','user_notification_web_interface_eval',...regionalActions].includes(action) ||
      ['get_system_path','template','setheader','getallcache','getfromcache','reset','timezones_set_timezone','user_notification_user_input','user_notification_manual_browser_control',...projectCalls].includes(action) ||
      (ids.modules[action]==='Database' && !['Database_CountRecords','Database_GetGroupList'].includes(action));
    if (!strictCall && !templateAllowed(action,ids.modules[action])) continue;
    const cut=container ? code.search(/\bsection_insert\s*\(\s*\)/) : code.length;
    if (cut<0) continue;
    const head=code.slice(0,cut);
    const module=ids.modules[action];
    const builtin=!container && !dat.role && auto.find(f=>f.action===action);
    if (strictCall || (builtin && ['Excel','Archive'].includes(module))) {
      if (!builtin || (module==='SQL' && !builtin.memorySql) || (module==='FTP' && !builtin.localFtp)) continue;
      const checked=compatibleForm(builtin,dat,code);
      if (checked) forms.push({...checked,key:prefix+id,sourceId:id});
      continue;
    }
    const children=container ? rows.filter(r=>r.at>row.at && r.end<row.end) : [];
    const linked=dat.role || dangerous.test(code) || children.some(r=>!r.dat || !ids.all.includes(r.action) ||
      r.action==='httpclientsetheader' || projectCalls.includes(r.action) || ids.modules[r.action]==='Database' ||
      localQueueActions.includes(r.action) ||
      !templateAllowed(r.action,ids.modules[r.action]) || r.dat.role || dangerous.test(r.code));
    if (container && (prefix==='p' || !linked) && (linked || action==='while' || head.includes('_set_if_expression'))) {
      const condition=conditionHeader(row,head);
      if (condition) {
        if (!linked) Object.assign(condition,{key:prefix+id,updateOnly:false,
          tail:code.slice(cut),children:children.map(r=>r.id)});
        forms.push(condition);
        continue;
      }
    }
    if (linked) continue;
    // Keep side-effecting or multi-stage forms as pre-approved variants.
    // In particular a network template must never open a second URL input.
    const known=builtin && compatibleForm(builtin,dat,code);
    if (known) {
      forms.push({...known,key:prefix+id,sourceId:id});
      continue;
    }
    if (action==='httpclientsetheader') continue;
    const fixed=/^(?:httpclient|load$|addtab|openfile|dragfile|executefunction|set_attr|set$|typeelement|type$|curlImpersonate|user_notification|Json)/i.test(action) ||
      /^(?:filesystem|excel|database|resources|archive|clipboard|usernotification|JSON)$/i.test(module) ||
      /(?:\b(?:eval|native|_run|_execute|_call|_set_if_expression)\s*\(|\/[^/\n]+\/[gi]*\s*[),;])/.test(head);
    if (['globalset','incglobalvariable','parseline'].includes(action)) continue;
    const body=fixed ? {fields:[],parts:[head]} : bind(head,dat);
    forms.push({key:prefix+id,sourceId:id,action,module,dat:{...dat,d:dat.d||[]},...body,container,
      ...(container ? {tail:code.slice(cut),children:children.map(r=>r.id)} : {})});
  }
  return forms;
}
function render(form,field) {
  return form.parts.map(p=>typeof p==='string'?p:field(p)).join('');
}

export function compileTemplate(form,fields={},body) {
  if (body!==undefined && !form.body) throw Error('Этот вариант не принимает вложенные действия body.');
  const {action,dat:base}=form;
  const selector=form.selectorId;
  if (selector) {
    const literal=id=>{
      let value=own(fields,id)?fields[id]:form.fields.find(f=>f.id===id)?.data;
      if (value?.class==='string') value=value.data;
      if (typeof value!=='string' || !value.trim() || /\[\[|\{\{|\0/.test(value)) throw Error('Требуется буквальное значение '+id+'.');
      return value;
    };
    const css=literal(selector).trim().replace(/^>CSS>/,'');
    if (!css || />[A-Z_]+>|[\r\n]/.test(css) || />(?:css|frame|match|xpath|at)>/i.test(css))
      throw Error('Нужен один CSS-селектор BAS.');
    if (['attr','style'].includes(action) && !/^[a-zA-Z_:-][\w:.-]*$/.test(literal('Value'))) throw Error('Некорректное имя свойства.');
    if (action==='set_attr' && !allowedAttribute.test(literal('Name'))) throw Error('Проверьте разрешённое имя атрибута.');
    fields={...fields,[selector]:'>CSS>'+css};
  }
  if (action==='Excel_ConvertFromJSON' && form.fields.some(field=>field.generatedBook)) {
    // Updates preserve the original constructor class. Apply the same JSON
    // normalization to wrapped Dat values as to a first insertion.
    const item=fields?.Data;
    const text=typeof item==='string'?item:item?.class==='string'?item.data:null;
    if (typeof text==='string' && text.includes('[[')) {
      if (text.length>16384) throw Error('Слишком длинное значение Data.');
      try {
        const data=JSON.stringify(JSON.parse(text),null,1);
        fields={...fields,Data:typeof item==='string'?data:{...item,data}};
      } catch { throw Error('Для Data нужен JSON книги Excel.'); }
    }
  }
  const {f,js,dat}=typedControls(action,form.fields,fields);
  if (form.endAction) endMessage(f[form.fields[0].id]);
  validateWorkbook(form,f,dat);
  validateData(form,f,dat);
  validateResource(form,f,dat,js);
  validateDatabase(form,f,dat);
  validateSql(form,f);
  validateFtp(form,f,dat);
  validateMail(form,f,dat);
  validateAi(form,f,dat);
  validateRegion(form,f,dat);
  validateRule(form,f,dat);
  validateClipboard(form,f);
  validateUtility(form,f);
  validateFunction(form,f,dat);
  validateTask(form,f);
  validateLocalFiles(form,f);
  if (form.fields.some(f=>f.pureName)) validatePure(form,f,dat);
  for (const def of form.fields) {
    const v=f[def.id];
    if (def.dataFile && !def.workbook && (typeof v!=='string' || !/^data\/[A-Za-z0-9_\u0400-\u04ff -]+\.[a-z0-9]+$/i.test(v) ||
        !def.dataFile.includes(v.split('.').at(-1).toLowerCase()))) throw Error('Нужен файл из data/ с разрешённым расширением.');
    if (def.literalChoices && !def.literalChoices.includes(v)) throw Error('Укажите одно из предложенных значений поля '+def.id+'.');
    if (def.metricIndex) {
      f[def.id]=def.literalChoices.indexOf(v);
      js[def.id]=String(f[def.id]);
    }
    if (def.ownedCacheRule && (!Array.isArray(v) || v[0]!=='ref'))
      throw Error('Укажите ссылку на переменную с ID своего правила кэша.');
    if (action==='getfunctionparameter' && def.id==='ParameterName' && (typeof v!=='string' ||
        !/^[\w\u0400-\u04ff -]{1,120}$/.test(v) || protectedName.test(v) || /pass|auth|otp|pin|bearer|session|pwd/i.test(v)))
      throw Error('Укажите обычное имя параметра функции без подстановок.');
    if (def.resourceName) {
      if (typeof v!=='string' || !/^[\w\u0400-\u04ff -]{1,120}$/.test(v)) throw Error('Некорректное имя ресурса.');
      const field=dat.d.find(d=>d.id===def.id);
      field.type='var';
      delete field.class;
    }
  }
  const merged=base ? {...base,d:base.d.map(d=>{
    const value=dat.d.find(v=>v.id===d.id);
    return value?{...d,...value,is_def:false}:d;
  })} : dat;
  if (selector) {
    merged.d=merged.d.filter(d=>d.id!==selector);
    merged.p={is_image:false,version:'1.0',current:'css',css:f[selector],css1:'',css2:'',css3:'',match:'',xpath:'',at:'0, 0',
      ...(['length','waitelement','loopelement'].includes(action)?{}:{we:action!=='exist',fa:action!=='exist'})};
  }
  let head=render(form,p=>js[p.id]);
  let domTimeoutMs;
  if (form.studioDom) {
    merged.p={...base.p,css:f[selector]};
    const studio=studioDom(form,f,head);
    head=studio.code;
    domTimeoutMs=studio.timeoutMs;
  }
  // Studio indexes the literal target of a synchronous call. The live
  // dispatcher is only needed in the prepared bridge, never in the export.
  if (action==='executefunction' && form.fields.some(d=>d.functionName)) {
    if (!/^[a-zA-Z][a-zA-Z0-9_]{0,62}$/.test(f.FunctionName)) throw Error('Некорректное имя функции.');
    head='_call_function('+f.FunctionName+', {})!\n'+js.Save+' = _result_function();';
  }
  if (form.body) return compileBody(form,head,merged,f,body);
  if (form.condition && action==='if') {
    const label=Buffer.from(js.IfExpression,'utf8').toString('base64');
    head=head.replace(/_set_if_expression\("[\w+/=]*"\)/,()=>'_set_if_expression("'+label+'")');
  }
  return {dat:merged,code:head+(form.tail || ''),template:form.key,container:!!form.container,selector,
    ...(form.container?{head,children:form.children}:{}),
    op:form.endAction?{action:form.updateOnly?'__endMessage':'__end',key:form.key,kind:action,f}:
      {action:'__template',key:form.key,f,...(domTimeoutMs?{domTimeoutMs}:{})}};
}
export function liveHeader(form) {
  const js=form.condition?{}:typedControls(form.action,form.fields).js;
  return render(form,p=>{
    const original=p.original ?? (p.variable?JSON.stringify(js[p.id]):js[p.id]);
    const val='__basMcpOriginal('+form.sourceId+','+JSON.stringify(p.id)+',function(){return '+original+';},'+!!p.variable+')';
    return p.variable?'GLOBAL['+val+']':val;
  });
}
export function templateSource(forms,domSource='native') {
  const lines=['GLOBAL.__basMcpLibrary={};'];
  const ends=forms.filter(f=>f.endAction);
  if (ends.length) lines.push('GLOBAL.__basMcpEnds='+JSON.stringify(Object.fromEntries(ends.map(f=>[f.key,f.action])))+';');
  const reads=domSource==='cdp'?forms.filter(t=>t.dom):[];
  if (reads.length) {
    const defaults=Object.fromEntries(reads.filter(t=>t.key.startsWith('p')).map(t=>[t.sourceId,compileTemplate(t).op]));
    const literal=obj=>JSON.stringify(obj).replace(/[<>!/\u2028\u2029]/g,ch=>'\\u'+ch.charCodeAt(0).toString(16).padStart(4,'0'));
    lines.push('GLOBAL.__basMcpDomTypes='+literal(Object.fromEntries(reads.map(t=>[t.key,t.action])))+';',
      'GLOBAL.__basMcpDomDefaults='+literal(defaults)+';',
      'GLOBAL.__basMcpDomUrl=function(){','url()!','__basMcpDomSend(_result());','};');
  }
  for (const form of forms) {
    if (form.updateOnly || form.endAction) continue;
    const head=render(form,p=>{
      const val='__basMcpParam('+JSON.stringify(p.id)+','+(p.variable?'true':'false')+')';
      return p.variable?'GLOBAL['+val+']':val;
    });
    // The exported tree retains the Studio sections. A precompiled insert
    // executes as one unit, without duplicating any project section IDs.
    const tail=(form.tail || '').replace(/^[ \t]*section_(?:start|end|insert)\s*\(.*\)\s*!?;?[ \t]*\r?$/gm,'')
      .replace(/\/\*Dat:[A-Za-z0-9+/=]+\*\//g,'');
    if (/\bsection_(?:insert|start|end)\s*\(/.test(tail)) throw Error('Неподдерживаемая структура вложенного действия.');
    if (reads.length && form.body && form.action==='loopelement') {
      // The DOM provider obtains a document-specific count. BAS owns the
      // native iterator, its callback and the FOR_EACH_CSS variable.
      const start=head.indexOf('_do_with_params(');
      if (start===-1) throw Error('Нет встроенного итератора BAS.');
      const loop=head.slice(start).replace('"element_length":_result()', '"element_length":GLOBAL.__basMcpDomLength');
      lines.push('GLOBAL.__basMcpDomLoop=function(){',liveBody(form,loop),';__basMcpNetworkDone();','};');
    }
    lines.push('GLOBAL.__basMcpLibrary["'+form.key+'"]=function(){',form.body?liveBody(form,head):head+tail,';__basMcpNetworkDone();','};');
  }
  return lines.join('\n');
}
