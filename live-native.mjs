// Serialized into the BAS scenario page. No stop, play, step or engine commands.
// Compile with the normal updater against an unmodified editor, then publish
// the finished native rows in one JS turn inside BAS's undo transaction.
export function liveNative(input,ctx) {
  const {h,api,actionId,update,paired,branch,target,current,rows,idOf,parentOf,isContainer,assertTarget}=ctx;
  const {comment,dat}=input;
  const model=_GobalModel, view=_MainView;
  const playing=()=>!!model.get('isscriptexecuting') && !model.get('isexecutionaborting');
  const cursor=()=>Number(model.get('execute_next_id'));
  const currentId=()=>cursor()===0 && playing() && !IsFunctionExists('OnApplicationStart') ?
    Number(GetFirstNotFunctionId()) : cursor();
  const anchor=rows.find(t=>!IsFunctionNode(idOf(t)) && (api.TaskDat(t)||{}).role!=='slave');
  if (!anchor) throw Error('BAS не нашёл действие для сборки формы во время выполнения.');
  const activeAtStart=currentId();
  const flag=dat.s==='if' && dat.d.find(f=>f.id==='IfElse');
  if (branch) flag.data=!paired;
  if (flag && flag.data) {
    if (!paired) {
      const allocate=api.CreateTaskIdAllocator();
      let slaveId=allocate();
      while (slaveId===actionId) slaveId=allocate();
      Object.assign(dat,{role:'master',slave:slaveId,master:actionId,if_var:'_cycle_params().if_else'});
    }
  } else if (branch==='remove_else') {
    for (const key of ['role','slave','master','if_var']) delete dat[key];
  }

  async function compile() {
    // BAS pins the helper updater to the anchor ID. The anchor is only the
    // input to its scheduler. The form reads our draft and returns its code
    // here, never writing to the anchor or to the live task collection.
    const pin=idOf(anchor);
    const previousSkip=window.VariablesUpdateSkip;
    const restore=[];
    const patch=(key,fn)=>{
      const desc=Object.getOwnPropertyDescriptor(view,key);
      view[key]=fn;
      if (view[key]!==fn) throw Error('Несовместимая версия редактора BAS.');
      restore.push(()=>{ if (desc) Object.defineProperty(view,key,desc); else delete view[key]; });
    };
    let code,opened=false;
    const own=()=>window.BrowserAutomationStudio_IsHelperUpdate && view._ProjectEditBatchActive &&
      Number(view.helperUpdateTargetId)===pin;
    const metadata={functions:rows.filter(t=>IsFunctionNode(idOf(t))).map(t=>({
      name:JSON.stringify(JSON.stringify({n:GetFunctionDataOfThisNode(t.id).name,fd:t.get('fd')}))
    }))};
    if (dat.p && dat.p.pid && typeof PreviewManager!=='undefined')
      metadata.preview=await PreviewManager.fetch(dat.p.pid);
    const encoded=utf8_to_b64(JSON.stringify(dat));
    const details=JSON.stringify(metadata);
    try {
      patch('Edit',function(options) {
        if (!own() || opened || !options || !options.disableModal) return;
        opened=true;
        view.isEdit=true;
        window.VariablesUpdateSkip=true;
        BrowserAutomationStudio_EditStart(encoded,details);
      });
      patch('taskeditcustom',function(name,compiled) {
        if (opened && own() && !code && typeof compiled==='string') code=compiled;
        view.isEdit=false;
      });
      const errors=[];
      const ok=await api.UpdateTasksCode.call(h,[anchor],errors);
      if (!ok || !opened || !code) throw Error('BAS отклонил параметры. '+
        (errors.length ? String(errors[0].message).slice(0,320) : 'Не удалось собрать блок во время выполнения.'));
      const match=/^\s*\/\*Dat:([^*]+)\*\//.exec(code);
      const saved=match && JSON.parse(b64_to_utf8(match[1]));
      if (!saved || saved.s!==dat.s || (flag && flag.data &&
          (saved.role!=='master' || Number(saved.slave)!==Number(dat.slave) || Number(saved.master)!==actionId)))
        throw Error('BAS не подтвердил тип или связь блоков при сборке.');
      return {code,saved};
    } finally {
      for (const reset of restore.reverse()) reset();
      window.VariablesUpdateSkip=previousSkip;
      if (opened && view.isEdit) view.taskcancel();
    }
  }

  let atCommit,edge;
  function collectEdge(at,parent) {
    // BAS sends a leaf and its continuation together. Only redirect a normal
    // fall-through, never a jump, return, function call or an inner stack pop.
    const from=currentId();
    if (!playing() || from<=1 || at!==IndexOf(from)+1) return;
    const t=FindTaskById(from);
    if (!t || isContainer(t) || parentOf(t)!==parent ||
        /\b_(?:goto|long_goto|call|call_function|call_section|return|break|continue|thread_start)\s*\(/.test(t.get('code'))) return;
    const old=FindNextSiblingOrUpper(from);
    if (old && (parentOf(old)!==parent || IsFunctionNode(idOf(old)))) return;
    if (!old && parent) return;
    const next=old ? idOf(old) : 1;
    if (Number(model.get('current_run_until_target_id'))===next) return;
    return {from,next,to:actionId,cursor:cursor()};
  }

  // BAS runs the operation after validation and before its final undo snapshot.
  // All awaits end before the first collection mutation. No dispatcher can
  // observe an uncompiled action, even when a short action finishes mid-build.
  async function apply(edit) {
    const {code,saved}=await compile();
    assertTarget();
    if (model.get('isexecutionaborting') || _UndoManager.CurrentChanges.length)
      throw Error('Состояние редактора изменилось во время сборки блока.');
    const at=currentId();
    atCommit={running:playing(),current:at};
    if (branch && playing() && update && (at===actionId || IsAnsectorOf(actionId,at) ||
        (paired && (at===Number(current.slave) || IsAnsectorOf(Number(current.slave),at)))))
      throw Error('Нельзя менять структуру активной ветки If/Else до выхода из неё.');
    let parent,index;
    if (update) {
      if (FindTaskById(actionId)!==target) throw Error('Блок изменился во время сборки.');
      parent=parentOf(target);
      index=IndexOf(actionId);
      target.set('code',code);
      if (comment!==undefined) target.set('name',comment);
      target.attributes.code_precomputed=null;
    } else {
      const pos=edit.position;
      const problem=api.ValidateProjectEditPosition(pos);
      if (problem) throw Error(problem);
      parent=pos.parent_id;
      index=pos.task_id ? IndexOf(Math.abs(pos.task_id))+(pos.task_id<0?0:1) : _TaskCollection.length;
      edge=collectEdge(index,parent);
      _TaskCollection.add({id:actionId,name:comment||'',code,parentid:parent,donotexecuteduringrecord:false},{at:index});
    }
    if (branch==='remove_else') {
      const slave=FindTaskById(Number(current.slave));
      if (!slave || Number(api.TaskDat(slave).master)!==actionId) throw Error('Нарушена связь If и Else.');
      _TaskCollection.remove(slave);
    } else if (saved.role==='master') {
      const slaveId=Number(saved.slave);
      const slaveDat=Object.assign({},saved,{role:'slave'});
      const v=saved.if_var;
      const slaveCode='/*Dat:'+utf8_to_b64(JSON.stringify(slaveDat))+'*/\n_if(!'+v+
        ',function(){\nsection_insert()\n})!\ndelete '+v+';\n';
      if (paired) {
        const slave=FindTaskById(slaveId);
        if (!slave || Number(api.TaskDat(slave).master)!==actionId) throw Error('Нарушена связь If и Else.');
        slave.set('code',slaveCode);
      } else {
        let i=index+1;
        while (i<_TaskCollection.length) {
          const p=parentOf(_TaskCollection.at(i));
          if (p!==actionId && (!p || !IsAnsectorOf(actionId,p))) break;
          i++;
        }
        _TaskCollection.add({id:slaveId,name:'Else',code:slaveCode,parentid:parent,
          donotexecuteduringrecord:!!(update && target.get('donotexecuteduringrecord'))},{at:i});
      }
    }
    return {success:true,action_ids:[actionId]};
  }
  if (update) h.ProjectSetComments=apply;
  else h.ProjectInsertCode=apply;

  return function report() {
    const dispatched=update && (actionId===atCommit.current || actionId===activeAtStart);
    let effect=!atCommit.running ? 'playback-ended' : dispatched ? 'already-dispatched' : 'on-next-visit';
    if (edge && playing() && currentId()===edge.from && ctx.route(edge,input.project)) effect='next-boundary';
    return {actionId,activeAtStart,activeAtCommit:atCommit.current,runningAtCommit:atCommit.running,effect};
  };
}
