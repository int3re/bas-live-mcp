// Literal output locations for a trusted BAS working directory. FileSystem
// resolves relative names in the runtime. Use normal directories without links.
import {createHash} from 'node:crypto';
import {lstat,readFile} from 'node:fs/promises';
import {join} from 'node:path';

const approved={
  filesystem_writefile:'vU1UpujDCIJvIsfNs80ipdPSo6KO8_9bEXPgcM-en_I',
  filesystem_createdir:'uR4ibcgOgA4F-bR3lo-uC_sOUkqrauFxMtweAW2l5Fw',
  filesystem_search:'Obpfwf6Ao8Me80i9Ikb7KpBL1uI9URARcz6i471E7g0',
  filesystem_list_to_file:'CXXy03OPPq7RwOUGte6Mv45JmvjFkGMJ1Iv5XTP-v2Y'
};
const text=(id,data='',required=true)=>({id,type:'constr',class:'string',classes:['string'],data,required});
const path=(id,data)=>({...text(id,data),dataOutput:true});
const flag=(id,data)=>({id,type:'check',data});
const variable=data=>({id:'Save',type:'var',data,required:true});
const controls={
  filesystem_createdir:[path('Value','data/output')],
  filesystem_writefile:[path('File',''),text('Value'),flag('Check3',true),flag('Check',true),flag('Check2',false)],
  filesystem_list_to_file:[path('File',''),variable(''),flag('Check',true),flag('Check2',true)],
  filesystem_search:[path('Folder','data/output'),text('Mask','*.txt'),text('FileContains','',false),
    flag('Check',false),flag('Check2',true),flag('Check3',false),variable('FILE_SEARCH_RESULT')]
};

// Also serialized into the QtScript project. Inspect list contents only when
// the list actually exists in that worker. Return a checked copy before use.
function checkData(action,f,live) {
  function invalid() {throw Error("Expected plain text output in data/output");}
  function row(value) {
    if (typeof value !== "string" || !value || value.length>16384 ||
        !/^[a-zA-Z0-9\u0400-\u04ff .,;:_()-]+$/.test(value) ||
        /(^|[,;:]) *-/.test(value) ||
        /password|passwd|secret|credential|cookie|authorization|session|bearer|token|api[_ -]?key|private[_ -]?key|пароль|токен|секрет/i.test(value)) invalid();
    return value;
  }
  if (action==="filesystem_createdir") {
    if (f.Value!=="data" && f.Value!=="data/output") invalid();
    return f.Value;
  }
  if (action==="filesystem_search") {
    if (f.Folder!=="data/output" || (f.Mask!=="*.txt" && f.Mask!=="*.csv") ||
        f.FileContains!=="" || f.Check!==false || f.Check2!==true || f.Check3!==false) invalid();
    return {folder:f.Folder,mask:f.Mask,contains:"",include_folders:false,include_files:true,recursive:false};
  }
  if (typeof f.File !== "string" || f.Check!==true) invalid();
  var name=/^data\/output\/([A-Za-z0-9_\u0400-\u04ff][A-Za-z0-9_\u0400-\u04ff -]{0,79})\.(txt|csv)$/.exec(f.File);
  if (!name || / $/.test(name[1]) || /^(con|prn|aux|nul|com\d|lpt\d)$/i.test(name[1])) invalid();
  var value;
  if (action==="filesystem_writefile") {
    if (f.Check2!==false || f.Check3!==true) invalid();
    value=row(f.Value);
  } else if (action==="filesystem_list_to_file") {
    if (f.Check2!==true) invalid();
    if (!live) {
      if (typeof f.Save !== "string" || !/^[A-Z_][A-Z0-9_]{0,127}$/.test(f.Save)) invalid();
      return;
    }
    if (!Array.isArray(f.Save) || !f.Save.length || f.Save.length>1000) invalid();
    var lines=[],length=0;
    for (var i=0;i<f.Save.length;i++) {
      var line=row(f.Save[i]);
      length+=line.length+2;
      if (length>65536) invalid();
      lines.push(line);
    }
    value=lines.join("\r\n");
  } else invalid();
  return {path:f.File,value:value+"\r\n",base64:false,append:true};
}

export function validateData(form,f,dat) {
  if (!form.fields.some(field=>field.dataOutput)) return;
  for (const field of dat.d) if (field.type==='constr' && field.class!=='string')
    throw Error('Укажите буквальное значение поля '+field.id+'.');
  checkData(form.action,f,false);
}

function render(action,source,fields) {
  const search=action==='filesystem_search';
  const controls=fields.filter(f=>!search || f.id!=='Save').map(f=>f.id+':{{'+f.id+'}}').join(',');
  const checked='('+checkData.toString()+')('+JSON.stringify(action)+',{'+controls+'},true)';
  if (action==='filesystem_createdir') return source.replace('<%= value %>',()=>checked);
  // Keep the installed transport and the search continuation. Build the
  // exact native payload inside the guard to avoid re-reading worker values.
  return source.replace(/JSON\.stringify\(\{.*\}\)/,()=>'JSON.stringify('+checked+')')
    .replace('<%= variable %>','{{Save}}');
}

async function read(dir,name) {
  if (!/^[\w.-]+\.(js|json)$/.test(name)) throw Error('Invalid module path');
  const file=join(dir,name);
  const info=await lstat(file);
  if (!info.isFile() || info.size>1_000_000) throw Error('Invalid module file');
  return (await readFile(file,'utf8')).replace(/^\uFEFF/,'').replace(/\r\n/g,'\n').trim();
}
export async function dataForms(root) {
  const dir=join(root,'modules','FileSystem');
  try {
    if (!(await lstat(dir)).isDirectory()) return [];
    const {actions}=JSON.parse(await read(dir,'manifest.json'));
    if (!Array.isArray(actions) || actions.length>100) return [];
    const forms=[];
    for (const [action,digest] of Object.entries(approved)) {
      const selected=actions.filter(a=>a.name===action);
      if (selected.length!==1 || selected[0].code?.length!==1) continue;
      const a=selected[0];
      const files=await Promise.all([a.interface,a.select,a.code[0].file].map(name=>read(dir,name))).catch(()=>null);
      if (!files || createHash('sha256').update([action,...files].join('\n')).digest('base64url')!==digest) continue;
      const fields=structuredClone(controls[action]);
      const code=render(action,files[2],fields);
      if (!/<%|%>/.test(code)) forms.push({action,module:'FileSystem',fields,code});
    }
    return forms;
  } catch {return [];}
}
