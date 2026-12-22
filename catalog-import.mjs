// Offline importer for the two public JSON documents used by the BAS Agent code editor.
// From bas-mcp run node catalog-import.mjs path/to/docs.json path/to/intellisense.json
// Only schema fields are imported. Never execute the downloaded declarations or examples.
import { readFile,writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';

const hash=text=>createHash('sha256').update(text).digest('hex');
const fields=p=>{
  const {name,type,optional,defaultValue,desc}=p;
  const literal=/this (?:parameter|property) must be (?:an object literal|a plain (?:number|string) literal|a literal|exactly one of:)/i.test(desc);
  return {name,type,optional,defaultValue,...(literal && {literal:true})};
};
function projectedAction(action) {
  const {name,signature,params,returns,typedefs}=action;
  if (!/^[a-zA-Z_]\w*$/.test(name) || !signature.startsWith(name+'(') || !signature.endsWith(')'))
    throw Error('Некорректная сигнатура BAS.');
  const args=signature.slice(name.length+1,-1).replace(/\.\.\.|\s/g,'').split(',').filter(Boolean);
  const inconsistent=args.join(',')!==params.map(p=>p.name).join(',');
  // The endpoint's documentation parser occasionally labels option fields and
  // date format examples as extra params, or skips an untyped argument. The
  // displayed signature and autocomplete declarations agree on the call order.
  const aliases={IfWaitForPageLoadAfterClick:'IfWaitForFullPageLoadAfterClick',
    Date:'DateTime',DateTime:'The'};
  const remaining=params.map(fields);
  const ordered=args.map(arg=>{
    let i=remaining.findIndex(p=>p.name===arg);
    if (i===-1) i=remaining.findIndex(p=>p.name===arg+'.' || p.name===aliases[arg]);
    if (i===-1) return {name:arg,type:null,optional:null,defaultValue:null};
    const [field]=remaining.splice(i,1);
    return field.name===arg ? field : {...field,name:arg,documentedAs:field.name};
  });
  return {name,signature,params:ordered,
    returns:returns ? {type:returns.type||null} : null,
    typedefs:typedefs.map(t=>({name:t.name,type:t.type,properties:t.properties.map(fields)})),
    ...(remaining.length && {additionalDocs:remaining}),
    ...(inconsistent && {parameterMismatch:true})};
}

export function buildCatalog(docs,types) {
  const source=JSON.parse(docs), intellisense=JSON.parse(types);
  if (!source.success || !intellisense.success) throw Error('Получены неполные данные Agent.');
  const modules=source.modules.map(m=>({name:m.name,actions:m.actions.map(projectedAction)}));
  const names=modules.flatMap(m=>m.actions.map(a=>a.name));
  const signatures=[...intellisense.declarations.matchAll(/^declare function (\w+)\(([^)]*)\)/gm)];
  const declared=signatures.map(m=>m[1]);
  if (!names.length || new Set(names).size!==names.length || new Set(declared).size!==names.length ||
      declared.length!==names.length || names.some(name=>!declared.includes(name)))
    throw Error('Названия функций в документации BAS и подсказках редактора расходятся.');
  const args=new Map(signatures.map(([,fn,values])=>[fn,values.split(',').map(p=>p.trim().replace(/^\.\.\./,'').split(/[?:]/)[0]).join(',')]));
  for (const a of modules.flatMap(m=>m.actions)) {
    if (args.get(a.name)!==a.params.map(p=>p.name).join(','))
      throw Error('Проверьте порядок аргументов '+a.name+' в документации и подсказках BAS.');
  }
  return {source:'https://ai.bablosoft.com:5800/docs',declarations:'https://ai.bablosoft.com:5800/intellisense',
    docsSHA256:hash(docs),declarationsSHA256:hash(types),modules};
}

if (process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  if (process.argv.length!==4) throw Error('node catalog-import.mjs docs.json intellisense.json');
  const result=buildCatalog(...await Promise.all(process.argv.slice(2).map(p=>readFile(p,'utf8'))));
  const {modules,...origin}=result;
  // One line per action keeps future schema changes reviewable.
  const text=JSON.stringify(origin).slice(0,-1)+',\n"modules":[\n'+modules.map(m=>
    '{"name":'+JSON.stringify(m.name)+',"actions":[\n'+m.actions.map(a=>JSON.stringify(a)).join(',\n')+'\n]}'
  ).join(',\n')+'\n]}\n';
  await writeFile(new URL('./catalog/actions.json',import.meta.url),text);
  console.log(modules.length,'modules,',modules.flatMap(m=>m.actions).length,'functions');
}
