// Offline subset of the native 31.3.4 forms. Definitions mirror toolbox/index.html
// and the installed List, String, ScriptStats and DateTime interfaces. The runtime
// receives a closed data format, never the source emitted for the export XML.
const namePattern=/^[A-Z_][A-Z0-9_]{0,127}$/;
const privateName=/PASSWORD|PASSWD|PASSPHRASE|SECRET|TOKEN|API_?KEY|PRIVATE_?KEY|ACCESS_?KEY|AUTHORIZATION|COOKIE|SESSION|CREDENTIAL|CSRF|XSRF|^(?:PASS|PWD|AUTH|BEARER|KEY|SID|JWT|OTP|PIN)$/i;
const privateText=/\b(?:bearer|basic)\s+\S+|\b(?:eyJ[\w-]+\.[\w-]+\.[\w-]+|sk-[\w-]{12,}|gh[pousr]_[\w-]{12,})|https?:\/\/[^\/\s?#]*@|(?:password|passwd|passphrase|token|secret|api[_-]?key|private[_-]?key|access[_-]?key|cookie|authorization|session|credential|csrf|xsrf|пароль|токен|секрет)["']?\s*[:=]/i;
const varField=(id,data='')=>({id,type:'var',data});
const out=data=>varField('Save',data);
const str=(id,data='',int=false)=>({id,type:'constr',data,class:'string',
  classes:int?['string','int','expression']:['string','expression']});
const value=id=>str(id,'',true);
const int=(id,data=0)=>({id,type:'constr',class:'int',classes:['int','expression'],data:String(data)});
const check=id=>({id,type:'check',data:false});
const select=(...choices)=>({id:'Select',type:'select',data:choices[0],choices:choices.map(value=>({value,label:value}))});
const variable=varField('Variable');
const listOut=v=>varField('VariableResult',v);
const dateFormats={datetime_dayofmonth:['d','DAY_OF_MONTH'],datetime_dayofweek:['N','DAY_OF_WEEK'],
  datetime_dayofyear:['Z','DAY_OF_YEAR'],datetime_year:['yyyy','YEAR'],datetime_month:['M','MONTH'],
  datetime_hour:['h','HOURS'],datetime_minute:['m','MINUTES'],datetime_second:['s','SECONDS'],
  datetime_millisecond:['z','MILLISECONDS']};
const singleString={
  to_upper_case:['_to_upper_case','UPPERCASE_STRING'],to_lower_case:['_to_lower_case','LOWERCASE_STRING'],
  string_length:['_string_length','STRING_LENGTH'],count_words:['_count_words','WORDS_COUNT'],
  split_to_words:['_words','WORDS_LIST'],split_to_sentences:['_sentences','SENTENCES_LIST']
};
const stats={getthreadnumber:['thread_number','THREAD_INDEX'],script_stats_success_number:['success_number','SUCCESS_NUMBER'],
  script_stats_fail_number:['fail_number','FAIL_NUMBER'],script_stats_is_record:['_is_record','IS_RECORD']};
const definitions={
  log:[value('LogText')],
  setvariable:[varField('SetVariableName','NEW_VARIABLE'),value('SetVariableValue')],
  incvariable:[varField('SetVariableName'),int('IncVariableValue',1)],
  randomint:[int('MinValue'),int('MaxValue',100),out('RANDOM_NUMBER')],
  sleep:[int('sleepfrom',1000),int('sleepto',1000),int('sleepfromto',1000),check('sleeprandom')],
  CreateList:[varField('Variable','NEW_LIST'),value('Value1'),value('Value2'),value('Value3')],
  AddElement:[variable,value('Value')],
  GetElementByIndex:[variable,int('Index'),check('Check'),listOut('LIST_ELEMENT')],
  FirstListElement:[variable,check('Check'),listOut('FIRST_LIST_ELEMENT')],
  LastListElement:[variable,check('Check'),listOut('LAST_LIST_ELEMENT')],
  InsertElement:[variable,value('Value'),int('Index')],
  DeleteByIndex:[variable,int('Value')],
  ListLength:[variable,varField('VariableLength','LIST_LENGTH')],
  ListContains:[variable,value('Value'),varField('VariableSave','LIST_CONTAINS')],
  GetElementIndex:[variable,value('Value'),varField('VariableSave','VALUE_INDEX')],
  Sublist:[variable,int('IndexStart'),int('IndexEnd',10),varField('VariableNewList','NEW_SUBLIST')],
  RemoveListPart:[variable,int('IndexStart'),int('IndexEnd',10)],
  ListJoin:[variable,str('Separator',','),listOut('JOIN_RESULT_STRING')],
  ParseStringToList:[str('String'),str('Separator',','),listOut('PARSED_LIST')],
  CopyList:[variable,varField('VariableNewList','NEW_LIST')],
  ListSort:[variable],
  ListMerge:[variable,varField('VariableSecond')],
  ListCompare:[variable,varField('VariableSecond'),listOut('LIST_COMPARE_RESULT')],
  count_substrings:[str('string'),str('substring'),out('SUBSTRINGS_COUNT')],
  get_substring_between:[str('string'),value('left'),value('right'),out('SUBSTRING')],
  replacestring:[str('Value'),str('ReplaceFrom'),str('ReplaceTo'),out('REPLACE_RESULT')],
  new_line:[select('CarriageReturn','EOL'),out('LINE_BREAK')],
  base64:[str('Value'),out('BASE64_ENCODING_RESULT'),select('encode','decode')],
  html_special_characters:[str('string'),out('HTML_ENCODING_RESULT'),select('encode','decode')],
  datetime_stringtodate:[str('String'),str('Format','auto'),out('PARSED_DATE')],
  datetime_datetostring:[str('String'),str('Format','yyyy-MM-dd'),out('FORMATTED_DATE')],
  datetime_msecondstodate:[str('String'),out('DATE_FROM_MILLISECONDS')],
  datetime_datetomseconds:[str('String'),out('MILLISECONDS_FROM_DATE')],
  datetime_gettimezone:[str('String'),out('TIMEZONE_IN_MINUTES')],
  datetime_substractdates:[str('DecreasingString'),str('SubtractedString'),out('DATE_DIFFERENCE_IN_SECONDS')],
  datetime_unixtime:[int('time_offset'),out('UNIX_TIME')]
};
for (const [k,[,save]] of Object.entries(stats)) definitions[k]=[out(save)];
for (const [k,[,save]] of Object.entries(singleString)) definitions[k]=[str('string'),out(save)];
for (const [k,[,save]] of Object.entries(dateFormats)) definitions[k]=[str('String'),out(save)];
export const workerForms=Object.entries(definitions).map(([action,fields])=>({action,fields}));

// Reference, string interpolation, arithmetic and simple conditions.
// No function or member access. The worker interprets a bounded data tree.
function parseInput(text,mode) {
  if (mode==='int') {
    if (!/^[+-]?\d+$/.test(text) || !Number.isSafeInteger(+text)) throw Error('Ожидалось целое число BAS.');
    return +text;
  }
  if (mode==='string') {
    if (text.includes('{{')) throw Error('Ресурсы доступны только в исходных действиях проекта.');
    const parts=[];
    let i=0;
    for (const match of text.matchAll(/\[\[([A-Z_][A-Z0-9_]{0,127})\]\]/g)) {
      if (parts.length>=128 || text.slice(i,match.index).includes('[[')) throw Error('Некорректная ссылка на переменную.');
      if (i<match.index) parts.push(text.slice(i,match.index));
      parts.push(['ref',match[1]]);
      i=match.index+match[0].length;
    }
    if (text.slice(i).includes('[[')) throw Error('Некорректная ссылка на переменную.');
    if (!parts.length) return text;
    if (i<text.length) parts.push(text.slice(i));
    return parts.length===1 ? parts[0] : ['text',...parts];
  }
  const tokens=[];
  const grammar=/\s*(\[\[[A-Z_][A-Z0-9_]{0,127}\]\]|VAR_[A-Z_][A-Z0-9_]{0,127}|(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?|true|false|===|!==|==|!=|>=|<=|&&|\|\||[!<>()+*/%-])/y;
  const fail=()=>{throw Error('Разрешены числа, true, false, переменные [[NAME]], скобки, арифметика, сравнения и логические операции.');};
  text=text.trim();
  while (grammar.lastIndex<text.length) {
    const m=grammar.exec(text);
    if (!m || tokens.length>=64) fail();
    tokens.push(m[1]);
  }
  let pos=0;
  function atom() {
    const token=tokens[pos++];
    if (token==='(') {
      const result=condition(0);
      if (tokens[pos++]!==')') fail();
      return result;
    }
    if (token==='-' || token==='+') return [token,0,atom()];
    if (token==='!') return ['!',atom()];
    if (token?.startsWith('[[')) return ['ref',token.slice(2,-2)];
    if (token?.startsWith('VAR_')) return ['ref',token.slice(4)];
    if (token==='true'||token==='false') return token==='true';
    if (!Number.isFinite(+token)) fail();
    return +token;
  }
  function product() {
    let v=atom();
    while (['*','/','%'].includes(tokens[pos])) v=[tokens[pos++],v,atom()];
    return v;
  }
  function sum() {
    let v=product();
    while (['+','-'].includes(tokens[pos])) v=[tokens[pos++],v,product()];
    return v;
  }
  const levels=[['||'],['&&'],['==','!=','===','!=='],['<','<=','>','>=']];
  function condition(level) {
    if (level===levels.length) return sum();
    let value=condition(level+1);
    while (levels[level].includes(tokens[pos])) value=[tokens[pos++],value,condition(level+1)];
    return value;
  }
  const result=condition(0);
  if (pos!==tokens.length) fail();
  return result;
}

// Serialized as a standalone function into the prepared project. Keep this
// ES5-compatible and use only fixed BAS operations, including for module calls.
export function runWorkerBlock(op) {
  function bad() { throw new Error('Invalid BAS worker block'); }
  function array(x) { return Object.prototype.toString.call(x)==='[object Array]'; }
  if (!op || typeof op.action!=='string' || !op.f || typeof op.f!=='object' || array(op.f)) bad();
  var f=op.f, action=op.action, budget=1024, i, v, result, a, b, index;
  function key(s) {
    if (typeof s!=='string'|| !/^[A-Z_][A-Z0-9_]{0,127}$/.test(s)) bad();
    if (/PASSWORD|PASSWD|PASSPHRASE|SECRET|TOKEN|API_?KEY|PRIVATE_?KEY|ACCESS_?KEY|AUTHORIZATION|COOKIE|SESSION|CREDENTIAL|CSRF|XSRF|^(?:PASS|PWD|AUTH|BEARER|KEY|SID|JWT|OTP|PIN)$/i.test(s)) bad();
    return 'VAR_'+s;
  }
  function safe(x) {
    if (typeof x==='string' && /\b(?:bearer|basic)\s+\S+|\b(?:eyJ[\w-]+\.[\w-]+\.[\w-]+|sk-[\w-]{12,}|gh[pousr]_[\w-]{12,})|https?:\/\/[^\/\s?#]*@|(?:password|passwd|passphrase|token|secret|api[_-]?key|private[_-]?key|access[_-]?key|cookie|authorization|session|credential|csrf|xsrf|пароль|токен|секрет)["']?\s*[:=]/i.test(x)) bad();
    return x;
  }
  function num(n) {
    if (typeof n!=='number' || !isFinite(n)) bad();
    return n;
  }
  function integer(n) {
    if (Math.floor(num(n)) !== n || Math.abs(n)>9007199254740991) bad();
    return n;
  }
  function scalar(node,level) {
    if (--budget<0 || level>64) bad();
    if (typeof node==='number') return num(node);
    if (typeof node==='boolean') return node;
    if (typeof node==='string' && node.length<=16384) return safe(node);
    if (!array(node) || typeof node[0]!=='string') bad();
    if (node[0]==='ref' && node.length===2) {
      var ref=GLOBAL[key(node[1])];
      if (typeof ref==='undefined') bad();
      return safe(ref);
    }
    if (node[0]==='text' && node.length>1 && node.length<=132) {
      var text='', j;
      for(j=1;j<node.length;j++) text+=scalar(node[j],level+1);
      return safe(text);
    }
    if (node[0]==='!' && node.length===2) return !scalar(node[1],level+1);
    if (node.length!==3) bad();
    var left=scalar(node[1],level+1);
    if (node[0]==='&&') return left && scalar(node[2],level+1);
    if (node[0]==='||') return left || scalar(node[2],level+1);
    var right=scalar(node[2],level+1);
    if (node[0]==='===') return left===right;
    if (node[0]==='!==') return left!==right;
    if (node[0]==='==' || node[0]==='!=') {
      if (typeof left==='object' || typeof right==='object') bad();
      return node[0]==='==' ? left==right : left!=right;
    }
    var l=num(left),r=num(right);
    switch(node[0]) {
      case '<': return l<r;
      case '>': return l>r;
      case '<=': return l<=r;
      case '>=': return l>=r;
      case '+': return num(l+r);
      case '-': return num(l-r);
      case '*': return num(l*r);
      case '/': return num(l/r);
      case '%': return num(l%r);
      default: bad();
    }
  }
  function val(k) { return scalar(f[k],0); }
  function flag(k) {
    if (typeof f[k]!=='boolean') bad();
    return f[k];
  }
  function choice(first,second) {
    if (f.Select!==first && f.Select!==second) bad();
    return f.Select===first;
  }
  function list(k) {
    var x=GLOBAL[key(f[k])];
    if (!array(x)) bad();
    return x;
  }
  function range(lo,hi) {
    if (integer(lo)>integer(hi)) bad();
    return Math.floor(Math.random()*(hi-lo+1))+lo;
  }
  function duration(n) {
    if (integer(n)<1 || n>2147483647) bad();
    return n;
  }
  function datePart(format) { return parseInt(_format_date(val('String'),format)); }
  switch(action) {
    case '__value': return val('value');
    case '__variable': return key(f.value);
    case 'log': log(val('LogText')); return null;
    case 'setvariable': GLOBAL[key(f.SetVariableName)]=val('SetVariableValue'); return null;
    case 'incvariable':
      v=key(f.SetVariableName);
      GLOBAL[v]=num(parseInt(GLOBAL[v])+parseInt(val('IncVariableValue'))); return null;
    case 'sleep': return flag('sleeprandom') ?
      range(duration(val('sleepfrom')),duration(val('sleepto'))) : duration(val('sleepfromto'));
    case 'randomint': result=range(val('MinValue'),val('MaxValue')); break;
    case 'getthreadnumber': result=thread_number(); break;
    case 'script_stats_success_number': result=success_number(); break;
    case 'script_stats_fail_number': result=fail_number(); break;
    case 'script_stats_is_record': result=_is_record(); break;
    case 'CreateList':
      a=[];
      for(i=1;i<=3;i++) if (f['Value'+i]!=='') a.push(val('Value'+i));
      GLOBAL[key(f.Variable)]=a; return null;
    case 'AddElement': list('Variable').push(val('Value')); return null;
    case 'GetElementByIndex':
    case 'FirstListElement':
    case 'LastListElement':
      a=list('Variable');
      v=key(f.VariableResult);
      index=action==='FirstListElement'?0:action==='LastListElement'?a.length-1:integer(val('Index'));
      b=flag('Check');
      GLOBAL[v]=(action==='LastListElement'&&!a.length)?null:a[index];
      if (b) a.splice(index,1);
      return null;
    case 'InsertElement': list('Variable').splice(integer(val('Index')),0,val('Value')); return null;
    case 'DeleteByIndex': list('Variable').splice(integer(val('Value')),1); return null;
    case 'ListLength': GLOBAL[key(f.VariableLength)]=list('Variable').length; return null;
    case 'ListContains':
    case 'GetElementIndex':
      index=list('Variable').indexOf(val('Value'));
      GLOBAL[key(f.VariableSave)]=action==='ListContains'?index>=0:index; return null;
    case 'Sublist':
      GLOBAL[key(f.VariableNewList)]=list('Variable').slice().splice(integer(val('IndexStart')),integer(val('IndexEnd')));
      return null;
    case 'RemoveListPart': list('Variable').splice(integer(val('IndexStart')),integer(val('IndexEnd'))); return null;
    case 'ListJoin': GLOBAL[key(f.VariableResult)]=list('Variable').join(val('Separator')); return null;
    case 'ParseStringToList': GLOBAL[key(f.VariableResult)]=String(val('String')).split(val('Separator')); return null;
    case 'CopyList': GLOBAL[key(f.VariableNewList)]=list('Variable').slice(); return null;
    case 'ListSort': list('Variable').sort(); return null;
    case 'ListMerge': GLOBAL[key(f.Variable)]=list('Variable').concat(list('VariableSecond').slice()); return null;
    case 'ListCompare':
      GLOBAL[key(f.VariableResult)]=JSON.stringify(list('Variable').slice().sort())===JSON.stringify(list('VariableSecond').slice().sort());
      return null;
    case 'to_upper_case': result=_to_upper_case(val('string')); break;
    case 'to_lower_case': result=_to_lower_case(val('string')); break;
    case 'string_length': result=_string_length(val('string')); break;
    case 'count_words': result=_count_words(val('string')); break;
    case 'split_to_words': result=_words(val('string')); break;
    case 'split_to_sentences': result=_sentences(val('string')); break;
    case 'count_substrings': result=_count_substrings(val('string'),val('substring')); break;
    case 'get_substring_between': result=_get_substring_between(val('string'),val('left'),val('right')); break;
    case 'replacestring': result=_replace_string(val('Value'),val('ReplaceFrom'),val('ReplaceTo')); break;
    case 'base64': result=choice('encode','decode')?base64_encode(val('Value')):base64_decode(val('Value')); break;
    case 'html_special_characters': result=choice('encode','decode')?_escape_html(val('string')):_unescape_html(val('string')); break;
    case 'new_line': result=choice('CarriageReturn','EOL')?'\r\n':'\n'; break;
    case 'datetime_stringtodate': result=_parse_date(val('String'),val('Format')); break;
    case 'datetime_datetostring': result=_format_date(val('String'),val('Format')); break;
    case 'datetime_msecondstodate': result=_parse_date(val('String'),'auto'); break;
    case 'datetime_datetomseconds': result=_parse_date(val('String'),'auto').getTime(); break;
    case 'datetime_gettimezone': result=_parse_date(val('String'),'auto').getTimezoneOffset(); break;
    case 'datetime_substractdates':
      result=Math.floor((_parse_date(val('DecreasingString'),'auto').getTime()-_parse_date(val('SubtractedString'),'auto').getTime())/1000); break;
    case 'datetime_unixtime': result=_datetime_unix_time(integer(val('time_offset'))); break;
    case 'datetime_dayofmonth': result=datePart('d'); break;
    case 'datetime_dayofweek': result=datePart('N'); break;
    case 'datetime_dayofyear': result=datePart('Z'); break;
    case 'datetime_year': result=datePart('yyyy'); break;
    case 'datetime_month': result=datePart('M'); break;
    case 'datetime_hour': result=datePart('h'); break;
    case 'datetime_minute': result=datePart('m'); break;
    case 'datetime_second': result=datePart('s'); break;
    case 'datetime_millisecond': result=datePart('z'); break;
    default: bad();
  }
  GLOBAL[key(f.Save)]=result;
  return null;
}

function body(action,f,j) {
  const v=j.Variable;
  const save=j.Save+' = ';
  if (Object.hasOwn(stats,action)) return save+stats[action][0]+'()';
  if (Object.hasOwn(singleString,action)) return save+singleString[action][0]+'('+j.string+')';
  if (Object.hasOwn(dateFormats,action)) return save+'parseInt(_format_date('+j.String+',"'+dateFormats[action][0]+'"))';
  switch(action) {
    case 'log': return 'log('+j.LogText+')';
    case 'setvariable': return j.SetVariableName+' = '+j.SetVariableValue;
    case 'incvariable': return j.SetVariableName+' = parseInt('+j.SetVariableName+') + parseInt('+j.IncVariableValue+')';
    case 'randomint': return save+'Math.floor(Math.random() * (parseInt('+j.MaxValue+') - parseInt('+j.MinValue+') + 1)) + parseInt('+j.MinValue+')';
    case 'sleep': return 'sleep('+(f.sleeprandom?'rand('+j.sleepfrom+','+j.sleepto+')':j.sleepfromto)+')!';
    case 'CreateList': return [v+' = []',...['Value1','Value2','Value3'].filter(k=>f[k]!=='').map(k=>v+'.push('+j[k]+')')].join('\n');
    case 'AddElement': return v+'.push('+j.Value+')';
    case 'GetElementByIndex':
    case 'FirstListElement':
    case 'LastListElement': {
      const last=action==='LastListElement';
      const index=last?v+'.length - 1':j.Index??'0';
      const code=j.VariableResult+' = '+v+'['+index+'];'+(f.Check?'\n'+v+'.splice('+index+',1)':'');
      return last?'if('+v+'.length > 0){\n'+code+'\n}else{\n'+j.VariableResult+' = null;\n}':code;
    }
    case 'InsertElement': return v+'.splice('+j.Index+',0,'+j.Value+')';
    case 'DeleteByIndex': return v+'.splice('+j.Value+',1)';
    case 'ListLength': return j.VariableLength+' = '+v+'.length';
    case 'ListContains':
    case 'GetElementIndex': return j.VariableSave+' = '+v+'.indexOf('+j.Value+')'+(action==='ListContains'?' >= 0':'');
    case 'Sublist': return j.VariableNewList+' = '+v+'.slice().splice('+j.IndexStart+','+j.IndexEnd+')';
    case 'RemoveListPart': return v+'.splice('+j.IndexStart+','+j.IndexEnd+')';
    case 'ListJoin': return j.VariableResult+' = '+v+'.join('+j.Separator+')';
    case 'ParseStringToList': return j.VariableResult+' = ('+j.String+').split('+j.Separator+')';
    case 'CopyList': return j.VariableNewList+' = '+v+'.slice()';
    case 'ListSort': return v+'.sort()';
    case 'ListMerge': return v+' = '+v+'.concat('+j.VariableSecond+'.slice())';
    case 'ListCompare': return j.VariableResult+' = JSON.stringify('+v+'.slice().sort()) == JSON.stringify('+j.VariableSecond+'.slice().sort())';
    case 'count_substrings': return save+'_count_substrings('+j.string+','+j.substring+')';
    case 'get_substring_between': return save+'_get_substring_between('+j.string+','+j.left+','+j.right+')';
    case 'replacestring': return save+'_replace_string('+j.Value+','+j.ReplaceFrom+','+j.ReplaceTo+')';
    case 'base64': return save+'base64_'+f.Select+'('+j.Value+')';
    case 'html_special_characters': return save+(f.Select==='encode'?'_escape_html':'_unescape_html')+'('+j.string+')';
    case 'new_line': return save+(f.Select==='CarriageReturn'?'"\\r\\n"':'"\\n"');
    case 'datetime_stringtodate': return save+'_parse_date('+j.String+','+j.Format+')';
    case 'datetime_datetostring': return save+'_format_date('+j.String+','+j.Format+')';
    case 'datetime_msecondstodate': return save+'_parse_date('+j.String+',"auto")';
    case 'datetime_datetomseconds': return save+'_parse_date('+j.String+',"auto").getTime()';
    case 'datetime_gettimezone': return save+'_parse_date('+j.String+',"auto").getTimezoneOffset()';
    case 'datetime_substractdates': return save+'Math.floor((_parse_date('+j.DecreasingString+',"auto").getTime() - _parse_date('+j.SubtractedString+',"auto").getTime()) / 1000)';
    case 'datetime_unixtime': return save+'_datetime_unix_time('+(f.time_offset===0?'':j.time_offset)+')';
    default: throw Error('Нет шаблона BAS.');
  }
}

function source(x) {
  if (!Array.isArray(x)) return JSON.stringify(x).replace(/[<>!/\u2028\u2029]/g,
    ch=>'\\u'+ch.charCodeAt(0).toString(16).padStart(4,'0'));
  if (x[0]==='ref') {
    if (privateName.test(x[1])) throw Error('Не используйте переменные с секретами в потоке.');
    return 'VAR_'+x[1];
  }
  if (x[0]==='text') return '("" + '+x.slice(1).map(source).join(' + ')+')';
  if (x[0]==='!') return '(!'+source(x[1])+')';
  return '('+source(x[1])+' '+x[0]+' '+source(x[2])+')';
}

export function compileWorkerBlock(action,fields={},originalDat=null) {
  if (typeof action!=='string' || !Object.hasOwn(definitions,action)) throw Error('Действие недоступно для редактирования в потоке.');
  const defs=definitions[action];
  const {f,js,dat}=typedControls(action,defs,fields,originalDat);
  return {dat,code:body(action,f,js),op:{action,f}};
}

export function typedControls(action,defs,fields={},originalDat=null) {
  if (!fields || typeof fields!=='object' || Array.isArray(fields)) throw Error('Нужны поля действия BAS.');
  for (const id of Object.keys(fields)) if (!defs.some(d=>d.id===id)) throw Error('Неизвестное поле BAS '+id);
  if (originalDat && (originalDat.s!==action || !Array.isArray(originalDat.d))) throw Error('Тип исходного действия BAS не совпадает.');
  const seen=new Set();
  for (const old of originalDat?.d || []) {
    if (!old || seen.has(old.id) || !defs.some(def=>def.id===old.id)) throw Error('Неизвестное или повторяющееся поле исходного действия.');
    seen.add(old.id);
  }
  const f={},js={},d=[];
  for (const def of defs) {
    const {id,type}=def;
    const prev=originalDat?.d.find(item=>item.id===id);
    const input=Object.hasOwn(fields,id)?fields[id]:prev?.data??def.data;
    let data=input,mode=prev?.class??def.class;
    if (input!==null && typeof input==='object') {
      if (type!=='constr'||Array.isArray(input)||!Object.hasOwn(input,'data')||!Object.hasOwn(input,'class')||
          Object.keys(input).some(k=>k!=='data'&&k!=='class')) throw Error('Ожидались data и class для '+id);
      mode=input.class;
      data=input.data;
    } else if (type==='constr' && !prev && typeof input==='number' && def.classes.includes('int')) mode='int';
    if (!['boolean','string','number'].includes(typeof data) || (typeof data==='number'&&!Number.isFinite(data)) ||
        String(data).length>16384 || /\0|\/\*Dat:|\bsection_(?:insert|start|end)\s*\(/.test(String(data))) throw Error('Недопустимое значение поля '+id);
    if (privateText.test(String(data)) || (type==='var' && privateName.test(data))) throw Error('Не используйте поля с секретами в потоке.');
    if (def.required && data==='') throw Error('Заполните поле '+id+'.');
    if (type==='constr') {
      if (!def.classes.includes(mode)) throw Error('Неверный класс поля '+id);
      data=String(data);
      f[id]=def.optionalEmpty && data==='' ? '' : def.literalText ? data : parseInput(data,mode);
      js[id]=source(f[id]);
      d.push({id,type,class:mode,data,is_def:mode===def.class&&def.data===data});
    } else {
      if (type==='var' && (typeof data!=='string' || !namePattern.test(data))) throw Error('Проверьте имя переменной '+id);
      if (type==='check' && typeof data!=='boolean') throw Error('Проверьте переключатель '+id);
      if (type==='select' && !def.choices.some(item=>item.value===data)) throw Error('Неизвестный вариант '+id);
      f[id]=data;
      js[id]=type==='var'?'VAR_'+data:source(data);
      d.push({id,type,data,is_def:data===def.data});
    }
  }
  if (action==='sleep') {
    for (const k of ['sleepfrom','sleepto','sleepfromto']) if (typeof f[k]==='number' &&
      (f[k]<1 || f[k]>2147483647)) throw Error('Недопустимая длительность ожидания.');
    if (f.sleeprandom && typeof f.sleepfrom==='number' && typeof f.sleepto==='number' && f.sleepfrom>f.sleepto)
      throw Error('Нижняя граница ожидания превышает верхнюю.');
  }
  if (action==='randomint' && typeof f.MinValue==='number' && typeof f.MaxValue==='number' && f.MinValue>f.MaxValue)
    throw Error('Минимум превышает максимум.');
  const dat={s:action,v:1,f:[],uw:'0',ut:'0',uto:'0',um:'0',ue:'0',usp:'0',d};
  return {dat,f,js};
}
