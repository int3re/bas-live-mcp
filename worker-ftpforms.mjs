// BAS 31.3.4. The only endpoint is a dedicated anonymous loopback service.
// No caller-controlled account, protocol, connection ID, local path or command.
import {createHash} from 'node:crypto';
import {lstat,readFile} from 'node:fs/promises';
import {join} from 'node:path';

const reviewed={
  FTP_Config:'xAYT9wrRt7z0i5IfH6NQydRBA54kOQWlwDVsmdfl2y0',
  FTP_ReadFile:'Z336GOTvrGfVveEj5hEQl-1lxfy7QM9LFzgDWmU4v9A',
  FTP_WriteFile:'D9FL0dKDPPage3FwfzjBk9RoWs6rGrocPWelYa3ZBgo',
  FTP_Download:'kogvwgYXeLYB6YVbtqNnsxpY62Xd3ziRz54A5-E_778',
  FTP_Upload:'wSvEs5U5ld-3rG5t0ZngsVzw6uCLf4YJJXn7HzQcRHI',
  FTP_CheckExist:'bQpS8yQZSR-ctmcJ9YdDNk2GaEglkCeGR4jLvP-Agf4',
  FTP_GetInfo:'W5gASU4A9Pk1vqUSXPmyjdFNukIxjQZoSZib4TlwdKw',
  FTP_Create:'lObRE-02TgKOG1K5xWksBe4CA0h8CECBG6Yv14sTO_Y',
  FTP_Delete:'XiXH0CtwM6gU_zBx0J7cS4NOjWGMetUD6FmYohQkT_M',
  FTP_Move:'UDo_111HccYUtIt5tLOOI5ttSWiDXtDSMKVPHwP1CKg',
  FTP_Copy:'1FvnNxGy2ONtkJH6poynhJhj7ITIEUDMc001qOoeGlM',
  FTP_Search:'4QWSUKc2mpIKmFqsExUL5QiuR0OXNE8rlpGANSnzy5s',
  FTP_FileToList:'XN_i_AZWhaOOOp5nsV9WaFExk1hi8tj9zVNYjwZ9v1U',
  FTP_ListToFile:'RILayczdYzsdHKSt-YRE2ZeQDXR2CjUh8Ss1XxgpdG0',
  FTP_Close:'krvVH24o7Kgq2MDeJWhNaVhoqavxs3QEQScX9eLmgQU'
};
const text=(id,data,extra={})=>({id,data,type:'constr',class:'string',classes:['string'],required:true,...extra});
const fixed=(id,data)=>text(id,data,{literalChoices:[data]});
const flag=(id,data=false,locked=false)=>({id,type:'check',data,...(locked?{literalChoices:[data]}:{})});
const save=(data,id='Save')=>({id,type:'var',data,required:true});
const path=(id='FilePath',data='out/note.txt')=>text(id,data,{label:'Файл out/*.txt или uploaded/*.txt внутри папки этого потока.'});
const fields={
  FTP_Config:[fixed('Protocol','FTP'),fixed('Host','127.0.0.1'),fixed('Port','45721'),
    {id:'Timeout',type:'constr',class:'int',classes:['int'],required:true,data:'60'}],
  FTP_ReadFile:[path(),save('FTP_TEXT'),flag('Check',false,true)],
  FTP_WriteFile:[path(),text('Value','sample'),flag('Check'),flag('Check2'),flag('Check3',false,true)],
  FTP_Download:[path(),fixed('DestinationPath','in'),flag('Check',false,true)],
  FTP_Upload:[text('FilePath','in/note.txt',{label:'Только ранее скачанный в этом потоке файл in/*.txt.'}),
    fixed('DestinationPath','uploaded'),flag('Check',false,true)],
  FTP_CheckExist:[path(),save('FTP_EXISTS')],
  FTP_GetInfo:[path(),save('FTP_EXISTS','SaveExists'),save('FTP_SIZE','SaveSize'),
    save('FTP_DIR','SaveDirectory'),save('FTP_IS_DIR','SaveIsDirectory'),
    save('FTP_IS_FILE','SaveIsFile'),save('FTP_MODIFIED','SaveLastModified')],
  FTP_Create:[path(),flag('Check',true),flag('Check2')],
  FTP_Delete:[path()],
  FTP_Move:[path(),path('NewFilePath','out/moved.txt')],
  FTP_Copy:[path(),path('CopyPath','out/copy.txt')],
  FTP_Search:[fixed('FolderPath','out'),text('Mask','*.txt'),flag('Check',false,true),flag('Check2',true,true),
    flag('Check3',false,true),save('FTP_FILES')],
  FTP_FileToList:[path(),save('FTP_LIST')],
  FTP_ListToFile:[path('FilePath','out/list.txt'),
    {id:'Value',type:'constr',class:'expression',data:'[[FTP_LIST]]',classes:['expression'],required:true,
      label:'Ссылка на список из FTP_FileToList, например [[FTP_LIST]].'},flag('Check'),flag('Check2')],
  FTP_Close:[]
};

// ES5, shared by the compiler and BAS. Only a reference to a previously
// returned, unchanged list is accepted in the list writer.
function validate(action,f,live) {
  function check(ok) { if (!ok) throw Error("Invalid local FTP action or value"); }
  function plain(v) {check(typeof v==="string" && v.length>0 && v.length<=2048 &&
    /^[a-zA-Z0-9\u0400-\u04ff .,_-]+$/.test(v) && !/[\n\r]|secret|passwd|password|token|cookie|credential|пароль|токен/i.test(v));}
  function filename(name,local) {
    check(typeof name==="string" && !/[\r\n]/.test(name));
    check(local?/^in\//.test(name):/^(out|uploaded)\//.test(name));
    name=name.slice(name.indexOf("/")+1);
    check(/^[a-z][a-z0-9_-]{0,39}\.txt$/.test(name) && !/^(?:con|prn|aux|nul|com\d|lpt\d)\./i.test(name));
  }
  if (action==="FTP_Config") {
    check(f.Protocol==="FTP" && f.Host==="127.0.0.1" && f.Port==="45721" &&
      typeof f.Timeout==="number" && f.Timeout===Math.floor(f.Timeout) && f.Timeout>=5 && f.Timeout<=600);
    return;
  }
  if (action==="FTP_Close") return;
  if (action==="FTP_Search") {
    check(f.FolderPath==="out" && f.Check===false && f.Check2===true && f.Check3===false &&
      typeof f.Mask==="string" && /^[a-z0-9_*-]{1,32}\.txt$/.test(f.Mask) && !/[\r\n]/.test(f.Mask));
    return;
  }
  if (action==="FTP_Create") {
    check(typeof f.Check==="boolean" && f.Check2===!f.Check);
    if (!f.Check) {check(f.FilePath==="out");return;}
  }
  filename(f.FilePath,action==="FTP_Upload");
  if (action==="FTP_Download" || action==="FTP_Upload") {
    check(f.DestinationPath===(action==="FTP_Download"?"in":"uploaded"));
    check(f.Check===false);
  }
  if (action==="FTP_Move" || action==="FTP_Copy") {
    var dest=action==="FTP_Move"?f.NewFilePath:f.CopyPath;
    filename(dest,false);check(dest!==f.FilePath);
  }
  if (action==="FTP_ReadFile") check(f.Check===false);
  if (action==="FTP_WriteFile" || action==="FTP_ListToFile")
    check(typeof f.Check==="boolean" && typeof f.Check2==="boolean");
  if (action==="FTP_WriteFile") {check(f.Check3===false);plain(f.Value);}
  if (action==="FTP_ListToFile") {
    check(Array.isArray(f.Value));
    if (!live) check(f.Value.length===2 && f.Value[0]==="ref");
    else {
      check(f.Value.length>0 && f.Value.length<=128);
      for(var i=0;i<f.Value.length;i++) plain(f.Value[i]);
    }
  }
}
function create(f,validate) {
  validate("FTP_Config",f,false);
  if (_FTP_PROTOCOL || GLOBAL._basLocalFtp || !_FTP_CONFIG || _FTP_CONFIG.host)
    throw Error("This worker already has an FTP connection");
  var pid=Number(_get_application_process_id()),thread=Number(thread_number());
  if (!(pid>0 && thread>0 && Math.floor(pid)===pid && Math.floor(thread)===thread))
    throw Error("Invalid BAS process or thread");
  var root="mcp-"+pid+"-"+thread+"-"+new Date().getTime()+"-"+Math.floor(Math.random()*1000000000);
  FTP_Config(f.Protocol,f.Host,f.Port,"anonymous","anonymous@example.invalid",f.Timeout);
  GLOBAL._basLocalFtp={thread:thread,root:root+"/",id:_FTP_CONNECTION_ID,local:{},files:{},
    validate:validate,count:0};
}
function prepare(action,f) {
  var s=GLOBAL._basLocalFtp,c=_FTP_CONFIG;
  function expect(ok) {if (!ok) throw Error("Expected the current worker's local FTP configuration and files");}
  expect(s && s.thread===Number(thread_number()) && s.id===_FTP_CONNECTION_ID && _FTP_PROTOCOL==="FTP" &&
    c.host==="127.0.0.1" && String(c.port)==="45721" && c.user==="anonymous" && c.username==="anonymous" &&
    c.pass==="anonymous@example.invalid" && c.password===c.pass);
  s.validate(action,f,true);
  if (action==="FTP_Close") return f;
  expect(++s.count<=512);
  var key=f.FilePath,other=f.CopyPath || f.NewFilePath;
  if (action==="FTP_Search") {f.FolderPath=s.root+f.FolderPath; return f;}
  if (action==="FTP_Upload") {
    expect(s.local[key]===true);
    f.FilePath="data/output/"+s.root+key;
    f.DestinationPath=s.root+f.DestinationPath;
    return f;
  }
  if (action==="FTP_Download") f.DestinationPath="data/output/"+s.root+f.DestinationPath;
  if (action==="FTP_ListToFile") expect(s.lastList===JSON.stringify(f.Value));
  if (action!=="FTP_Create" && action!=="FTP_WriteFile" && action!=="FTP_ListToFile" &&
      action!=="FTP_CheckExist" && action!=="FTP_GetInfo") expect(s.files[key]===true);
  if (other) {expect(!s.files[other]);f[action==="FTP_Move"?"NewFilePath":"CopyPath"]=s.root+other;}
  f.FilePath=s.root+key;
  return f;
}
function finish(action,f,result) {
  var s=GLOBAL._basLocalFtp;
  if (action==="FTP_Close") {
    _FTP_PROTOCOL="";
    _FTP_CONFIG={host:"",port:"",username:"",password:""};
    GLOBAL._basLocalFtp=null;
    return;
  }
  // Both native transfer actions take a directory and retain the basename.
  if (action==="FTP_Download" || action==="FTP_Upload") {
    var file=f.DestinationPath+f.FilePath.slice(f.FilePath.lastIndexOf("/"));
    if (action==="FTP_Download") s.local[file]=true;
    else s.files[file]=true;
  }
  if (action==="FTP_FileToList") s.lastList=JSON.stringify(result);
  if (action==="FTP_WriteFile" || action==="FTP_ListToFile" || (action==="FTP_Create" && f.Check))
    s.files[f.FilePath]=true;
  if (action==="FTP_Move" || action==="FTP_Delete") delete s.files[f.FilePath];
  if (action==="FTP_Move" || action==="FTP_Copy") s.files[f.NewFilePath || f.CopyPath]=true;
}

export function validateFtp(form,f,dat) {
  if (!form.localFtp) return;
  validate(form.action,f,false);
  // Studio stores radio buttons as "check". The anonymous literals are
  // fixed editor controls. They are never exposed as MCP inputs.
  if (form.action==='FTP_Config') dat.d.splice(3,0,...fixedLogin());
}
const fixedLogin=()=>[['Username','anonymous'],['Password','anonymous@example.invalid']].map(([id,data])=>
  ({id,type:'constr',class:'string',data,is_def:false}));
export function exactFtpControls(form,dat) {
  const extra=form.action==='FTP_Config'?fixedLogin():[];
  return dat.d?.length===form.fields.length+extra.length && extra.every(def=>
    dat.d.some(d=>d.id===def.id && d.type===def.type && d.class===def.class && d.data===def.data));
}
function render(action,source) {
  const values=fields[action].filter(d=>d.type!=='var').map(d=>d.id+':{{'+d.id+'}}').join(',');
  const f='{'+values+'}';
  if(action==='FTP_Config') return '('+create.toString()+')('+f+','+validate.toString()+');';
  const map={base64:action==='FTP_WriteFile'?'Check3':'Check',VerifyChecksums:'Check',isFile:'Check',
    EndingSymbol:'Check',Append:'Check2',SearchFolders:'Check',SearchFiles:'Check2',Recursive:'Check3',
    variable:'Save',variable_exists:'SaveExists',variable_size:'SaveSize',variable_directory:'SaveDirectory',
    variable_is_directory:'SaveIsDirectory',variable_is_file:'SaveIsFile',variable_last_modified:'SaveLastModified'};
  const body=source.replaceAll('<%= timeout_value() || 60000 %>','60000').replace(/<%= (\w+) %>/g,(_,name)=>{
    const id=map[name]||name;
    if (!fields[action].some(d=>d.id===id)) throw Error('Unknown FTP input');
    return id.startsWith('Save')?'{{'+id+'}}':'GLOBAL._basFtpInputs.'+id;
  });
  const a=JSON.stringify(action);
  return 'GLOBAL._basFtpInputs=('+prepare.toString()+')('+a+','+f+');\n'+body+
    '\n;('+finish.toString()+')('+a+','+f+','+(action==='FTP_FileToList'?'{{Save}}':'null')+');\n'+
    'GLOBAL._basFtpInputs=null;';
}

const hash=s=>createHash('sha256').update(s).digest('base64url');
export async function ftpForms(root) {
  const dir=join(root,'modules','FTP');
  async function read(file) {
    if(!/^[\w.-]+\.(js|json)$/.test(file)) throw Error('Invalid FTP template');
    const path=join(dir,file),stat=await lstat(path);
    if(!stat.isFile() || stat.size>2000000) throw Error('Invalid FTP file');
    return (await readFile(path,'utf8')).replace(/^\uFEFF/,'').replace(/\r\n/g,'\n').trim();
  }
  try {
    if (!(await lstat(dir)).isDirectory()) return [];
    const manifest=await read('manifest.json');
    if (hash(manifest)!=='Nx29oBBQSwD2gy_Ivef4eFzloUsajlYXFfb54nwdt4g' ||
        hash(await read('engine.js'))!=='mTNbOdPSle02YnXU8WwFPxnvTnU1efyxSFKlDhAJ6xs') return [];
    const {actions}=JSON.parse(manifest),result=[];
    for(const [action,digest] of Object.entries(reviewed)) {
      const row=actions.find(a=>a.name===action);
      if(!row || row.code?.length!==1) continue;
      const files=await Promise.all([row.interface,row.select,row.code[0].file].map(read)).catch(()=>null);
      if(!files || hash([action,...files].join('\n'))!==digest) continue;
      const code=render(action,files[2]);
      if(!code.includes('<%')) result.push({action,module:'FTP',localFtp:true,requiresModule:true,
        trustedCall:true,code,fields:structuredClone(fields[action])});
    }
    return result;
  } catch {return [];}
}
