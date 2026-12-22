// Static BAS Agent editor reference. Reading this catalog has no side effects in BAS.
// BAS Agent syntax is compiled by the editor and is distinct from raw QtScript.
import { readFile } from 'node:fs/promises';
import { nativeIds } from './native-catalog.mjs';
import { resolveNativeName } from './native-aliases.mjs';

const hints = {
  LoadUrl:'Адрес страницы для загрузки.',
  Referrer:'Адрес страницы перехода.',
  WaitForFullPageLoad:'Ждать полной загрузки страницы.',
  Selector:'Селектор BAS. Для CSS используется префикс >CSS>, для XPath используется >XPATH>.',
  ElementDescription:'Понятное название элемента для журнала.',
  IfWaitForElement:'Ждать появления элемента.',
  IfFailIfNotFound:'Завершить действие ошибкой при отсутствии элемента.',
  IsCheckForVisibility:'Дополнительно проверить видимость элемента.',
  CallbackFunction:'Функция, получающая селектор текущего элемента.',
  Timeout:'Лимит времени действия в секундах.',
  TimeoutMilliseconds:'Лимит времени в миллисекундах.',
  milliseconds:'Длительность ожидания в миллисекундах.',
  ListItems:'Начальные элементы списка, можно не указывать.',
  KeysAndValues:'Чередующиеся ключи и значения нового объекта.',
  JSONPath:'Путь к значениям внутри JSON.',
  filePath:'Путь к файлу.',
  sheetIndexOrName:'Индекс или название листа.',
  cellAddress:'Адрес ячейки.',
  HeaderName:'Имя заголовка ответа.',
  Encoding:'Кодировка текста, auto или base64.',
  urlFilter:'Условия отбора URL запросов браузера.',
  httpMethods:'Отбор по методам HTTP.',
  withoutBody:'Исключить тела, заголовки и расширенные сведения.',
  itemId:'Идентификатор ранее полученной сетевой записи.',
  waitForEntry:'Подождать появления записи перед чтением.',
  returnBase64:'Вернуть данные в кодировке Base64.',
  maxThreads:'Предельное число параллельно выполняющихся потоков.',
  threadId:'Идентификатор асинхронного потока.',
  LogText:'Сообщение для журнала.',
  TypeData:'Текст для ввода.',
  AttributeName:'Имя атрибута элемента.',
  CSSPropertyName:'Название свойства CSS.',
  Regexp:'Регулярное выражение для поиска.',
  XPathQuery:'Выражение XPath для выбора узлов.',
  ResourceName:'Имя ресурса проекта.',
  TabIndex:'Индекс вкладки.'
};

const lower = text=>text.toLowerCase().replaceAll('ё','е');
const normalize = text=>lower(text).replace(/[\s._‑-]+/g,' ').trim();
const tokens = text=>normalize(text).split(' ').filter(Boolean);
export function relevance(a,wanted,terms) {
  const name=normalize(a.name);
  if(name===wanted) return -10000;
  if(name.startsWith(wanted)) return -5000;
  const description=normalize(a.description);
  // Descriptive terms should take precedence over generic parameter hints.
  return -terms.reduce((score,t)=>score+(name.includes(t)?6:description.split(' ').includes(t)?5:
    description.includes(t)?3:normalize(a.signature).includes(t)?1:0),0);
}
const read = async file=>JSON.parse(await readFile(new URL(file,import.meta.url),'utf8'));

let index;
async function load() {
  const [data,ru]=await Promise.all([read('./catalog/actions.json'),read('./catalog/ru.json')]);
  const actions=data.modules.flatMap(module=>module.actions.map(a=>{
    const category=module.name;
    const label=ru[category];
    const categoryRu=label?.label || category;
    const description=label?.actions[a.name] || '';
    const params=a.params.map(p=>hints[p.name]?{...p,description:hints[p.name]}:p);
    const action={category,categoryRu,description,...a,params};
    const search=normalize([category,categoryRu,a.name,a.signature,description,
      ...params.flatMap(p=>[p.name,p.type,p.description]),a.returns?.type,
      ...(a.additionalDocs||[]).flatMap(p=>[p.name,p.type]),
      ...a.typedefs.flatMap(t=>[t.name,t.type,...t.properties.flatMap(p=>[p.name,p.type])])
    ].join(' '));
    return {action,search};
  }));
  return {source:data.source, actions};
}

function summary({category,name,signature,description,returns,parameterMismatch}) {
  return {category,name,signature,description,returns,
    ...(parameterMismatch && {parameterMismatch:true})};
}

async function nativeLink(name) {
  // The downloaded reference also works on machines without a BAS installation.
  const ids=await nativeIds().catch(()=>null);
  if (!ids) return {nativeAction:null,nativeCatalogUnavailable:true};
  const nativeAction=resolveNativeName(name,ids.all);
  if (!nativeAction) return {nativeAction:null};
  const manifestOnly=!ids.available.includes(nativeAction);
  const prefix=manifestOnly ? 'Форма найдена только в манифесте модуля. ' : '';
  return {nativeAction,manifestOnly,
    schemaHint:prefix+'Проверьте поля и доступность в bas_native_schema({project, action:"'+nativeAction+'"}). В bas_native_action передавайте именованные поля формы.'};
}

export async function catalog({query='',category='',name='',offset=0,limit=30}={}) {
  if (!Number.isSafeInteger(offset)||offset<0||!Number.isSafeInteger(limit)||limit<1||limit>100)
    throw Error('Укажите offset от 0 и limit от 1 до 100.');
  const db=await (index??=load());
  const base={source:db.source,syntax:'BAS Agent',catalogSize:db.actions.length};
  const group=normalize(category), exact=lower(name.trim()), terms=tokens(query);
  const hits=db.actions.filter(({action:a,search})=>
    (!group || normalize(a.category)===group || normalize(a.categoryRu)===group) &&
    (!exact || lower(a.name)===exact) && terms.every(term=>search.includes(term)));
  if (exact) {
    if (!hits.length) throw Error('Такой функции с указанными фильтрами нет в каталоге BAS Agent. Используйте query для поиска по части имени.');
    const {action}=hits[0];
    return {...base,action,...await nativeLink(action.name),...(action.parameterMismatch && {
      warning:'В документации BAS список параметров расходится с сигнатурой. Для порядка аргументов используйте signature.'
    })};
  }
  const categories=new Map();
  for (const {action:a} of hits) {
    if (!categories.has(a.category)) categories.set(a.category,{name:a.category,label:a.categoryRu,count:0});
    categories.get(a.category).count++;
  }
  // Prefer an exact name over substring and type hits. Keep editor order otherwise.
  if (terms.length) {
    const wanted=normalize(query);
    const rank=({action:a})=>relevance(a,wanted,terms);
    hits.sort((a,b)=>rank(a)-rank(b));
  }
  return {...base,total:hits.length,categories:[...categories.values()],offset,limit,
    actions:hits.slice(offset,offset+limit).map(x=>summary(x.action)),
    nextOffset:offset+limit<hits.length?offset+limit:null};
}
