import {SourceMap} from 'node:module';

// Only statically imported functions enter the source map. The JSON argument
// line is deliberately unmapped so diagnostics cannot quote project data.
const compiled=new Map();
const legacy=new WeakMap();
async function asES5(fn){
  if(legacy.has(fn))return legacy.get(fn);
  // Load the compiler only if this renderer rejects the original syntax.
  // The closure keeps generated helpers local, even on repeated dispatches.
  const {default:ts}=await import('typescript');
  const original=fn.toString();
  const out=ts.transpileModule('var basMcpHelper = (\n'+original+'\n);',{
    fileName:'helper.ts',reportDiagnostics:true,
    compilerOptions:{target:ts.ScriptTarget.ES5,module:ts.ModuleKind.CommonJS,moduleDetection:ts.ModuleDetectionKind.Legacy,
      sourceMap:true,downlevelIteration:true,removeComments:true,newLine:ts.NewLineKind.LineFeed}
  });
  const issue=out.diagnostics.find(d=>d.category===ts.DiagnosticCategory.Error);
  if(issue)throw Error(ts.flattenDiagnosticMessageText(issue.messageText,' '));
  const body=out.outputText.replace(/^\/\/# sourceMappingURL=.*$/m,'');
  const result={source:'(function(){"use strict";\n'+body+'\nreturn basMcpHelper;\n})()',
    map:new SourceMap(JSON.parse(out.sourceMapText)),original:original.split(/\r?\n/)};
  legacy.set(fn,result);
  return result;
}
const data=x=>JSON.stringify(JSON.stringify(x)).replace(/[\u2028\u2029]/g,
  ch=>'\\u'+ch.charCodeAt(0).toString(16));
export function editorProgram(parts,op,input) {
  const lines=[],ranges=[];
  const add=([file,fn,es5])=>{
    const body=(es5?.source || fn.toString()).split(/\r?\n/);
    const start=lines.length;
    lines.push(...body);
    ranges.push({file,start,body,es5});
  };
  lines.push('(');
  add(parts[0]);
  lines.push(')('+(op==null?'':JSON.stringify(op)+',')+'JSON.parse('+data(input)+')');
  for(const part of parts.slice(1)){lines.push(',');add(part);}
  lines.push(')');
  return {expression:lines.join('\n'),ranges};
}

function contextError(error,ranges,version,stage) {
  const loc=error.basLocation;
  if(!loc)return error;
  const r=ranges.find(x=>loc.line>=x.start && loc.line<x.start+x.body.length);
  const title='BAS '+version+' '+stage+' ';
  if(!r)return Error(title+'('+ranges.map(x=>x.file).join(', ')+') — '+error.message);
  const i=loc.line-r.start;
  // The generated closure and the compiler input each add one header line.
  const entry=r.es5 && i>0 && r.es5.map.findEntry(i-1,loc.column);
  const mapped=entry?.originalLine>0 && entry.originalLine<=r.es5.original.length;
  const line=mapped?entry.originalLine:i+1;
  const column=mapped?entry.originalColumn:loc.column;
  const sample=(mapped?r.es5.original[line-1]:r.body[i]).trim().slice(0,160);
  return Error(title+r.file+':'+line+':'+(column+1)+' — '+error.message+' | '+sample);
}

// Parse without calling the function in the actual target renderer. QtScript
// executes project code separately. Only successful parses are memoized.
async function prepare(socket,identity,version,parts) {
  const prepared=[];
  for(const [file,fn] of parts) {
    const key=version+' '+identity+' '+file;
    const cached=compiled.get(key);
    if(cached?.[1]===fn){prepared.push(cached);continue;}
    const source=fn.toString();
    const ranges=[{file,start:1,body:source.split(/\r?\n/)}];
    const parse=code=>socket.call('Runtime.evaluate',{
      expression:'void (function(){return (\n'+code+'\n);})',returnByValue:true,silent:true
    },undefined,6000);
    let es5,diagnostic;
    try{
      await parse(source);
    }catch(e){
      const error=contextError(e,ranges,version,'preflight');
      if(!/\bSyntaxError\b/.test(e.message))throw error;
      diagnostic=error.message;
      try{
        es5=await asES5(fn);
        await parse(es5.source);
      }catch(failure){
        const detail=es5?contextError(failure,[{file,start:1,body:es5.source.split('\n'),es5}],version,'ES5'):failure;
        throw Error(diagnostic+' | ES5: '+detail.message);
      }
    }
    const entry=[file,fn,es5,diagnostic];
    prepared.push(entry);
    if(compiled.size>=128)compiled.delete(compiled.keys().next().value);
    compiled.set(key,entry);
  }
  return prepared;
}

export async function preflightEditor(socket,identity,version,parts) {
  const prepared=await prepare(socket,identity,version,parts);
  return prepared.map(([file,,es5,diagnostic])=>({file,syntax:es5?'es5':'native',diagnostic}));
}

export async function runEditorProgram(socket,identity,version,parts,op,input,timeout=12000){
  const prepared=await prepare(socket,identity,version,parts);
  const program=editorProgram(prepared,op,input);
  try{
    const reply=await socket.call('Runtime.evaluate',{expression:program.expression,returnByValue:true,awaitPromise:true},undefined,timeout);
    return reply.result.value;
  }catch(e){throw contextError(e,program.ranges,version,'helper');}
}
