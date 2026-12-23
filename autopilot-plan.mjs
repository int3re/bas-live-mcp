import {createHash} from 'node:crypto';
import {compileWorkerBlock} from './worker-forms.mjs';
import {compileTemplate,installed} from './worker-templates.mjs';
import {inspectWorkerXml,exportWorkerXml} from './worker-xml.mjs';

export const digest=value=>createHash('sha256').update(value).digest('hex');
export const clickActions=new Set(['clickelement','moveandclickelement','click','moveandclick']);
export const cssOf=row=>row?.dat?.p?.current==='css' && !row.dat.p.is_image &&
  typeof row.dat.p.css==='string' && row.dat.p.css.startsWith('>CSS>') ? row.dat.p.css : '';
export const literal=value=>JSON.stringify(value).replace(/[<>!/\u2028\u2029]/g,
  ch=>'\\u'+ch.charCodeAt(0).toString(16).padStart(4,'0'));
export const entryLabel=row=>'[BAS] '+(/^[\w\u0400-\u04ff]{1,80}$/.test(row.functionName)?row.functionName:'function '+row.functionId);

function selectorAssignment(row) {
  // Update only one literal assignment emitted by Studio. Never substitute
  // inside other strings, comments, arbitrary expressions or other actions.
  if (!cssOf(row) || row.container || row.dat.f?.length || row.dat.role ||
      !Array.isArray(row.dat.d) || row.dat.p.css1 || row.dat.p.css2 || row.dat.p.css3) return;
  const match=/^((?:\/\*Browser\*\/\s*)?(?:var\s+)?_SELECTOR\s*=\s*)("(?:\\.|[^"\\\r\n])*")(\s*;)/.exec(row.code);
  if (!match || !/\b_SELECTOR\b/.test(row.code.slice(match[0].length))) return;
  try { if (JSON.parse(match[2])!==cssOf(row)) return; } catch { return; }
  return {start:match[1].length,end:match[1].length+match[2].length};
}

const reasons={
  log:'Добавить запись при входе в функцию. Первым блоком сейчас не ведётся лог.',
  wait:'Дождаться видимости элемента перед кликом, чтобы не нажимать во время загрузки.',
  selector:'Текущий CSS не находит элемент. Только один запасной вариант дал единственное совпадение.',
  unsupported_selector:'Нестандартный код или составной селектор. Проверьте блок вручную.',
  ambiguous_selector:'Найдено несколько подходящих элементов. Уточните CSS.',
  missing_selector:'Ни один предложенный селектор не подходит. Проверьте страницу и условия загрузки.',
  inspect_click:'Проверьте привязку клика к элементу и необходимость явного ожидания.',
  linked_wait:'Перед кликом есть ожидание с тем же CSS. Задайте согласованные правила для обоих блоков.'
};

export async function planProject(text,config,{counts={},step=async()=>{}}={}) {
  const {rows}=inspectWorkerXml(text);
  const goals=new Set(config.goals), entries=new Set(), previous=new Map(), proposals=[];
  const rules=new Map((config.rules||[]).map(r=>[r.id,r]));
  const add=(kind,row,enabled,fields={})=>{
    proposals.push({key:kind+'-'+row.id,kind,anchor:row.id,fn:row.functionId,enabled,reason:reasons[kind],...fields});
  };
  const batch=config.batchSize||250;
  const fixes=new Map();
  for (let i=0;i<rows.length;i+=batch) {
    for (const row of rows.slice(i,i+batch)) {
      const first=row.parentId===row.functionId && !entries.has(row.functionId);
      if (first) {
        entries.add(row.functionId);
        if (row.action!=='log' || row.metadata.e) add('log',row,goals.has('log_functions'));
      }
      const css=cssOf(row), rule=rules.get(row.id),prior=previous.get(row.parentId);
      const linked=clickActions.has(row.action) && prior?.action==='waitelement' && !prior.metadata.e && cssOf(prior)===css;
      if (rule) {
        rules.delete(row.id);
        const old=counts[css], hits=rule.alternatives.filter(s=>counts[s]===1);
        if (!css || !selectorAssignment(row)) add('unsupported_selector',row,false);
        else if (old===0 && hits.length===1 && rule.alternatives.every(s=>counts[s]===0 || counts[s]===1)) {
          if (linked && fixes.get(prior.id)?.to!==hits[0]) add('linked_wait',row,false,{wait:prior.id});
          else {
            add('selector',row,goals.has('repair_selectors'),{from:css,to:hits[0],...(linked?{requires:'selector-'+prior.id}:{})});
            fixes.set(row.id,proposals.at(-1));
          }
        } else if (old!==1) add(old===0 && !hits.length?'missing_selector':'ambiguous_selector',row,false);
      }
      if (linked && fixes.has(prior.id)) {
        const wait=fixes.get(prior.id),click=fixes.get(row.id);
        if (click) wait.requires=click.key;
        else {
          wait.enabled=false;
          wait.reason=reasons.linked_wait;
        }
      }
      if (clickActions.has(row.action) && !row.metadata.e) {
        if (!css || !validCss(css)) add('inspect_click',row,false);
        else if (!linked && (!rule || counts[css]===1 || fixes.has(row.id)))
          add('wait',row,goals.has('wait_clicks') && (!fixes.has(row.id) || fixes.get(row.id).enabled),
            fixes.has(row.id)?{requires:'selector-'+row.id}:{});
      }
      previous.set(row.parentId,row);
    }
    await step({processed:Math.min(i+batch,rows.length),total:rows.length,ideas:proposals.length});
  }
  if (rules.size) throw Error('В проекте отсутствует ID из правил селекторов.');
  return {actions:rows.length,functions:entries.size,proposals};
}

export function validCss(s) {
  return typeof s==='string' && /^>CSS>.+/.test(s) && s.length<=512 && !!s.slice(5).trim() &&
    !/[\0\r\n]|\[\[|\{\{|>[A-Z_]+>|(?:password|token|secret|cookie|authorization|nonce|value)\s*[*~|^$]?=/i.test(s.slice(5));
}

export async function applyPlan(text,items,step=async()=>{},batch=250) {
  const {rows,ids}=inspectWorkerXml(text), byId=new Map(rows.map(row=>[row.id,row]));
  const changes=[], proof=[];
  const selected=new Set(items.map(item=>item.key));
  if (items.some(item=>item.requires && !selected.has(item.requires))) throw Error('Выберите также связанные правки.');
  let next=1;
  const allocate=()=>{while(ids.has(next)) next++;ids.add(next);return next++;};
  const replacements=new Map(items.filter(p=>p.kind==='selector').map(p=>[p.anchor,p.to]));
  const waitForm=items.some(p=>p.kind==='wait') && (await installed()).forms.find(f=>f.action==='waitelement');
  for (let i=0;i<items.length;i+=batch) {
    for (const item of items.slice(i,i+batch)) {
      const {kind,anchor}=item, row=byId.get(anchor);
      if (!row || !item.enabled) throw Error('План больше не соответствует проекту.');
      const id=kind==='selector'?anchor:allocate();
      let block;
      if (kind==='log') block=compileWorkerBlock('log',{LogText:entryLabel(row)});
      else if (kind==='wait' && waitForm)
        block=compileTemplate(waitForm,{Selector:replacements.get(anchor)||cssOf(row),Check:true});
      else if (kind==='selector') {
        const pos=selectorAssignment(row);
        if (!pos || item.from!==cssOf(row) || !validCss(item.to)) throw Error('Неподдерживаемый CSS в блоке.');
        block={dat:{...row.dat,p:{...row.dat.p,css:item.to}},
          code:row.code.slice(0,pos.start)+literal(item.to)+row.code.slice(pos.end)};
      } else throw Error('Нет подтверждённой нативной формы для правки.');
      changes.push({id,anchor,mode:id===anchor?'update':'before',dat:block.dat,code:block.code});
      proof.push({...item,id});
    }
    await step({processed:Math.min(items.length,i+batch),total:items.length});
  }
  return {xml:exportWorkerXml(text,changes),proof};
}
