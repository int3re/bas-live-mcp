import { lstat, readFile, readdir } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { runtime } from './connection.mjs';

const coreFile = 'html/actions/actions.js';
const preparedFile = 'html/scenario/index_prepared.html';
const groupNames = {
  browser:['Browser','Браузер'], network:['Network','Сеть'], logic:['Script logic','Логика скрипта'],
  httpclient:['HTTP Client','HTTP-клиент'], tools:['Tools','Инструменты'], waiters:['Waiters','Ожидание'],
  manual:['Open/close browser','Открыть/закрыть браузер'], email:['Email','Почта'],
  ai:['AI','ИИ'], favorite:['Favorites','Избранное']
};
const clean = v => typeof v === 'string' ? v.replace(/<[^<>]*>/g,' ').replace(/\s+/g,' ').trim().slice(0,160) : '';
const norm = v => clean(v).toLowerCase().replace(/ё/g,'е').replace(/[^a-zа-я0-9]+/g,'');
const identifier = s => typeof s === 'string' && /^[a-z0-9_.-]{1,140}$/i.test(s);
const unique = values => [...new Set(values)];

async function staticText(path) {
  if (!(await lstat(path)).isFile()) throw Error('Ожидался файл описания действий BAS.');
  return (await readFile(path,'utf8')).replace(/^\uFEFF/,'');
}

// Only normalize literal data in the three top-level assignments. Neither action code nor
// template expressions are evaluated. Non-data expressions are rejected by JSON.parse.
function literal(source,key) {
  const match = new RegExp('^'+key+'\\s*=\\s*(\\{[\\s\\S]*?^\\})','m').exec(source);
  if (!match) throw Error('Нет описания '+key+' в actions.js.');
  const tokens = /"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\x60(?:\\.|[^\x60\\])*\x60|\/\/[^\r\n]*|\/\*[\s\S]*?\*\/|[a-z_$][\w$]*(?=\s*:)|,(?=\s*[}\]])/gi;
  const json = match[1].replace(tokens,part => {
    if (part.startsWith('"')) return part;
    if (part[0] === '/' || part === ',') return '';
    return JSON.stringify(part[0] === "'" || part[0] === '\x60' ? part.slice(1,-1) : part);
  });
  return parse(json,key);
}

function parse(json,label) {
  try {
    const obj = JSON.parse(json);
    if (obj && typeof obj === 'object' && !Array.isArray(obj)) return obj;
  } catch { /* Parser messages can carry raw data from the file. */ }
  throw Error('Не удалось прочитать статический каталог BAS ('+label+').');
}

function preparedActions(html) {
  const marker = '_A = $.extend(_A,';
  const begin = html.indexOf(marker);
  const end = html.indexOf(');_G = $.extend(_G,',begin);
  if (begin < 0 || end < 0) throw Error('Не найден каталог модулей в собранном редакторе BAS.');
  return parse(html.slice(begin+marker.length,end),'prepared');
}

function fieldIds(templates) {
  const fields = new Set();
  for (const template of templates) {
    if (typeof template !== 'string') continue;
    for (const match of template.matchAll(/<prop\b[^<>]*?\bname\s*=\s*['"]([\w.-]+)['"]|\{\{\s*([\w.-]+)\s*\}\}/gi)) {
      const field = match[1] || match[2];
      if (identifier(field)) fields.add(field);
    }
  }
  return [...fields];
}

async function manifests(root) {
  const dirs = (await readdir(join(root,'modules'),{withFileTypes:true}))
    .filter(d=>d.isDirectory() && identifier(d.name));
  const records = await Promise.all(dirs.map(async d=>{
    const file = 'modules/'+d.name+'/manifest.json';
    try { return {folder:d.name,file,data:parse(await staticText(join(root,file)),file)}; }
    catch(e) { if (e.code !== 'ENOENT') throw e; return null; }
  }));
  return records.filter(Boolean);
}

function moduleFiles(manifest,action) {
  const file = value => {
    const path = typeof value === 'string' ? value.replaceAll('\\','/') : '';
    if (!/^(?:[\w-]+\/)*[\w.-]+\.js$/i.test(path)) return undefined;
    return 'modules/'+manifest.folder+'/'+path;
  };
  const code = Array.isArray(action.code) ? action.code.map(x=>file(x.file)).filter(Boolean) : [];
  return {manifest:manifest.file,interface:file(action.interface),select:file(action.select),code};
}

async function inventory(root) {
  const [actions,html,modules] = await Promise.all([
    staticText(join(root,coreFile)),staticText(join(root,preparedFile)),manifests(root)
  ]);
  const core = literal(actions,'_A'), groups = literal(actions,'_G'), labels = literal(actions,'_AL');
  const prepared = preparedActions(html);
  const byId = new Map();
  for (const manifest of modules) {
    for (const action of manifest.data.actions || []) {
      if (identifier(action.name)) byId.set(action.name,{manifest,action});
    }
  }
  const ids = unique([...Object.keys(core),...Object.keys(prepared),...byId.keys()]).filter(identifier);
  const categories = new Map();
  const rows = ids.map(id=>{
    const builtin = Object.hasOwn(core,id), inPrepared = Object.hasOwn(prepared,id);
    const base = builtin ? core[id] : {};
    const live = inPrepared ? prepared[id] : {};
    const {manifest,action} = byId.get(id) || {};
    const category = clean(live.group || base.group || manifest?.folder || base.class) || 'other';
    const module = manifest?.folder || (inPrepared ? category : 'BAS');
    const group = Object.hasOwn(groups,category) ? groupNames[category] : null;
    const categoryEn = clean(manifest?.data.description_small?.en || group?.[0]) || category;
    const categoryRu = clean(manifest?.data.description_small?.ru || group?.[1]) || categoryEn;
    if (!categories.has(category)) categories.set(category,{id:category,en:categoryEn,ru:categoryRu,count:0});
    categories.get(category).count++;
    const label = clean(live.name);
    const enLabel = clean(action?.description?.en || base.name || (!/[а-яё]/i.test(label) && label));
    const en = enLabel || id.split('_').at(-1).replace(/([a-z])([A-Z])/g,'$1 $2');
    const ruLabel = clean(action?.description?.ru || labels[base.name]?.ru || labels[base.description]?.ru || label);
    const ru = ruLabel || en;
    const fields = fieldIds([live.template,action?.template,base.template]);
    const row = {id,category,module,en,ru,fields,builtin,inPrepared,inManifest:!!manifest,
      available:builtin || inPrepared,manifestOnly:!!manifest && !builtin && !inPrepared};
    const files = manifest ? moduleFiles(manifest,action) : {};
    if (builtin) files.builtin = coreFile;
    if (inPrepared) files.prepared = preparedFile;
    const search = [id,en,ru,category,module,categoryEn,categoryRu,base.name,base.description,labels[base.description]?.ru]
      .map(norm).filter(Boolean);
    return {row,files,search,categoryNames:[category,module,categoryEn,categoryRu].map(norm),
      derivedLabels:[...(!enLabel ? ['en'] : []),...(!ruLabel ? ['ru'] : [])]};
  });
  const count = field => rows.filter(item=>item.row[field]).length;
  const counts = {builtin:count('builtin'),inPrepared:count('inPrepared'),inManifest:count('inManifest'),
    available:count('available'),manifestOnly:count('manifestOnly'),modules:modules.length,
    builtinAndPrepared:rows.filter(({row:r})=>r.builtin && r.inPrepared).length,
    preparedOnly:rows.filter(({row:r})=>r.inPrepared && !r.builtin && !r.inManifest).length};
  return {rows,counts,categories:[...categories.values()].sort((a,b)=>a.id.localeCompare(b.id,'en'))};
}

// Only cache the ID lists used for offline Agent lookups. The live editor
// remains authoritative about modules available in a specific project.
let idCache;
export async function nativeIds() {
  const root=await runtime();
  if (!idCache || idCache.root!==root || idCache.expires<=Date.now()) {
    const value=inventory(root).then(({rows})=>Object.freeze({
      all:Object.freeze(rows.map(({row})=>row.id)),
        modules:Object.freeze(Object.fromEntries(rows.map(({row})=>[row.id,row.module]))),
      available:Object.freeze(rows.filter(({row})=>row.available).map(({row})=>row.id))
    }));
    idCache={root,value,expires:Date.now()+30000};
  }
  return idCache.value;
}

// Availability means inclusion in the installed editor inventory. A project may disable modules.
export async function nativeCatalog({query='',category='',name='',offset=0,limit=30}={}) {
  if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(limit) || limit < 1 || limit > 100)
    throw Error('Укажите offset от 0 и limit от 1 до 100.');
  const root = await runtime();
  const index = await inventory(root);
  const term = norm(query);
  const words = clean(query).split(/\s+/).map(norm).filter(Boolean);
  const filter = norm(category);
  const flags = new Map([['builtin','builtin'],['prepared','inPrepared'],['inprepared','inPrepared'],
    ['available','available'],['manifest','inManifest'],['inmanifest','inManifest'],['manifestonly','manifestOnly']]);
  function rank(item) {
    if (!term) return 0;
    if (item.search[0] === term) return 0;
    if (item.search.slice(1,3).includes(term)) return 1;
    if (item.search.slice(0,3).some(s=>s.startsWith(term))) return 2;
    return 3;
  }
  const exact = clean(name).toLowerCase();
  const matches = index.rows.filter(item=>{
    if (exact) return item.row.id.toLowerCase() === exact;
    if (filter && filter !== 'all') {
      if (flags.has(filter) ? !item.row[flags.get(filter)] : !item.categoryNames.includes(filter)) return false;
    }
    return words.every(word=>item.search.some(value=>value.includes(word)));
  }).sort((a,b)=>rank(a)-rank(b) || a.row.id.localeCompare(b.row.id,'en'));
  const end=offset+limit;
  const out = {runtime:basename(root),total:index.rows.length,counts:index.counts,categories:index.categories,
    matched:matches.length,offset,limit,nextOffset:end<matches.length ? end : null,
    rows:matches.slice(offset,end).map(item=>item.row)};
  if (exact) {
    const entry = matches[0];
    out.action = entry ? {...entry.row,files:entry.files,derivedLabels:entry.derivedLabels} : null;
  }
  return out;
}
