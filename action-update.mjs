// Serialized into the legacy BAS scenario page. No Node or user supplied code.
export function updateActions(input,{api,project,revision,assertTarget,updateState}) {
  const prior=updateState();
  const updater=window._ActionUpdater, model=updater && updater.model;
  if (!model || !window.App || !App.utils || typeof App.utils.filterTasks!=='function' ||
      typeof api.ProjectEditBatch!=='function' || typeof api.UpdateTasksCode!=='function' ||
      typeof _UndoManager.OnChange!=='function' || typeof api.ProjectBackup!=='function')
    throw Error('Эта сборка BAS не поддерживает безопасное обновление действий.');
  const explicit=input.force===true;
  if (prior.phase==='unknown' || prior.phase==='downgrade' || prior.target!==input.runtime)
    throw Error('Проверьте версии проекта и редактора. Переход на старую версию запрещён.');
  if (!explicit && !['pending','check_scope'].includes(prior.phase)) return;
  const list=App.utils.filterTasks('all');
  const ids=new Set(list.map(t=>t.id));
  const finished=model.get('tasks');
  const complete=prior.phase==='check_scope' && finished.length===list.length &&
    finished.every((t,i)=>t.id===list[i].id) && model.isSuccessfulUpdate();
  const job=window.__basMcpActionUpdate={
    source:prior.source,target:prior.target,project:project(),sequence:model.runSequence||0,
    phase:'preparing',total:list.length,completed:0,errors:0,failedIds:[],startedAt:Date.now(),
    cacheable:!explicit && _UndoManager.TotalSaves<=1 && (!model.runSequence || (complete && model.runSequence===1))
  };
  if (!explicit && complete) {
    Object.assign(job,{phase:'complete',completed:list.length,method:'native_existing',elapsedMs:0,revision:revision()});
    return;
  }
  if (!list.length) {job.phase='empty';return;}
  const invalid=list.filter(t=>!t.id || t.isDatDamaged || t.isDatEmpty || !t.dat || !_A[t.dat.s] ||
    !_TaskCollection.at(t.index) || Number(_TaskCollection.at(t.index).id)!==t.id);
  if (invalid.length || ids.size!==list.length) {
    Object.assign(job,{phase:'errors',errors:invalid.length||1,failedIds:invalid.slice(0,20).map(t=>t.id),reason:'invalid_or_unavailable'});
    return;
  }
  // Existing work in an editor is never auto-replayed, even across MCP restarts.
  if (!explicit && (model.runSequence || _UndoManager.TotalSaves>1)) {
    job.phase='review';job.reason='previous_activity';return;
  }
  const work=list.map(t=>_TaskCollection.at(t.index));
  // During a cold start BAS can report success even if its first form saved
  // defaults in place of explicit inputs. Reject that batch before autosave.
  const inputs=list.map(({dat})=>new Map((Array.isArray(dat.d)?dat.d:[])
    .filter(x=>x && x.id && !x.is_def && x.data!=null && x.data!=='')
    .map(x=>[x.id,JSON.stringify(x.data)])));
  delete window.__basMcpLastSave;
  const start=Date.now();
  function requireIdle() {
    assertTarget();
    if (model.get('isStarted') || (model.runSequence||0)!==job.sequence || _MainView.isEdit ||
        _MainView._ProjectEditBatchActive || _GobalModel.get('isscriptexecuting') ||
        _GobalModel.get('istaskexecuting') || _UndoManager.CurrentChanges.length)
      throw Error('busy');
  }
  // Use one native transaction and one redraw. The native action updater suppresses
  // its own undo records, so register its before/after images in the batch ledger.
  const h=Object.create(api);
  for (const key of ['_EditBatch','_EditBatchReplies','_VersionMemo'])
    Object.defineProperty(h,key,{get:()=>api[key],set:value=>{api[key]=value}});
  h.ProjectSetComments=async function() {
    const before=_TaskCollection.map(t=>t.toJSON());
    const errors=[];
    const previousSkip=window.VariablesUpdateSkip;
    job.method='native_batch';
    job.phase='updating';
    job.sequence=(model.runSequence||0)+1;
    let ok=false;
    try {
      ok=await this.UpdateTasksCode(work,errors,()=>{
        job.completed=model.get('successCount');
        job.errors=model.get('errorsCount');
      });
    } finally {
      if (_MainView.isEdit && _MainView._ProjectEditBatchActive) _MainView.taskcancel();
      window.VariablesUpdateSkip=previousSkip;
      job.sequence=model.runSequence||0;
      job.completed=model.get('successCount');
      job.errors=Math.max(errors.length,model.get('errorsCount'));
      job.failedIds=errors.slice(0,20).map(e=>Number(e.action_id)).filter(Number.isSafeInteger);
      const refresh=['code','name','color','donotexecuteduringrecord','parentid','fd'];
      for (let i=0;i<before.length;i++) {
        const old=before[i],task=_TaskCollection.at(i);
        if (!task || task.id!==old.id) {ok=false;continue;}
        const after=task.toJSON();
        if (refresh.some(k=>old[k]!==after[k])) _UndoManager.OnChange(old,after,i);
        if (old.parentid!==after.parentid) ok=false;
      }
    }
    job.phase='validating';
    if (!ok || job.errors || job.completed!==list.length || before.length!==_TaskCollection.length ||
        project()!==job.project || list.some((item,i)=>{
          const dat=api.TaskDat(work[i]);
          if (dat && Array.isArray(dat.d) && dat.d.some(x=>x && x.is_def===true &&
              inputs[i].has(x.id) && inputs[i].get(x.id)!==JSON.stringify(x.data))) {
            job.reason='inputs_reset';
            job.failedIds=[item.id];
            return true;
          }
          return !dat || dat.s!==item.dat.s || work[i]!==_TaskCollection.at(item.index);
        })) throw Error('validation');
    return {success:true};
  };
  async function run() {
    try {
      job.phase='backup';
      const backup=await api.ProjectBackup();
      if (!backup || !backup.success || !backup.backup_path) {job.reason='backup';throw Error();}
      requireIdle();
      job.backup=backup.backup_path;
      if (updater.modal && updater.modal.hide) updater.modal.hide();
      const result=await h.ProjectEditBatch({request_id:input.requestId,edits:[
        {op:'set_comments',comments:[{id:list[0].id,comment:work[0].get('name')||''}]}
      ]});
      if (!result || !result.success || result.review_required || job.completed!==list.length) {
        job.rolledBack=!!(result && result.rolled_back);
        job.reason=result && (result.outcome_unknown || result.recovery_required)?'recovery_required':job.reason||'batch_rejected';
        throw Error();
      }
      job.phase='complete';
      job.undoSteps=result.undo_steps;
      job.revision=revision();
    } catch (ignored) {
      job.phase='errors';
      job.errors=job.errors||1;
      job.reason=job.reason||'state_changed';
    } finally {
      job.elapsedMs=Date.now()-start;
      if (window.__basLiveMcpBusy==='upgrade') delete window.__basLiveMcpBusy;
    }
  }
  window.__basLiveMcpBusy='upgrade';
  void run();
}
