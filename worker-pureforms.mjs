// BAS 31.3.4 toolbox. Pin both the controls and their corresponding code.
// The worker receives ordinary string names, never variable expressions.
import {createHash} from 'node:crypto';
import {lstat,readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {typedControls} from './worker-forms.mjs';

const approved={
  parseline:'LR-abHlWZ_d0pcG2PIHT_bsfjuYCe40DAe2_MdRXEYQ',
  globalset:'RVu3fvGxRpvAQxeeNiPTdwHwtk0q36544SjDGnIMj7g',
  incglobalvariable:'shtRYIDa-B-sVX35S5kHb_3yUzu9j6G_vFVGFpNifwM'
};
const nameId={parseline:'VariablesList',globalset:'Name',incglobalvariable:'SetVariableName'};
const shared='Имя вида MCP_COUNT без подстановок. Значение общее для всех потоков проекта.';
const text=(id,classes=['string'])=>({id,type:'constr',class:'string',classes,data:'',required:true});
function controls(action) {
  const name={...text(nameId[action]),pureName:true,label:action==='parseline' ?
    'Локальные переменные через запятую, например CITY,COUNT.' : shared};
  if (action==='parseline') return [text('Value'),name];
  if (action==='globalset') return [name,text('Value',['string','int','expression'])];
  return [name,{id:'IncVariableValue',type:'constr',class:'int',classes:['int'],data:'1',required:true,
    label:'Целое от −9999999 до 10000. Одновременные прибавления в разных потоках могут перекрываться.'}];
}

// Keep this ES5 function self-contained. Run the same check in the generated
// BAS block before reading or writing any name, including all CSV outputs.
function names(value,shared) {
  function invalid() { throw Error('Проверьте имена переменных. Для общих переменных нужен префикс MCP_.'); }
  if (typeof value !== 'string' || value.length>16384) invalid();
  if (shared && !/^MCP_[A-Z0-9][A-Z0-9_]{0,123}$/.test(value)) invalid();
  var list=shared ? [value] : value.split(',');
  var sensitive=/PASSWORD|PASSWD|PASSPHRASE|SECRET|TOKEN|API_?KEY|PRIVATE_?KEY|ACCESS_?KEY|AUTHORIZATION|COOKIE|SESSION|CREDENTIAL|CSRF|XSRF|(?:^|_)(?:LOGIN|USERNAME|PASS|PWD|AUTH|BEARER|KEY|SID|JWT|OTP|PIN|PROXY)(?:_|$)/;
  for (var i=0;i<list.length;i++) {
    var name=list[i].replace(/^\s+|\s+$/g,'');
    if (!/^[A-Z_][A-Z0-9_]{0,127}$/.test(name) || sensitive.test(name)) invalid();
    list[i]=name;
  }
  return shared ? list[0] : list;
}

export function validatePure(form,f,dat) {
  if (!Object.hasOwn(nameId,form.action)) return;
  const id=nameId[form.action];
  const field=dat.d.find(d=>d.id===id);
  if (!field || !form.fields.some(d=>d.id===id && d.pureName)) throw Error('Нужен проверенный шаблон BAS для '+form.action+'.');
  names(f[id],form.action!=='parseline');
  if (form.action==='incglobalvariable' && (!Number.isInteger(f.IncVariableValue) ||
      f.IncVariableValue < -9999999 || f.IncVariableValue > 10000)) throw Error('Приращение вне диапазона BAS.');
  // Studio stores a variable_constructor as var, including a comma-separated
  // VariablesList. Only the worker's parameter transport uses a string.
  field.type='var';
  delete field.class;
}

// Exact Studio spelling for literal string fragments in GetInputConstructorValue.
// The comparison below neither runs the original code nor imports its text.
function studioString(value) {
  if (Array.isArray(value)) {
    if (value[0]==='ref') return 'VAR_'+value[1];
    return value.slice(1).map(studioString).join(' + ');
  }
  return '"'+value.replace(/["\\<>&'{}\u2028\u2029]/g,
    c=>'\\u'+c.charCodeAt(0).toString(16).padStart(4,'0'))
    .replace(/\n/g,'\\n').replace(/\r/g,'\\r').replaceAll(')!','\\)\\!')+'"';
}

export function matchesPure(form,code) {
  if (!Object.hasOwn(nameId,form.action) || typeof code!=='string') return false;
  try {
    const {f,dat}=typedControls(form.action,form.fields);
    validatePure(form,f,dat);
    const key=names(f[nameId[form.action]],form.action!=='parseline');
    const field=dat.d.find(d=>d.id===(form.action==='incglobalvariable'?'IncVariableValue':'Value'));
    const value=field.class==='string'?studioString(f.Value):
      field.data.replace(/\[\[([A-Z_][A-Z0-9_]*)\]\]/g,'VAR_$1');
    const expected=[];
    if (form.action==='parseline') {
      expected.push('var csv_parse_result = csv_parse('+value+')');
      key.forEach((v,i)=>expected.push('VAR_'+v+' = csv_parse_result['+i+']',
        "if(typeof(VAR_"+v+") == 'undefined' || !VAR_"+v+')','{','VAR_'+v+' = ""','}'));
    } else if (form.action==='globalset') {
      expected.push('var val = JSON.stringify('+value+');','PSet("basglobal", "'+key+'", val)');
    } else {
      expected.push('PSet("basglobal", "'+key+'", parseInt(JSON.parse(P("basglobal", "'+key+
        '") || "0")) + parseInt('+value+'))');
    }
    // Same per-line whitespace handling as the editor's Normalize(code,0).
    return expected.join('\n')===code.split('\n').map(l=>l.trim()).filter(Boolean).join('\n');
  } catch { return false; }
}

function render(action,source) {
  const checked='('+names.toString()+')({{'+nameId[action]+'}},'+(action!=='parseline')+')';
  if (action==='parseline') {
    // Studio unrolls this loop while saving. The worker binds the equivalent
    // list on each visit, using the native parser and its empty-column rule.
    return [';(function(list){',source.split('\n')[0].replace('<%= value %>','{{Value}}'),
      'for(var i=0;i<list.length;i++) GLOBAL["VAR_"+list[i]]=csv_parse_result[i] || "";',
      '})('+checked+');'].join('\n');
  }
  const code=source.replaceAll('<%= variable_name %>','key').replace('<%= key %>','key')
    .replace('<%= value %>','{{Value}}').replace('<%= variable_value %>','{{IncVariableValue}}');
  return ';(function(key){\n'+code+'\n})('+checked+');';
}

export async function pureForms(root) {
  const file=join(root,'html','toolbox','index_prepared.html');
  let html;
  try {
    const info=await lstat(file);
    if (!info.isFile() || info.size>16*1024*1024) return [];
    html=await readFile(file,'utf8');
  } catch (e) {
    if (e.code==='ENOENT') return [];
    throw e;
  }
  const parts=new Map();
  for (const [,id,raw] of html.matchAll(/<script\s+type="text\/template"\s+id="(\w+)"\s*>([\s\S]*?)<\/script>/gi)) {
    if (!Object.hasOwn(approved,id.replace(/_code$/,''))) continue;
    parts.set(id,parts.has(id)?null:raw.trim().split('\n').map(l=>l.trim()).join('\n'));
  }
  const forms=[];
  for (const [action,digest] of Object.entries(approved)) {
    const ui=parts.get(action),source=parts.get(action+'_code');
    if (!ui || !source || createHash('sha256').update(ui+'\n'+source).digest('base64url')!==digest) continue;
    forms.push({action,module:'BAS',fields:controls(action),code:render(action,source)});
  }
  return forms;
}
