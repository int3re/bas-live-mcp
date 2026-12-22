// Produce a single file that works offline, including from a file:// URL.
import { writeFile } from 'node:fs/promises';
import { catalog, relevance } from './catalog.mjs';

const first=await catalog({limit:100});
const rows=[...first.actions];
for (let offset=first.nextOffset;offset!==null;) {
  const page=await catalog({offset,limit:100});
  rows.push(...page.actions);
  offset=page.nextOffset;
}
const items=await Promise.all(rows.map(async ({name})=>(await catalog({name})).action));
const data=JSON.stringify({groups:first.categories,items})
  .replace(/[<>&\u2028\u2029]/g,c=>'\\u'+c.charCodeAt(0).toString(16).padStart(4,'0'));

function app(relevance) {
  const $=id=>document.getElementById(id);
  const {groups,items}=JSON.parse($('data').textContent);
  const lower=s=>s.toLowerCase().replace(/ё/g,'е').replace(/[\s._‑-]+/g,' ').trim();
  const el=(tag,cls='',text='')=>{
    const e=document.createElement(tag);
    if (cls) e.className=cls;
    e.textContent=text;
    return e;
  };
  function icon(id) {
    const ns='http://www.w3.org/2000/svg';
    const svg=document.createElementNS(ns,'svg'),use=document.createElementNS(ns,'use');
    svg.setAttribute('aria-hidden','true');
    use.setAttribute('href','#'+id);
    svg.append(use);
    return svg;
  }
  const button=(cls,label,run)=>{
    const b=el('button',cls,label);
    b.type='button';
    b.onclick=run;
    return b;
  };
  const initial=['element_get_text','load','log','sleep','element_for_each','CreateList',
    'ListLength','HttpGetStatus','getthreadnumber','JsonGet','read_file','write_or_append_text_to_file'];
  const rank=a=>initial.includes(a.name)?initial.indexOf(a.name):initial.length;
  const index=items.map(a=>({a,text:lower([a.name,a.category,a.categoryRu,a.description,a.signature,
    ...a.params.flatMap(p=>[p.name,p.type,p.description]),a.returns?.type,
    ...(a.additionalDocs||[]).flatMap(p=>[p.name,p.type]),
    ...a.typedefs.flatMap(t=>[t.name,t.type,...t.properties.flatMap(p=>[p.name,p.type])])
  ].join(' '))}));
  const query=$('query');
  let category='',active=null,shown=[];
  const compact=()=>window.matchMedia('(max-width: 860px)').matches;
  function parameters(fields) {
    const list=el('div','params');
    for (const p of fields) {
      const row=el('div','param'),head=el('div','rowhead');
      head.append(el('code','key',p.name),el('code','type',p.type||'Тип не указан'));
      if (p.optional===false && !p.type?.startsWith('...')) head.append(el('span','required','Обязательный'));
      if (p.defaultValue!=null) head.append(el('span','default','По умолчанию '+p.defaultValue));
      row.append(head);
      if (p.description) row.append(el('p','hint',p.description));
      if (p.literal) row.append(el('span','literal','Только литерал'));
      list.append(row);
    }
    return list;
  }
  function show(a,open=false) {
    active=a;
    for (const b of $('matches').children) b.setAttribute('aria-pressed',String(b.dataset.name===a?.name));
    const panel=$('detail');
    panel.replaceChildren();
    panel.scrollTop=0;
    if (!a) {
      panel.append(el('h2','empty','Ничего не найдено'),
        el('p','hint','Измените запрос или выберите другой модуль.'),
        button('reset','Сбросить фильтры',reset));
      return;
    }
    if (open && compact()) document.body.classList.add('reading');
    const crumb=el('div','crumb');
    crumb.append(icon('layers'),el('span','',a.categoryRu));
    panel.append(crumb,el('h1','',a.name),el('p','intro',a.description));
    const box=el('div','signature'),head=el('div','boxhead'),snippet=el('code');
    snippet.append(el('span','fn',a.name),document.createTextNode(a.signature.slice(a.name.length)));
    const copy=button('copy','',async()=>{
      try {
        await navigator.clipboard.writeText(a.signature);
        copy.replaceChildren(icon('tick'),document.createTextNode('Скопировано'));
      } catch {
        const r=document.createRange(),selection=window.getSelection();
        r.selectNodeContents(snippet);
        selection.removeAllRanges();
        selection.addRange(r);
        copy.textContent='Нажмите Ctrl+C';
      }
      setTimeout(()=>copy.replaceChildren(icon('copy'),document.createTextNode('Копировать')),2000);
    });
    copy.setAttribute('aria-label','Копировать сигнатуру '+a.name);
    copy.append(icon('copy'),document.createTextNode('Копировать'));
    head.append(el('span','','Сигнатура'),copy);
    box.append(head,snippet);
    panel.append(box);
    const result=el('div','returns');
    result.append(icon('turn'),el('span','','Возвращает'),
      el('code','type',a.returns ? a.returns.type||'Тип не указан' : 'Без значения'));
    panel.append(result);
    if (a.parameterMismatch)
      panel.append(el('p','notice','В исходной справке BAS есть расхождения. Здесь порядок аргументов сверен с автодополнением редактора.'));
    if (a.params.length) {
      const title=el('h2','','Параметры');
      title.append(el('span','badge',String(a.params.length)));
      panel.append(title,parameters(a.params));
    } else panel.append(el('p','hint','Функция вызывается без параметров.'));
    for (const t of a.typedefs) {
      const info=el('details');
      info.append(el('summary','',t.name+' · '+t.type),parameters(t.properties));
      panel.append(info);
    }
    panel.append(el('p','footnote','Сигнатуры предназначены для редактора кода BAS Agent. В действии «Выполнить код» используется другой синтаксис.'));
  }
  function selectGroup(name) {
    category=name;
    $('groupSelect').value=name;
    refresh();
  }
  function reset() {
    query.value='';
    document.body.classList.remove('reading');
    selectGroup('');
    query.focus();
  }
  const choices=[{name:'',label:'Все модули'},...groups];
  for (const g of choices) {
    const option=el('option','',g.label);
    option.value=g.name;
    $('groupSelect').append(option);
    const b=button('group','',()=>selectGroup(g.name));
    if (!g.name) b.append(icon('grid'));
    b.append(el('span','label',g.label),el('span','total'));
    $('groups').append(b);
  }
  function refresh() {
    const q=lower(query.value),terms=q.split(' ').filter(Boolean);
    const hits=index.filter(r=>terms.every(term=>r.text.includes(term))).map(r=>r.a);
    const count=new Map();
    for (const a of hits) count.set(a.category,(count.get(a.category)||0)+1);
    choices.forEach(({name},i)=>{
      const b=$('groups').children[i];
      b.lastChild.textContent=name ? count.get(name)||0 : hits.length;
      b.setAttribute('aria-pressed',String(name===category));
      b.hidden=Boolean(name && category!==name && !count.has(name));
    });
    shown=hits.filter(a=>!category || a.category===category);
    const priority=a=>relevance(a,q,terms);
    if (q) shown.sort((a,b)=>priority(a)-priority(b));
    else if (!category) shown.sort((a,b)=>rank(a)-rank(b)||a.name.localeCompare(b.name,'en'));
    $('hits').textContent=String(shown.length);
    $('clear').hidden=!query.value;
    $('key').hidden=!!query.value;
    const rows=document.createDocumentFragment();
    for (const a of shown) {
      const b=button('action','',()=>show(a,true));
      b.dataset.name=a.name;
      b.append(el('code','',a.name),el('span','description',a.description),icon('right'));
      rows.append(b);
    }
    if (!shown.length) rows.append(button('reset','Сбросить фильтры',reset));
    $('matches').replaceChildren(rows);
    $('matches').scrollTop=0;
    show(shown[0]);
  }
  query.oninput=()=>{document.body.classList.remove('reading');refresh();};
  $('groupSelect').onchange=e=>selectGroup(e.target.value);
  $('clear').onclick=()=>{query.value='';query.focus();refresh();};
  $('back').onclick=()=>document.body.classList.remove('reading');
  document.addEventListener('keydown',e=>{
    if (e.ctrlKey||e.altKey||e.metaKey) return;
    if (e.key==='/' && e.target!==query) {
      e.preventDefault();
      document.body.classList.remove('reading');
      query.focus();
      query.select();
    } else if (e.key==='Escape') {
      if (document.body.classList.contains('reading')) document.body.classList.remove('reading');
      else reset();
    } else if (e.target===query && e.key==='Enter' && active) {
      show(active,true);
      $('detail').focus();
    } else if (shown.length && (e.target===query || e.target.closest('.action')) &&
      ['ArrowUp','ArrowDown'].includes(e.key)) {
      e.preventDefault();
      const at=Math.max(0,Math.min(shown.length-1,shown.indexOf(active)+(e.key==='ArrowDown'?1:-1)));
      show(shown[at]);
      const row=$('matches').children[at];
      row.scrollIntoView({block:'nearest'});
      if (e.target!==query) row.focus();
    }
  });
  refresh();
}

const html=`<!doctype html>
<html lang="ru"><head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<title>BAS Agent · Справочник функций</title>
<style>
*{box-sizing:border-box}
:root{color-scheme:light;--text:#202737;--muted:#606d83;--line:#e4e8f0;--blue:#4845cc;--tint:#edeeff;--bg:#f4f6fb;--mono:'Cascadia Mono',Consolas,monospace}
body{margin:0;color:var(--text);background:var(--bg);height:100vh;height:100dvh;display:flex;flex-direction:column;font:14px/1.5 'Segoe UI',system-ui,sans-serif}
button,input,select{font:inherit;color:inherit;background:none;border:0}
button,summary,select{cursor:pointer}
button{padding:0;text-align:left}
button:focus-visible,summary:focus-visible,select:focus-visible{outline:2px solid #5b65ef;outline-offset:-2px}
[hidden]{display:none!important}
code,kbd{font-family:var(--mono)}
svg{width:18px;height:18px;fill:none;stroke:currentColor;stroke-width:1.75;stroke-linecap:round;stroke-linejoin:round;flex-shrink:0}
header{background:#fff;display:flex;align-items:center;gap:32px;padding:18px 30px;border-bottom:1px solid var(--line)}
.brand,.search,.brand i,.group,.section,.crumb,.boxhead,.copy,.returns,.rowhead,h2,.reset,#back{display:flex;align-items:center}
.brand{font-size:17px;font-weight:650;letter-spacing:-.4px;gap:12px;white-space:nowrap}
.brand i{justify-content:center;flex:none;width:38px;height:38px;border-radius:11px;background:linear-gradient(140deg,#4d54d4,#7953df);color:white}
.brand svg{height:25px;width:25px;stroke-width:2}
.brand small{display:block;color:var(--muted);font-size:12px;font-weight:500;letter-spacing:0}
.search{width:min(43%,650px);gap:10px;padding:0 12px;border:1px solid #dfe3ec;background:#f8f9fc;border-radius:10px;color:var(--muted);margin:0 auto}
.search:focus-within{background:white;border-color:#8986f4;box-shadow:0 0 0 3px #ececff}
.search input{padding:11px 0;outline:none;width:100%;min-width:0;color:var(--text)}
.search input::placeholder{color:#727d90}
.search button{display:flex;padding:5px}
kbd{font-size:12px;line-height:20px;text-align:center;min-width:22px;border-radius:5px;background:white;border:1px solid var(--line)}
.stats{white-space:nowrap;color:var(--muted);font-size:13px;font-variant-numeric:tabular-nums}
.stats b{font-weight:650;color:var(--text)}
main{display:grid;grid-template-columns:clamp(232px,21%,340px) clamp(298px,30%,460px) minmax(0,1fr);margin:20px;flex:1;min-height:0;border:1px solid #dfe4ed;border-radius:16px;box-shadow:0 3px 12px #334c7706;background:white;overflow:hidden}
nav,.list,.article{min-width:0;min-height:0;display:flex;flex-direction:column}
nav,.list{border-right:1px solid var(--line)}
nav{background:#fbfcfe}
.section{height:56px;flex:none;border-bottom:1px solid var(--line);font-size:15px;gap:9px;font-weight:650;padding:0 20px}
.badge{background:#eff1f6;color:#576279;font-size:12px;font-weight:600;line-height:21px;padding:0 7px;border-radius:7px;letter-spacing:0}
.scroll{overflow:auto;scrollbar-color:#d6dbe7 #0000;scrollbar-width:thin;overscroll-behavior:contain}
#groups{padding:10px}
.group{gap:9px;border-radius:8px;width:100%;padding:9px 10px;color:#434f65;font-size:13.5px}
.group:hover,.action:hover{background:#f3f5fa}
.group[aria-pressed=true]{color:var(--blue);background:var(--tint);font-weight:600}
.total{color:#79849b;font-size:12px;flex:none;margin-left:auto}
.group[aria-pressed=true] .total{color:inherit}
.action{display:block;padding:15px 34px 15px 20px;position:relative;width:100%;border-bottom:1px solid #eceff4}
.action code{font-size:14px;color:#252d44;display:block;font-weight:600;overflow-wrap:anywhere;line-height:1.4}
.description{display:block;font-size:13px;color:var(--muted);margin-top:4px;text-overflow:ellipsis;white-space:nowrap;overflow:hidden}
.action svg{position:absolute;right:11px;top:calc(50% - 9px);color:#909bb0;visibility:hidden}
.action:hover svg,.action[aria-pressed=true] svg{visibility:visible}
.action[aria-pressed=true]{background:#f3f4ff;box-shadow:inset 3px 0 var(--blue)}
.action[aria-pressed=true] code,.action[aria-pressed=true] svg{color:var(--blue)}
#detail{padding:clamp(22px,2.4vw,48px);outline:none;overflow-wrap:anywhere}
.crumb{gap:8px;font-size:13px;color:var(--blue);font-weight:600}
h1{font:650 clamp(23px,2vw,32px)/1.3 var(--mono);letter-spacing:-.6px;margin:17px 0 7px}
.intro{margin:0 0 24px;font-size:16px;color:#526078}
.signature{border-radius:12px;background:#202640;color:#e3e7fb;overflow:hidden}
.boxhead{padding:10px 16px;justify-content:space-between;border-bottom:1px solid #ffffff1a;color:#c4cce1;font-size:12px;font-weight:500}
.copy{gap:6px;color:#f7f8ff;background:#ffffff0d;border:1px solid #ffffff22;border-radius:6px;padding:4px 8px}
.copy svg{width:14px;height:14px}
.copy:hover{background:#ffffff24}
.signature code{display:block;font-size:14px;line-height:1.8;padding:16px 18px 20px;user-select:all;white-space:pre-wrap}
.fn{color:#86e1d6}
.returns{gap:8px;flex-wrap:wrap;margin:15px 0 26px;color:var(--muted);font-size:13px}
.returns .type{background:#e2f6f1;color:#106559}
.type{padding:2px 6px;font-size:12px;background:#eeeefe;color:#4c46b7;border-radius:5px;max-width:100%}
h2{font-size:17px;gap:10px;margin:24px 0 8px;font-weight:650}
.params{border-top:1px solid var(--line)}
.param{padding:14px 0;border-bottom:1px solid var(--line)}
.rowhead{gap:8px;flex-wrap:wrap}
.key{font-size:14px;font-weight:600}
.required,.default,.literal{font-size:12px;color:var(--muted)}
.required{color:#a34831}
.literal{display:inline-block;margin-top:3px;color:#6b7486}
.hint{font-size:14px;margin:6px 0 0;color:#526078}
.footnote{color:#68758a;font-size:12.5px;margin:25px 0 0}
details{margin-top:14px;border:1px solid var(--line);border-radius:10px;padding:0 14px}
summary{font:600 14px/1.5 var(--mono);padding:14px 0}
.notice{color:#845627;padding:12px 15px;background:#fff7e6;border-radius:8px;font-size:13px}
.reset{color:var(--blue);background:var(--tint);padding:9px 14px;border-radius:7px;margin:16px 0}
#matches .reset{margin:18px}
#groupSelect,#back{display:none}
@media(max-width:1100px){
  header{padding:12px 20px;gap:16px}
  .stats{display:none}
  .search{width:55%;margin-right:0}
  main{margin:10px;grid-template-columns:210px 265px minmax(0,1fr)}
  .group{font-size:13px}
  .action{padding:12px 26px 12px 12px}
  .action code{font-size:13px}
}
@media(max-width:860px){
  body{background:#fff}
  header{padding:12px 16px;flex-wrap:wrap;gap:12px}
  .brand{font-size:15px}
  .search{width:100%;margin:0}
  .stats{display:none}
  main{display:block;margin:0;border:0;border-radius:0}
  nav{display:none}
  .article{display:none;height:100%}
  .list{height:100%;border:0}
  .reading .list{display:none}
  .reading .article{display:flex}
  #detail{padding:14px 18px 24px}
  #groupSelect{display:block;margin-left:auto;text-overflow:ellipsis;max-width:55%;font-size:13px;color:var(--blue)}
  #back{display:flex;gap:6px;color:var(--blue);padding:12px 18px}
  #back svg{transform:rotate(180deg)}
  .action{padding:14px 36px 14px 18px}
  .action svg{visibility:visible}
  .action[aria-pressed=true]{background:#fff;box-shadow:none}
  .action[aria-pressed=true] code{color:var(--text)}
}
</style></head>
<body>
<svg aria-hidden="true" style="position:absolute;width:0;height:0">
<symbol id="code" viewBox="0 0 24 24"><path d="M7 6 2 12l5 6M17 6l5 6-5 6M14 4l-4 16"/></symbol>
<symbol id="search" viewBox="0 0 24 24"><circle cx="10.5" cy="10.5" r="7"/><path d="m16 16 5 5"/></symbol>
<symbol id="close" viewBox="0 0 24 24"><path d="m6 6 12 12M18 6 6 18"/></symbol>
<symbol id="grid" viewBox="0 0 24 24"><rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/></symbol>
<symbol id="right" viewBox="0 0 24 24"><path d="m9 6 6 6-6 6"/></symbol>
<symbol id="layers" viewBox="0 0 24 24"><path d="m12 3 10 5-10 5L2 8zM2 12l10 5 10-5M2 16l10 5 10-5"/></symbol>
<symbol id="copy" viewBox="0 0 24 24"><rect x="8" y="8" width="13" height="13" rx="2"/><path d="M15 5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2"/></symbol>
<symbol id="turn" viewBox="0 0 24 24"><path d="M4 5v8a3 3 0 0 0 3 3h12m-5-5 5 5-5 5"/></symbol>
<symbol id="tick" viewBox="0 0 24 24"><path d="m4 12 5 5L20 6"/></symbol>
</svg>
<header>
<div class="brand"><i><svg aria-hidden="true"><use href="#code"/></svg></i><div>Справочник функций<small>BAS Agent</small></div></div>
<label class="search"><svg aria-hidden="true"><use href="#search"/></svg>
<input id="query" type="text" autocomplete="off" placeholder="Поиск функций, модулей и параметров" aria-label="Поиск функций, модулей и параметров">
<kbd id="key">/</kbd>
<button id="clear" type="button" aria-label="Очистить запрос" hidden><svg aria-hidden="true"><use href="#close"/></svg></button>
</label>
<div class="stats"><b>${items.length}</b> функций  &nbsp;·&nbsp;  <b>${first.categories.length}</b> модуля</div>
</header>
<main>
<nav aria-label="Модули"><div class="section">Модули <span class="badge">${first.categories.length}</span></div><div class="scroll" id="groups"></div></nav>
<section class="list" aria-label="Функции"><div class="section">Функции <span class="badge" id="hits" aria-live="polite"></span><select id="groupSelect" aria-label="Модуль"></select></div>
<div class="scroll" id="matches"></div></section>
<section class="article" aria-label="Описание функции">
<button id="back" type="button"><svg aria-hidden="true"><use href="#right"/></svg>Все функции</button>
<article id="detail" class="scroll" tabindex="-1"></article>
</section>
</main>
<script type="application/json" id="data">${data}</script>
<script>const normalize=text=>text.toLowerCase().replace(/ё/g,'е').replace(/[\\s._‑-]+/g,' ').trim();
(${app.toString()})(${relevance.toString()});</script>
</body></html>`;
await writeFile(new URL('./catalog/index.html',import.meta.url),html);
console.log(items.length,'functions in catalog/index.html');
