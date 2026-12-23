// Runs in the BAS scenario view. No free variables from Node or page-supplied scripts.
export async function editorRequest(op, input, nativeBatch, liveNative, route) {
  if (typeof _BASHelper === 'undefined' || !_BASHelper || typeof _TaskCollection === 'undefined' ||
      typeof _BASHelper.ProjectEditVersion !== 'function') throw Error('BAS ещё загружается или версия несовместима. Требуется BAS 31.3.4.');
  const api = _BASHelper;
  const project = () => String(_ProjectFileName || '').replace(/\\/g, '/');
  const revision = () => api.ProjectEditVersion().edit_revision;
  const playing = () => Boolean(_GobalModel.get('isscriptexecuting'));
  const editing = () => Boolean(_MainView._ProjectEditBatchActive || _MainView.isEdit ||
    (window._BASTests && window._BASTests.busy) || _GobalModel.get('isexecutionaborting'));
  const busy = () => Boolean(playing() || _GobalModel.get('istaskexecuting') || editing());
  const liveAllowed = () => playing() && !editing() && !_GobalModel.get('isstepnextactivated') &&
    !_GobalModel.get('run_only_one_enabled') && typeof window._BASHelperDebugBoundary!=='function';
  const state = () => ({
    project: project(), revision: revision(), busy: busy(), running:playing(),
    canEditNative:(!busy() || liveAllowed()) && (!window.__basLiveMcpBusy || window.__basLiveMcpBusy===op) &&
      !_UndoManager.CurrentChanges.length && !window.BrowserAutomationStudio_IsUpdateProjectActionsTakesPlace,
    actions: Math.max(0, _TaskCollection.length - 1),
    activeFunction: _GobalModel.get('function_name') || 'Main',
    nextActionId: _GobalModel.get('execute_next_id'), selection: api.ProjectGetEditorState().selected_action_ids
  });
  if (op === 'status') return state();
  function assertTarget() {
    if (!input.project || input.project !== project()) throw Error('Проект изменился. Вызовите bas_status и сверьте путь.');
    if (input.revision && revision() !== input.revision) throw Error('Версия сценария изменилась. Перечитайте bas_read и используйте новую revision.');
  }
  assertTarget();
  const idOf = t => Number(t.get('id'));
  const parentOf = t => Number(t.get('parentid') || 0);
  const isContainer = t => IsFunctionNode(idOf(t)) || /\bsection_insert\s*\(/.test(String(t.get('code') || ''));
  const tasks = () => _TaskCollection.filter(t => idOf(t) > 0);
  function get(id) {
    const t = id > 0 && FindTaskById(id);
    if (!t || idOf(t) !== id) throw Error('Нет действия ' + id + '. Перечитайте bas_read.');
    return t;
  }
  function describe(t, details) {
    const dat = api.TaskDat(t);
    const code = String(t.get('code') || '').replace(/^\s*\/\*Dat:[^*]+\*\/\s*/, '');
    const row = { id: idOf(t), parentId: parentOf(t), type: dat && dat.s || (IsFunctionNode(idOf(t)) ? 'function' : 'raw'),
      comment: String(t.get('name') || '').slice(0, 256), container: isContainer(t), codeChars: code.length };
    if (details) {
      const offset = input.offset || 0;
      row.code = code.slice(offset, offset + 32000);
      row.nextOffset = offset + row.code.length < code.length ? offset + row.code.length : null;
      if (dat && dat.s === 'custom') {
        const f = dat.d.find(x => x.id === 'Code');
        if (f && f.data !== code && typeof f.data === 'string') {
          row.source = f.data.slice(offset, offset + 32000);
          row.sourceChars = f.data.length;
          if (offset + 32000 < f.data.length) row.nextOffset = offset + 32000;
        }
      } else if (dat && Array.isArray(dat.d)) {
        row.fields = dat.d.slice(0, 60).map(f => ({id: f.id, type: f.type, class: f.class}));
      }
    }
    return row;
  }
  if (op === 'nativeInfo') {
    const target = input.id ? get(input.id) : null;
    const dat = target && api.TaskDat(target);
    if (target && (!dat || !dat.s || dat.role === 'slave' || IsFunctionNode(input.id)))
      throw Error('Укажите обычное действие BAS. Для Else меняйте родительский If.');
    return { ...state(), ids:Object.keys(_A), dat, comment:target && target.get('name') };
  }
  if (op === 'read') {
    if (input.id) return { ...state(), action: describe(get(input.id), true) };
    const rows = tasks().filter(t => input.parentId === undefined || parentOf(t) === input.parentId);
    const end = input.offset + input.limit;
    return { ...state(), matched: rows.length, rows: rows.slice(input.offset, end).map(t => describe(t, false)),
      nextOffset: end < rows.length ? end : null };
  }
  // A concurrent observer can be fetching an HTTP result while another client wants to step.
  // Wait only for the short MCP read, never queue a mutation behind a running script.
  for (let i=0; i<40 && window.__basLiveMcpBusy === 'http'; ++i)
    await new Promise(resolve => setTimeout(resolve, 25));
  assertTarget();
  const diagnostic = (op === 'variables' || op === 'log') && !(window._BASTests && window._BASTests.busy);
  const live=op==='native' && liveAllowed();
  if (!diagnostic && ((busy() && !live) || window.__basLiveMcpBusy)) {
    if (op === 'http') return { busy:true };
    throw Error('BAS занят. Дождитесь паузы и закройте окно редактирования действия.');
  }
  if (op === 'edit' || op === 'native' || op === 'step' || op === 'run' || op === 'backup' || op === 'undo') {
    if (!input.revision) throw Error('Для этой операции нужна revision.');
    if (_UndoManager.CurrentChanges.length) throw Error('В BAS есть незавершённые правки.');
  }
  function checked(r) {
    if (!r || r.is_error || r.success === false) throw Error((r && (r.error_text || r.error)) || 'Нет ответа от BAS.');
    return r;
  }
  function edit() {
    const { mode, id, code, comment } = input;
    const target = id ? get(id) : null;
    if (!target && mode !== 'first') throw Error('Укажите id действия.');
    if (mode === 'comment') return { op:'set_comments', comments:[{id, comment}] };
    if (mode === 'replace' || mode === 'remove') {
      const range = api.ProjectRangeIds(id, id);
      const dat = api.TaskDat(target);
      if (IsFunctionNode(id) || (dat && dat.role) || tasks().some(t=>parentOf(t)===id) ||
          range.error || !range.ids || range.ids.length !== 1 || Number(range.ids[0]) !== id)
        throw Error('Заменять и удалять можно только одиночные действия без вложений.');
      if (mode === 'remove') return {op:'remove_code', start_id:id, end_id:id};
    }
    if (!code || !code.trim() || /\/\*Dat:|\bsection_(?:insert|start|end)\s*\(/.test(code))
      throw Error('Передайте только тело «Выполнить код», без Dat и служебных секций.');
    let newId;
    do { newId = 100000000 + Math.floor(Math.random() * 800000000); } while (FindTaskById(newId));
    const dat = { s:'custom', v:1, f:[], uw:'0',ut:'0',uto:'0',um:'0',ue:'0',usp:'0',
      d:[{id:'Code',type:'constr',class:'expression',data:code}] };
    const actions = [{id:newId, parentid:0,
      name:comment === undefined && mode === 'replace' ? String(target.get('name') || '') : (comment || ''),
      code:'/*Dat:' + utf8_to_b64(JSON.stringify(dat)) + '*/\n' + code}];
    if (mode === 'replace') return {op:'replace_code',start_id:id,end_id:id,actions};
    if (mode === 'first') {
      const first = tasks().find(t => !parentOf(t) && !IsFunctionNode(idOf(t)));
      return {op:'insert_code',position:{task_id:first ? -idOf(first) : 0, parent_id:0}, actions};
    }
    const position = {task_id:mode === 'before' ? -id : id, parent_id:mode === 'inside' ? id : parentOf(target)};
    return {op:'insert_code', position, actions};
  }
  if (!diagnostic) window.__basLiveMcpBusy = op;
  try {
    if (op === 'edit' || op === 'native') {
      const instruction = op==='edit' && edit();
      const before = new Set(tasks().map(idOf));
      const undoStart = api.ProjectGetUndoState();
      const r = checked(op === 'native' ?
        await nativeBatch(input,{api,get,tasks,idOf,parentOf,isContainer,assertTarget,liveNative:live && liveNative,route}) :
        await api.ProjectEditBatch({request_id:input.requestId, edits:[instruction]}));
      // BAS briefly marks the editor busy while the native preview is updated.
      for (let i=0; !live && i<20 && busy(); ++i) await new Promise(resolve => setTimeout(resolve, 50));
      if (project() !== input.project) throw Error('Проект сменился после правки. Сверьте результат вручную.');
      const rows = tasks();
      const added = rows.filter(t => !before.has(idOf(t))).map(t => describe(t, false));
      rows.forEach(t => before.delete(idOf(t)));
      return { ...state(), changed:r.project_changed, undoSteps:r.undo_steps, added, removed:Array.from(before),
        ...(r.playback ? {playback:r.playback} : {}),
        ...(op==='native' && (input.mode==='update' || (live && input.mode==='replace')) ? {updated:describe(get(input.id),false)} : {}),
        undoStart, undoEnd:api.ProjectGetUndoState() };
    }
    if (op === 'undo') {
      const current = api.ProjectGetUndoState();
      if (current.edit_saves !== input.undoEnd.edit_saves || current.data_seq !== input.undoEnd.data_seq)
        throw Error('История BAS изменилась. Автоматическая отмена отклонена.');
      const r = checked(api.ProjectRestoreQuick({start_state:input.undoStart,expected_state:input.undoEnd}));
      return { ...state(), restored:r.restored };
    }
    if (op === 'backup') {
      const r = checked(await api.ProjectBackup());
      if (!r.backup_path) throw Error('BAS не подтвердил путь резервной копии.');
      return { ...state(), backup:r.backup_path };
    }
    if (op === 'run') {
      const current = Number(_GobalModel.get('execute_next_id'));
      if (input.id) {
        get(input.id);
        if (IsFunctionNode(input.id)) throw Error('Укажите действие внутри функции.');
        if (current !== input.id) {
          const move = GenerateCodeForMovingExecutionPoint(current,input.id);
          _WebInterfaceTasks.MovedExecutionPoint(current,input.id);
          BrowserAutomationStudio_Execute(move+'\nsection_start("test", '+input.id+')!',false);
          const ready = await api.DebugWaitFor(()=>Number(_GobalModel.get('execute_next_id')) === input.id &&
            !_GobalModel.get('istaskexecuting'),15000);
          if (!ready) throw Error('BAS не подтвердил точку запуска. Проверьте bas_status.');
        }
      } else if (current === 1) throw Error('Выполнение завершено. Передайте начальный id из bas_read.');
      assertTarget();
      if (busy() || _GobalModel.get('isexecutionaborting')) throw Error('Выполнение уже запущено или отменяется.');
      _GobalModel.set({isstepnextactivated:false,run_only_one_enabled:false});
      _MainView.play({preventDefault:function(){}});
      if (!_GobalModel.get('isscriptexecuting') && !_GobalModel.get('istaskexecuting'))
        throw Error('Нет подтверждения запуска. Проверьте bas_status и журнал перед повтором.');
      return { ...state(), started:true };
    }
    if (op === 'step') {
      get(input.id);
      const r = checked(await api.ProjectDebugFromTo({start_action_id:input.id, steps:input.steps,
        timeout_ms:input.timeoutMs, read_log:{lines:10}}, input.requestId, undefined, false));
      assertTarget();
      return { ...state(), stop:r.stop_reason, detail:r.stop_details, elapsedMs:r.elapsed_ms,
        executed:r.stop_reason === 'steps_done' ? r.executed_steps : undefined,
        stoppedAt:r.stopped_at_action_id, lines:r.log || [] };
    }
    if (op === 'variables') {
      const r = checked(await api.ProjectDebugGetVariables({names:input.names, max_length:input.maxLength}));
      assertTarget();
      return {variables:r.variables};
    }
    if (op === 'log') {
      const r = checked(await api.ProjectDebugReadLog({lines:input.limit, offset:input.offset,
        ...(input.query?{find:input.query}:{})}));
      assertTarget();
      return { total:r.total_lines, matched:r.matched_lines, lines:r.lines };
    }
    if (op === 'http') {
      // Fixed readout in the BAS engine. Never replay a request or read cookies.
      const source = '(function(){try{' +
        '_switch_http_client_main();var t=String(http_client_encoded_content("UTF-8")||"");' +
        'var r={status:http_client_status(),url:String(http_client_url()||""),headers:{},' +
        'body:t.slice(0,524288),fullLength:t.length,truncated:t.length>524288};' +
        'var names=["Content-Type","Content-Length","Content-Encoding","Retry-After"];' +
        'for(var i=0;i<names.length;i++){r.headers[names[i]]=String(http_client_header(names[i])||"");}' +
        'if(http_client_was_error()){r.error=String(http_client_error_string());}' +
        '_execute_sync_result("-BAS-EXECUTESYNC-ID-",r);' +
        '}catch(e){_execute_sync_result("-BAS-EXECUTESYNC-ID-",{is_error:true,error:String(e)});}})()';
      const r = checked(await api.DebugEngineQuery(source, 6000));
      assertTarget();
      return r;
    }
    throw Error('Unknown operation');
  } finally { if (!diagnostic) delete window.__basLiveMcpBusy; }
}
