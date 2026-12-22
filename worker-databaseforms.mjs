// An opt-in local BAS database for disposable demo data. Every handle used
// by these forms must originate in the same worker's own native insert call.
import {createHash} from 'node:crypto';
import {lstat,readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {isLocalDatabaseProject} from './worker-resourceforms.mjs';

const schema='<DataBase><Table id="73001" name="McpDemo" description_en="MCP Demo" description_ru="MCP Demo">'+
  '<Column id="1" name="Item" description_en="Item" description_ru="Item" type="string"/></Table></DataBase>';
const escaped=schema.replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
function connection(text) {
  if (!isLocalDatabaseProject(text)) return null;
  const xml=text.replace(/<!\[CDATA\[[\s\S]*?\]\]>|<!--[\s\S]*?-->|<\?[\s\S]*?\?>/g,'\0');
  if (!/^\s*\0?\s*<BrowserAutomationStudioProject>/.test(xml) ||
      !/<\/BrowserAutomationStudioProject>\s*$/.test(xml)) return null;
  function one(tag) {
    if ((xml.match(new RegExp('<'+tag+'\\b','g'))||[]).length!==1) return null;
    return new RegExp('<'+tag+'>([^<]*)</'+tag+'>').exec(xml)?.[1]??null;
  }
  for (const tag of ['ConnectionServer','ConnectionPort','ConnectionLogin','ConnectionPassword'])
    if (one(tag)!=='') return null;
  const id=one('DatabaseId'),body=one('Schema');
  if (id===null || body===null) return null;
  return {id,body};
}
export function isDemoDatabaseProject(text) {
  const info=connection(text);
  return !!info && /^Database\.MCP_[a-f0-9]{16}$/.test(info.id) &&
    info.body.replaceAll('&quot;','"')===escaped.replaceAll('&quot;','"');
}
export function withDemoDatabase(text,id) {
  const info=connection(text);
  if (!info || info.body || info.id || typeof id!=='string' || !/^[a-f0-9]{16}$/.test(id))
    throw Error('Нужен учебный проект с пустой локальной базой и новым идентификатором.');
  const copy=text.replace('<DatabaseId></DatabaseId>','<DatabaseId>Database.MCP_'+id+'</DatabaseId>')
    .replace('<Schema></Schema>','<Schema>'+escaped+'</Schema>');
  if (!isDemoDatabaseProject(copy)) throw Error('Не удалось добавить отдельную учебную таблицу BAS.');
  return copy;
}

// Hash the action ID, interface, select handler and native template together.
// These are the Studio 31.3.4 shapes; a changed shape disables only its form.
const approved={
  Database_CreateGroup:'fGXZRXrQG-MXwT4PWeVzaLy3qxkLDqhi_2aiq0XQ1yk',
  Database_DeleteGroup:'PwqkjvtqEBLxHZYDdUwpzIV6GHpVybN8Anu_rTdL7yE',
  Database_ChangeGroup:'opaR6_PtWNmLrjKgUZGsjbdnuC8Am0l_YDcDbZ19v7g',
  Database_CopyGroup:'7V9NPKFpmhZwmMYZhErU7AvrhQJrHTUMEBauGyePr_4',
  Database_MoveRecordToGroup:'J9MrausAH-5eJxMaRmxQYhyLv4UYqXrMfbjnz2UYfg8',
  Database_InsertRecord:'eof-o0NpZdxKClnoi-UWr8f6mq3F7D5Akq4eQdI2ULk',
  Database_UpdateRecord:'9lN-AQ-XLymT3CcLq_JSjOwlEb9t6LtB1t3_9IEpDCQ',
  Database_UpdateRecordsByCriteria:'uxPmTM--l10PII6HicJlYqAtysiKQHvNST7zhochbCk',
  Database_SelectOne:'ahTdVaWn94-JnVQ1CZP8euRsxYvNYnU3faX-sQU6bNw',
  Database_SelectRecords:'7LZBx6RQzJZrGtVwgsRrPOHrc-P11eTq8OZYmBbTUzg',
  Database_DeleteOneRecord:'IpQW9SKkHkeDG7SkEVIzhc6QIAIqhZZexaxHIJGg04c',
  Database_DeleteRecords:'SyRAMFE8ArCuUpVJS-8uoIS9E0mdoOJ1RAK52jWUiWo'
};
const text=(id,data)=>({id,type:'constr',data,class:'string',classes:['string'],required:true});
const number=(id,data)=>({id,type:'constr',class:'int',classes:['int'],data:String(data),required:true});
const output=(id,data)=>({id,type:'var',data,required:true});
const disabled=id=>({...text(id,'false'),literalChoices:['false']});
const handle=(id,key)=>({...text(id,'[['+key+']]'),ownedId:true,
  label:'Переменная с ID, созданным этим потоком в учебной базе.'});
const table={...number('Table',73001),demoTable:true,literalChoices:[73001],
  label:'Только изолированная локальная таблица McpDemo, ID 73001.'};
const group=handle('GroupId','NEW_GROUP_ID'),record=handle('RecordId','NEW_RECORD_ID');
const name=text('Name','Demo'),description={...text('Description','Demo group'),demoDescription:true};
const column=text('Table_73001_Column_1','sample');
const forms={
  Database_CreateGroup:[name,description,output('GroupId','NEW_GROUP_ID')],
  Database_ChangeGroup:[group,name,description],
  Database_CopyGroup:[group,output('DuplicatedGroupId','DUPLICATED_GROUP_ID')],
  Database_DeleteGroup:[group,disabled('DeleteData')],
  Database_InsertRecord:[group,disabled('AddToResources'),column,output('Record','NEW_RECORD_ID')],
  Database_UpdateRecord:[record,disabled('UpdateResources'),column],
  Database_UpdateRecordsByCriteria:[group,disabled('UpdateResources'),column],
  Database_SelectOne:[record,output('RecordString','RECORD_STRING_CSV')],
  Database_SelectRecords:[group,number('PageNumber',1),number('PageSize',100),
    {...text('SortingType','no sorting'),literalChoices:['no sorting','ascending','descending']},
    {id:'SortColumns73001',type:'select',choices:[{value:'1',label:'Item'}],data:'1'},
    output('RecordList','RECORD_LIST')],
  Database_MoveRecordToGroup:[handle('GroupId','DUPLICATED_GROUP_ID'),record,
    {...text('MoveType','move'),literalChoices:['move']},output('MovedRecordId','MOVED_RECORD_ID')],
  Database_DeleteOneRecord:[record,disabled('DeleteResources')],
  Database_DeleteRecords:[group,disabled('DeleteResources')]
};

// Also emitted into the BAS runtime. Only plain strings, one fixed table
// and one string column are supported. All BAS fallback selectors are absent.
function verify(f) {
  function check(ok) { if (!ok) throw Error("Invalid demo table parameter"); }
  function plain(s) {
    check(typeof s==="string" && /^[A-Za-z0-9_\u0400-\u04ff][A-Za-z0-9_\u0400-\u04ff .()-]{0,119}$/.test(s) &&
      !/password|passwd|secret|credential|cookie|authorization|session|bearer|token|пароль|токен|секрет/i.test(s));
  }
  check(f.Table===73001);
  if ("Name" in f) plain(f.Name);
  if ("Description" in f) plain(f.Description);
  if ("Table_73001_Column_1" in f) plain(f.Table_73001_Column_1);
  if ("AddToResources" in f) check(f.AddToResources==="false");
  if ("UpdateResources" in f) check(f.UpdateResources==="false");
  if ("DeleteResources" in f) check(f.DeleteResources==="false");
  if ("DeleteData" in f) check(f.DeleteData==="false");
  if ("MoveType" in f) check(f.MoveType==="move");
  if ("SortingType" in f) {
    check(f.SortColumns73001==="1" && /^(no sorting|ascending|descending)$/.test(f.SortingType));
    check(f.PageNumber===Math.floor(f.PageNumber) && f.PageNumber>=1 && f.PageNumber<=256);
    check(f.PageSize===Math.floor(f.PageSize) && f.PageSize>=1 && f.PageSize<=256);
  }
  return f;
}
export function validateDatabase(form,f,dat) {
  if (!form.fields.some(field=>field.demoTable)) return;
  verify(f);
  for (const def of form.fields) if (def.ownedId) {
    const value=f[def.id];
    if (!Array.isArray(value) || value.length!==2 || value[0]!=='ref')
      throw Error('Для '+def.id+' укажите переменную с ID из учебной базы этого потока.');
  }
  const def=dat.d.find(d=>d.id==='Table');
  def.type='select';
  def.data='73001';
  delete def.class;
}

// Only the returned ID of a successful native creator is admitted. No lookup
// by table name, last group, default group, last record or arbitrary string.
function scoped(f,run) {
  function check(ok) { if (!ok) throw Error("Expected an object owned by this worker in the demo database"); }
  var thread=thread_number();
  var state=GLOBAL._basDemoDatabase;
  if (!state || state.thread!==thread) {
    var prefix="MCP_"+thread+"_"+new Date().getTime()+"_"+Math.floor(Math.random()*100000000)+"_";
    state=GLOBAL._basDemoDatabase={thread:thread,prefix:prefix,n:0,groups:{},records:{}};
  }
  function valid(id) { return typeof id==="string" && /^[a-f0-9]{24}$/i.test(id); }
  function has(set,id) { return valid(id) && Object.prototype.hasOwnProperty.call(set,id); }
  function group(id) {
    check(has(state.groups,id) && _db_count_records.length>=3);
    var expected=0;
    for (var key in state.records) if (has(state.records,key) && state.records[key]===id) expected++;
    var actual=_db_count_records([],f.Table,id);
    check(actual===expected || actual===String(expected));
    return expected;
  }
  if ("GroupId" in f) f.count=group(f.GroupId);
  if ("RecordId" in f) {
    check(has(state.records,f.RecordId));
    group(state.records[f.RecordId]);
  }
  function register(set,id,value) {
    check(valid(id) && !has(state.groups,id) && !has(state.records,id));
    set[id]=value;
    return id;
  }
  if ("Name" in f) f.Name=state.prefix+state.n+"_"+f.Name;
  return run(f,state,register,check);
}
const operations={
  Database_CreateGroup:function(f,state,register,check) {
    check(state.n<256);
    state.n++;
    return register(state.groups,_db_add_group(f.Name,f.Description,f.Table),true);
  },
  Database_ChangeGroup:function(f) {
    _db_change_group(f.Name,f.Description,f.GroupId,f.Table);
  },
  Database_CopyGroup:function(f,state,register,check) {
    check(f.count===0 && state.n<256);
    state.n++;
    return register(state.groups,_db_copy_group(f.GroupId,f.Table),true);
  },
  Database_DeleteGroup:function(f,state,register,check) {
    check(f.count===0);
    _db_delete_group(f.GroupId,false,f.Table);
    delete state.groups[f.GroupId];
  },
  Database_InsertRecord:function(f,state,register,check) {
    check(state.n<256);
    state.n++;
    return register(state.records,_db_add_record(f.GroupId,[1,f.Table_73001_Column_1],f.Table,false),f.GroupId);
  },
  Database_UpdateRecord:function(f) {
    _db_update_record(f.RecordId,[1,f.Table_73001_Column_1],f.Table,false);
  },
  Database_UpdateRecordsByCriteria:function(f,state,register,check) {
    check(f.count>0 && _db_update_records_by_criteria.length>=5);
    _db_update_records_by_criteria([1,f.Table_73001_Column_1],f.Table,false,[],f.GroupId);
  },
  Database_SelectOne:function(f) {
    return _db_select_one_record(f.RecordId,f.Table);
  },
  Database_SelectRecords:function(f,state,register,check) {
    check(_db_select_records.length>=6);
    return _db_select_records([],f.PageNumber,f.PageSize,f.Table,f.SortingType,f.GroupId,1);
  },
  Database_MoveRecordToGroup:function(f,state,register,check) {
    check(state.records[f.RecordId]!==f.GroupId);
    var id=_db_move_record_to_group(f.GroupId,f.RecordId,f.MoveType,f.Table);
    if (id!==f.RecordId) {
      register(state.records,id,f.GroupId);
      delete state.records[f.RecordId];
    } else state.records[id]=f.GroupId;
    return id;
  },
  Database_DeleteOneRecord:function(f,state) {
    _db_delete_one_record(f.RecordId,false,f.Table);
    delete state.records[f.RecordId];
  },
  Database_DeleteRecords:function(f,state,register,check) {
    // Older engines lacked the group argument. Never call that signature.
    check(f.count>0 && _db_delete_records.length>=3);
    _db_delete_records([],f.Table,f.GroupId,false);
    for (var id in state.records) if (Object.prototype.hasOwnProperty.call(state.records,id) &&
        state.records[id]===f.GroupId) delete state.records[id];
  }
};
function render(action,fields) {
  const params=fields.filter(d=>d.type!=='var').map(d=>d.id+':{{'+d.id+'}}').join(',');
  const out=fields.find(d=>d.type==='var');
  const args='('+verify.toString()+')({'+params+'})';
  return (out?'{{'+out.id+'}} = ':'')+'('+scoped.toString()+')('+args+','+operations[action].toString()+');';
}

async function read(dir,name) {
  if (!/^[\w.-]+\.(js|json)$/.test(name)) throw Error('Invalid database module path');
  const file=join(dir,name);
  const stat=await lstat(file);
  if (!stat.isFile() || stat.size>1000000) throw Error('Invalid database module file');
  return (await readFile(file,'utf8')).replace(/^\uFEFF/,'').replace(/\r\n/g,'\n').trim();
}
export async function databaseForms(root) {
  const dir=join(root,'modules','Database'),result=[];
  try {
    if (!(await lstat(dir)).isDirectory()) return [];
    const {actions}=JSON.parse(await read(dir,'manifest.json'));
    if (!Array.isArray(actions) || actions.length>100) return [];
    for (const [action,digest] of Object.entries(approved)) {
      const match=actions.filter(a=>a.name===action);
      if (match.length!==1 || match[0].code?.length!==1) continue;
      const a=match[0];
      const files=await Promise.all([a.interface,a.select,a.code[0].file].map(n=>read(dir,n))).catch(()=>null);
      if (!files || createHash('sha256').update([action,...files].join('\n')).digest('base64url')!==digest) continue;
      const fields=structuredClone([table,...forms[action]]);
      result.push({action,module:'Database',fields,code:render(action,fields)});
    }
  } catch {return [];}
  return result;
}
