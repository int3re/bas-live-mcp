import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { withClient } from './client.mjs';

const required = [
  'bas_editor_preflight','bas_task_meta_get','bas_task_meta_set','bas_function_schema_get','bas_function_schema_set',
  'bas_browser_click','bas_browser_vision','bas_selector_rank','bas_diagnose','bas_call_stack',
  'bas_editor_batch','bas_checkpoint_create','bas_rollback','bas_resource_validate','bas_network_correlate',
  'bas_threads_dashboard','bas_thread_control','bas_compile','bas_test_suite','bas_project_memory',
  'bas_context','bas_mcp_update','bas_events_subscribe','bas_dashboard',
  'bas_browser_screenshot','bas_browser_html','bas_browser_body','bas_browser_text','bas_browser_dom',
  'bas_browser_element','bas_browser_snapshot','bas_browser_console','bas_browser_response','bas_browser_frames',
  'bas_update_actions', 'bas_autosave',
  'bas_editor_preflight','bas_task_meta_get','bas_task_meta_set','bas_function_schema_get','bas_function_schema_set',
  'bas_open', 'bas_studio', 'bas_resources', 'bas_status', 'bas_dialog_action', 'bas_autopilot', 'bas_timeline', 'bas_runtime_check', 'bas_catalog', 'bas_native_schema', 'bas_native_action',
  'bas_worker_prepare', 'bas_worker_schema', 'bas_worker_status',
  'bas_worker_read', 'bas_worker_action', 'bas_worker_batch', 'bas_worker_export'
];
const runtimeOnly = process.argv.includes('--runtime-only');
const projectArg=process.argv.indexOf('--project');
let stage = 'package.json';
try {
  const {version} = JSON.parse(await readFile(new URL('./package.json', import.meta.url), 'utf8'));
  stage = 'MCP stdio';
  await withClient(async (call, client) => {
    const info = client.getServerVersion();
    console.log('MCP stdio —', info?.name, info?.version);
    if (info?.name !== 'bas-live' || info.version !== version) {
      console.error('Ожидался bas-live', version);
      process.exitCode = 1;
      return;
    }

    stage = 'resources/read';
    const guide=await client.readResource({uri:'bas://llms.txt'});
    if (!guide.contents?.[0]?.text?.includes('bas_autopilot')) throw Error('Недоступен llms.txt');
    console.log('Инструкция для агентов — bas://llms.txt');

    stage = 'tools/list';
    const tools = new Set();
    let cursor;
    do {
      const page = await client.listTools(cursor ? {cursor} : {});
      for (const {name} of page.tools) tools.add(name);
      cursor = page.nextCursor;
    } while (cursor);
    console.log('Инструментов MCP —', tools.size, [...tools].join(', '));
    const missing = required.filter(name => !tools.has(name));
    if (missing.length) {
      console.error('Отсутствуют', missing.join(', '));
      process.exitCode = 1;
      return;
    }

    stage = 'bas_catalog';
    const catalog = await call('bas_catalog', {kind:'native', name:'log'});
    if (catalog.action?.id !== 'log') throw Error();
    console.log('Нативный каталог —', catalog.total, 'доступно в редакторе BAS —', catalog.counts.available);
    stage = 'bas_worker_schema';
    const coverage = await call('bas_worker_schema');
    if (coverage.serverVersion!==version || coverage.restartRequired!==false || !Number.isInteger(coverage.serverPid))
      throw Error('Проверьте версию работающего сервера и файлов на диске.');
    console.log('PID свежего процесса MCP —',coverage.serverPid,'версия на диске —',coverage.installedVersion);
    const categories = [coverage.actions, coverage.libraryRequired, coverage.moduleRequired, coverage.projectRequired, coverage.bodyOnly, coverage.unavailable];
    if (coverage.catalogCount !== catalog.total || categories.some(c => !Array.isArray(c)) ||
        new Set(categories.flat()).size !== catalog.total || categories.flat().length !== catalog.total)
      throw Error();
    const withModule = new Set(coverage.moduleForms);
    if ([...withModule].some(id=>!coverage.moduleRequired.includes(id))) throw Error();
    console.log('Формы без внешнего XML —', coverage.count, 'базовых и', withModule.size,
      'при включённых модулях и',coverage.projectRequired.length,'при подходящей структуре проекта.');
    console.log('Нужен образец в проекте —', coverage.libraryRequired.length,
      'модуль и образец —', coverage.moduleRequired.length-withModule.size, 'недоступно —', coverage.unavailable.length);
    console.log('Вложенные действия циклов —',coverage.bodyOnly.join(', ') || 'нет');
    const ids=new Set(),draftIds=new Set();
    let offset=0;
    do {
      const page=await call('bas_worker_schema',{view:'catalog',offset,limit:50});
      for (const row of page.rows) {
        if (ids.has(row.id) || row.ready!==coverage.actions.includes(row.id) || !Array.isArray(row.declaredFields)) throw Error();
        ids.add(row.id);
        if (row.canDraft) draftIds.add(row.id);
      }
      offset=page.nextOffset;
    } while (offset!==null);
    if (ids.size!==coverage.catalogCount) throw Error();
    console.log('Каталог потоков —',ids.size,'уникальных действий. Встроенных форм для дополнительных модулей —',coverage.moduleForms.length);
    const baseline=new Set((await readFile(new URL('./catalog/native-31.3.4-524.txt',import.meta.url),'utf8')).trim().split(/\r?\n/));
    if (baseline.size!==524) throw Error('Изменился исходный список BAS 31.3.4.');
    const current=new Set((await readFile(new URL('./catalog/native-31.5.0-572.txt',import.meta.url),'utf8')).trim().split(/\r?\n/));
    if(current.size!==572 || coverage.drafts?.count!==draftIds.size || coverage.drafts.executable!==false ||
       [...ids].some(id=>draftIds.has(id)!==current.has(id))) throw Error('Проверьте доступность и тип макетов.');
    console.log('Макеты без исполняемого кода —',draftIds.size,'из',ids.size);
    const matching=group=>group.filter(id=>baseline.has(id)).length;
    const covered=[...coverage.actions,...coverage.moduleForms,...coverage.projectRequired,...coverage.bodyOnly];
    if (new Set(covered).size!==covered.length) throw Error('Повторяющийся тип действия в отчёте.');
    console.log('Исходные 524 ID — найдено',matching([...ids]),'с учётом условий для форм и вложенных блоков —',matching(covered),
      'за пределами исходного списка —',ids.size-matching([...ids]));
    const form = await call('bas_worker_schema', {action:'log'});
    if (!form.fields?.some(field => field.id === 'LogText')) throw Error();
    if (projectArg>=0) {
      stage='--project';
      const path=process.argv[projectArg+1];
      if (!path || !/\.xml$/i.test(path)) throw Error();
      const project=resolve(path);
      const schema=await call('bas_worker_schema',{project});
      const verified=new Set();
      for (const key of ['actions','libraryRequired','moduleRequired','projectRequired','bodyOnly','unavailable']) {
        for (const action of schema[key]) {
          stage='bas_worker_schema '+action;
          if (verified.has(action)) throw Error();
          const row=await call('bas_worker_schema',{project,action});
          if (row.action!==action || row.ready!==(key==='actions') ||
              (key!=='actions' && row.status!==key)) throw Error();
          verified.add(action);
        }
      }
      if (verified.size!==schema.catalogCount || schema.count!==schema.actions.length || [...ids].some(id=>!verified.has(id))) throw Error();
      console.log('Проверено ID проекта —',verified.size,'самостоятельных форм —',schema.count,
        'только внутри циклов —',schema.bodyOnly.length,'лимит правок —',schema.maxChanges);
    }
    console.log('MCP OK — все 7 инструментов bas_worker_* зарегистрированы, схема log доступна.');
    if (runtimeOnly) return;

    // The full status includes the user's project path and editor state.
    try {
      const status = await call('bas_status');
      if (status.studioConnected) {
        console.log('Studio доступна без «Записи».',status.state,status.availableActions?.join(', '));
        return;
      }
      if (status.blocked) {
        console.error('BAS ожидает выбора.',status.dialog.message);
        if (status.dialog.buttons.length) console.error(status.dialog.buttons.join(' / '));
        console.error(status.next);
        process.exitCode = 2;
        return;
      }
      if (!status.editorReady) {
        console.error('Редактор BAS ещё не готов.',status.state,status.next);
        process.exitCode = 2;
        return;
      }
      if (status.dialogCheck!=='clear') console.warn('Окна BAS проверить не удалось.',status.dialogCheck);
      console.log('Редактор BAS подключён, режим «Запись» доступен.');
    } catch {
      console.error('bas_status недоступен. Проверьте установку и открытые окна BAS.');
      process.exitCode = 2;
    }
  });
} catch {
  console.error('Не прошла проверка', stage);
  process.exitCode = 1;
}
