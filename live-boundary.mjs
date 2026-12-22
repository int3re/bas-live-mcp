// BAS records the successor ID in the command it sends to the engine.
// A new immediate sibling must be visited before that precomputed successor.
// The one-shot belongs to this project, editor, playback and specific edge.
export function routeNext(edge,project) {
  const model=_GobalModel;
  const callback='BrowserAutomationStudio_NotRunningTask';
  const slot='__basMcpNativeBoundary';
  const prior=window[slot];
  const events='change:isscriptexecuting change:isexecutionaborting change:execute_next_id';
  if (prior) {
    if (prior.project===project && prior.edge.from===edge.from && prior.edge.to===edge.next &&
        window[callback]===prior.handler) {
      prior.edge.to=edge.to;
      return true;
    }
    prior.detach();
  }
  const original=window[callback];
  if (typeof original!=='function') return false;
  function detach() {
    model.off(events,detach);
    if (window[callback]===handler) window[callback]=original;
    if (window[slot] && window[slot].handler===handler) delete window[slot];
  }
  function handler(id,...args) {
    if (Number(id)===-3) return original.call(this,id,...args);
    detach();
    let next=id;
    try {
      if (Number(id)===edge.next && model===_GobalModel &&
          String(_ProjectFileName || '').replace(/\\/g,'/')===project &&
          model.get('isscriptexecuting') && !model.get('isexecutionaborting') &&
          Number(model.get('execute_next_id'))===(edge.cursor===undefined ? edge.from : edge.cursor) &&
          !model.get('isstepnextactivated') && !model.get('run_only_one_enabled') &&
          Number(model.get('current_run_until_target_id'))!==edge.next &&
          typeof window._BASHelperDebugBoundary!=='function') {
        const sibling=FindNextSiblingOrUpper(edge.from);
        if (sibling && Number(sibling.get('id'))===edge.to) next=edge.to;
      }
    } catch (_) { /* A changed editor must receive the original continuation. */ }
    return original.call(this,next,...args);
  }
  try {
    window[callback]=handler;
    if (window[callback]!==handler) return false;
    window[slot]={edge,project,handler,detach};
    model.on(events,detach);
    return true;
  } catch (_) {
    detach();
    return false;
  }
}
