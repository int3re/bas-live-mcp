// Read-only discovery. Presence in this map is never permission to execute a
// block. The map contains no code, user projects, defaults or option values.
import {lstat,readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {nativeCatalog} from './native-catalog.mjs';
import {runtime} from './connection.mjs';

const publicModules=new Set([
  'Archive','Checksum','Database','DateTime','Excel','FileSystem','FunctionAsyncCall',
  'ImageProcessing','JSON','List','Path','QRCode','RegularExpression','Resources',
  'ScriptStats','String','ThreadSync','URL','Xpath'
]);
// Default closed for actions from newly installed modules and for BAS core
// operations involving code, identities, headers, sessions or authentication.
const publicCore=new Set((
  'addtab attr check clear click clickelement closetab coordinates drag dragelement drop dropelement '+
  'exist focus getbrowserversionlist getcurrentbrowserversion html length linkurl load loopelement '+
  'mousesettings move moveandclick moveandclickelement moveelement navigateback renderscreen resize '+
  'screen screenshot scroll selecttab set set_attr set_integer set_random style tabinfo text timeout touch '+
  'type typeelement url waitelement xml allowdownloads allowpopups getrulestats getstatus isloaded '+
  'restrictdownloads restrictpopups break continue die fail for foreach getfunctionparameter globalset '+
  'goto if ignoreerrors incglobalvariable incvariable label return setvariable success while clearlog log '+
  'parseline randomint result closebrowser openbrowser httpclientcontent httpclientfailonerror '+
  'httpclientgeterrorstring httpclientiserror httpclientstatus httpclienturl httpclientxpathcount '+
  'httpclientxpathexists httpclientxpathtext httpclientxpathtextlist httpclientxpathxml '+
  'httpclientxpathxmllist sleep waitcontent waitcss waitfiledownload waitfullload waitload waiturl'
).split(' '));
const privateIds=new Set(['Checksum_RSAEncrypt','get_system_path','template','asyncfunction_call',
  'parse_url','generate_url','change_url','parse_ua','GetResouceLocation']);
const sensitive=/password|passwd|passphrase|secret|credential|(?:api|access|private|auth)[_-]?key|token|username|login|cookie|captcha|proxy|fingerprint|authorization|session|javascript|shell|command|otp|2fa|bearer|headers?/i;
const namePattern=/^[A-Za-z_][\w.-]{0,127}$/;
function showFields(row) {
  if (sensitive.test(row.id) || privateIds.has(row.id)) return false;
  return row.module==='BAS' ? publicCore.has(row.id) : publicModules.has(row.module);
}

const constructors=new Map(Object.entries({
  input_constructor:'constr',variable_constructor:'var',resource_constructor:'var',
  checkbox:'check',radio:'check',combobox:'select',combobox_stretch:'select',filter:'filter'
}));
const nested=new Set(['mouseclicksettings','movefields','scrollparamsfields','targetfields','network_filters']);
const preserved=new Set(['constr','var','check','text','select','filter']);
function fieldsFor(html,templates) {
  const fields=new Map();
  let hide=false;
  function add(id,type) {
    if (!namePattern.test(id) || ['constructor','prototype','__proto__'].includes(id)) return;
    if ((sensitive.test(id) && id!=='logInterval') || id==='Code') hide=true;
    if (!fields.has(id)) fields.set(id,{id,type});
  }
  function visit(source,depth) {
    if (!source || depth>2) return;
    // The JSON object editor declares three identical static pairs.
    source=source.replace(/<% for \(let i = 1; i <= 3; \+\+i \) \{ %>([\s\S]+?)<% } %>/g,(_,body)=>
      [1,2,3].map(n=>body.replace(/\x60(Key|Value)\$\{i\}\x60/g,'"$1'+n+'"')).join('\n'));
    const controls=/\$\(['"]#([\w-]+)['"]\)\.html\(\)\)\((?:\s*\{([\s\S]*?)\}\s*)?\)\s*%>|<[\w-]+\b[^<>]*\bdata-preserve-id\s*=\s*['"][\w.-]+['"][^<>]*>/gi;
    for (const [markup,name,options] of source.matchAll(controls)) {
      if (!name) {
        const type=/\bdata-preserve-type\s*=\s*['"](\w+)['"]/.exec(markup)?.[1];
        const id=/\bdata-preserve-id\s*=\s*['"]([\w.-]+)['"]/.exec(markup)?.[1];
        if (id && preserved.has(type)) add(id,type);
      } else if (name==='path') add('Selector','selector');
      else if (nested.has(name)) visit(templates.get(name),depth+1);
      else if (constructors.has(name) && options && !/\bdont_preserve\s*:\s*true/.test(options)) {
        const id=/\bid\s*:\s*["']([\w.-]+)["'](?=\s*(?:,|$))/.exec(options)?.[1];
        if (id) add(id,constructors.get(name));
      }
    }
  }
  visit(html,0);
  return hide ? [] : [...fields.values()];
}

async function staticFile(path,limit=2*1024*1024) {
  const stat=await lstat(path);
  if (!stat.isFile() || stat.size>limit) return '';
  return (await readFile(path,'utf8')).replace(/^\uFEFF/,'');
}

async function markup(root,rows) {
  const templates=new Map();
  const wanted=new Set([...nested,...rows.map(r=>r.id)]);
  const html=await staticFile(join(root,'html','toolbox','index_prepared.html'),16*1024*1024)
    .catch(()=> '');
  for (const [,name,body] of html.matchAll(/<script\s+type="text\/template"\s+id="(\w+)"\s*>([\s\S]*?)<\/script>/gi)) {
    if (wanted.has(name)) templates.set(name,templates.has(name)?'':body);
  }
  // Disabled native modules have manifest forms but no registered toolbox
  // templates. Only read their literal interface filenames, never select/code.
  const missing=new Map(rows.filter(r=>r.inManifest && !templates.has(r.id)).map(r=>[r.id,r.module]));
  await Promise.all([...new Set(missing.values())].map(async module=>{
    const dir=join(root,'modules',module);
    try {
      if (!(await lstat(dir)).isDirectory()) return;
      const {actions}=JSON.parse(await staticFile(join(dir,'manifest.json')));
      if (!Array.isArray(actions)) return;
      for (const a of actions) {
        if (missing.get(a?.name)!==module || typeof a.interface!=='string' || !/^[\w.-]+\.js$/.test(a.interface)) continue;
        const form=await staticFile(join(dir,a.interface)).catch(()=> '');
        templates.set(a.name,templates.has(a.name)?'':form);
      }
    } catch { /* Missing metadata does not remove a catalog entry. */ }
  }));
  return templates;
}

async function inventory(root) {
  const rows=[];
  let offset=0;
  do {
    const page=await nativeCatalog({offset,limit:100});
    rows.push(...page.rows);
    offset=page.nextOffset;
  } while (offset!==null);
  const templates=await markup(root,rows.filter(showFields));
  return rows.map(row=>{
    const {id,module,ru,en,category,available:registered}=row;
    const fields=showFields(row)?fieldsFor(templates.get(id),templates):[];
    return [id,Object.freeze({id,module,ru,en,category,registered,fields:Object.freeze(fields.map(Object.freeze))})];
  });
}
let cache;
export async function workerInventory() {
  const root=await runtime();
  if (!cache || cache.root!==root || cache.until<=Date.now()) {
    const value=inventory(root);
    cache={root,value,until:Date.now()+30000};
    value.catch(()=>{if (cache?.value===value) cache=undefined;});
  }
  return new Map(await cache.value);
}
