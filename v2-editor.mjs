// Serialized into the shipped scenario helper. Only closed, typed commands cross this boundary.
export async function editorTools(p,{api,get,idOf,parentOf,tasks,state,checked,assertTarget,attributes,isContainer,busy}) {
  const cmd=p.command;
  const stack=async()=>checked(await api.ProjectDebugGetExecutionPoint());
  if (cmd==='stack') return {...state(),...await stack()};
  if (cmd==='debug') {
    const point=await stack();
    const id=point.execution_point_action_id;
    const points=p.breakpoints.slice();
    if (p.kind==='out' || p.kind==='over') {
      const current=p.kind==='over'?id:point.stack[0];
      if (!current || !FindTaskById(current)) throw Error('Нет текущего блока или внешнего вызова.');
      points.push({leave:current});
    }
    const result=checked(await api.ProjectDebugFromTo({steps:p.steps,breakpoints:points,
      timeout_ms:p.timeoutMs,read_log:{lines:8}},p.requestId,undefined,false));
    assertTarget();
    return {...state(),start:id,stop:result.stop_reason,detail:result.stop_details,stoppedAt:result.stopped_at_action_id,
      elapsedMs:result.elapsed_ms,executed:result.executed_steps};
  }
  if (cmd==='redo') {
    const current=api.ProjectGetUndoState();
    if (current.data_seq!==p.baseline.data_seq || current.data_index!==p.baseline.data_index)
      throw Error('История BAS изменилась после отмены.');
    const r=checked(api.ProjectRestoreQuickRedo({expected_state:p.expected}));
    return {...state(),restored:r.restored,changed:!!r.restored};
  }
  const edits=[],affected=new Set(),pending=[],changes=[];
  const mark=id=>{get(id);affected.add(id);};
  function range(op) {
    const r=api.ProjectRangeIds(op.start,op.end||op.start);
    if (r.error) throw Error(r.error);
    r.ids.forEach(mark);
    return r;
  }
  function setMeta(task,patch) {
    const id=idOf(task);
    mark(id);
    const before=attributes(task);
    const after=Object.assign({},before,patch);
    if(Object.keys(patch).every(k=>JSON.stringify(before[k])===JSON.stringify(patch[k])))return;
    changes.push({id,before,after});
    const values=Object.assign({},patch);
    if(values.fd)values.fd=JSON.stringify(values.fd);
    pending.push({task,values});
  }
  function signature(task,fields){
    if(!IsFunctionNode(idOf(task)) || ['Main','_AI_PLAYGROUND'].includes(task.get('name')))
      throw Error('Укажите заголовок пользовательской функции.');
    if(!api.BuildFunctionData || !api.ParseFunctionData)throw Error('Эта версия BAS не поддерживает редактирование сигнатуры.');
    const prev=attributes(task).fd || {};
    const next=Object.assign({},prev);
    const input=Object.assign({},fields);
    if(input.return){
      input.return=Object.assign({},api.ParseFunctionData(JSON.stringify(prev)).return,input.return);
      if(input.return.type!=='Object' && !fields.return.fields)delete input.return.fields;
    }
    const built=api.BuildFunctionData(input);
    if(built.error)throw Error(built.error);
    const normalized=JSON.parse(built.fd);
    if(input.params!==undefined)next.p=normalized.p;
    if(input.description_en!==undefined)next.fd=normalized.fd;
    if(input.description_ru!==undefined)next.fd_ru=normalized.fd_ru;
    if(input.rv!==undefined)next.rv=input.rv;
    if(input.return){
      for(const k of ['hr','rd','rd_ru','rf','rt','ra'])next[k]=normalized[k];
      if(!next.rv)next.rv=normalized.rv;
    }
    return next;
  }
  function destination(a) {
    const t=get(a.anchor);
    if(a.where==='inside'){
      if(!isContainer(t))throw Error('Для inside нужен контейнер.');
      const first=tasks().find(x=>parentOf(x)===a.anchor);
      return {task_id:first?-idOf(first):a.anchor,parent_id:a.anchor};
    }
    if(IsFunctionNode(a.anchor))throw Error('Для функции выберите inside.');
    const d=api.TaskDat(t);
    if(a.where==='before')return {task_id:-(d && d.role==='slave'?Number(d.master):a.anchor),parent_id:parentOf(t)};
    const root=d && d.role==='master'?Number(d.slave):a.anchor;
    let last=root;
    for (const x of tasks())if(parentOf(x)===root || (parentOf(x) && IsAnsectorOf(root,parentOf(x))))last=idOf(x);
    return {task_id:last,parent_id:parentOf(t)};
  }
  for(const a of p.edits) {
    if(a.kind==='attributes'||a.kind==='signature'){
      const task=a.id?get(a.id):api.FindFunctionTaskByName(a.name);
      if(!task)throw Error('Функция не найдена.');
      const patch=Object.assign({},a.attributes);
      if(a.schema)patch.fd=signature(task,a.schema);
      setMeta(task,patch);
    }else if(a.kind==='custom'){
      const task=get(a.id),src=api.TaskDat(task);
      if(!src || src.s!=='custom' || isContainer(task) || tasks().some(t=>parentOf(t)===a.id))
        throw Error('mode=update поддерживает только одиночное действие «Выполнить код».');
      const dat=JSON.parse(JSON.stringify(src));
      const fields=(dat.d||[]).filter(f=>f.id==='Code');
      if(fields.length!==1 || !a.code.trim() || /\/\*Dat:|\bsection_(?:insert|start|end)\s*\(|\0|\]\]>/.test(a.code))
        throw Error('Проверьте поле Code. Не передавайте Dat и служебные секции.');
      mark(a.id);
      fields[0].data=a.code;
      const values={code:'/*Dat:'+utf8_to_b64(JSON.stringify(dat))+'*/\n'+a.code};
      if(a.comment!==undefined)values.name=a.comment;
      if(Object.keys(values).some(k=>task.get(k)!==values[k]))pending.push({task,values});
    }else if (a.kind==='comment') {
      mark(a.id);
      edits.push({op:'set_comments',comments:[{id:a.id,comment:a.comment}]});
    } else if (a.kind==='move'||a.kind==='copy') {
      const source=range(a);
      if(a.kind==='move' && source.ids.includes(a.anchor))throw Error('Якорь находится внутри перемещаемого диапазона.');
      edits.push({op:a.kind==='move'?'move_code':'duplicate_code',start_id:a.start,end_id:a.end||a.start,
        position:destination(a)});
    } else if (a.kind==='rename_function'||a.kind==='duplicate_function') {
      const fn=api.FindFunctionTaskByName(a.name);
      if(fn)mark(idOf(fn));
      edits.push({op:a.kind,new_name:a.newName,...(a.kind==='rename_function'?{old_name:a.name}:{name:a.name})});
    } else if (a.kind==='extract') {
      const r=range(a);
      const captured=api.RemintCapturedRows(api.CaptureRangeRows(r));
      if (captured.some(t=>/\b(?:_break|_return|_goto|_continue)\s*\(/.test(t.code))) throw Error('Переходы между областями нельзя переносить автоматически.');
      const id=api.CreateTaskIdAllocator()();
      const save='MCP_RESULT_'+id;
      const dat={s:'executefunction',v:1,f:[],d:[{id:'FunctionName',type:'text',data:a.newName},{id:'Save',type:'var',data:save}]};
      edits.push({op:'add_function',name:a.newName,actions:captured},
        {op:'replace_code',start_id:a.start,end_id:a.end||a.start,actions:[{id,parentid:0,name:'',
          code:'/*Dat:'+utf8_to_b64(JSON.stringify(dat))+'*/\n_call_function('+a.newName+',{})!\nVAR_'+save+' = _result_function()'}]});
    } else if (a.kind==='skip') {
      for (const id of a.ids) {
        mark(id);
        if (IsFunctionNode(id)) throw Error('Выберите действия.');
        setMeta(get(id),{donotexecuteduringrecord:a.disabled});
      }
    } else if (a.kind==='rename_variable'||a.kind==='replace') {
      const rename=a.kind==='rename_variable';
      const hasName=(s,name)=>s.includes('[['+name+']]')||new RegExp('\\bVAR_'+name+'\\b').test(s);
      if (rename && tasks().some(t=>{
        const d=api.TaskDat(t);
        return hasName(String(t.get('code')),a.to) || (d && d.d && d.d.some(f=>f.type==='var'&&f.data===a.to));
      }))
        throw Error('Целевая переменная уже существует.');
      const sub=str=>rename?str.split('[['+a.from+']]').join('[['+a.to+']]')
        .replace(new RegExp('\\bVAR_'+a.from+'\\b','g'),'VAR_'+a.to):str.split(a.from).join(a.to);
      for(const task of tasks()) {
        const id=idOf(task);
        if (IsFunctionNode(id) || a.ids && !a.ids.includes(id)) continue;
        const comment=String(task.get('name')||'');
        if (!rename && a.scope==='comments') {
          if (sub(comment)!==comment) {mark(id);edits.push({op:'set_comments',comments:[{id,comment:sub(comment)}]});}
          continue;
        }
        const src=api.TaskDat(task);
        const dat=src && JSON.parse(JSON.stringify(src));
        let dirty=false;
        for (const f of (dat && dat.d) || []) {
          if (typeof f.data!=='string') continue;
          if (!rename && (f.id!==a.field || f.type==='var' || f.class==='expression' || dat.s==='custom')) continue;
          const next=rename && f.type==='var' && f.data===a.from?a.to:sub(f.data);
          if(next!==f.data){dirty=true;f.data=next;}
        }
        if (dirty) {mark(id);pending.push({task,dat});}
        else if (rename && hasName(String(task.get('code')||''),a.from))
          throw Error('Неподдерживаемая ссылка в блоке '+id+'. Переименование отменено.');
      }
    } else throw Error('Неизвестный тип правки.');
  }
  if(edits.length>40 && edits.every(e=>e.op==='set_comments')){
    const comments=[];
    for(const edit of edits)comments.push(...edit.comments);
    edits.splice(0,edits.length,{op:'set_comments',comments});
  }
  if(edits.length>40)throw Error('BAS поддерживает до 40 операций за транзакцию. Разделите пакет.');
  if(edits.length && api.ValidateProjectEditBatch){
    const errors=api.ValidateProjectEditBatch(edits);
    if(errors.length)throw Error(errors.map(e=>e.message).join(', '));
  }
  if (!p.apply || (!pending.length && !edits.length)) return {...state(),preview:!p.apply,changed:false,changes,
    affected:[...affected].slice(0,1000),total:affected.size,operations:edits.length+pending.length};
  assertTarget();
  const undoStart=api.ProjectGetUndoState();
  let impl=api;
  if (pending.length) {
    if (edits.length || p.edits.length!==1) throw Error('Правки полей применяются отдельной транзакцией.');
    // Use the native batch rollback and undo ledger, as in action-update.mjs.
    impl=Object.create(api);
    for(const k of ['_EditBatch','_EditBatchReplies','_VersionMemo'])
      Object.defineProperty(impl,k,{get:()=>api[k],set:v=>{api[k]=v}});
    impl.ProjectSetComments=async function(){
      const errors=[];
      const regenerate=pending.filter(x=>x.dat);
      try {
        for(const x of pending) {
          if (x.dat) this.WriteTaskDat(x.task,x.dat);
          else {
            // Backbone's change handler owns undo for regular attribute edits.
            x.task.set(x.values);
            for(const k of Object.keys(x.values))if(x.task.get(k)!==x.values[k])throw Error('BAS отклонил атрибут '+k);
          }
        }
        if (regenerate.length && (!await this.UpdateTasksCode(regenerate.map(x=>x.task),errors)||errors.length))
          throw Error('Ошибка генерации действий.');
        for(const x of regenerate) {
          const current=this.TaskDat(x.task);
          const fields=current && current.d;
          if (!fields || x.dat.d.some(f=>!fields.some(v=>v.id===f.id && JSON.stringify(v.data)===JSON.stringify(f.data))))
            throw Error('Редактор изменил параметры при генерации.');
        }
      } finally {
        if(regenerate.length && _MainView.isEdit && _MainView._ProjectEditBatchActive)_MainView.taskcancel();
      }
      return {success:true};
    };
    edits.push({op:'set_comments',comments:[{id:idOf(pending[0].task),comment:pending[0].task.get('name')||''}]});
  }
  const result=checked(await impl.ProjectEditBatch({request_id:p.requestId,expected_revision:p.revision,edits}));
  if(result.review_required || result.outcome_unknown) throw Error('Требуется сверка результата через bas_status. Не повторяйте пакет.');
  for(let i=0;i<20 && busy();i++)await new Promise(resolve=>setTimeout(resolve,50));
  if(state().project!==p.project)throw Error('Проект сменился после правки. Сверьте результат вручную.');
  return {...state(),changes,affected:[...affected].slice(0,1000),total:affected.size,changed:result.project_changed,
    undoSteps:result.undo_steps,undoStart,undoEnd:api.ProjectGetUndoState()};
}
