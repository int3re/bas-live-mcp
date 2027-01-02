// Serialized as a fixed function in a CDP isolated world. The caller supplies
// only data. Do not write to the live DOM, focus elements or read form values.
export function readBrowserDocument(p) {
  const hidden='[redacted]';
  const secret=/password|passwd|secret|token|session|credential|api[-_]?key|authorization|cookie|card[-_]?number|one[-_]?time[-_]?code|\botp\b|пароль|токен/i;
  const privateNode=el=>secret.test([el.id,el.getAttribute('name'),el.getAttribute('autocomplete'),
    el.getAttribute('aria-label'),el.getAttribute('class')].join(' '));
  const box=el=>{
    const r=el.getBoundingClientRect();
    return {x:r.x+scrollX,y:r.y+scrollY,width:r.width,height:r.height};
  };
  function visible(el) {
    const r=el.getBoundingClientRect();
    if (!r.width || !r.height) return false;
    const style=getComputedStyle(el);
    return style.visibility==='visible' && style.display!=='none' && style.opacity!=='0';
  }
  const positions=new WeakMap();
  function path(el) {
    const parts=[];
    for (let node=el;node;node=node.parentElement) {
      if (node.id && !secret.test(node.id) && node.id.length<80) {
        const id='#'+CSS.escape(node.id);
        if (document.querySelectorAll(id).length===1) {parts.unshift(id);break;}
      }
      const name=CSS.escape(node.localName);
      if (!positions.has(node) && node.parentElement) {
        const counts=new Map();
        for (const s of node.parentElement.children) {
          const index=(counts.get(s.localName)||0)+1;
          counts.set(s.localName,index);
          positions.set(s,index);
        }
      }
      parts.unshift(name+':nth-of-type('+(positions.get(node)||1)+')');
    }
    return parts.join(' > ');
  }
  function attrs(el) {
    const data=Object.create(null);
    for (const a of Array.from(el.attributes).slice(0,48)) {
      if (/^(on|value$|srcdoc$|nonce$|integrity$|style$|srcset$)/i.test(a.name) || secret.test(a.name))
        data[a.name]=hidden;
      else data[a.name]=a.value.length>512?'[long]':a.value;
    }
    return data;
  }
  function markup(el,inner) {
    // importNode into an inert, detached document, never a clone in the live page.
    const copy=document.implementation.createHTMLDocument('').importNode(el,true);
    for (const node of [copy,...copy.querySelectorAll('*')]) {
      if (node!==copy && !copy.contains(node)) continue;
      if (node.matches('script,style,noscript,textarea,template,[contenteditable]:not([contenteditable=false])') ||
          (privateNode(node) && node.localName!=='html' && node.localName!=='body')) {
        if (node.localName==='template' && node.content) node.content.replaceChildren();
        node.textContent=hidden;
      }
      for (const a of Array.from(node.attributes)) {
        if (/^(on|value$|nonce$|srcdoc$|integrity$|srcset$|style$)/i.test(a.name) || secret.test(a.name) ||
            (node.localName==='meta' && a.name==='content') || /^(?:data|blob|javascript):/i.test(a.value))
          a.value=hidden;
        else if (/^(?:href|src|action|poster|formaction)$/i.test(a.name)) a.value=a.value.split(/[?#]/)[0];
      }
    }
    return inner?copy.innerHTML:copy.outerHTML;
  }
  const doc=document.documentElement;
  if (!doc) return {error:'document'};
  let matches;
  try { if (p.selector) matches=document.querySelectorAll(p.selector); }
  catch {return {error:'selector'};}
  const root=matches?matches[p.index||0]:['body','text','snapshot'].includes(p.op)?document.body:doc;
  if (!root) return {error:matches?'missing':'document'};
  if (p.op==='screenshot') {
    const masks=[];
    let extra;
    try { extra=(p.maskSelectors||[]).flatMap(css=>Array.from(document.querySelectorAll(css))); }
    catch {return {error:'selector'};}
    const candidates=document.querySelectorAll('input,textarea,select,iframe,frame,[contenteditable],[role=textbox],[id],[name],[autocomplete],[aria-label],[class]');
    const custom=new Set(extra);
    for (const node of new Set([...custom,...candidates])) {
      if (!custom.has(node) && !node.matches('input,textarea,select,iframe,frame,[contenteditable],[role=textbox]') &&
          !privateNode(node)) continue;
      const r=box(node);
      if (r.width && r.height) masks.push(r);
      if (masks.length>2000) return {error:'masks'};
    }
    return {masks,rect:matches?box(root):null,dpr:devicePixelRatio};
  }
  const protectedNode=el=>privateNode(el)||el.matches('script,style,input,textarea,select,[contenteditable]:not([contenteditable=false])');
  const label=el=>{
    if (protectedNode(el)) return hidden;
    let value=String(el.innerText??el.textContent??'');
    for (const sub of el.querySelectorAll('textarea,select,[contenteditable],[id],[name],[aria-label],[class]')) {
      if (!protectedNode(sub)) continue;
      const text=sub.innerText?.trim();
      if (text) value=value.replaceAll(text,hidden);
    }
    return value;
  };
  if (p.op==='text' || (p.op==='body' && p.format==='text')) return {content:label(root)};
  if (p.op==='html' || p.op==='body') {
    const doctype=p.op==='html' && !matches && document.doctype?
      new XMLSerializer().serializeToString(document.doctype)+'\n':'';
    const content=doctype+markup(root,p.op==='body');
    return content.length>32*1024*1024?{error:'size'}:{content};
  }
  if (p.op==='element') return {
    tag:root.localName,selector:path(root),matches:matches.length,index:p.index||0,
    visible:visible(root),rect:box(root),attributes:attrs(root),text:label(root).slice(0,2000),
    content:p.format==='text'?label(root):markup(root,false)
  };
  const snapshot=p.op==='snapshot';
  const rows=[],ids=new Map();
  const controls='a[href],button,input:not([type=hidden]),textarea,select,summary,[role],[tabindex],[contenteditable],h1,h2,h3,label';
  const walker=document.createTreeWalker(root,NodeFilter.SHOW_ELEMENT,{
    acceptNode:el=>el.matches('script,style,template,noscript') || protectedNode(el.parentElement)?
      NodeFilter.FILTER_REJECT:NodeFilter.FILTER_ACCEPT
  });
  let count=0,chars=0;
  for (let el=root;el;) {
    if (++count>60000) return {error:'size'};
    if (!snapshot || (el.matches(controls) && visible(el))) {
      const row={tag:el.localName};
      if (snapshot) {
        row.selector=path(el);
        row.label=(el.getAttribute('aria-label')||el.getAttribute('placeholder')||el.getAttribute('title')||
          (el.labels?.length?el.labels[0].innerText:'')||label(el)).trim().slice(0,240);
        row.role=el.getAttribute('role');
        row.disabled=el.matches(':disabled,[aria-disabled=true]');
        if (el.matches('a[href]')) row.href=el.href;
        if (el.localName==='input') row.type=el.type;
        if (el.matches('input[type=checkbox],input[type=radio]')) row.checked=el.checked;
      } else {
        row.index=rows.length;
        row.parent=ids.get(el.parentElement)??null;
        ids.set(el,row.index);
        row.attributes=attrs(el);
        row.text=privateNode(el)||el.matches('input,textarea,select,script,style,[contenteditable]')?hidden:
          Array.from(el.childNodes).filter(n=>n.nodeType===3).map(n=>n.nodeValue).join('').trim().slice(0,512);
      }
      chars+=JSON.stringify(row).length;
      if (chars>32*1024*1024) return {error:'size'};
      rows.push(row);
    }
    if (el===root && protectedNode(el)) break;
    el=walker.nextNode();
  }
  return snapshot?{title:document.title.slice(0,300),text:label(root).slice(0,3000),rows}:{rows};
}
