// BAS 31.3.4 output actions. The project owns a trusted local data/output
// directory without links. Never move or remove an input, an existing file,
// a directory or a file created by another worker.
import {createHash} from 'node:crypto';
import {lstat,readFile} from 'node:fs/promises';
import {join} from 'node:path';

const digests={
  FileSystem:{
    filesystem_removefile:'JaaBzawupCXT2cWHdifPQ2OHkj47VuV-NdZjKRhR7Y4',
    filesystem_movefile:'mvHftmQg-k4CquX1dp9QbD1mCCFhgddMGJ1Da8Qy8nA',
    filesystem_copyfile:'zJEQP6N1sgF4sldtx_9sKFUpVY_odlwT_qGiq3lMcKc'
  },
  Archive:{
    Archive_Unpack:'iHzTMDRVNjJ9-GmX8fHrXCg9w4Pa-iiBT6YPBjotPYQ',
    Archive_ArchiveFolder:'LUFV13FCqf76C1oaop9IxXZ2R2XRi34VLS5WPEblEYQ',
    Archive_ArchiveFiles:'gVAKWFobsVMQQNoZq9JJBR3WxxUfzRBxfnaUHPSV5VY'
  },
  UserNotification:{user_notification_play_sound:'HUZcQDFp__RWxgk7-EKB9GSQvIoc1F5bHG2pd2FhXoU'}
};
const archiveEngine='v1ZSPkGUxx8dgGz26uyX8yro7rFEUalMA_dgTucXrdY';
const text=(id,required=true,data='')=>({id,type:'constr',data,class:'string',classes:['string'],managedOutput:true,required});
const archiveType={...text('ArchiveType',true,'zip'),literalChoices:['zip']};
const noList={...text('ListOfFiles',false),literalChoices:['']};
const destination=text('DestinationPath');
const fields={
  filesystem_copyfile:[text('Value'),text('ValueDest')],
  filesystem_movefile:[text('Value'),text('ValueDest')],
  filesystem_removefile:[text('Value')],
  Archive_ArchiveFolder:[text('FolderPath'),archiveType,destination],
  Archive_ArchiveFiles:[text('File1'),text('File2',false),text('File3',false),noList,archiveType,destination],
  Archive_Unpack:[text('ArchivePath'),destination,archiveType,noList],
  user_notification_play_sound:[]
};

// Compiled into both the live template and its exported native section.
// Paths are literal in Dat so Studio sees the same inputs as the worker.
function checkNames(action,f) {
  function check(test) {if (!test) throw Error("Invalid local output path or archive option");}
  function path(value,pattern) {check(typeof value==="string" && pattern.test(value) && !/[\n\r]/.test(value));}
  function folder(value) {path(value,/^data\/output\/mcp-[a-z0-9][a-z0-9_-]{0,47}$/);}
  function zip(value) {path(value,/^data\/output\/mcp-[a-z0-9][a-z0-9_-]{0,47}\.zip$/);}
  function item(value) {path(value,/^data\/output\/mcp-[a-z0-9][a-z0-9_-]{0,47}\/mcp-[a-z0-9][a-z0-9_-]{0,47}\.(txt|csv)$/);}
  if (action==="filesystem_copyfile") {
    path(f.Value,/^data\/output\/[a-zA-Z0-9_][a-zA-Z0-9_-]{0,63}\.(txt|csv)$/);
    check(!/\/(con|prn|aux|nul|com\d|lpt\d)\./i.test(f.Value));
    item(f.ValueDest);
  } else if (action==="filesystem_movefile") {
    item(f.Value);
    item(f.ValueDest);
    check(f.Value!==f.ValueDest);
  } else if (action==="filesystem_removefile") item(f.Value);
  else if (action==="openfile" || action==="dragfile") {
    item(f.Value);
    check(/\.txt$/.test(f.Value));
  }
  else {
    check(f.ArchiveType==="zip");
    if (action==="Archive_ArchiveFolder") {
      folder(f.FolderPath);
      zip(f.DestinationPath);
    } else if (action==="Archive_ArchiveFiles") {
      item(f.File1);
      if (f.File2!=="") item(f.File2);
      if (f.File3!=="") item(f.File3);
      check(f.ListOfFiles==="");
      zip(f.DestinationPath);
    } else {
      check(action==="Archive_Unpack" && f.ListOfFiles==="");
      zip(f.ArchivePath);
      folder(f.DestinationPath);
    }
  }
  return f;
}

// File receipts are kept inside this worker only. Refuse collisions, changes
// in file size or mtime, and directories not created in this worker.
function operate(action,f) {
  function check(test) {if (!test) throw Error("Expected a new output or this worker's unchanged file");}
  function info(path) {return JSON.parse(native("filesystem","fileinfo",path));}
  function parent(path) {return path.slice(0,path.lastIndexOf("/"));}
  function exists(path) {return info(path).exists;}
  function stamp(path) {
    var file=info(path);
    check(file.exists && !file.is_directory && file.size>=0 && file.size<=16777216);
    return String(file.size)+":"+String(file.last_modified);
  }
  var thread=thread_number();
  var state=GLOBAL._basOwnedOutputs;
  if (!state || state.thread!==thread) state=GLOBAL._basOwnedOutputs={thread:thread,dirs:{},items:{},archives:{}};
  function owned(path) {check(state.items[path] && state.items[path]===stamp(path));}
  function archive(path) {
    check(!exists(path));
    return path;
  }
  if (action==="Archive_ArchiveFiles" || action==="Archive_ArchiveFolder") {
    if (action==="Archive_ArchiveFiles") {
      owned(f.File1);
      if (f.File2) owned(f.File2);
      if (f.File3) owned(f.File3);
    } else {
      check(state.dirs[f.FolderPath] && info(f.FolderPath).is_directory);
      var count=0;
      for (var k in state.items) if (Object.prototype.hasOwnProperty.call(state.items,k) && parent(k)===f.FolderPath) {
        owned(k);
        count++;
      }
      check(count>0 && count<=256);
    }
    return archive(f.DestinationPath);
  }
  if (action==="Archive_Unpack") {
    check(state.archives[f.ArchivePath] && state.archives[f.ArchivePath]===stamp(f.ArchivePath));
    return archive(f.DestinationPath);
  }
  if (action==="filesystem_copyfile") stamp(f.Value);
  else owned(f.Value);
  if (action==="openfile" || action==="dragfile") {
    var file=info(f.Value);
    var expected="BAS sample "+thread+"\r\n";
    check(file.size===expected.length);
    var content=native("filesystem","readfile",JSON.stringify({value:f.Value,base64:false,from:0,to:0}));
    check(content===expected);
    var dirName=String(file.directory).replace(/\\/g,"/").replace(/\/$/,"");
    check(/^[A-Za-z]:\//.test(dirName) && dirName.slice(-parent(f.Value).length)===parent(f.Value));
    return dirName+"/"+f.Value.split("/").pop();
  }
  if (action==="filesystem_removefile") {
    native("filesystem","removefile",f.Value);
    check(!exists(f.Value));
    delete state.items[f.Value];
    return;
  }
  var dir=parent(f.ValueDest);
  if (!state.dirs[dir]) {
    check(!exists(dir));
    native("filesystem","createdir",dir);
    check(info(dir).is_directory);
    state.dirs[dir]=true;
  }
  check(!exists(f.ValueDest));
  var args=JSON.stringify({path:f.Value,dest:f.ValueDest});
  if (action==="filesystem_copyfile") native("filesystem","copyfile",args);
  else {
    native("filesystem","movefile",args);
    check(!exists(f.Value));
    delete state.items[f.Value];
  }
  state.items[f.ValueDest]=stamp(f.ValueDest);
}
function receipt(path) {
  var file=JSON.parse(native("filesystem","fileinfo",path));
  if (!file.exists || file.is_directory || file.size<1 || file.size>16777216) throw Error("Invalid output archive");
  GLOBAL._basOwnedOutputs.archives[path]=String(file.size)+":"+String(file.last_modified);
}

export function validateLocalFiles(form,f) {
  if (form.fields.some(field=>field.managedOutput)) checkNames(form.action,f);
}
export function browserSample(action) {
  const which=JSON.stringify(action);
  const file='('+operate.toString()+')('+which+',('+checkNames.toString()+')('+which+',{Value:{{Value}}}))';
  return {fields:[{...text('Value',true,'data/output/mcp-job/mcp-demo.txt'),
    label:'Копия .txt из filesystem_copyfile этого потока с одной строкой BAS sample N, где N — номер потока.'}],
    code:'/*Browser*/\n'+(action==='openfile'?'open_file_dialog':'drag_file')+'('+file+')!'};
}
function render(action,source) {
  if (action==='user_notification_play_sound') return source;
  const args=fields[action].map(d=>d.id+':{{'+d.id+'}}').join(',');
  const which=JSON.stringify(action);
  const guard='('+operate.toString()+')('+which+',('+checkNames.toString()+')('+which+',{'+args+'}))';
  if (!action.startsWith('Archive_')) return guard+';';
  let code=source.replace(/<% if\(password.*?<% } %>/,'').replace('<%= timeout_value() || 60000 %>','60000')
    .replace(/<%= (\w+) %>/g,(_,name)=>'{{'+name+'}}').replace('{{DestinationPath}}',()=>guard);
  if (action!=='Archive_Unpack') code+='\n('+receipt.toString()+')({{DestinationPath}});';
  return code;
}
const digest=text=>createHash('sha256').update(text).digest('base64url');
async function read(dir,name) {
  if (!/^[\w.-]+\.(js|json)$/.test(name)) throw Error('Invalid module path');
  const file=join(dir,name);
  const stat=await lstat(file);
  if (!stat.isFile() || stat.size>1000000) throw Error('Invalid module file');
  return (await readFile(file,'utf8')).replace(/^\uFEFF/,'').replace(/\r\n/g,'\n').trim();
}
export async function localFileForms(root) {
  const result=[];
  for (const [module,approved] of Object.entries(digests)) {
    const dir=join(root,'modules',module);
    try {
      if (!(await lstat(dir)).isDirectory()) continue;
      if (module==='Archive' && digest(await read(dir,'engine.js'))!==archiveEngine) continue;
      const {actions}=JSON.parse(await read(dir,'manifest.json'));
      if (!Array.isArray(actions) || actions.length>100) continue;
      for (const [action,hash] of Object.entries(approved)) {
        const selected=actions.filter(a=>a.name===action);
        if (selected.length!==1 || selected[0].code?.length!==1) continue;
        const a=selected[0];
        const files=await Promise.all([a.interface,a.select,a.code[0].file].map(n=>read(dir,n))).catch(()=>null);
        if (!files || digest([action,...files].join('\n'))!==hash) continue;
        result.push({action,module,code:render(action,files[2]),fields:structuredClone(fields[action]),
          ...(module==='Archive'?{trustedCall:true,requiresModule:true}:{})});
      }
    } catch { /* Do not load unknown module versions. */ }
  }
  return result;
}
