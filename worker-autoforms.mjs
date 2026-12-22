// Static reader for BAS 31.3.4 module forms. No lodash, DOM, or execution of
// interface/select scripts. Only the reviewed form sets below can be emitted.
import {createHash} from 'node:crypto';
import {lstat, readFile} from 'node:fs/promises';
import {join} from 'node:path';

const approved = {
  DateTime:'bf56e2d219869a48e314a13cbead1fe2e75db623d7afd4ba4633ea811b2355ea',
  ImageProcessing:'b97c0a32a90037626946e27296cdd5cd4054f4d42368df6ed431abf3c25d1e4c',
  JSON:'4a6329046e1dcfe1dafc9c6f014a47f40b82177ebf52c4e043a8196ad8258804',
  List:'cda1dd0e76d885e316b26312a1599c7a289e0b5a4e1a26ddae8940226d16750e',
  Path:'4bf804bff52a41515a5bd6685b9b1f7c39f1d1c0db565bcfd53549e8eb2459ba',
  RegularExpression:'c1c8ae6ff474ff344afcc403aef9977077a44919c0054251d47055d2637031a7',
  ScriptStats:'0b284d8d6acd0da96a10cb39919291f1a15b348217095feb1175f9337fcfa695',
  String:'e03e748b1878297f4f6145216452d17567447aacbf440c98a75ef90d51d521a3',
  URL:'8b857bd48b545123d68236fa6ccf62e42d001c46f4a026f3020183b238eb0c32',
  Xpath:'d21f572c75dd893039f1038b3a637a7df1347fbdfb70ffabd921e4f5a7b5733d'
};

async function read(dir,name) {
  if (!/^[\w.-]+\.(js|json)$/.test(name)) throw Error('Invalid BAS module filename');
  const path=join(dir,name);
  const info=await lstat(path);
  if (!info.isFile() || info.size>1_000_000) throw Error('Invalid BAS module file');
  return (await readFile(path,'utf8')).replace(/^\uFEFF/,'').replace(/\r\n/g,'\n').trim();
}

function controls(html) {
  const fields=new Map();
  // Three fixed key/value rows in the JsonCreateObject form.
  html=html.replace(/<% for \(let i = 1; i <= 3; \+\+i \) \{ %>([\s\S]+?)<% } %>/g,(_,body)=>
    [1,2,3].map(n=>body.replace(/\x60(Key|Value)\$\{i\}\x60/g,'"$1'+n+'"')).join('\n'));
  for (const match of html.matchAll(/\$\(['"]#(input_constructor|variable_constructor|checkbox|radio)['"]\)\.html\(\)\)\(\s*\{([\s\S]*?)\}\s*\)\s*%>/g)) {
    const [,type,body]=match;
    const id=/\bid\s*:\s*["'](\w+)["']/.exec(body)?.[1];
    if (!id || fields.has(id)) return;
    if (type==='variable_constructor') {
      const data=/\bdefault_variable\s*:\s*["'](\w*)["']/.exec(body)?.[1];
      if (data===undefined) return;
      fields.set(id,{id,type:'var',data,required:true});
    } else if (type==='checkbox' || type==='radio') {
      fields.set(id,{id,type:'check',data:/\bchecked\s*:\s*true\b/.test(body)});
    } else {
      const mode=/\bdefault_selector\s*:\s*["'](string|int)["']/.exec(body)?.[1];
      if (!mode) return;
      const literal=mode==='int' ? /\bvalue_number\s*:\s*(-?\d+|"")/.exec(body)?.[1] :
        /\bvalue_string\s*:\s*("(?:\\.|[^"\\])*")/.exec(body)?.[1];
      const data=literal===undefined ? '' : String(JSON.parse(literal));
      fields.set(id,{id,type:'constr',class:mode,data});
    }
  }
  return fields;
}

// Follow each placeholder back through the select handler to the input's
// original Dat id. For example stirng -> StringValue["updated"] -> String.
function bindings(select,fields,template) {
  const vars=new Map();
  select=select.replace(/['"]#['"]\s*\+\s*State\s*\+\s*['"]_code['"]/g,'"#'+template+'"');
  const required=new Set(Array.from(select.matchAll(/\bif\s*\(\s*(\w+)\[["']original["']\](?:\.length)?\s*===?\s*0\s*\)/g),m=>m[1]));
  for (const [,name,id] of select.matchAll(/\b(?:var|let|const)\s+(\w+)\s*=\s*GetInputConstructorValue\(\s*["'](\w+)["']\s*,\s*loader\s*\)/g)) {
    const field=fields.get(id);
    if (field?.type!=='constr') return;
    if (required.has(name)) field.required=true;
    vars.set(name,field);
  }
  for (const [,name,id] of select.matchAll(/\b(?:var|let|const)\s+(\w+)\s*=\s*this\.\$el\.find\(["']#(\w+)["']\)\.val\(\)\.toUpperCase\(\)/g)) {
    if (fields.get(id)?.type!=='var') return;
    vars.set(name,fields.get(id));
  }
  for (const [,name,id] of select.matchAll(/\b(?:var|let|const)\s+(\w+)\s*=\s*\$\(["']#(\w+)["']\)\.is\(["']:checked["']\)/g)) {
    if (fields.get(id)?.type!=='check') return;
    vars.set(name,fields.get(id));
  }
  const args=/_\.template\(\$\(["']#(\w+)["']\)\.html\(\)\)\(\s*\{([\s\S]*?)\}\s*\)/.exec(select);
  if (!args || args[1]!==template) return;
  const result=new Map();
  for (const line of args[2].split(',')) {
    if (!line.trim()) continue;
    const pair=/^\s*["']?(\w+)["']?\s*:\s*(.*?)\s*$/.exec(line);
    if (!pair || result.has(pair[1])) return;
    const expr=pair[2].replace(/^(Key[1-3])\["original"\]\.length \? \1\["updated"\] : null$/,'$1["updated"]');
    const input=/^(\w+)\[['"]updated['"]\]$/.exec(expr)?.[1];
    const variable=/^["']VAR_["']\s*\+\s*(\w+)$/.exec(expr)?.[1] ||
      /^\x60VAR_\$\{(\w+)\}\x60$/.exec(expr)?.[1];
    const field=vars.get(input || variable || expr);
    if (field?.type!==(input?'constr':variable?'var':'check')) return;
    result.set(pair[1],field.id);
  }
  return result;
}

function render(source,fields,args) {
  const used=new Set();
  // BAS chooses these options when generating code. The running project
  // needs the same options bound at the instant a worker visits its block.
  source=source.replace(/<%\s*var u1 = (path|string|item)1[\s\S]+?\n%>/,
    (_,key)=>'[<%= '+key+'1 %>,<%= '+key+'2 %>,<%= '+key+'3 %>]'+
      '.filter(function(x){return x !== ""}).map(function(x){return _avoid_nil(x)})'+
      '.concat(_to_arr(_avoid_nilb(<%= '+key+'s_list %>, [])))');
  source=source.replace(/<% if\(spaces\)\{ %>_STR_WHITESPACE \+ <% }%>/g,
    '(<%= spaces %> ? _STR_WHITESPACE : "") + ')
    .replace(/"((?:<% if\((?:breaks|tabs)\)\{ %>[^<]+<% }%>)+)"/g,(_,s)=>
      Array.from(s.matchAll(/<% if\((breaks|tabs)\)\{ %>([^<]+)<% }%>/g),
        m=>'(<%= '+m[1]+' %> ? "'+m[2]+'" : "")').join(' + '))
    .replace(/<% if\((characters\w*)!=='""'\)\{ %> \+ <%= \1 %><% }%>/g,' + <%= $1 %>')
    .replace(/<%= all \|\| (left|right) %>/g,'(<%= all %> || <%= $1 %>)');
  source=source.replace(/<% if \((key[1-3]) != null\) \{ %>([\s\S]*?)<% } %>/g,(_,k,body)=>
    'if (<%= '+k+' %> !== "" && !/^(?:__proto__|constructor|prototype)$/.test(<%= '+k+' %>)) {'+body+'}');
  // Optional trailing parameters use undefined for an empty BAS control.
  // This preserves zero, a valid index (including the end index of a slice).
  let code=source.replace(/<%\s*if\((\w+)!=='""'\)\{\s*%>,<%=\s*\1\s*%><%\s*}\s*%>/g,
    (_,k)=>',(<%= '+k+' %> === "" ? void 0 : <%= '+k+' %>)');
  code=code.replace(/<%\s*if\(remove\)\{\s*%>([\s\S]*?)<%\s*}\s*%>/g,
    (_,body)=>'if (<%= remove %>) {\n'+body+'\n}');
  // Timezone getters outlive the worker step. Capture the value immediately.
  code=code.replace('function(){return parseInt(<%= timezone %>)}',
    '(function(zone){return function(){return parseInt(zone)}})(<%= timezone %>)');
  code=code.replace(/<%=\s*(\w+)\s*%>/g,(token,key)=>{
    const id=args.get(key);
    if (!id) return token;
    used.add(id);
    return '{{'+id+'}}';
  });
  if (used.size!==fields.size || /<%|%>|\)!/.test(code)) return;
  return code;
}

// BAS's JPath also supports executable filter expressions. Workers accept
// plain property paths, indices, and wildcards only, checked after resolution.
const pathGuard=String.raw`(function(p){
  if (typeof p !== "string" || !/^[a-zA-Z0-9_.$*\[\]-]+$/.test(p) ||
      /(?:__proto__|prototype|constructor)/i.test(p)) throw Error("Invalid JSON path");
  return p;
})({{Path}})`;

async function extract(dir,module,action) {
  if (!/^\w+$/.test(action.name) || action.code?.length!==1) return;
  if (module==='URL' && action.name!=='parse_ua') return;
  if (module==='ImageProcessing' && !/^imageprocessing(?:getpixel|getsize|find|getdata|sub)$/.test(action.name)) return;
  const [html,select,template]=await Promise.all([action.interface,action.select,action.code[0].file].map(f=>read(dir,f)));
  const fields=controls(html);
  if (!fields?.size) return;
  const args=bindings(select,fields,action.code[0].name);
  if (!args) return;
  let code=render(template,fields,args);
  if (!code) return;
  if (module==='JSON') code=code.replaceAll('{{Path}}',()=>pathGuard);
  return {action:action.name,module,fields:Array.from(fields.values()),code};
}

// Precompiled snippets run in the native project. A modified interface,
// parameter mapping or snippet must not introduce new code into that project.
async function moduleForms(root,module) {
  const dir=join(root,'modules',module);
  try {
    if (!(await lstat(dir)).isDirectory()) return [];
    const {actions}=JSON.parse(await read(dir,'manifest.json'));
    if (!Array.isArray(actions) || actions.length>100) return [];
    const forms=(await Promise.all(actions.map(a=>extract(dir,module,a)))).filter(Boolean);
    const digest=createHash('sha256').update(JSON.stringify(forms)).digest('hex');
    return digest===approved[module] ? forms : [];
  } catch {
    // BAS installations can omit an entire module or individual form files.
    return [];
  }
}

export async function autoForms(root) {
  const sets=await Promise.all(Object.keys(approved).map(name=>moduleForms(root,name)));
  return sets.flat();
}
