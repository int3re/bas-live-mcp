// BAS 31.3.4. Bind only the reviewed interface, selector and native code.
// Resource names on these forms are local aliases. Never dispatch a supplied
// string as the name of an existing project resource, file or database.
import {createHash} from 'node:crypto';
import {lstat,readFile} from 'node:fs/promises';
import {join} from 'node:path';

const approved={
  CreateResource:'W2nLkzsTRUMT_G3crdfB1o5kmEV9m5jQGw2VDilTeSE',
  ResourceAddElement:'YxlTvcXvaS4Fqsi_QQ7kh4hgSd4DYzZa1ZPsa4wfoHQ',
  ResourceToArray:'1VzMWP1Zf1ehJPGAGJrgCaBdItERCMNhSiOsELHlBfI',
  ArrayToResource:'XW-Mo_1VsVu47bJrdzhqN6tXU-367QEs-8mxbYkToB8',
  DeleteCurrentElement:'VJPFQ6XjBx-EG9i1KodrN4kweZBxHlVHUXGhNswOHCQ',
  ResourceReload:'LaOoUg9Iyxm4p3FgSCrvo-QbFEzeJ8SnzGGOYbU-Fno',
  Database_CountRecords:'Vd1zLdrqpUIAGeNQef-uG3OZEQhhkD796QXipvUG-h4',
  Database_GetGroupList:'shS0QAA_wH2uN6LycKY_JbzhIEaEuUGmtJL5-GZ7RS4'
};
const text=(id,required=true)=>({id,type:'constr',class:'string',classes:['string'],data:'',required});
const integer=(id,data='1')=>({id,type:'constr',class:'int',classes:['int'],data,required:true});
const output=(id,data)=>({id,type:'var',data,required:true});
const flag=(id,data=false)=>({id,type:'check',data});
const alias={...text('ResourceName'),resourceName:true,isolatedName:true,
  label:'Локальное имя ресурса в памяти. Сначала выполните CreateResource в этом потоке.'};
const forms={
  CreateResource:[{...text('Name'),isolatedName:true,label:'Имя ресурса в памяти этого потока, до 64 символов.'},
    integer('SuccessNumber'),integer('FailNumber'),
    integer('SimultaneousUsage'),integer('Interval','5000'),flag('Check'),flag('Check2')],
  ResourceAddElement:[alias,{...text('Data'),label:'Одна строка обычного текста до 256 символов без подстановок.'},
    flag('Check',true),{...flag('Check2'),literalChoices:[false],label:'Запись только в файл недоступна.'}],
  ResourceToArray:[alias,output('Save','RESOURCE_AS_LIST')],
  DeleteCurrentElement:[{...alias,label:'Локальный ресурс. Сначала получите элемент через вариант setvariable с acquireResource.'},flag('Check',true)],
  ResourceReload:[{...alias,label:'Сброс ресурса этого потока. Очередь в памяти без файла-источника станет пустой.'}],
  ArrayToResource:[alias,{...output('Variable',''),label:'Имя списка до 1024 строк. Заменит содержимое ресурса в памяти.'}],
  Database_CountRecords:[{...integer('Table',''),tableId:true,label:'Числовой ID существующей таблицы проекта. Считает все строки.'},
    {...text('GroupId',false),literalChoices:[''],label:'Оставьте пустым. Фильтры групп не применяются.'},
    output('RecordsCount','RECORDS_COUNT')],
  Database_GetGroupList:[{...integer('Table',''),tableId:true,label:'Числовой ID таблицы доверенной локальной базы.'},
    {...output('GroupList','GROUP_LIST'),label:'Список групп с их ID, названиями и описаниями.'}]
};

// Restrict both database forms to an explicit local connection. Ignore all
// markup inside the script, comments and other CDATA sections. An unsupported
// connection representation must not opt a project into database operations.
export function isLocalDatabaseProject(text) {
  if (typeof text!=='string') return false;
  const xml=text.replace(/<!\[CDATA\[[\s\S]*?\]\]>|<!--[\s\S]*?-->|<\?[\s\S]*?\?>/g,'\0');
  if (/<!DOCTYPE|<!ENTITY/i.test(xml) || (xml.match(/<ConnectionIsRemote\b/g)||[]).length!==1 ||
      !/<ConnectionIsRemote>\s*false\s*<\/ConnectionIsRemote>/.test(xml)) return false;
  return !/<ConnectionServer\b/.test(xml.replace(/<ConnectionServer\s*\/>|<ConnectionServer>\s*<\/ConnectionServer>/,''));
}

// Keep these functions self-contained and compatible with QtScript. The same
// validation is applied before publication and inside the compiled project.
export function checkAlias(alias) {
  if (typeof alias !== "string" || !/^[A-Za-z0-9_\u0400-\u04ff][A-Za-z0-9_\u0400-\u04ff -]{0,63}$/.test(alias) ||
      /password|passwd|secret|credential|cookie|authorization|session|bearer|token|api[_ -]?key|private[_ -]?key|пароль|токен|секрет/i.test(alias))
    throw Error("Expected a worker-local resource alias");
  return alias;
}
export function checkConfig(success,fail,simultaneous,interval,greedy,wait) {
  function bounded(v,lo,hi) {return typeof v==="number" && Math.floor(v)===v && v>=lo && v<=hi;}
  if (!bounded(success,1,1000000) || !bounded(fail,1,1000000) || !bounded(simultaneous,1,1024) ||
      !bounded(interval,0,2147483647) || typeof greedy !== "boolean" || typeof wait !== "boolean")
    throw Error("Invalid resource settings");
  return [success,fail,simultaneous,interval,greedy,wait];
}
export function checkItem(value,sync,onlyWrite) {
  if (typeof value !== "string" || !/^[A-Za-z0-9_\u0400-\u04ff .,;:()-]{1,256}$/.test(value) ||
      /password|passwd|secret|credential|cookie|authorization|session|bearer|token|api[_ -]?key|private[_ -]?key|пароль|токен|секрет/i.test(value) ||
      typeof sync !== "boolean" || onlyWrite !== false)
    throw Error("Expected a plain text item in a worker-local resource");
  return value;
}
function checkTable(table,group) {
  if (typeof table !== "number" || Math.floor(table) !== table || table<0 || table>2147483647 || group !== "")
    throw Error("Expected a numeric table ID and no group filter");
  return table;
}
export function validateResource(form,f,dat,js) {
  if (form.fields.some(field=>field.acquireResource)) {
    const alias=/^\{\{([^{}]+)\}\}$/.exec(f.SetVariableValue);
    if (!alias) throw Error('Укажите локальный ресурс потока в формате {{NAME}}.');
    f.SetVariableValue=checkAlias(alias[1]);
    js.SetVariableValue=JSON.stringify(f.SetVariableValue);
    return;
  }
  if (form.fields.some(field=>field.tableId)) {
    const table=checkTable(f.Table,form.action==='Database_GetGroupList'?'':f.GroupId);
    const def=dat.d.find(field=>field.id==='Table');
    // The Studio dropdown stores the ID as a string, the engine expects an integer.
    def.type='select';
    def.data=String(table);
    delete def.class;
  }
  if (!form.fields.some(field=>field.isolatedName)) return;
  if (form.action==='CreateResource') {
    checkAlias(f.Name);
    checkConfig(f.SuccessNumber,f.FailNumber,f.SimultaneousUsage,f.Interval,f.Check,f.Check2);
  } else {
    checkAlias(f.ResourceName);
    if (form.action==='ResourceAddElement') checkItem(f.Data,f.Check,f.Check2);
  }
}

function create(alias,settings) {
  var thread=thread_number();
  var number=Number(thread);
  if (number<0 || number>4294967295 || Math.floor(number) !== number) throw Error("Invalid BAS thread");
  var state=GLOBAL._basLocalResources;
  if (!state || state.thread !== thread)
    state=GLOBAL._basLocalResources={thread:thread,n:0,aliases:{},owned:{}};
  var key="r_"+alias;
  var previous=state.aliases[key];
  if (previous && JSON.stringify(previous.settings)===JSON.stringify(settings)) return;
  if (state.n>=128) throw Error("Worker resource capacity reached");
  // Excel uses a physical resource ID as a worksheet name (31 characters).
  // The thread and sequence distinguish all resources in a running job, even
  // when the clock or random generator returns identical values.
  var serial=("0"+(++state.n).toString(36)).slice(-2);
  var stamp=("000000"+new Date().getTime().toString(36)).slice(-6);
  var suffix=("00000"+Math.floor(Math.random()*60466176).toString(36)).slice(-5);
  var id=("BAS_LOCAL_"+number.toString(36)+"_"+serial+stamp+suffix).toUpperCase();
  RCreate(id,settings[0],settings[1],settings[2],settings[3],settings[4],settings[5]);
  if (previous) delete state.owned[previous.id];
  state.owned[id]=key;
  state.aliases[key]={id:id,settings:settings,items:[]};
}
function existing(alias) {
  var state=GLOBAL._basLocalResources;
  var key="r_"+alias;
  if (!state || state.thread !== thread_number() || !Object.prototype.hasOwnProperty.call(state.aliases,key))
    throw Error("Create the worker-local resource first");
  var entry=state.aliases[key];
  var prefix="BAS_LOCAL_"+Number(state.thread).toString(36).toUpperCase()+"_";
  if (!entry || typeof entry.id !== "string" || !/^BAS_LOCAL_[0-9A-Z]{1,7}_[0-9A-Z]{13}$/.test(entry.id) ||
      entry.id.indexOf(prefix) !== 0 || !state.owned || state.owned[entry.id] !== key ||
      !Array.isArray(entry.items) || !Array.isArray(entry.settings))
    throw Error("Invalid worker-local resource");
  return entry;
}
function insert(entry,item,sync,onlyWrite) {
  if (entry.items.length>=1024) throw Error("Worker resource capacity reached");
  RInsert(entry.id,item,onlyWrite);
  entry.items.push(item);
  if (sync) RSync(entry.id);
}
function pick(entry) {
  var items=RPick(entry.id);
  if (!Array.isArray(items) || items.length>entry.items.length) throw Error("Unexpected resource data");
  var copy=[];
  for (var i=0;i<items.length;i++) {
    if (entry.items.indexOf(items[i])<0) throw Error("Unexpected resource item");
    copy.push(items[i]);
  }
  return copy;
}
function replaceItems(entry,items,validate) {
  if (typeof entry.current==="string") throw Error("Finish the current resource item first");
  if (!Array.isArray(items) || items.length>1024) throw Error("Expected a list of up to 1024 items");
  var copy=[],i;
  for (i=0;i<items.length;i++) copy.push(validate(items[i],false,false));
  // Only an alias created by this worker can reach this point. Validate the
  // entire source before replacing anything in its in-memory resource.
  RClear(entry.id);
  entry.items=[];
  RSync(entry.id);
  for (i=0;i<copy.length;i++) {
    RInsert(entry.id,copy[i],false);
    entry.items.push(copy[i]);
  }
  RSync(entry.id);
}
function acquire(entry) {
  if (!entry.items.length || !RPick(entry.id).length) throw Error("Empty worker-local resource");
  return entry.id;
}
function remember(entry,current) {
  var value=current.get();
  if (entry.items.indexOf(value)<0 || !_R[entry.id]) throw Error("Unexpected resource acquisition");
  entry.current=value;
  return value;
}
function removeCurrent(entry,sync) {
  var id=entry.id;
  if (typeof sync!=="boolean" || typeof entry.current!=="string" || !Object.prototype.hasOwnProperty.call(_R,id) ||
      !_R[id] || _R[id].get() !== entry.current) throw Error("Acquire the current worker-local item first");
  var index=entry.items.indexOf(entry.current);
  if (index<0) throw Error("Unknown resource item");
  _R[id].die();
  _R[id]=null;
  delete entry.current;
  entry.items.splice(index,1);
  if (sync) RSync(id);
}
function reload(entry) {
  if (typeof entry.current==="string") throw Error("Finish the current resource item first");
  Reload(entry.id);
  // RCreate has no backing file or database. BAS reloads an empty queue.
  entry.items=[];
  if (RPick(entry.id).length) throw Error("Unexpected data after resource reload");
}
const call=(fn,args)=>'('+fn.toString()+')('+args+')';
// aliasExpression is a fixed caller-supplied template, never a worker value.
export const resourceLookup=aliasExpression=>call(existing,call(checkAlias,aliasExpression));
const local=resourceLookup('{{ResourceName}}');
const code={
  CreateResource:call(create,call(checkAlias,'{{Name}}')+','+
    call(checkConfig,'{{SuccessNumber}},{{FailNumber}},{{SimultaneousUsage}},{{Interval}},{{Check}},{{Check2}}')),
  ResourceAddElement:call(insert,local+','+call(checkItem,'{{Data}},{{Check}},{{Check2}}')+',{{Check}},{{Check2}}'),
  ResourceToArray:'{{Save}} = '+call(pick,local),
  DeleteCurrentElement:call(removeCurrent,local+',{{Check}}'),
  ResourceReload:call(reload,local),
  ArrayToResource:call(replaceItems,local+',{{Variable}},'+checkItem.toString()),
  Database_CountRecords:'{{RecordsCount}} = _db_count_records([], '+call(checkTable,'{{Table}},{{GroupId}}')+', "")',
  Database_GetGroupList:'{{GroupList}} = _db_select_groups('+call(checkTable,'{{Table}},""')+')'
};
// The installed toolbox resolves {{NAME}} with RS followed by _result().get().
// Keep the native setvariable Dat while looking up only a worker-owned ID.
export function acquisitionForm(templates) {
  const hashes={setvariable:'czlUMinYbmg01yxlbeyOnnh4iNRzzC9Jn55K995YmoU',
    setvariable_code:'m6KBrTOhD6yu0QM6Tk4RbfgPJ7kqqdKtFiXz7VjTsvM',
    resource_code:'yXgjZmvq3w2fjj-8P3G7rVniJppI8_yUdE4vOctPzNo'};
  if (!Object.entries(hashes).every(([key,digest])=>
    templates.get(key) && createHash('sha256').update(templates.get(key)).digest('base64url')===digest)) return;
  const item=resourceLookup('{{SetVariableValue}}');
  return {action:'setvariable',module:'BAS',
    fields:[output('SetVariableName','CURRENT_ITEM'),{...text('SetVariableValue'),acquireResource:true,literalText:true,
      data:'{{DEMO}}',label:'Ссылка {{NAME}} на ресурс в памяти этого потока.'}],
    code:'RS('+call(acquire,item)+',false,false)!\n{{SetVariableName}} = '+call(remember,item+',_result()')+';'};
}

async function read(dir,name) {
  if (!/^[\w.-]+\.(js|json)$/.test(name)) throw Error('Invalid module path');
  const file=join(dir,name);
  const stat=await lstat(file);
  if (!stat.isFile() || stat.size>1000000) throw Error('Invalid module file');
  return (await readFile(file,'utf8')).replace(/^\uFEFF/,'').replace(/\r\n/g,'\n').trim();
}
export async function resourceForms(root) {
  const result=[];
  for (const module of ['Resources','Database']) {
    const dir=join(root,'modules',module);
    try {
      if (!(await lstat(dir)).isDirectory()) continue;
      const {actions}=JSON.parse(await read(dir,'manifest.json'));
      if (!Array.isArray(actions) || actions.length>100) continue;
      for (const [action,digest] of Object.entries(approved)) {
        if (action.startsWith('Database_') !== (module==='Database')) continue;
        const selected=actions.filter(a=>a.name===action);
        if (selected.length!==1 || selected[0].code?.length!==1) continue;
        const a=selected[0];
        const files=await Promise.all([a.interface,a.select,a.code[0].file].map(n=>read(dir,n))).catch(()=>null);
        if (!files || createHash('sha256').update([action,...files].join('\n')).digest('base64url')!==digest) continue;
        result.push({action,module,fields:structuredClone(forms[action]),code:code[action]});
      }
    } catch { /* Missing or modified module. Continue with the other module. */ }
  }
  return result;
}
