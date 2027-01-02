import {randomUUID,createHash} from 'node:crypto';
import {realpath,lstat} from 'node:fs/promises';
import {resolve,isAbsolute} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {binding,inspectTab} from './browser-reader.mjs';
import {readBrowserDocument} from './browser-document.mjs';
import {maskText} from './browser-output.mjs';
import {captureImage} from './browser-image.mjs';

const memories=new Map();
const hash=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
const stale=()=>Error('Вкладка или элемент изменились. Обновите снимок. Не повторяйте действие автоматически.');
const safeLabel=s=>maskText(s).slice(0,120);
const clean=rows=>rows.map(({backendNodeId,...r})=>({...r,label:safeLabel(r.label),role:safeLabel(r.role),selector:maskText(r.selector),
  alternatives:r.alternatives?.map(a=>({...a,selector:maskText(a.selector)}))}));
function remember(data) {
  const visionId=randomUUID();
  while (memories.size>=24) memories.delete(memories.keys().next().value);
  memories.set(visionId,{...data,until:Date.now()+90000});
  setTimeout(()=>memories.delete(visionId),90000).unref();
  return visionId;
}

// This function and the action switch below are the complete script surface.
// CSS, XPath, text, file names and values never become executable source.
function inspect(p) {
  const roots=[document];
  if (p.shadow) for (const root of roots) {
    for (const e of root.querySelectorAll('*')) if(e.shadowRoot && roots.length<100) roots.push(e.shadowRoot);
  }
  function select(selector) {
    if (selector.startsWith('/') || selector.startsWith('(')) {
      const result=document.evaluate(selector,document,null,XPathResult.ORDERED_NODE_SNAPSHOT_TYPE,null);
      return Array.from({length:Math.min(5000,result.snapshotLength)},(_,i)=>result.snapshotItem(i)).filter(n=>n instanceof Element);
    }
    const parts=selector.split(/\s*>>>\s*/);
    let list=[document];
    for (const s of parts) {
      list=list.flatMap(r=>Array.from((r===document?r:r.shadowRoot)?.querySelectorAll(s)||[]));
      if (list.length>10000) throw Error();
    }
    return list;
  }
  function describe(el,generate=false) {
    const rect=el.getBoundingClientRect(),style=getComputedStyle(el);
    const visible=!!rect.width && !!rect.height && style.visibility==='visible' && style.opacity!=='0';
    const privateControl=el.matches('input[type=password],input[type=file],[contenteditable]')||
      /password|passwd|secret|token|session|credential|api[-_]?key|authorization|cookie|card[-_]?number|one[-_]?time[-_]?code|\botp\b|пароль|токен/i.test(
        [el.id,el.getAttribute('name'),el.getAttribute('autocomplete'),el.getAttribute('aria-label')].join(' '));
    const label=privateControl?'':(el.getAttribute('aria-label')||el.getAttribute('placeholder')||el.getAttribute('title')||
      (el.labels?.length?el.labels[0].innerText:'')||(!el.matches('input,textarea,select,[contenteditable]') && el.innerText)||'').trim().slice(0,120);
    const tag=el.localName;
    const row={label,tag,visible,role:el.getAttribute('role')||tag,disabled:el.matches(':disabled,[aria-disabled=true]'),
      x:rect.x+scrollX,y:rect.y+scrollY,width:rect.width,height:rect.height};
    if (!generate) return row;
    const root=el.getRootNode();
    const prefix=root===document?'':describe(root.host,true).selector+' >>> ';
    const alternatives=[];
    const offer=(selector,score)=>{
      try {
        const nodes=select(selector);
        if (!nodes.includes(el)) return;
        alternatives.push({selector,score:score-(nodes.length===1?0:45),matches:nodes.length});
      }catch{}
    };
    for (const attr of ['data-testid','data-test','id','name','aria-label','role','placeholder']) {
      if(privateControl)break;
      const val=el.getAttribute(attr);
      if (!val || val.length>96 || /token|cookie|secret|password|^[a-z0-9_-]{32,}$/i.test(val)) continue;
      offer(prefix+tag+'['+attr+'="'+CSS.escape(val)+'"]',
        (attr.startsWith('data')?100:attr==='id'?96:85)-(/\d{4,}|^css-|^:r/.test(val)?50:0));
    }
    if (!prefix && label && !/['"\r\n]/.test(label) && /^[a-z]+$/.test(tag))
      offer('//'+tag+'[normalize-space(.)="'+label+'"]',72);
    const trail=[];
    for (let n=el;n;n=n.parentElement) {
      let i=1;
      for(let s=n.previousElementSibling;s;s=s.previousElementSibling) if(s.localName===n.localName)i++;
      trail.unshift(CSS.escape(n.localName)+':nth-of-type('+i+')');
    }
    offer(prefix+trail.join(' > '),40);
    alternatives.sort((a,b)=>b.score-a.score);
    row.selector=alternatives.find(a=>a.matches===1)?.selector;
    row.alternatives=alternatives;
    return row;
  }
  if (p.op==='scroll' && !p.selector) { window.scrollBy(p.dx,p.dy);return {scrolled:true}; }
  if (p.op==='compare') return p.selectors.map(selector=>{
    try {
      const nodes=select(selector),visible=nodes.slice(0,200).filter(n=>describe(n).visible).length;
      return {selector,matches:nodes.length,visible,score:(nodes.length===1?70:0)+(visible===1?20:0)-
        (/nth-|css-|\d{5,}/.test(selector)?15:0)+(/data-test/.test(selector)?10:0)};
    } catch {return {selector,invalid:true,score:-100};}
  });
  if (p.op==='find' || p.op==='vision') {
    const nodes=[];
    const filter=p.tag || 'button,a[href],input,textarea,select,summary,[contenteditable],[role],[tabindex],label,h1,h2,h3';
    for (const root of roots) for (const el of root.querySelectorAll(filter)) {
      const r=describe(el);
      if (!r.visible || (p.role && p.role!==r.role) || (p.text && !r.label.toLowerCase().includes(p.text.toLowerCase()))) continue;
      if (p.op==='vision' && (r.x+r.width<=scrollX || r.y+r.height<=scrollY ||
          r.x>=innerWidth+scrollX || r.y>=innerHeight+scrollY)) continue;
      const item=describe(el,true);
      if (item.selector) nodes.push(item);
      if (nodes.length>=p.limit) return nodes;
    }
    return nodes;
  }
  const matches=select(p.selector);
  const el=matches[p.index??0];
  if (p.op==='node') return el||null;
  if (p.op==='test') return {matches:matches.length,...(el?describe(el,true):{})};
  if (!el || (matches.length!==1 && p.index===undefined)) return {error:'ambiguous'};
  if (p.op==='scroll') {el.scrollIntoView({block:'center',inline:'center'});el.scrollBy(p.dx,p.dy);return {scrolled:true};}
  if (!describe(el).visible || el.matches(':disabled,[aria-disabled=true]')) return {error:'hidden'};
  const r=el.getBoundingClientRect();
  const x=r.left+r.width/2,y=r.top+r.height/2;
  const hit=el.getRootNode().elementFromPoint(x,y);
  if (!hit || (hit!==el && !el.contains(hit))) return {error:'covered'};
  return {x,y};
}

function setControl(op,value) {
  if (!this.isConnected || this.matches(':disabled,[readonly],[aria-disabled=true]')) return false;
  if (op==='focus') {this.focus({preventScroll:true});return this.matches(':focus');}
  if (op==='select') {
    if (!(this instanceof HTMLSelectElement) || !Array.from(this.options).some(o=>!o.disabled && o.value===value)) return false;
    this.value=value;
  } else {
    if (!this.matches('input,textarea') || this.matches('[type=file],[type=hidden],[type=password],[type=checkbox],[type=radio]')) return false;
    this.value=value;
  }
  this.dispatchEvent(new Event('input',{bubbles:true,composed:true}));
  this.dispatchEvent(new Event('change',{bubbles:true}));
  return this.value===value;
}

function safeNavigation(s) {
  const u=new URL(s);
  if (!['http:','https:'].includes(u.protocol) || u.username || u.password) throw Error('Нужен адрес HTTP(S) без учётных данных.');
  return u.href;
}

export async function interaction(op,c,p,traffic,signal) {
  if (!p.worker && (p.mode==='runtime'||p.thread!=null||p.pid!=null) || p.worker && p.mode==='record')
    throw Error('Для Run и EXE укажите точный worker.');
  const live=await binding(c,p,traffic,signal);
  const old=memories.get(p.visionId);
  if (p.visionId && (!old || old.until<Date.now() || old.project!==p.project || old.worker!==p.worker ||
      (p.pageId && old.pageId!==p.pageId))) throw stale();
  if (old) p={...p,pageId:old.pageId};
  if (p.elementId) {
    const ref=old?.rows[p.elementId-1];
    if (!ref || p.selector || p.index!=null || !ref.backendNodeId) throw stale();
    p={...p,selector:ref.selector,backendNodeId:ref.backendNodeId};
  }
  const identity=hash(live.address);
  if (old && identity!==old.identity) throw stale();
  const data=await inspectTab(op,p,live.address,signal,undefined,async({tabs,page,send,call,meta,top,sid,frame})=>{
    if (op==='tabs') {
      if (p.action==='list') return {tabs};
      if (!p.confirm) throw Error('Для изменения вкладок требуется confirm=true.');
      await live.verify();
      if (p.action==='open') {
        const {targetId}=await send('Target.createTarget',{url:p.url?safeNavigation(p.url):'about:blank',background:true});
        return {pageId:targetId};
      }
      if (!p.pageId || page?.pageId!==p.pageId) throw stale();
      const reply=await send(p.action==='switch'?'Target.activateTarget':'Target.closeTarget',{targetId:p.pageId});
      return {pageId:p.pageId,action:p.action,accepted:reply.success!==false};
    }
    const documentKey=hash([top.loaderId,frame.id,frame.loaderId,frame.url]);
    if (old && op!=='diff' && documentKey!==old.documentKey) throw stale();
    const output=result=>({...meta,...result});
    if (op==='navigate' || op==='reload') {
      await live.verify();
      const reply=op==='navigate'?await call('Page.navigate',{url:safeNavigation(p.url)}):await call('Page.reload',{ignoreCache:false});
      return output({accepted:!reply.errorText,loading:true});
    }
    const {executionContextId}=await send('Page.createIsolatedWorld',{frameId:frame.id,worldName:'bas-mcp-controls'},sid);
    async function invoke(fn,args,objectId,byValue=true) {
      const {result,exceptionDetails}=await send('Runtime.callFunctionOn',{...(objectId?{objectId}:{executionContextId}),
        functionDeclaration:fn.toString(),arguments:args.map(value=>({value})),returnByValue:byValue,silent:true},sid);
      if(exceptionDetails||!result)throw Error('Chromium не смог обработать запрос. Сверьте селектор и вкладку.');
      return byValue?result.value:result.objectId;
    }
    const inspectOne=(op,opts={})=>{
      const {selector,selectors,index,shadow,tag,role,text,limit,dx,dy}=p;
      return invoke(inspect,[{selector,selectors,index,shadow,tag,role,text,limit,dx,dy,op,...opts}]);
    };
    async function node(selector,index) {
      const objectId=await invoke(inspect,[{op:'node',selector,index}],null,false);
      if (!objectId) throw stale();
      const {node}=await send('DOM.describeNode',{objectId,depth:0},sid);
      return {objectId,backendNodeId:node.backendNodeId};
    }
    const ensure=async()=>{
      await live.verify();
      const {frameTree}=await call('Page.getFrameTree');
      if (frameTree.frame.loaderId!==top.loaderId || frameTree.frame.url!==top.url) throw stale();
    };
    if (['vision','diff','find','repair'].includes(op)) {
      const rows=await inspectOne(op==='vision'?'vision':'find');
      if (op==='find'||op==='repair') return output({rows:clean(rows),requiresReview:op==='repair'});
      const save=()=>remember({...meta,worker:p.worker,project:p.project,documentKey,identity,rows});
      const serialize=r=>hash([r.label,r.role,r.disabled]);
      const summary=rows.map(({alternatives,...r})=>r);
      if (op==='diff') {
        const prior=new Map((old?.rows||[]).map(r=>[r.selector,r]));
        const added=[],changed=[];
        for (const row of summary) {
          const prev=prior.get(row.selector);
          if (!prev) added.push(row);
          else if (serialize(prev)!==serialize(row)) changed.push(row);
          prior.delete(row.selector);
        }
        return output({visionId:save(),baseline:!old,added:clean(added),removed:clean([...prior.values()]),changed:clean(changed)});
      }
      const labels=summary.map(({x,y,width,height},i)=>({id:i+1,x,y,width,height}));
      const bind=async check=>{
        for(let i=0;i<rows.length;i+=10) await Promise.all(rows.slice(i,i+10).map(async r=>{
          const {backendNodeId}=await node(r.selector);
          if (check && r.backendNodeId!==backendNodeId) throw stale();
          r.backendNodeId=backendNodeId;
        }));
      };
      await bind(false);
      const shot=await captureImage({...p,annotations:labels,format:'png'},call,
        ()=>invoke(readBrowserDocument,[{op:'screenshot',maskSelectors:p.maskSelectors}]),signal);
      await bind(true);
      const after=await inspectOne('vision');
      if (hash(after)!==hash(rows.map(({backendNodeId,...rest})=>rest))) throw stale();
      await ensure();
      return output({...shot,visionId:save(),rows:clean(summary).map((r,i)=>({...r,elementId:i+1}))});
    }
    if (op==='compare') return output({rows:(await inspectOne('compare')).sort((a,b)=>b.score-a.score)
      .map(row=>({...row,selector:maskText(row.selector)}))});
    if (op==='wait') {
      if(p.state==='text'&&!p.text)throw Error('Укажите ожидаемый text.');
      const end=Date.now()+p.waitMs;
      for (;;) {
        const r=await inspectOne('test');
        const matched={visible:r.visible===true,hidden:!r.visible,present:r.matches>0,absent:!r.matches,
          text:!!p.text && !!r.label?.includes(p.text)}[p.state];
        if (matched || Date.now()>=end) return output({matched,matches:r.matches});
        await delay(200,undefined,{signal});
      }
    }
    if (op==='test') {
      const result=await inspectOne('test');
      return output(result.matches?clean([result])[0]:result);
    }
    if (op==='scroll' && !p.selector) {await ensure();return output(await inspectOne('scroll'));}
    if (!p.selector) throw Error('Нужен selector либо visionId и elementId.');
    await ensure();
    const first=await node(p.selector,p.index);
    if (p.backendNodeId && p.backendNodeId!==first.backendNodeId) throw stale();
    if (op==='scroll') return output(await inspectOne('scroll'));
    const matches=await inspectOne('test');
    if (matches.matches!==1 && p.index==null) throw Error('Селектор неоднозначен. Укажите index.');
    if (op==='upload') {
      if (!isAbsolute(p.file) || /^[/\\]{2}/.test(p.file) || (await realpath(p.file)).toLowerCase()!==resolve(p.file).toLowerCase() ||
          !(await lstat(p.file)).isFile()) throw Error('Нужен обычный локальный файл.');
      if (!await invoke(function(){return this.matches('input[type=file]') && this.isConnected && !this.disabled;},[],first.objectId)) throw stale();
      await call('DOM.setFileInputFiles',{files:[p.file],backendNodeId:first.backendNodeId});
    } else if (op==='select'||op==='type') {
      if (!await invoke(setControl,[op,p.value],first.objectId)) throw Error('Поле не подтвердило требуемое значение.');
    } else if (op==='keys') {
      if (!await invoke(setControl,['focus',''],first.objectId)) throw stale();
      const options={key:p.key,modifiers:p.modifiers,windowsVirtualKeyCode:({Enter:13,Tab:9,Escape:27,Backspace:8,
        Delete:46,ArrowUp:38,ArrowDown:40,ArrowLeft:37,ArrowRight:39,Home:36,End:35,' ':32})[p.key]||p.key.toUpperCase().charCodeAt(0)};
      await call('Input.dispatchKeyEvent',{type:'keyDown',...options});
      await call('Input.dispatchKeyEvent',{type:'keyUp',...options});
    } else {
      const pos=await inspectOne('position');
      if (pos.error) throw Error('Элемент скрыт, недоступен или перекрыт. Проверьте снимок и прокрутку.');
      if ((await node(p.selector,p.index)).backendNodeId!==first.backendNodeId) throw stale();
      await call('Input.dispatchMouseEvent',{type:'mouseMoved',...pos});
      if (op==='click') {
        const check=await inspectOne('position');
        if (check.x!==pos.x || check.y!==pos.y || (await node(p.selector,p.index)).backendNodeId!==first.backendNodeId) throw stale();
        for(const type of ['mousePressed','mouseReleased']) await call('Input.dispatchMouseEvent',{type,...pos,button:'left',clickCount:1});
      }
    }
    return output({dispatched:true,action:op});
  });
  await live.verify();
  return {project:p.project,...live.execution,...data};
}
