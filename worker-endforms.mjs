// Thread results are not ordinary continuations. A new result can only
// follow the final Main section. An existing action keeps its restart flag.
import {typedControls} from './worker-forms.mjs';

export const endDigests=Object.freeze({
  success:'eCQiTYFfLSnfVDBT2EzJ8Gz-ImBmlMTiWBrMUZyUmdY',
  fail:'2IlQnayP28GHSDvXh1YUFtTFjLjwjABKg6codzMnYno'
});
export function endForm(action) {
  const failed=action==='fail';
  const fields=[{id:failed?'FailMessage':'SuccessMessage',type:'constr',data:failed?'Failed':'Done',
    class:'string',classes:['string'],required:true,
    label:'Текст итога потока до 512 символов без подстановок.'}];
  if (failed) fields.push({id:'Check',type:'check',data:true,literalChoices:[true],
    label:'При вставке повторный запуск отключён. В исходном блоке настройка сохраняется.'});
  return {action,module:'BAS',fields,endAction:true,
    code:failed?'fail_user({{FailMessage}},{{Check}})':'success({{SuccessMessage}})'};
}

export function endMessage(text) {
  if(typeof text!=='string' || text.length<1 || text.length>512 || /[\x00-\x1f]|\[\[|\{\{/.test(text))
    throw Error('Укажите обычное сообщение результата до 512 символов без подстановок.');
  return text;
}

// Compare the entire original expression. Studio joins literal parts and
// references with " + ". No original code is transferred to a live plan.
export function matchEnding(form,row) {
  const {dat,code,action,id}=row;
  const failed=action==='fail';
  const message=form.fields[0],source=dat.d?.find(d=>d.id===message.id);
  const flag=dat.d?.find(d=>d.id==='Check');
  if (row.container || dat.role || dat.f?.length || dat.p || dat.d?.length!==form.fields.length ||
      ['uw','ut','uto','um','ue','usp'].some(k=>dat[k] && dat[k]!=='0') ||
      source?.type!=='constr' || source.class!=='string' || typeof source.data!=='string' ||
      (failed && (flag?.type!=='check' || typeof flag.data!=='boolean'))) return;
  const fields=[{...message,data:source.data,required:false}];
  if (failed) fields.push({...form.fields[1],data:flag.data,literalChoices:[flag.data]});
  try {
    const {js,f}=typedControls(action,fields);
    const value=f[message.id];
    const parts=Array.isArray(value) && value[0]==='text'?value.slice(1):[value];
    const native=parts.map(p=>typeof p==='string'?JSON.stringify(p):'VAR_'+p[1]).join(' + ');
    const call=msg=>failed?'fail_user('+msg+','+flag.data+')':'success('+msg+')';
    if (![call(native),call(js[message.id])].includes(code.trim().replace(/;$/,''))) return;
    return {...form,fields,dat,key:'p'+id,sourceId:id,updateOnly:true};
  } catch {return;}
}

export function checkEndPlacement(ctx,changes) {
  const ends=changes.filter(c=>c.op?.action==='__end');
  if (!ends.length) return;
  const last=ctx.rows.filter(r=>!r.parentId && !r.functionId).at(-1);
  const end=ends[0];
  const tail=changes.filter(c=>!c.draft && c.anchor===end.anchor && c.mode==='after');
  if (ends.length!==1 || !last || ['success','fail','die','return'].includes(last.action) ||
      end.mode!=='after' || end.anchor!==last.id || tail.at(-1)!==end)
    throw Error('Разрешён один итог потока после последнего блока Main. После него нельзя добавлять действия.');
}
