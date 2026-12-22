// BAS 31.3.4 html/toolbox/index.html, httpclientget_code (6135),
// httpclientpost_code (6145) and load_code (7070). Only literal controls
// are supported in the per-worker channel. No source travels to a worker.
const literal=(id,data='',label=id)=>({id,type:'constr',class:'string',classes:['string'],data,label});
const follow={id:'Check',type:'check',data:true,label:'Следовать перенаправлениям'};
const url=()=>literal('Value','','Адрес HTTP(S) без учётных данных');
export const networkForms=[
  {action:'httpclientget',fields:[url(),literal('Method','GET','Только GET'),follow]},
  {action:'httpclientpost',fields:[url(),literal('Method','POST','Только POST'),
    literal('PostDataRaw','','Текст или JSON без секретов'),
    literal('ContentTypeRaw','text/plain','text/plain или application/json'),follow]},
  {action:'load',fields:[literal('LoadUrl','','Адрес HTTP(S) без учётных данных'),
    literal('Referrer','','Необязательный адрес HTTP(S)')]},
  {action:'addtab',fields:[literal('Url','','Адрес HTTP(S) без учётных данных'),
    literal('IsSilent','false','Строка true или false'),literal('Referrer','','Необязательный адрес HTTP(S)')]},
  {action:'httpclientdownload',fields:[url(),
    {...literal('File','','Имя data/output/mcp-dl-*.txt или .json. После mcp-dl- автоматически добавляются PID и номер потока.'),required:true}]}
];

// Serialized into the worker. Use only ES5 QtScript primitives. The compiler
// calls the exact same validator before persisting a plan. The continuation
// is a fixed BAS callback, independent of the URL and all body contents.
export function runNetworkBlock(op,validateOnly) {
  function reject() { throw Error('Ожидается HTTP(S) без учётных данных и подстановок, для POST текст или JSON в UTF-8.'); }
  var own=Object.prototype.hasOwnProperty;
  function secret(key) {
    var k=key.toLowerCase().replace(/[^a-z0-9а-яё]/g,'');
    return /password|passwd|passphrase|secret|token|authorization|cookie|session|apikey|accesskey|privatekey|signature|csrf|xsrf|credential|verificationcode|authcode|пароль|токен|секрет|^(key|pass|pwd|auth|bearer|login|username|sid|jwt|sig|otp|pin|proxy|proxyurl|proxyserver)$/.test(k);
  }
  function plain(s) {
    if (typeof s!=='string' || /[\x00-\x08\x0b\x0c\x0e-\x1f]|\[\[|\{\{|\/\*Dat:|\bsection_(start|end|insert)\s*\(|_browserautomationstudio_|base64:|file:\/\//i.test(s)) reject();
    if (/\b(bearer|basic)\s+\S+|\b(eyJ[\w-]+\.[\w-]+\.[\w-]+|sk-[\w-]{12,}|gh[pousr]_[\w-]{12,})|https?:\/\/[^\/\s?#]*@/i.test(s)) reject();
    var names=/(^|[^a-zа-яё0-9_.-])([a-zа-яё0-9_.-]+)["']?\s*[:=]/ig;
    var m;
    while ((m=names.exec(s))) if (secret(m[2])) reject();
  }
  function checkUrl(s) {
    if (typeof s!=='string' || s.length>8192 || /[\s\\"<>]/.test(s)) reject();
    var host=/^https?:\/\/([a-z0-9.-]+|\x5b[a-f0-9:.]+\x5d)(?::([0-9]{1,5}))?([\/?#].*)?$/i.exec(s);
    if (!host || host[1].length>255 || (host[2] && (+host[2]<1 || +host[2]>65535))) reject();
    plain(s);
    var tail=host[3] || '';
    try { tail=decodeURIComponent(tail); } catch (ignore) { reject(); }
    if (/[\r\n\\]|%[0-9a-f]{2}/i.test(tail)) reject();
    plain(tail);
    var path=tail.split(/[?#]/)[0].split('/');
    for (var k=1;k+1<path.length;k++) if (secret(path[k]) && path[k+1]) reject();
  }
  function jsonFields(value,depth) {
    if (depth>32) reject();
    if (typeof value==='string') plain(value);
    if (value && typeof value==='object') for (var k in value) {
      if (!own.call(value,k)) continue;
      if (secret(k)) reject();
      jsonFields(value[k],depth+1);
    }
  }
  if (!op || typeof op!=='object' || !own.call(op,'action') || !own.call(op,'url')) reject();
  var tab=op.action==='addtab',load=op.action==='load' || tab,post=op.action==='httpclientpost';
  var download=op.action==='httpclientdownload';
  if (!load && !post && !download && op.action!=='httpclientget') reject();
  var allowed=download ? ['action','url','file'] : load ? ['action','url','referrer','wait'] : post ?
    ['action','url','follow','body','contentType'] : ['action','url','follow'];
  if (tab) allowed.push('silent');
  for (var key in op) if (own.call(op,key) && allowed.indexOf(key)<0) reject();
  for (var i=0;i<allowed.length;i++) if (!own.call(op,allowed[i])) reject();
  checkUrl(op.url);
  if (download) {
    if (typeof op.file!=='string' || /[\r\n]/.test(op.file) ||
        !/^data\/output\/mcp-dl-[a-z0-9][a-z0-9_-]{0,62}\.(txt|json)$/.test(op.file))
      throw Error('Укажите новое имя data/output/mcp-dl-*.txt или .json.');
    if (validateOnly===true) return;
    var pid=Number(_get_application_process_id()),thread=Number(thread_number());
    if (!(pid>0 && thread>0 && isFinite(pid) && isFinite(thread) && Math.floor(pid)===pid && Math.floor(thread)===thread)) reject();
    var file=op.file.replace('mcp-dl-','mcp-dl-'+pid+'-'+thread+'-');
    if (JSON.parse(native('filesystem','fileinfo',file)).exists) throw Error('Файл уже существует.');
    _switch_http_client_main();
    http_client_download(op.url,file,function(){ __basMcpNetworkDone(); });
    return;
  }
  if (load) {
    if (typeof op.wait!=='boolean' || (tab && typeof op.silent!=='boolean')) reject();
    if (op.referrer!=='') checkUrl(op.referrer);
  } else if (typeof op.follow!=='boolean') reject();
  if (post) {
    if (typeof op.body!=='string' || op.body.length>100000) reject();
    plain(op.body);
    if (op.contentType==='application/json') {
      var parsed;
      try { parsed=JSON.parse(op.body); } catch (invalid) { reject(); }
      jsonFields(parsed,0);
    } else if (op.contentType!=='text/plain') reject();
  }
  if (validateOnly===true) return;
  if (load) {
    if (tab) _popupcreate2(op.silent,op.url,op.referrer,!op.wait,function(){ __basMcpNetworkDone(); });
    else _load(op.url,op.referrer,!op.wait,function(){ __basMcpNetworkDone(); });
    return;
  }
  _switch_http_client_main();
  var settings={method:post?'POST':'GET',headers:''};
  if (post) {
    settings['content-type']='custom/'+op.contentType;
    settings.encoding='UTF-8';
    if (op.follow) http_client_post(op.url,['data',op.body],settings,function(){ __basMcpNetworkDone(); });
    else http_client_post_no_redirect(op.url,['data',op.body],settings,function(){ __basMcpNetworkDone(); });
  } else {
    if (op.follow) http_client_get2(op.url,settings,function(){ __basMcpNetworkDone(); });
    else http_client_get_no_redirect2(op.url,settings,function(){ __basMcpNetworkDone(); });
  }
}

// Escape XML CDATA and BAS's ! continuation marker as well as JS delimiters.
const quote=s=>JSON.stringify(s).replace(/[<>!\u2028\u2029]/g,c=>'\\u'+c.charCodeAt(0).toString(16).padStart(4,'0'));
function exportCode(op) {
  if (op.action==='addtab') return '_popupcreate2('+op.silent+', '+quote(op.url)+', '+quote(op.referrer)+', '+(!op.wait)+')!';
  if (op.action==='load') return '_load('+quote(op.url)+', '+quote(op.referrer)+', '+(!op.wait)+')!';
  const prefix='_switch_http_client_main()\n';
  if (op.action==='httpclientdownload') {
    const file='("data/output/mcp-dl-"+_get_application_process_id()+"-"+thread_number()+"-"+'+
      quote(op.file.slice('data/output/mcp-dl-'.length))+')';
    return 'if(JSON.parse(native("filesystem","fileinfo",'+file+')).exists) throw Error("File already exists");\n'+
      prefix+'http_client_download('+quote(op.url)+', '+file+')!';
  }
  if (op.action==='httpclientget') {
    const method=op.follow?'http_client_get2':'http_client_get_no_redirect2';
    return prefix+method+'('+quote(op.url)+',{method:("GET"),headers:("")})!';
  }
  const method=op.follow?'http_client_post':'http_client_post_no_redirect';
  return prefix+method+'('+quote(op.url)+', ["data", '+quote(op.body)+'], {"content-type":"custom/" + ('+
    quote(op.contentType)+'), "encoding":("UTF-8"), "method":("POST"),headers:("")})!';
}

export function compileNetworkBlock(action,fields={},originalDat=null) {
  const form=networkForms.find(f=>f.action===action);
  if (!form || !fields || typeof fields!=='object' || Array.isArray(fields))
    throw Error('Неизвестный сетевой блок или неверный формат полей.');
  if (originalDat && (originalDat.s!==action || !Array.isArray(originalDat.d) ||
      ['uto','ue','usp','um','ut'].some(k=>originalDat[k]==='1') ||
      originalDat.p || originalDat.f?.length))
    throw Error('Параметры исходного блока не поддерживаются в потоке.');
  const tab=action==='addtab',load=action==='load' || tab,post=action==='httpclientpost';
  const download=action==='httpclientdownload';
  const fixed=load||download?{}:{Headers:'',Method:post?'POST':'GET'};
  if (post) Object.assign(fixed,{Check2:false,Encoding:'UTF-8',ContentType:'urlencode',
    PostName:'',PostValue:'',PostDataArray:''});
  const defs=new Map(form.fields.map(f=>[f.id,f]));
  const values=Object.fromEntries(form.fields.map(f=>[f.id,f.data]));
  const seen=new Set();
  for (const f of originalDat?.d || []) {
    if (!f || seen.has(f.id) || !defs.has(f.id) && !Object.hasOwn(fixed,f.id))
      throw Error('Неизвестное или повторяющееся поле сетевого блока.');
    seen.add(f.id);
    // BAS stores an unused expression editor for the disabled POST constructor.
    if (f.id==='PostDataArray' && f.data==='') continue;
    if ((f.class && f.class!=='string') || (Object.hasOwn(fixed,f.id) && f.data!==fixed[f.id]))
      throw Error('У исходного блока есть выражение, заголовки или нестандартные настройки.');
    if (defs.has(f.id)) values[f.id]=f.data;
  }
  for (const [id,raw] of Object.entries(fields)) {
    const def=defs.get(id);
    if (!def) throw Error('Неизвестное поле сетевого блока '+id);
    let value=raw;
    if (raw && typeof raw==='object') {
      if (def.type!=='constr' || raw.class!=='string' || Object.keys(raw).some(k=>k!=='data' && k!=='class'))
        throw Error('Для сетевого блока разрешены только буквальные значения.');
      value=raw.data;
    }
    if (typeof value!==(def.type==='check'?'boolean':'string') ||
        (Object.hasOwn(fixed,id) && value!==fixed[id])) throw Error('Неверное значение поля '+id);
    values[id]=value;
  }
  const wait=load && originalDat?.uw!=='0';
  const op=download ? {action,url:values.Value,file:values.File} :
    load ? {action,url:tab?values.Url:values.LoadUrl,referrer:values.Referrer,wait} :
    {action,url:values.Value,follow:values.Check};
  if (tab) {
    if (!['true','false'].includes(values.IsSilent)) throw Error('IsSilent принимает строки true или false.');
    op.silent=values.IsSilent==='true';
  }
  if (post) Object.assign(op,{body:values.PostDataRaw,contentType:values.ContentTypeRaw});
  runNetworkBlock(op,true);
  const d=Object.entries({...values,...fixed}).map(([id,data])=>typeof data==='boolean' ?
    {id,type:'check',data} : {id,type:'constr',class:id==='PostDataArray'?'expression':'string',data});
  const dat={s:action,v:1,f:[],uw:wait?'1':'0',ut:'0',uto:'0',um:'0',ue:'0',usp:'0',d};
  return {dat,op,code:exportCode(op)};
}
