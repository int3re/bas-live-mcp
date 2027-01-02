import {createHash,randomUUID} from 'node:crypto';
import {readFile,mkdir,writeFile,lstat,realpath} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {xmlFile,instrument,runtimeHome} from './runtime-project.mjs';
import {workerBridge} from './worker-bridge.mjs';
import {canDraft as knownDraft,draftCatalog,draftSchema,readDraft,maxWorkerChanges} from './worker-drafts.mjs';
import {workerInventory} from './worker-inventory.mjs';
import {bodyActionsFor,loopExits} from './worker-controls.mjs';
import {jumpFields} from './worker-jumps.mjs';
import {taskActions} from './worker-tasks.mjs';
import {workerForms,compileWorkerBlock,runWorkerBlock} from './worker-forms.mjs';
import {networkForms,compileNetworkBlock,runNetworkBlock} from './worker-network.mjs';
import {parseWorkerXml,prepareWorkerXml} from './worker-xml.mjs';
import {resolveNativeName} from './native-aliases.mjs';
import {scrub} from './http-analysis.mjs';
import {installed,projectTemplates,templateSource,templateAllowed,liveHeader,projectFormsForModules,projectFunctionForms,projectCalls} from './worker-templates.mjs';

const forms=[...workerForms,...networkForms];
const names=forms.map(f=>f.action);
const sha=text=>createHash('sha256').update(text).digest('hex');
const posix=s=>s.replaceAll('\\','/');
const marker=/\/\*BAS_MCP_RUNTIME_V1:([a-f0-9]{32})\*\//;
export const nativeName=name=>resolveNativeName(name,names);
export const compile=(action,fields,dat)=>networkForms.some(f=>f.action===action) ?
  compileNetworkBlock(action,fields,dat) : compileWorkerBlock(action,fields,dat);
export const visible=s=>typeof s==='string' ? scrub(s.slice(0,4096)) : s;
export function workerSchema({action}={}) {
  if (!action) return {count:names.length,actions:names};
  const form=forms.find(f=>f.action===nativeName(action));
  if (!form) throw Error('Нет такой формы потока. Получите список через bas_worker_schema.');
  return {...form,mode:'runtime'};
}
export function getTemplate(meta,action,template) {
  const choices=(meta.templates || []).filter(t=>t.action===action);
  if (template) {
    const form=choices.find(t=>t.key===template);
    if (!form) throw Error('Нет такого шаблона для этого действия в данной сборке.');
    return form;
  }
  if (names.includes(action)) return null;
  const auto=choices.find(t=>t.key.startsWith('a'));
  if (auto) return auto;
  if (choices.length!==1) throw Error('Выберите template из bas_worker_schema с project и action.');
  return choices[0];
}
export async function catalogSchema({project,action,template,view='summary',query='',offset=0,limit=30}={}) {
  const {ids,forms:auto,optional}=await installed();
  const scoped=new Set([...projectCalls,'return',...[...auto,...optional].filter(t=>t.fields.some(f=>f.demoTable)).map(t=>t.action)]);
  const defaults=auto.filter(t=>!scoped.has(t.action));
  const meta=project ? (await context(project,false)).meta :
    {templates:defaults,forms:[...new Set([...names,...defaults.map(f=>f.action)])]};
  const available=meta.forms;
  const all=[...new Set([...ids.all,...available])];
  const layouts=project?draftCatalog(meta):new Set(all.filter(knownDraft));
  const canDraft=id=>layouts.has(id);
  const ready=new Set(available),registered=new Set(ids.available);
  const optionalIds=new Set([...optional,...auto.filter(t=>t.requiresModule)].map(t=>t.action));
  const parents=new Map([...Object.keys(loopExits),...Object.keys(jumpFields)].map(id=>[id,
    [...new Set((meta.templates||[]).filter(f=>f.loopExits && bodyActionsFor(f).includes(id)).map(f=>f.action))]]));
  const nested=id=>!!parents.get(id)?.length;
  const status=id=>ready.has(id)?'ready':nested(id)?'bodyOnly':scoped.has(id)?'projectRequired':
    optionalIds.has(id)?'moduleRequired':!templateAllowed(id,ids.modules[id])?'unavailable':
    !registered.has(id)?'moduleRequired':'libraryRequired';
  const moduleForms=all.filter(id=>status(id)==='moduleRequired' && optionalIds.has(id));
  if (view==='catalog' || query) {
    if (action || template) throw Error('Для одного действия укажите action без поиска и view=catalog.');
    if (!Number.isSafeInteger(offset) || offset<0 || !Number.isSafeInteger(limit) || limit<1 || limit>100)
      throw Error('Укажите offset от 0 и limit от 1 до 100.');
    const inventory=await workerInventory();
    const words=query.toLowerCase().split(/\s+/).filter(Boolean);
    const matches=all.map(id=>{
      const {fields:declaredFields=[],...info}=inventory.get(id) || {id,module:ids.modules[id],registered:false};
      return {...info,canDraft:canDraft(id),status:status(id),ready:ready.has(id),moduleForm:optionalIds.has(id),declaredFields,
        ...(nested(id)?{allowedParents:parents.get(id)}:{})};
    }).filter(row=>{
      if (!words.length) return true;
      const text=[row.id,row.ru,row.en,row.category,row.module,...row.declaredFields.map(f=>f.id)].join(' ').toLowerCase();
      return words.every(w=>text.includes(w));
    });
    return {catalogCount:all.length,count:ready.size,matched:matches.length,offset,limit,
      nextOffset:offset+limit<matches.length?offset+limit:null,rows:matches.slice(offset,offset+limit),
      next:'declaredFields — справка из интерфейса. Передавайте только поля fields, полученные по action с ready=true для этого project.'};
  }
  if (!action) {
    if (template) throw Error('Укажите action для выбора шаблона.');
    const groups={libraryRequired:[],moduleRequired:[],projectRequired:[],bodyOnly:[],unavailable:[]};
    for (const id of all) if (!ready.has(id)) groups[status(id)].push(id);
    return {drafts:{...draftSchema,count:all.filter(canDraft).length},count:available.length,actions:available,catalogCount:all.length,...groups,moduleForms,
      maxChanges:project?meta.maxChanges:maxWorkerChanges,domSource:project && meta.dom?'cdp':'native',
      next:'Для поиска укажите view=catalog. Проверяйте action с project. Действия bodyOnly добавляйте через body цикла. Для projectRequired нужна совместимая функция или учебная таблица проекта. Для libraryRequired нужен образец в самом проекте или библиотеке. В moduleForms перечислены встроенные формы для дополнительных модулей.'};
  }
  const id=resolveNativeName(action,all);
  if (!id) throw Error('Неизвестный идентификатор BAS. Проверьте bas_catalog с kind=native.');
  const module=ids.modules[id];
  if (!ready.has(id)) {
    const row=(await workerInventory()).get(id);
    return {action:id,module,canDraft:canDraft(id),ready:false,status:status(id),moduleForm:optionalIds.has(id),
      ...(taskActions.includes(id)?{next:'Нужны проверенные функции без параметров и штатный вызов _call(_on_start, null)! перед Main. Сохраните исходник в BAS и подготовьте новую копию.'}:{}),
      ...(module==='Clipboard' && optionalIds.has(id)?{
        next:'Только на отдельном тестовом рабочем столе. Для подготовки укажите localClipboard:true. Запись заменяет содержимое общего буфера Windows.'
      }:{}),
      ...(module==='MailDeprecated' && optionalIds.has(id)?{
        next:'Включите MailDeprecated и InMail в исходном проекте, для тестовых писем также SmtpClient. Подготовьте копию с localMail:true и пересоберите EXE.'
      }:{}),
      ...(nested(id)?{allowedParents:parents.get(id),next:Object.hasOwn(jumpFields,id)?
        'Внутри одного body укажите goto с LabelName и ниже label с тем же Label. Для правки обновите body целиком.':
        'Добавьте в body цикла из allowedParents. Для правки обновите body этого цикла.'}:{}),
      registered:registered.has(id),declaredFields:row?.fields || [],
      fields:nested(id) && Object.hasOwn(jumpFields,id)?[jumpFields[id]]:[]};
  }
  const choices=(meta.templates || []).filter(t=>t.action===id);
  const templates=choices.map(t=>({template:t.key,origin:({a:'installed',p:'project',l:'library'})[t.key[0]],
    ...(t.fields.some(f=>f.acquireResource)?{acquireResource:true}:{}),
    sourceId:t.sourceId,container:!!t.container,bodyRequired:!!t.body,updateOnly:!!t.updateOnly,fieldIds:t.fields.map(f=>f.id)}));
  if (!template && !names.includes(id) && choices.length>1 && !choices.some(t=>t.key.startsWith('a')))
    return {action:id,module,canDraft:canDraft(id),ready:true,status:'chooseTemplate',templates};
  const selected=getTemplate(meta,id,template);
  return {action:id,module,canDraft:canDraft(id),ready:true,mode:'runtime',template:selected?.key,updateOnly:!!selected?.updateOnly,templates,
    ...(selected?.taskDispatch?{scope:'Только проверенные функции без аргументов. Дочерние задачи выполняют исходную функцию и не наследуют план родителя. Остановить можно только свою активную задачу по ID.'}:{}),
    ...(selected?.localClipboard?{scope:'Общий буфер Windows. Запись заменяет его содержимое тестовой строкой. Чтение доступно один раз после записи в этом потоке при точном совпадении образца.'}:{}),
    ...(selected?.localRule?{scope:'Одно срабатывание для точного URL локального стенда 127.0.0.1:18126. Поле newValue выбирает имя теста.'}:{}),
    ...(selected?.regional?{scope:id==='timezones_ip_info'?'Только локальная база BAS и IPv4 без порта.':'Только на тестовой странице http(s)://127.0.0.1/. Источник данных по IP — локальная база BAS.'}:{}),
    ...(id==='user_notification_web_interface_eval' && selected?.fields.some(f=>f.metricIndex)?{
      scope:'Только готовые метки производительности в веб-интерфейсе BAS. Для отображения метки нужен активный веб-интерфейс.'
    }:{}),
    ...(selected?.localAI?{scope:'Локальный текстовый чат через Ollama. Сначала AiConfig для свободного клиента, затем AiChat без вложений, инструментов и истории.'}:{}),
    ...(selected?.localMail && module==='MailDeprecated'?{
      scope:'Форма MailDeprecated через InMail. Только тестовый ящик текущего потока на 127.0.0.1. Ищите последнее письмо smtp_send_mail по его Subject. Для emailremove нужен UIDPLUS и одно письмо в папке.'
    }:{}),
    ...(id==='browsersettings' && selected?.fields.length===1 && selected.fields[0].id==='MaxFPS'?{
      scope:'Только ограничение частоты кадров браузера потока.'
    }:{}),
    ...(selected?.endAction?{placement:selected.updateOnly?'messageOnly':'afterLastMain',
      ...(meta.lastMainId?{lastMainId:meta.lastMainId}:{})}:{}),
    ...(selected?.body ? {bodyRequired:true,bodyActions:bodyActionsFor(selected),maxChildren:32,maxLiveIterations:1000} : {}),
    fields:(selected || workerSchema({action:id})).fields.map(f=>({...f,data:visible(f.data)}))};
}
export function identify(rows) {
  const editable=[];
  for (const r of rows) {
    if (!r.dat || (r.metadata?.e && !r.code) || r.container || !names.includes(r.action)) continue;
    try {
      compile(r.action,{},r.dat);
      editable.push(r.id);
    } catch { /* Nonstandard controls can still anchor insertions. */ }
  }
  return editable;
}
export function features(text,templates=[]) {
  const modules=new Set(['datetime','string','scriptstats','list',...templates.map(f=>f.module?.toLowerCase())]);
  return text.replace(/<UnusedModules>([^<]*)<\/UnusedModules>/,(_,s)=>
    '<UnusedModules>'+s.split(';').filter(v=>!modules.has(v.trim().toLowerCase())).join(';')+'</UnusedModules>');
}
function installSource(lastId,templates,stamp,domSource) {
  // Adjacent ")" and "!" are an async call in BAS, even for JS inequality.
  const source=fn=>fn.toString().replaceAll(')!',') !');
  return 'function(root,worker,thread,pid){('+source(workerBridge)+')(root,worker,thread,pid,'+
    lastId+','+source(runWorkerBlock)+','+source(runNetworkBlock)+');\n/*BAS_MCP_FORMS:'+stamp+'*/\n'+templateSource(templates,domSource)+'\n}';
}
export async function prepareWorker(project,library,preview=false,localMail=false,localClipboard=false,domSource='native') {
  if (!['native','cdp'].includes(domSource)) throw Error('Укажите native или cdp для чтения DOM.');
  const {path,text}=await xmlFile(project);
  if (marker.test(text)) throw Error('Подготовьте исходный XML без установленных обработчиков.');
  const rows=parseWorkerXml(text);
  if (!rows.length) throw Error('В XML нет блоков BAS с ID.');
  const inventory=await installed();
  const {ids}=inventory,local=await projectFunctionForms(text,rows);
  const auto=[...projectFormsForModules(text,inventory,localMail,localClipboard),...local.filter(t=>!t.updateOnly)];
  const direct=new Set(identify(rows));
  const projectForms=[...projectTemplates(rows,'p',ids,auto).filter(t=>!direct.has(t.sourceId)),...local.filter(t=>t.updateOnly)];
  let palette=[];
  if (library) {
    const xml=await xmlFile(library);
    if (marker.test(xml.text) || xml.path.toLowerCase()===path.toLowerCase()) throw Error('Нужен отдельный исходный XML библиотеки.');
    palette=projectTemplates(parseWorkerXml(xml.text),'l',ids,auto);
    if (!palette.length) throw Error('В XML библиотеки нет пригодных нативных шаблонов.');
  }
  const templates=[...auto.filter(t=>!names.includes(t.action) || t.fields.some(f=>f.acquireResource)),...projectForms,...palette];
  const headers=new Map(projectForms.filter(t=>t.container && t.fields.length).map(t=>[t.sourceId,liveHeader(t)]));
  const editable=[...direct,...projectForms.filter(t=>!t.container || headers.has(t.sourceId)).map(t=>t.sourceId)];
  const supported=[...new Set([...names,...templates.map(t=>t.action)])];
  const domBlocks=projectForms.filter(t=>t.dom && !t.container).length;
  const stamp=sha(JSON.stringify(templates));
  const key=randomUUID().replaceAll('-','');
  const prepared=path.slice(0,-4)+'.mcp-workers-'+key.slice(0,10)+'.xml';
  const lastId=rows.filter(r=>!r.parentId && !r.functionId).at(-1)?.id || 0;
  const staged=prepareWorkerXml(text,editable.filter(id=>!headers.has(id)),headers);
  const output=instrument(features(staged,templates),key,installSource(lastId,templates,stamp,domSource));
  if (preview) {
    const editableSet=new Set(editable);
    const typeIds=new Set([...direct,...projectForms.filter(t=>t.fields.length && editableSet.has(t.sourceId)).map(t=>t.sourceId)]);
    const typed=typeIds.size;
    // Report capabilities only, without the project's messages, arguments or variable values.
    const byAction=new Map();
    for (const row of rows) {
      const action=ids.all.includes(row.action)?row.action:'other';
      if (!byAction.has(action)) byAction.set(action,{action,total:0,typed:0,variantsOnly:0,anchorsOnly:0});
      const summary=byAction.get(action);
      summary.total++;
      summary[typeIds.has(row.id)?'typed':editableSet.has(row.id)?'variantsOnly':'anchorsOnly']++;
    }
    return {preview:true,original:posix(path),blocks:rows.length,forms:supported.length,typed,domBlocks,domSource,
      variantsOnly:editable.length-typed,anchorsOnly:rows.length-editable.length,
      byAction:[...byAction.values()],
      libraryTemplates:palette.length,templates:templates.length,bytes:Buffer.byteLength(output),
      next:'Проверена сохранённая версия XML. Файлы не создавались. Для создания копии повторите без preview.'};
  }
  const root=join(runtimeHome,key);
  await mkdir(runtimeHome,{recursive:true});
  await mkdir(root);
  const meta={format:2,source:path,input:sha(text),output:sha(output),editable,forms:supported,templates,
    lastMainId:lastId,dom:domSource==='cdp' && templates.some(t=>t.dom),maxChanges:maxWorkerChanges,
    draftIds:ids.all.filter(knownDraft)};
  await writeFile(join(root,'project.json'),JSON.stringify(meta),{flag:'wx'});
  await writeFile(prepared,output,{flag:'wx'});
  return {project:posix(prepared),original:posix(path),mode:'runtime',blocks:rows.length,domBlocks,domSource,
    editable:editable.length,forms:supported.length,templates:templates.length,libraryTemplates:palette.length,traffic:true,maxChanges:meta.maxChanges,
    next:'Запустите копию через «Запуск» BAS или соберите её для этого компьютера. Получите worker и revision в bas_worker_status.'};
}
export async function context(project,withSource=true) {
  const {path,text}=await xmlFile(project);
  const key=marker.exec(text)?.[1];
  if (!key) throw Error('Нужна локальная копия от bas_worker_prepare.');
  const root=join(runtimeHome,key);
  const info=join(root,'project.json');
  let meta;
  try {
    if ((await realpath(root)).toLowerCase()!==resolve(root).toLowerCase() || (await lstat(info)).isSymbolicLink())
      throw Error();
    meta=JSON.parse(await readFile(info,'utf8'));
  } catch { throw Error('Копия не поддерживает правки потоков. Подготовьте исходник через bas_worker_prepare.'); }
  if (![1,2].includes(meta.format) || meta.output!==sha(text) || !text.includes(JSON.stringify(posix(root)+'/')) ||
      (meta.format===2 && !text.includes('/*BAS_MCP_FORMS:'+sha(JSON.stringify(meta.templates))+'*/')))
    throw Error('Подготовленный XML изменился. Укажите неизменённую копию от bas_worker_prepare.');
  // Previously prepared XML keeps its embedded reader's original limits.
  meta.maxChanges=meta.maxChanges===maxWorkerChanges && text.includes('msg.ops.length>'+maxWorkerChanges) ? maxWorkerChanges :
    meta.maxChanges===524 && text.includes('msg.ops.length>524') ? 524 : 256;
  // Early development builds included an async launch that could repeat
  // Main. Retire this variant after checking the original embedded hash.
  if (meta.forms.includes('asyncfunction_call') && !(meta.format===2 &&
      meta.templates.some(f=>f.action==='asyncfunction_call' && f.taskDispatch===true))) {
    meta.forms=meta.forms.filter(id=>id!=='asyncfunction_call');
    const retired=new Set(meta.templates.filter(f=>f.action==='asyncfunction_call').map(f=>f.sourceId));
    meta.templates=meta.templates.filter(f=>f.action!=='asyncfunction_call');
    meta.editable=meta.editable.filter(id=>!retired.has(id));
  }
  const ctx={root,project:posix(path),meta,layouts:draftCatalog(meta)};
  if (!withSource) return ctx;
  const source=await xmlFile(meta.source);
  if (sha(source.text)!==meta.input) throw Error('Исходный XML изменился после подготовки. Для этой сборки нужна исходная версия XML.');
  const rows=parseWorkerXml(source.text);
  for (const row of rows) {
    const draft=readDraft(row);
    if (draft) row.draft=draft;
  }
  const editable=new Set(meta.editable);
  return {...ctx,source,rows,editable,byId:new Map(rows.map(r=>[r.id,r]))};
}
