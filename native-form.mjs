// Serialized into the toolbox of the same BAS window. Render an installed form
// in inert template content. Never navigate, mount an editor or click Save.
export function nativeForm({action, image, functionName, functionProperties, list, databaseFilters}) {
  const has = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key);
  if (list) return Object.keys(_A).filter(k=>has(_MainView.templates,k) && typeof _MainView.templates[k]==='function');
  if (!has(_A,action) || !has(_MainView.templates,action) || typeof _MainView.templates[action] !== 'function')
    throw Error('BAS не зарегистрировал форму ' + action + '. Проверьте подключённые модули.');
  const template = document.createElement('template');
  const selector = {is_image:!!image,current:'css',version:'1.0',css:'',xpath:'',match:'',mousex:0,mousey:0,image_data:''};
  template.innerHTML = _MainView.templates[action]({
    data:[],unused:_U,model:{state:action,x:0,y:0,index:0},selector,function_params:CurrentParameters
  });
  const root = template.content;
  if (!root.firstElementChild) throw Error('BAS вернул пустую форму ' + action);
  const el = key => root.getElementById(key);
  const modes = new Map(Array.from(root.querySelectorAll('[data-selector-id]'),n=>[n.dataset.selectorId,n.textContent.trim()]));
  const fields = [];
  const clean = s => String(s || '').replace(/\s+/g,' ').trim().slice(0,200);
  for (const wrapper of root.querySelectorAll('[data-preserve=true]')) {
    const {preserveId:id,preserveType:type} = wrapper.dataset;
    const input = el(id);
    if (!input) continue; // e.g. an empty wrapper in BAS reset
    const label = wrapper.querySelector('label');
    const f = {id,type,data:input.value || ''};
    const text = clean(input.placeholder || (label && label.textContent));
    if (text) f.label = text;
    if (type === 'constr') {
      f.class = modes.get(id) || 'expression';
      const choices = ['string','int','expression'].filter(k=>k===f.class || wrapper.querySelector('a.'+k));
      f.classes = choices;
      if (f.class === 'int' && el(id+'_number')) f.data = el(id+'_number').value;
    } else if (type === 'select') {
      f.choices = Array.from(input.options,o=>({value:o.value,label:clean(o.textContent)}));
    } else if (type === 'check') f.data = input.checked;
    else if (type === 'filter') f.data = [];
    fields.push(f);
  }
  // BAS adds these controls after selecting a project function (funcchange).
  // Construct descriptors from the declared schema, without touching live DOM.
  let functions;
  if (el('FunctionName') && (el('FunctionParameters') || el('FunctionParametersNoReturn'))) {
    const list = _FunctionCollection.toJSON();
    functions = list.map(fn=>fn.name);
    const fn = functionProperties ? {name:functionName,properties:functionProperties}:list.find(fn=>fn.name===functionName);
    if(functionProperties && functions.indexOf(functionName)<0)functions.push(functionName);
    if (functionName && !fn) throw Error('В текущем проекте BAS нет такой функции.');
    if (fn && fn.properties) {
      for (const item of fn.properties.p || []) {
        const p=typeof item==='string'?{name:item}:item;
        if(!p || typeof p.name!=='string' || !p.name)throw Error('Проверьте параметры функции через bas_function_schema_get.');
        const numeric = /^Number/.test(p.type);
        const expr = p.type==='Expression' || p.type==='Boolean';
        const cls = expr ? 'expression' : numeric ? 'int' : 'string';
        const defined=p.defaults!==undefined && p.defaults!==null && p.defaults!=='';
        fields.push({id:'ParamId_'+tohex(p.name),type:'constr',label:clean(p.name),class:cls,
          classes:expr ? [cls] : [cls,'expression'],data:String(defined?p.defaults:(numeric?'0':p.type==='Boolean'?'true':''))});
      }
      if (fn.properties.hr && el('FunctionParameters'))
        fields.push({id:'Save',type:'var',data:fn.properties.rv || ''});
    }
  }
  const options = {};
  for (const [key,control] of Object.entries({wait:'waiter',target:'target',timeout:'timeout',move:'move',
    emulation:'emulation',scroll:'scroll-params'})) {
    const toggle=el('use-'+control);
    if (toggle) options[key] = key==='timeout' ? null : toggle.dataset.enabled==='true';
  }
  for (const [key,control] of [['waitElement','wait-element'],['failAction','fail-action']]) {
    const node=el('checkbox-'+control);
    if (node) options[key]=node.checked;
  }
  const needsSelector = !!root.querySelector('.path,.path2');
  const filterTypes = fields.some(f=>f.type==='filter') && typeof Filters!=='undefined' ? Object.keys(Filters.types) : undefined;
  // Database actions use a separate collection (Dat.f) for predicates.
  const result={action,fields,options,needsSelector,functions,filterTypes};
  if (el('database-filters-add')) {
    const operators={
      string:['StringNotEmpty','StringEmpty','StringContains','StringEquals'],
      int:['IntEquals','IntNotEquals','IntGreaterOrEqual','IntGreater','IntLessThan','IntLessThanOrEqual'],
      bool:['BoolIsTrue','BoolIsFalse'],
      date:['DateIsLessThan','DateGreaterThan','DateIsSameYear','DateIsSameMonth','DateIsSameDay','DateIsSameHour']
    };
    result.databaseTables=_Schema.map(t=>({id:String(t.id),columns:t.columns.map(c=>({
      id:String(c.id),label:clean(c.description),type:c.type,operators:operators[c.type] || []
    }))}));
    if (databaseFilters) result.preparedFilters=databaseFilters.map((entry,index)=>{
      const table=result.databaseTables.find(t=>t.id===entry.tableId);
      const column=table && table.columns.find(c=>c.id===entry.columnId);
      if (!column || !column.operators.includes(entry.type)) throw Error('Проверьте таблицу, столбец и тип фильтра BAS.');
      const needsValue=!['StringNotEmpty','StringEmpty','BoolIsTrue','BoolIsFalse'].includes(entry.type);
      if (needsValue!==!!entry.value) throw Error('Проверьте наличие value у фильтра '+entry.type);
      let val=null;
      if (entry.value) {
        const loader=new ResourceLoader();
        loader.SetIsPrerender(true);
        loader.SetIsString(entry.value.class==='string');
        val=loader.Resolve(String(entry.value.data)) || '""';
      }
      return {id:index+1,tableid:entry.tableId,columnid:entry.columnId,type:entry.type,val};
    });
  }
  return result;
}
