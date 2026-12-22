// Fixed toolbox variants. In BAS the Template text area has Dat class
// "expression" even when additional processing is disabled. Read it literally.
import {createHash,createPublicKey} from 'node:crypto';
import {lstat,readFile} from 'node:fs/promises';
import {join} from 'node:path';

const options=['Temp','Program Files','Program Files (x86)','Public','Program Data','Windows Directory'];
const save=data=>({id:'Save',type:'var',data,required:true});
const off=id=>({id,type:'check',data:false,literalChoices:[false]});
function pathName(value,allowed) {
  if (allowed.indexOf(value)<0) throw Error("Unsupported system path");
  return value;
}
function expand(text,spin,variables,processInput) {
  if (typeof text!=="string" || text.length>4096 || typeof spin!=="boolean" ||
      variables!==false || processInput!==false || /[\[\]<>\\\x00-\x1f]/.test(text))
    throw Error("Expected plain text or flat spintax");
  var groups=0;
  var rest=text.replace(/\{[^|{}]{1,128}(?:\|[^|{}]{1,128}){1,15}\}/g,function(){groups++;return "";});
  if (groups>32 || /[{}|]/.test(rest)) throw Error("Expected flat spintax");
  return spin ? _spintax(text) : text;
}
// Only BAS's native OAEP profile is used. Never accept private material or
// infer a public key from a different PEM envelope.
function checkPublicInput(text,key,preset,format,padding,exponent,input,output) {
  if(typeof text!=="string" || !/^[a-zA-Z0-9\u0400-\u04ff .,_-]{1,80}$/.test(text) ||
      typeof key!=="string" || key.length>1600 ||
      !/^-----BEGIN PUBLIC KEY-----\r?\n[A-Za-z0-9+/=\r\n]+\r?\n-----END PUBLIC KEY-----(?:\r?\n)?$/.test(key) ||
      preset!=="rsa-oaep" || format!=="pem" || padding!=="oaep-sha256" ||
      exponent!=="" || input!=="text" || output!=="base64")
    throw Error("Expected plain text and a public RSA key in PEM format");
}
const str=(id,data,locked=true)=>({id,type:'constr',class:'string',classes:['string'],data,
  required:!!data,...(locked?{literalChoices:[data]}:{})});
const declarations=[
  {module:'Checksum',action:'Checksum_RSAEncrypt',digest:'iTuMjxCcCxLrZ1Roz28pdi9xMFh_jHEyeDJlkFfe0u8',
    requiresModule:true,engine:'9vN_JgUn4YrBilVn_aqcqoNNqbRKkEBL4pe4RGcASgw',
    fields:[str('preset','rsa-oaep'),str('data','Demo',false),
      {...str('key','',false),required:true,rsaPublic:true,label:'Только открытый RSA-ключ в формате PUBLIC KEY (SPKI PEM).'},
      str('exponent',''),str('key_format','pem'),str('padding','oaep-sha256'),
      str('input_encoding','text'),str('output_encoding','base64'),save('ENCRYPTED_RESULT')],
    code:'('+checkPublicInput.toString()+')({{data}},{{key}},{{preset}},{{key_format}},{{padding}},{{exponent}},{{input_encoding}},{{output_encoding}});\n'+
      '{{Save}} = Checksum_RSAEncrypt({{data}},{{key}},{preset:"rsa-oaep",key_format:"pem",padding:"oaep-sha256",input_encoding:"text",output_encoding:"base64"});'},
  {module:'Path',action:'get_system_path',digest:'wcYGglbHdmjVMoviy67MSACrtV4JAbAV67Ldx01inq0',trustedCall:true,
    fields:[{id:'name',type:'constr',data:'Temp',class:'string',classes:['string'],required:true,literalChoices:options},save('RECEIVED_PATH')],
    code:'_call_function(_get_system_path,{name:('+pathName.toString()+')({{name}},'+JSON.stringify(options)+')})!\n'+
      '{{Save}} = _result_function();'},
  {module:'String',action:'template',digest:'RPM7qxbgOqY99HpAq4LcVVXiuk6soDg4KUsP7SVc7AU',
    fields:[{id:'Template',type:'constr',data:'{One|Two}',class:'expression',classes:['expression'],literalText:true,
      required:true,label:'Обычный текст или варианты {один|два} без подстановок.'},save('TEMPLATE_RESULT'),
      {id:'Check2',type:'check',data:true},off('Check3'),off('Check')],
    code:'{{Save}} = ('+expand.toString()+')({{Template}},{{Check2}},{{Check3}},{{Check}});'}
];
export function validateUtility(form,f) {
  if (form.action==='Checksum_RSAEncrypt') {
    checkPublicInput(f.data,f.key,f.preset,f.key_format,f.padding,f.exponent,f.input_encoding,f.output_encoding);
    try {
      const key=createPublicKey(f.key);
      if (key.asymmetricKeyType!=='rsa' || ![2048,3072,4096].includes(key.asymmetricKeyDetails?.modulusLength) ||
          key.export({type:'spki',format:'pem'}).trim()!==f.key.replaceAll('\r\n','\n').trim()) throw Error();
    } catch {throw Error('Нужен открытый RSA-ключ SPKI PEM, 2048, 3072 или 4096 бит.');}
  }
  if (form.action==='template' && form.fields.some(d=>d.literalText)) expand(f.Template,false,f.Check3,f.Check);
}
async function read(dir,name) {
  if (!/^[\w.-]+\.(js|json)$/.test(name)) throw Error('Invalid BAS module path');
  const path=join(dir,name);
  const stat=await lstat(path);
  if (!stat.isFile() || stat.size>1000000) throw Error('Invalid BAS module file');
  return (await readFile(path,'utf8')).replace(/^\uFEFF/,'').replace(/\r\n/g,'\n').trim();
}
export async function utilityForms(root) {
  const result=[];
  for(const {module,action,digest,engine,...row} of declarations) {
    try {
      const dir=join(root,'modules',module);
      if (!(await lstat(dir)).isDirectory()) continue;
      const {actions}=JSON.parse(await read(dir,'manifest.json'));
      if(engine && createHash('sha256').update(await read(dir,'engine.js')).digest('base64url')!==engine) continue;
      const matches=actions.filter(a=>a.name===action);
      if (matches.length!==1 || matches[0].code?.length!==1) continue;
      const a=matches[0];
      const files=await Promise.all([a.interface,a.select,a.code[0].file].map(n=>read(dir,n)));
      if (createHash('sha256').update([action,...files].join('\n')).digest('base64url')!==digest) continue;
      result.push({action,module,...structuredClone(row)});
    } catch { /* Missing or changed module. */ }
  }
  return result;
}
