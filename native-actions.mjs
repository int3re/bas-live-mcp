import { resolveNativeName } from './native-aliases.mjs';
import { scrub } from './http-analysis.mjs';

const switches={wait:'uw',target:'ut',move:'um',emulation:'ue',scroll:'usp'};
const selectorSwitches={waitElement:'we',failAction:'fa'};
const classOf = x => x && typeof x==='object' && !Array.isArray(x) ? x.class : undefined;
const valueOf = x => classOf(x) ? x.data : x;
const field = (dat,key) => dat?.d?.find(f=>f.id===key);
const sensitive = /password|passwd|passphrase|secret|token|key$|authorization|cookie|headers|credential|^pass$|^pwd$/i;
const blank = s => typeof s==='string' && !s.trim();

function publicValue(id,value) {
  if (typeof value==='string') {
    if (value && sensitive.test(id)) return '[redacted]';
    return scrub(value.slice(0,8000))+(value.length>8000?'…':'');
  }
  if (Array.isArray(value)) return value.map(v=>publicValue(id,v));
  if (value && typeof value==='object') return Object.fromEntries(Object.entries(value).map(([k,v])=>[k,publicValue(k,v)]));
  return value;
}

function readOptions(form,dat) {
  const options={...form.options};
  for (const [k,v] of Object.entries(switches)) if (k in options && dat?.[v]!=null) options[k]=dat[v]==='1';
  for (const [k,v] of Object.entries(selectorSwitches)) if (k in options && dat?.p?.[v]!=null) options[k]=dat.p[v];
  if ('timeout' in options) options.timeout=dat?.uto==='1' ? Number(dat.uti) : null;
  return options;
}

export async function inspectNative(c,p,editing=false) {
  const id = editing && p.mode!=='update' ? undefined : p.id;
  const selected=p.functionName??valueOf(p.fields?.FunctionName);
  const info=await c.request('nativeInfo',{project:p.project,revision:p.revision,id,
    ...(selected!==undefined && {functionName:selected}),...(!editing && id && !p.action && {readHeader:true})});
  if(info.functionHeader)return {...info,action:'function',editTool:'bas_function_schema_set'};
  const {ids,dat,revision,comment,busy,running,canEditNative,attributes,functionProperties}=info;
  if (!id && !p.action && !editing) {
    const forms=new Set(await c.form({list:true}));
    await c.request('nativeInfo',{project:p.project,revision});
    const actions=ids.filter(k=>forms.has(k) && k!=='custom').sort();
    return {project:p.project,revision,busy,running,canEditNative,count:actions.length,actions,
      missingForms:ids.filter(k=>!forms.has(k)),rawCodeTool:'bas_edit'};
  }
  const name=p.action || dat?.s;
  if (!name) throw Error('Укажите action из bas_catalog или id существующего действия.');
  const action=resolveNativeName(name,ids);
  if (!action) throw Error('Действие отсутствует в текущем BAS. Проверьте native ID в bas_catalog и подключённые модули.');
  if(action==='custom' && !editing && (!dat||dat.s==='custom')){
    const code=field(dat,'Code');
    return {project:p.project,revision,id,action,attributes,fields:[{id:'Code',type:'constr',class:'expression',
      data:publicValue('Code',code?.data||'')}],editTool:'bas_edit',updateMode:'update',
      warning:'Для асинхронных действий BAS ставьте ! после вызова, например _call_function(Name,{})!'};
  }
  if (action==='custom') throw Error('Для «Выполнить код» используйте bas_edit с mode=update для сохранения ID.');
  if (dat && dat.s!==action) throw Error('Тип блока не совпадает. Для смены действия используйте replace.');
  const functionName=p.functionName ?? valueOf(p.fields?.FunctionName) ?? field(dat,'FunctionName')?.data;
  const image=p.image ?? (p.selector ? false : !!dat?.p?.is_image);
  if (p.databaseFilters && JSON.stringify(p.databaseFilters).length>1024*1024)
    throw Error('Размер фильтров базы данных превышает 1 МБ.');
  if (p.databaseFilters) for (const f of p.databaseFilters) {
    if (f.value) validateString(String(f.value.data));
  }
  const form=await c.form({action,image,functionName,...(functionProperties && {functionProperties}),
    ...(p.databaseFilters && {databaseFilters:p.databaseFilters})});
  if (!form || form.action!==action) throw Error('BAS не подтвердил форму действия.');
  if (editing) return buildNative(p,form,dat,image);
  // A project may have changed while the toolbox was rendering.
  await c.request('nativeInfo',{project:p.project,revision});
  const fields=form.fields.map(f=>{
    const old=field(dat,f.id);
    const data=publicValue(f.id,old?.data ?? f.data);
    return {...f,...(old?.class ? {class:old.class} : {}),data};
  });
  const result={project:p.project,revision,busy,running,canEditNative,...form,fields,options:readOptions(form,dat)};
  if (id) Object.assign(result,{id,attributes,comment:publicValue('comment',comment || '')});
  if (form.databaseTables) result.databaseFilters=(dat?.f || []).map(f=>({
    tableId:String(f.tableid),columnId:String(f.columnid),type:f.type,
    ...(f.val!=null && {value:{class:'expression',data:publicValue('filter',f.val)}})
  }));
  if (form.needsSelector) {
    result.image=image;
    if (dat?.p && !image) result.selector=publicValue('selector',dat.p[dat.p.current] || '');
  }
  return result;
}

function validateString(s) {
  if (typeof s!=='string' || /\/\*Dat:|\bsection_(?:insert|start|end)\s*\(|\0/.test(s))
    throw Error('В полях нельзя использовать служебные секции BAS и Dat.');
  return s;
}
function makeField(def,old,raw,form) {
  const {id,type}=def;
  const value=valueOf(raw);
  const f={...old,id,type};
  if (classOf(raw) && type!=='constr') throw Error('class недопустим для поля '+id);
  if (type==='check') {
    if (typeof value!=='boolean') throw Error('Поле '+id+' требует true или false.');
    f.data=value;
  } else if (type==='filter') {
    if (!Array.isArray(raw)) throw Error('Поле '+id+' требует массив фильтров BAS.');
    f.data=raw.map(filter=>{
      if (!form.filterTypes?.includes(filter.type)) throw Error('Неизвестный тип фильтра '+id);
      if (!filter.value) return filter;
      return {...filter,value:{class:filter.value.class,data:validateString(String(filter.value.data))}};
    });
  } else {
    if (Array.isArray(value) || typeof value==='object') throw Error('Недопустимый формат поля '+id);
    f.data=validateString(String(value));
    if (type==='constr') {
      f.class=classOf(raw) || old?.class || def.class;
      if (!def.classes.includes(f.class)) throw Error('Неизвестный класс для '+id+'. Допустимы '+def.classes.join(', '));
      if (f.class==='int' && (!Number.isFinite(Number(f.data)) || blank(f.data)))
        throw Error('В поле '+id+' требуется число или явный class expression.');
    } else if (type==='select' && def.choices.length && !def.choices.some(item=>item.value===f.data))
      throw Error('Значение отсутствует в списке '+id+'. Сверьте choices в bas_native_schema.');
  }
  if (Object.hasOwn(f,'is_def')) f.is_def=f.data===def.data && f.class===def.class;
  return f;
}

export function buildNative(p,form,original,image=false) {
  const dat=original ? structuredClone(original) : {s:form.action,v:1,f:[],d:[]};
  const provided=p.fields || {};
  if (JSON.stringify(provided).length>1024*1024) throw Error('Суммарный размер полей превышает 1 МБ.');
  const options=p.options || {};
  for (const key of Object.keys(options)) if (!Object.hasOwn(form.options,key))
    throw Error('Форма '+form.action+' не поддерживает опцию '+key);
  if ((p.selector!==undefined || p.image!==undefined) && !form.needsSelector)
    throw Error('У этого действия нет селектора элемента.');
  if (form.needsSelector) {
    if (image && p.selector!==undefined) throw Error('Для поиска по картинке используйте ImageBase64 без selector.');
    if (image && !dat.p?.is_image) dat.p={is_image:true};
    if (p.selector!==undefined) {
      if (blank(p.selector)) throw Error('Пустой селектор.');
      dat.p={is_image:false,version:'1.0',current:'css',css:validateString(p.selector),
        css1:'',css2:'',css3:'',match:'',xpath:'',at:'0, 0'};
    }
    if (!dat.p || !!dat.p.is_image!==image) throw Error('Передайте selector в формате BAS, например >CSS>h1.');
    if (image && !(valueOf(provided.ImageBase64) ?? field(original,'ImageBase64')?.data))
      throw Error('Для поиска по картинке передайте ImageBase64.');
    for (const [key,k] of Object.entries(selectorSwitches)) if (key in form.options)
      dat.p[k]=options[key] ?? original?.p?.[k] ?? form.options[key];
  }
  if (p.databaseFilters) {
    if (!form.preparedFilters || form.preparedFilters.length!==p.databaseFilters.length)
      throw Error('Действие не поддерживает фильтры базы данных.');
    dat.f=form.preparedFilters;
  }
  if (form.databaseTables) {
    const table=String(valueOf(provided.Table) ?? field(original,'Table')?.data ?? form.fields.find(f=>f.id==='Table')?.data ?? '');
    if (!form.databaseTables.some(t=>t.id===table)) throw Error('Выберите таблицу базы данных в проекте BAS.');
    if (dat.f?.some(f=>String(f.tableid)!==table)) throw Error('Фильтры и Table должны относиться к одной таблице.');
  }
  const opts={...readOptions(form,original),...options};
  for (const [key,k] of Object.entries(switches)) if (!original || key in options)
    dat[k]=opts[key] ? '1' : '0';
  if (!original || 'timeout' in options) {
    dat.uto=opts.timeout ? '1' : '0';
    if (opts.timeout) dat.uti=String(opts.timeout);
    else delete dat.uti;
  }
  dat.d=dat.d || [];
  if (original && 'FunctionName' in provided && valueOf(provided.FunctionName)!==field(original,'FunctionName')?.data)
    dat.d=dat.d.filter(f=>!f.id.startsWith('ParamId_') && f.id!=='Save');
  if (original && original.p?.is_image && !image) dat.d=dat.d.filter(f=>!['ImageBase64','Threshold','Scroll'].includes(f.id));
  const defs=new Map(form.fields.map(f=>[f.id,f]));
  const previous=new Map(dat.d.map(f=>[f.id,f]));
  const keys=Object.keys(provided);
  for (const key of keys) {
    const def=defs.get(key);
    if (!def) throw Error('Неизвестное поле '+key+' для '+form.action+'. Вызовите bas_native_schema.');
    previous.set(key,makeField(def,previous.get(key),provided[key],form));
  }
  // BAS restores absent fields from its own form. Preserve the format flag
  // whose absence means a legacy network action in BAS 31.3.4.
  if (!original && defs.has('cachePayloadVersion') && !previous.has('cachePayloadVersion')) {
    const {id,type,data}=defs.get('cachePayloadVersion');
    previous.set(id,{id,type,data});
  }
  dat.d=Array.from(previous.values());
  const checkKeys=dat.d.filter(f=>defs.has(f.id)).map(f=>f.id);
  const checkOptions=Object.keys(options).map(k=>switches[k] || selectorSwitches[k] || 'uto');
  return {project:p.project,revision:p.revision,mode:p.mode,id:p.id,comment:p.comment,dat,
    checkKeys,checkOptions,checkSelector:!!p.selector || p.image!==undefined};
}
