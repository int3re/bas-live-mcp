// Read the actual selector controls, including Studio's one-second waiter
// for a non-waiting read. The live caller applies its own upper bound.
export function selectorOptions(dat) {
  const {we=true,fa=true}=dat.p;
  if (typeof we!=='boolean'||typeof fa!=='boolean' ||
      (dat.uto!==undefined && !['0','1'].includes(dat.uto))) throw Error('Некорректные флаги поиска BAS.');
  const timed=dat.uto==='1';
  if (timed && !/^[1-9]\d{0,3}$/.test(dat.uti)) throw Error('Некорректный тайм-аут блока BAS.');
  const timeoutMs=dat.s==='exist'?undefined:!we?1000:timed?Number(dat.uti)*1000:undefined;
  return {we,fa,timeoutMs};
}

// Studio and the offline exporter spell the same CSS string differently.
// Compare only complete recognized statements. Never normalize inside a literal.
export function domSignature(code) {
  const tokens=/"(?:\\.|[^"\\])*"|[a-zA-Z_$][\w$]*|\d+|==|>=|&&|[().,=;!{}]|\s+/gy;
  const result=[];
  for (const line of code.trim().split(/\r?\n/)) {
    if (!line.trim() || line.trim()==='/*Browser*/') continue;
    const statement=[];
    tokens.lastIndex=0;
    while (tokens.lastIndex<line.length) {
      const match=tokens.exec(line);
      if (!match) return;
      const token=match[0];
      if (!token.trim()) continue;
      statement.push(token[0]==='"'?JSON.stringify(JSON.parse(token)):token);
    }
    if (statement.at(-1)===';') statement.pop();
    result.push(statement);
  }
  return JSON.stringify(result);
}
// Studio folds checkboxes into a single branch and renders waiter options
// directly into code. Rebuild that exact spelling from reviewed controls.
// Never register a block based on Dat or the action name alone.
export function studioDom(form,values,code) {
  const {action,dat}=form;
  const {we,fa,timeoutMs}=selectorOptions(dat);
  if (action==='exist') {
    const split=code.indexOf('\n_if(');
    if (split<0) throw Error('Missing visibility branch');
    return {code:values.Check ? code.replace('_if(true && ','_if(') : code.slice(0,split).trimEnd()};
  }
  const wait=(timeoutMs?'waiter_timeout_next('+timeoutMs+')':'')+
    (!fa?'\nwaiter_nofail_next();':'')+'\n'+
    (action==='waitelement' && values.Check?'wait_element_visible':'wait_element')+'(_SELECTOR)!';
  if (action==='waitelement') {
    const split=code.indexOf(';\n_if(');
    if (split<0) throw Error('Missing waiter branch');
    return {code:code.slice(0,split+1)+wait,timeoutMs};
  }
  const marker=';\nwait_element(_SELECTOR)!\nget_element_selector(_SELECTOR, false)';
  if (!code.includes(marker)) throw Error('Missing native selector');
  return {code:code.replace(marker,()=>';'+wait+'\nget_element_selector(_SELECTOR, false)'+
    (we && fa?'':'.nowait()')),timeoutMs};
}
