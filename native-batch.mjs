// Runs in the BAS scenario realm under editorRequest's project/revision lock.
export async function nativeBatch(input,{api,get,tasks,idOf,parentOf,isContainer,assertTarget,liveNative,route}) {
  const {mode,id,comment,dat}=input;
  if (!Object.prototype.hasOwnProperty.call(_A,dat.s) || dat.s==='custom')
    throw Error('В текущем редакторе нет нативного действия '+dat.s);
  const target=id && get(id);
  const current=target && api.TaskDat(target);
  const update=mode==='update' || (liveNative && mode==='replace');
  if (mode==='update' && (!current || current.s!==dat.s || current.role==='slave' || IsFunctionNode(id)))
    throw Error('Тип или структура блока изменились.');
  const rows=tasks();
  const hasChild=key=>rows.some(t=>parentOf(t)===key);
  if (mode==='replace') {
    const range=api.ProjectRangeIds(id,id);
    if (IsFunctionNode(id) || hasChild(id) || (current && current.role) ||
        range.error || !range.ids || range.ids.length!==1 || Number(range.ids[0])!==id)
      throw Error('Заменять можно только одиночные блоки. Для изменения полей используйте update.');
  }
  const actionId=update ? id : api.CreateTaskIdAllocator()();
  const paired=Boolean(update && current && current.role==='master');
  const flag=dat.s==='if' && dat.d.find(f=>f.id==='IfElse');
  const branch=flag && flag.data!==paired ? (paired ? 'remove_else' : 'add_else') : null;
  if (branch==='remove_else' && hasChild(Number(current.slave)))
    throw Error('В Else есть действия. Перенесите их перед отключением ветки.');
  if (branch) flag.data=paired; // structural change goes through BAS after regeneration
  function position() {
    if (mode==='first') {
      const first=rows.find(t=>!parentOf(t) && !IsFunctionNode(idOf(t)));
      return {task_id:first ? -idOf(first) : 0,parent_id:0};
    }
    if (mode==='inside') {
      if (!isContainer(target)) throw Error('Блок не допускает вложенных действий.');
      const first=rows.find(t=>parentOf(t)===id);
      return {task_id:first ? -idOf(first) : id,parent_id:id};
    }
    if (IsFunctionNode(id)) throw Error('Для функции выберите inside.');
    if (mode==='before') {
      const head=current && current.role==='slave' ? Number(current.master) : id;
      return {task_id:-head,parent_id:parentOf(target)};
    }
    const root=current && current.role==='master' ? Number(current.slave) : id;
    let last=root;
    for (const t of rows) if (parentOf(t)===root || (parentOf(t) && IsAnsectorOf(root,parentOf(t)))) last=idOf(t);
    return {task_id:last,parent_id:parentOf(target)};
  }
  const stub='fail("BAS action was not compiled");';
  const actions=[{id:actionId,parentid:0,
    name:comment===undefined && mode==='replace' ? String(target.get('name') || '') : (comment || ''),
    code:'/*Dat:'+utf8_to_b64(JSON.stringify(dat))+'*/\n'+stub}];
  const edits=[update ? {op:'set_comments',comments:[{id,comment:comment===undefined ? target.get('name') : comment}]} :
    mode==='replace' ? {op:'replace_code',start_id:id,end_id:id,actions} : {op:'insert_code',position:position(),actions}];
  if (branch && !liveNative) edits.push({op:branch,id:actionId});

  // BAS 31.3.4 has no generic "edit controls" batch operation. Extend the
  // single-target comment operation on a private receiver, not the global
  // helper. BAS still owns validation, undo/redo, rollback and UI refresh.
  const h=Object.create(api);
  for (const key of ['_EditBatch','_EditBatchReplies','_VersionMemo'])
    Object.defineProperty(h,key,{get:()=>api[key],set:value=>{api[key]=value}});
  // On toolbox.editFail BAS ends the form but may leave isEdit set. Release
  // only our own modal-free edit, while the batch still blocks user input.
  h.UpdateTasksCode=async function(...args) {
    const prior=window.VariablesUpdateSkip;
    const wasEditing=_MainView.isEdit;
    try { return await api.UpdateTasksCode.apply(this,args); }
    finally {
      if (!wasEditing && _MainView.isEdit && _MainView._ProjectEditBatchActive) {
        _MainView.taskcancel();
        window.VariablesUpdateSkip=prior;
      }
    }
  };
  if (update) h.ProjectSetComments=async function(edit) {
    if (JSON.stringify(current)!==JSON.stringify(dat)) {
      const affected=[target];
      this.WriteTaskDat(target,dat);
      if (paired) {
        const slave=get(Number(current.slave));
        const other=this.TaskDat(slave);
        if (!other || other.role!=='slave' || Number(other.master)!==id) throw Error('Нарушена связь If и Else.');
        this.WriteTaskDat(slave,Object.assign({},other,{d:dat.d}));
        affected.push(slave);
      }
      const errors=[];
      if (!await this.UpdateTasksCode(affected,errors))
        throw Error('BAS отклонил параметры. '+(errors.length ? String(errors[0].message).slice(0,320) : 'Проверьте поля.'));
    }
    if (comment!==undefined) return api.ProjectSetComments.call(this,edit);
    return {success:true};
  };
  // This hook runs before the batch is committed. A silent omission by
  // the BAS updater must roll the entire operation back, including inserts.
  h.ValidateInsertedCustomBodies=function(edit) {
    api.ValidateInsertedCustomBodies.call(this,edit);
    if (branch && !liveNative && edit.op!==branch) return;
    const saved=get(actionId);
    const actual=this.TaskDat(saved);
    const code=String(saved.get('code') || '').replace(/^\s*\/\*Dat:[^*]+\*\/\s*/,'').trim();
    if (!actual || actual.s!==dat.s || !code || code===stub || /^fail\(["']Code has not been generated/.test(code))
      throw Error('BAS не сгенерировал нативный блок '+dat.s);
    if (update && hasChild(actionId) && !isContainer(saved)) throw Error('Действие теряет вложенные блоки.');
    for (const key of input.checkKeys) {
      const expected=dat.d.find(f=>f.id===key);
      const f=(actual.d || []).find(f=>f.id===key);
      const value=branch && key==='IfElse' ? !paired : expected.data;
      if (!f || f.class!==expected.class || JSON.stringify(f.data)!==JSON.stringify(value))
        throw Error('Редактор изменил или отбросил поле '+key+'. Проверьте bas_native_schema.');
    }
    if (dat.f && (dat.f.length || actual.f && actual.f.length)) {
      const predicates=filters=>JSON.stringify((filters || []).map(f=>[String(f.tableid),String(f.columnid),f.type,f.val]));
      if (predicates(dat.f)!==predicates(actual.f)) throw Error('BAS изменил фильтры таблицы.');
    }
    for (const key of input.checkOptions) {
      const ok=key==='we' || key==='fa' ? actual.p && actual.p[key]===dat.p[key] :
        actual[key]===dat[key] && (key!=='uto' || dat.uto!=='1' || String(actual.uti)===String(dat.uti));
      if (!ok) throw Error('BAS не сохранил параметр '+key);
    }
    if (input.checkSelector && (!actual.p || !!actual.p.is_image!==!!dat.p.is_image ||
        (!dat.p.is_image && actual.p[actual.p.current]!==dat.p[dat.p.current])))
      throw Error('BAS не сохранил селектор.');
  };
  const report=liveNative && liveNative(input,{h,api,actionId,update,paired,branch,target,current,
    rows,idOf,parentOf,isContainer,assertTarget,route});
  const result=await h.ProjectEditBatch({request_id:input.requestId,edits});
  if (report && result && result.success && result.project_changed) result.playback=report();
  if (result && (result.outcome_unknown || result.recovery_required))
    throw Error('BAS не подтвердил откат. Сверьте проект через bas_read до следующего изменения.');
  return result;
}
