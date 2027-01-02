import {readFile,writeFile} from 'node:fs/promises';
import {catalogSchema} from './worker-project.mjs';
import {nativeCatalog} from './native-catalog.mjs';

const coverage=await catalogSchema();
const baseline=new Set((await readFile(new URL('./catalog/native-31.3.4-524.txt',import.meta.url),'utf8')).trim().split(/\r?\n/));
if (baseline.size!==524) throw Error('Проверьте исходный список идентификаторов BAS 31.3.4.');
const rows=[];
let page;
do {
  page=await nativeCatalog({offset:page?.nextOffset || 0,limit:100});
  rows.push(...page.rows);
} while(page.nextOffset!==null);
coverage.otherModules=coverage.moduleRequired.filter(id=>!coverage.moduleForms.includes(id));
const sections=[
  ['actions','Формы без дополнительного XML'],
  ['moduleForms','Форма при включённом модуле и необходимых параметрах подготовки'],
  ['projectRequired','Нужны совместимые функции, запуск дочерних задач или учебная таблица проекта'],
  ['bodyOnly','Только внутри body цикла'],
  ['libraryRequired','Нужен совместимый образец в основном проекте'],
  ['otherModules','Нужен модуль и совместимый вариант блока'],
  ['unavailable','Нет исполняемой формы для потока']
];
const status=new Map(sections.flatMap(([key,title])=>coverage[key].map(id=>[id,title])));
if (rows.length!==status.size || rows.some(r=>!status.has(r.id))) throw Error('Каталог изменился во время проверки.');
const original=rows.filter(r=>baseline.has(r.id)).length;
const lines=['# Нативные действия BAS '+page.runtime+' для отдельных потоков','',
  'Снимок установленного каталога. Для своего проекта проверьте `bas_worker_schema` с путём к подготовленной копии. Варианты XML, наборы модулей и версии BAS могут различаться. [Как подготовить проект без внешней библиотеки](../SETUP-RU.md).','',
  'Наличие формы означает, что MCP может собрать блок и передать его параметры. Проверки исполнения охватывают часть действий. Для браузерных действий см. [результаты проверки DOM](../evidence/verification.md).','',
  'Из '+rows.length+' ID установки '+coverage.drafts.count+' доступны для разметки через `draft`. Такой блок сохраняет тип, положение, цвет, избранное и комментарий. Он не исполняется и не учитывается как готовая форма. [Проверка по каждому ID BAS 31.5.0](verification-31.5.0.md) · [Пример макета](../SETUP-RU.md#правки-в-работающем-потоке-в-версии-116).','',
  'Для дочерних задач нужна штатная диспетчеризация BAS перед Main. Почтовый тест и общий буфер обмена требуют дополнительных параметров подготовки. Проверьте поля `scope` и `next` в схеме действия.','',
  'Колонка «Исходный каталог» показывает совпадения с [первыми 524 ID](native-31.3.4-524.txt). В колонке «Дополнительные» учтены остальные ID текущей установки.','',
  '| Группа | Исходный каталог | Дополнительные | Установлено |','| --- | ---: | ---: | ---: |',
  ...sections.map(([key,title])=>{
    const n=coverage[key].filter(id=>baseline.has(id)).length;
    return '| '+title+' | '+n+' | '+(coverage[key].length-n)+' | '+coverage[key].length+' |';
  }),
  '| **Всего** | **'+original+'** | **'+(rows.length-original)+'** | **'+rows.length+'** |',''];
const cell=x=>String(x).replaceAll('|','&#124;').replaceAll('\n',' ');
const modules=[...new Set(rows.map(r=>r.module))].sort();
const missing=sections.filter(([key])=>['libraryRequired','otherModules','unavailable'].includes(key));
const pending=new Set(missing.flatMap(([key])=>coverage[key].filter(id=>baseline.has(id))));
lines.push('## Что осталось из исходных 524 действий','',
  'Встроенных вариантов пока нет для '+pending.size+' ID. В этом списке учтены только ID исходного каталога. Дополнительные действия установки приведены ниже в общих таблицах.','');
for (const [key,label] of missing) {
  const subset=rows.filter(row=>baseline.has(row.id) && coverage[key].includes(row.id));
  if (!subset.length) continue;
  lines.push('### '+label+' ('+subset.length+')','');
  for (const module of modules) {
    const ids=subset.filter(row=>row.module===module).map(row=>'`'+cell(row.id)+'`');
    if (ids.length) lines.push('- **'+cell(module)+'** — '+ids.join(', '));
  }
  lines.push('');
}
for (const module of modules) {
  lines.push('## '+module,'','| ID | Название | Редактор | Подготовка |','| --- | --- | --- | --- |');
  for(const row of rows.filter(r=>r.module===module)) {
    lines.push('| `'+row.id+'` | '+cell(row.ru)+' | '+(row.available?'В каталоге':'Только манифест')+' | '+status.get(row.id)+' |');
  }
  lines.push('');
}
await writeFile(new URL('./catalog/worker-coverage.md',import.meta.url),lines.join('\n'),'utf8');
console.log(rows.length,'действий,',modules.length,'разделов.');
