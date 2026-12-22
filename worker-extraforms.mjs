// Typed module forms from BAS 31.3.4. Pin the
// interface, select mapping and code together. No interface script is run.
import {createHash} from 'node:crypto';
import {lstat,readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {checkAlias,checkConfig,checkItem,resourceLookup} from './worker-resourceforms.mjs';

// Writing uses only module-owned methods that act on output books. Pin the
// engine and its named helpers too, since the template invokes them by name.
// These actions may discard content. They only operate on a workbook freshly
// created by the same thread, never on a pre-existing input or output book.
const generatedBooks={
  Excel_CreateFile:['Excel','qFiOkrsxWAUKQgRoMIcUvwvkMksqpdkXtf3k2Qr6Jgk'],
  Excel_DeleteRows:['Excel','MTmDofIFUTxoiQU6CXhCVtnFreA20xmUSqZawi3PADw'],
  Excel_DeleteSheet:['Excel','2k2AbGsBHfgM5YICZCIxdS2GmGd_BOCaBj02xNf_5LA'],
  Excel_ClearSheet:['Excel','fhbBgJVr_YnsU_Dx11hZyUKLCCcN9CgDYBUM5WY-Cbg'],
  Excel_ClearCell:['Excel','_ZNnHvqSIUd5E3QnSeebE3nWbm-3feHWXvss-EMbNMI'],
  Excel_ClearCellsRange:['Excel','lTfqLUWeCicrBqvYw02BBm302Sv1gVkt1XApFwbTh_4'],
  Excel_ConvertFromJSON:['Excel','DjWtCOQ4K75GUwVhYNwIfyQrPDz4VJPAmgWZYqMovJg'],
  Excel_SetFormulaToCell:['Excel','AGhgFEEEhCPMapVfwL4GKrD7mpDKxCJ9BG2sIRJ_i0w'],
  Excel_ImportToResources:['Excel','04uL_xcx9dviB6iOuoQRfzeCrGtCSXqpuRyFQgLv5Is'],
  Excel_ExportFromResources:['Excel','mFCw61n940Vn4dDIfNi8zcnWY9sf3QEsGeRuhATtfEc'],
  Excel_CloseFile:['Excel','AwegTg_5pu9_Z6pDDve0VMe8zgWMv6cEOAas3qtUQe4']
};
const workbookWriters={
  ...generatedBooks,
  Excel_WriteToCell:['Excel','pnjLWOHKIl1l2R-7RWTHqgCFdBWVtPG_JKM3Sbqv20I'],
  Excel_InsertRows:['Excel','TqiCklUfsOiiG2WYq_aztSixfAJbFN8FU_yxXfwh6p0'],
  Excel_WriteToSheet:['Excel','ddko8wZ5DrcB8GCYHQfkA06NNkcInfdFQxVyfnxnAS0'],
  Excel_WriteToCellsRange:['Excel','1XaB5Un9xOdUHY3M6ChYStitNZX12dnH6bXHej9ujIE'],
  Excel_AddSheet:['Excel','9wcDVmJvp4cORI-wSBSUpvAm0n7a6e6NIl3IFYjgb3Q'],
  Excel_RenameSheet:['Excel','fZOhUyubWqK9YBSe3Opj6MZaoDq28GOpM4XBu4Z2Fi0'],
  Excel_MoveSheet:['Excel','vSNtVhdQi0JM3OmJMWlNVF-Gs43mAlTVKS4INR3f6JA'],
  Excel_SetStyleToCell:['Excel','t8Wdmwlyw-zkblKBq_XUDCBT0Bfia7e0o5XuMU99oQs'],
  Excel_SetStylesToCell:['Excel','Wpa0dkIVCNLOK_TnrRhUcwmtERNoYUd5jceVluDho_k'],
  Excel_SetStyleToCellsRange:['Excel','qeMLVKS3L30ffti02JqpJYdAZL6vllZM7zAQuZhJ2fo'],
  Excel_SetStylesToCellsRange:['Excel','1h-PtG5zwPNJ81B4lL1wpbEU6pphPiV_cJRNU_tNPZU'],
  Excel_SetColumnWidth:['Excel','It__2mruQcP1L0nhaVAQsTNu1jUVCNVMPN9Sgv6oTiU'],
  Excel_SetRowHeight:['Excel','ZNYgah6aQ9SBmAZKS8tGVrjxwOoj_-zwb8xoGdVesr8'],
};
const excelEngine='Xbs4PKN_8ZveQ9Ee5jBmiwcPRzcX6Vx8QJZgRlJyDFM';

// These checks are also compiled into BAS. Keep them self-contained and
// within the QtScript subset. They never evaluate parameter text as code.
function workbookPath(path,output,generated,phase) {
  if (typeof path !== "string") throw Error("Invalid workbook path");
  var m=/^data\/(output\/)?([A-Za-z0-9_\u0400-\u04ff-][A-Za-z0-9_\u0400-\u04ff -]*)\.xlsx$/i.exec(path);
  if (!m || (output && !m[1]) || / $/.test(m[2]) || /^(con|prn|aux|nul|com[0-9]|lpt[0-9])$/i.test(m[2]))
    throw Error(output ? "Expected data/output/name.xlsx" : "Expected data/name.xlsx or data/output/name.xlsx");
  if (!generated && !/^data\/output\/mcp-/i.test(path)) return path;
  var alias=/^data\/output\/mcp-([a-z][a-z0-9_-]{0,47})\.xlsx$/.exec(path);
  if (!alias) throw Error("Use a new workbook like data/output/mcp-example.xlsx");
  if (!phase) return path;
  var pid=String(_get_application_process_id()), thread=String(thread_number());
  if (!/^[1-9][0-9]{0,9}$/.test(pid) || !/^[0-9]{1,10}$/.test(thread)) throw Error("Invalid workbook owner");
  var file="data/output/mcp-"+pid+"-"+thread+"-"+alias[1]+".xlsx";
  var books=GLOBAL._XLSX_THREAD_BOOKS || (GLOBAL._XLSX_THREAD_BOOKS={});
  var owned=Object.prototype.hasOwnProperty.call(books,file);
  var exists=JSON.parse(native("filesystem","fileinfo",file)).exists;
  if (phase==="create") {
    if (owned || (exists!==false && exists!==0)) throw Error("Workbook already exists");
  } else {
    if (exists!==true && exists!==1) throw Error("Generated workbook is missing");
    if (phase==="created") books[file]=true;
    else if (!owned) throw Error("Create the workbook in this thread first");
  }
  return file;
}
function workbookFields(f,action) {
  function invalid() { throw Error("Invalid workbook parameter"); }
  function integer(v,min,max) {
    if (typeof v !== "number" || v !== Math.floor(v) || v<min || v>max) invalid();
  }
  function column(s) {
    if (typeof s !== "string" || !/^[A-Z]{1,3}$/i.test(s)) invalid();
    var n=0;
    for (var i=0;i<s.length;i++) n=n*26+s.toUpperCase().charCodeAt(i)-64;
    integer(n,1,16384);
    return n;
  }
  function address(s) {
    var m=/^([A-Z]{1,3})([1-9][0-9]{0,6})$/i.exec(s);
    if (m) {
      integer(+m[2],1,1048576);
      return [column(m[1]),+m[2]];
    }
    m=/^([0-9]{1,5})\*([0-9]{1,7})$/.exec(s);
    if (!m) invalid();
    integer(+m[1],0,16383);
    integer(+m[2],0,1048575);
    return [+m[1]+1,+m[2]+1];
  }
  function sheet(s) {
    if (typeof s !== "string" || !/^[A-Za-z0-9_\u0400-\u04ff][A-Za-z0-9_\u0400-\u04ff .-]{0,30}$/.test(s) ||
        / $/.test(s)) invalid();
  }
  function style(key,value) {
    if (/^(bold|italic|underline|strikethrough|wrapText)$/.test(key)) {
      if (typeof value !== "boolean") invalid();
    } else if (key==="fontSize") integer(value,1,409);
    else if (key==="fontColor" || key==="fill") {
      if (typeof value !== "string" || !/^[0-9a-f]{6}$/i.test(value)) invalid();
    } else if (key==="horizontalAlignment") {
      if (typeof value !== "string" || !/^(left|right|center|justify)$/.test(value)) invalid();
    } else if (key==="verticalAlignment") {
      if (typeof value !== "string" || !/^(top|center|bottom)$/.test(value)) invalid();
    } else invalid();
  }
  for (var k in f) {
    if (!Object.prototype.hasOwnProperty.call(f,k)) continue;
    var x=f[k];
    if (typeof x !== "string" && typeof x !== "number" && typeof x !== "boolean") invalid();
    if (k==="SheetName" || k==="NewSheetName") sheet(x);
    if (k==="SheetIndexOrName" || k==="SheetIndex" || k==="NewSheetIndex") {
      if (x==="" && k!=="SheetIndexOrName") continue;
      if (typeof x==="number") integer(x,0,999999);
      else sheet(x);
    }
    if (k==="ColumnIndexOrName") {
      if (typeof x==="number") integer(x,0,16383);
      else column(x);
    }
    if (k==="CellAddress" || k==="FromCell" || (k==="ToCell" && x!=="")) address(x);
    if (k==="RowIndex") integer(x,0,1048575);
    if (k==="FromRow" && x!=="") integer(x,-1,1048575);
    if (k==="Height") integer(x,1,409);
    if (k==="Width") integer(x,1,255);
  }
  if (f.FromCell && f.ToCell) {
    var from=address(f.FromCell),to=address(f.ToCell);
    if (from[0]>to[0] || from[1]>to[1]) invalid();
    if (action==="Excel_ClearCellsRange" && (to[0]-from[0]+1)*(to[1]-from[1]+1)>65536) invalid();
  }
  if (action==="Excel_DeleteRows") {
    integer(f.FromRow,0,1048575);
    integer(f.ToRow,f.FromRow,Math.min(f.FromRow+65535,1048575));
  }
  if (typeof f.Data!=="undefined" && action!=="Excel_ConvertFromJSON") {
    if (typeof f.Data !== "string" || !f.Data || /[=@"'<>\\\/\u0000-\u0009\u000b\u000c\u000e-\u001f]/.test(f.Data) ||
        /(^|[:\r\n])\s*[+-](?![0-9]+([.,][0-9]+)?\s*([:\r\n]|$))/.test(f.Data) ||
        /(?:^|[\s:])(?:[a-z][a-z0-9-]*\.)+[a-z]{2,}(?:[\s:]|$)/i.test(f.Data)) invalid();
  }
  if (typeof f.StyleName!=="undefined") {
    var v=f.StyleValue;
    if (v==="true" || v==="false") v=v==="true";
    else if (f.StyleName==="fontSize" && /^[0-9]+$/.test(v)) v=+v;
    style(f.StyleName,v);
  }
  if (typeof f.Styles!=="undefined") {
    var obj=JSON.parse(f.Styles),count=0;
    if (!obj || typeof obj !== "object" || Array.isArray(obj)) invalid();
    for (var key in obj) {
      if (Object.prototype.hasOwnProperty.call(obj,key)) {
        style(key,obj[key]);
        count++;
      }
    }
    if (!count) invalid();
  }
}

// Excel takes a formula without a leading "=". Accept only arithmetic on
// numeric literals. No names, cell references, functions or workbook links.
function numericFormula(value) {
  function invalid() { throw Error("Use numeric Excel arithmetic such as (2+3)*4"); }
  if (typeof value!=="string" || value.length>256 || /[^0-9.()+*\x2f -]/.test(value)) invalid();
  var source=value.replace(/^ +| +$/g,""), depth=0, operand=true, signed=false;
  while (source.length) {
    var match=/^([0-9]{1,15}(?:\.[0-9]{1,15})?|[()+*\x2f-]) */.exec(source);
    if (!match) invalid();
    source=source.slice(match[0].length);
    var token=match[1];
    if (operand) {
      if (!signed && (token==="-" || token==="+")) { signed=true; continue; }
      if (token==="(") { if (++depth>16) invalid(); }
      else if (/^[0-9]/.test(token)) operand=false;
      else invalid();
      signed=false;
    } else if (token===")") {
      if (--depth<0) invalid();
    } else if (/^[+*\x2f-]$/.test(token)) operand=true;
    else invalid();
  }
  if (depth || operand) invalid();
}

// The stock converter clears every named sheet before writing it. Check the
// complete document first. Restrict its cells to plain text, numbers and flags.
function workbookJson(value) {
  function invalid() { throw Error("Expected Excel JSON with named sheets and plain rectangular rows"); }
  function columns(obj,allowed) {
    if (!obj || typeof obj!=="object" || Array.isArray(obj)) invalid();
    for (var k in obj) if (Object.prototype.hasOwnProperty.call(obj,k) && allowed.indexOf(k)<0) invalid();
    for (var c=0;c<allowed.length;c++) if (!Object.prototype.hasOwnProperty.call(obj,allowed[c])) invalid();
  }
  if (typeof value!=="string" || value.length>16384) invalid();
  var doc=JSON.parse(value), names=[], count=0;
  columns(doc,["sheets"]);
  if (!Array.isArray(doc.sheets) || !doc.sheets.length || doc.sheets.length>32) invalid();
  for (var s=0;s<doc.sheets.length;s++) {
    var item=doc.sheets[s];
    columns(item,["name","data"]);
    if (typeof item.name!=="string" || !/^[a-zA-Z0-9\u0400-\u04ff][a-zA-Z0-9_\u0400-\u04ff -]{0,30}$/.test(item.name) ||
        / $/.test(item.name) || /^(constructor|prototype)$/i.test(item.name) || names.indexOf(item.name.toLowerCase())>=0) invalid();
    names.push(item.name.toLowerCase());
    var rows=item.data;
    if (!Array.isArray(rows) || !rows.length || rows.length>512) invalid();
    for (var r=0;r<rows.length;r++) {
      var row=rows[r];
      if (!Array.isArray(row) || !row.length || row.length>128 || row.length!==rows[0].length) invalid();
      count+=row.length;
      if (count>4096) invalid();
      for (var j=0;j<row.length;j++) {
        var cell=row[j];
        if (typeof cell==="boolean" || (typeof cell==="number" && isFinite(cell))) continue;
        if (typeof cell!=="string" || cell.length>512 || /[^a-zA-Z0-9_\u0400-\u04ff ,%()-]/.test(cell) || /^ *-/.test(cell)) invalid();
      }
    }
  }
}

const workbookChecks={
  Excel_SetFormulaToCell:[numericFormula,'Formula'],
  Excel_ConvertFromJSON:[workbookJson,'Data']
};
const syncWriter=action=>Object.hasOwn(workbookWriters,action) &&
  action!=='Excel_CloseFile' && action!=='Excel_ImportToResources';

// Only an existing worker resource may supply the real sheet name. BAS imports
// a list of names, and a blank list would select the entire workbook.
function exportRows(entry,validate) {
  var rows=RMap(entry.id).toList();
  if (!Array.isArray(rows) || !rows.length || rows.length>1024 || rows.length!==entry.items.length)
    throw Error("Expected a nonempty local resource");
  var remaining=entry.items.slice();
  for (var i=0;i<rows.length;i++) {
    var row=validate(rows[i],false,false), index=remaining.indexOf(row);
    if (index<0 || /(^|:) *-/.test(row) || /[a-z0-9-]+\.[a-z]{2,}/i.test(row))
      throw Error("Unexpected local Excel data");
    remaining.splice(index,1);
  }
  return [entry.id];
}
function markExport(entry,book) {
  if (!entry.books) entry.books={};
  entry.books[book]=true;
}
function importSheet(entry,book,settings) {
  if (!entry.books || !Object.prototype.hasOwnProperty.call(entry.books,book) ||
      JSON.stringify(entry.settings) !== JSON.stringify(settings))
    throw Error("Export this local resource first and use matching resource settings");
  return entry.id;
}
function importRows(entry,validate,rows) {
  if (!Array.isArray(rows) || !rows.length || rows.length>1024) throw Error("Expected plain local Excel rows");
  var items=[];
  for (var i=0;i<rows.length;i++) items.push(validate(rows[i],false,false));
  entry.pendingRows=items;
  return [entry.id];
}
function finishImport(entry) {
  var rows=RMap(entry.id).toList();
  if (!entry.pendingRows || JSON.stringify(rows) !== JSON.stringify(entry.pendingRows))
    throw Error("Unexpected Excel import result");
  entry.items=entry.pendingRows;
  delete entry.pendingRows;
}
export function validateWorkbook(form,f,dat) {
  const path=form.fields.find(x=>x.workbook);
  if (!path) return;
  workbookPath(f.FilePath,!!path.outputBook,!!path.generatedBook);
  if (!path.outputBook) return;
  workbookFields(f,form.action);
  const check=workbookChecks[form.action];
  if (check) check[0](f[check[1]]);
  if (form.action==='Excel_ImportToResources') {
    checkAlias(f.SheetList);
    checkConfig(f.SuccessNumber,f.FailNumber,f.SimultaneousUsage,f.Interval,f.Check,f.Check2);
  }
  if (form.action==='Excel_ExportFromResources') checkAlias(f.ResourceList);
  if (syncWriter(form.action)) dat.uw='1'; // Excel's Sync flag uses BrowserAutomationStudio_UsesWaitCode.
}

const approved={
  ...workbookWriters,
  Archive_GetFileList:['Archive','talMPAPeJsHp5o3V77JZ3MwxPoESxA9wG29FlQFVTPc'],
  Checksum_String:['Checksum','pyn8NTi9w7OQqoEIXd4ztL3IrN5-RLiXdY5eDnr-Q1s'],
  Checksum_File:['Checksum','tZ-Km8JfRu8uMx4k9ES8VHRoH-Hi63PjiIQM6Ews77s'],
  Checksum_GetAlgorithmsList:['Checksum','s008paEJ8LxvgZipP8mKjFSjpfnD9vIY3xi2avbif2M'],
  Excel_ReadCell:['Excel','FaeM7ye_M7nGeMioIxXETUntYQR6wMgWs4CCz5dxvmI'],
  Excel_CountRows:['Excel','KKWoSjNRXhE08QE_XgAkC1lzQ1l9cq0WC2Yp6TeGhwo'],
  Excel_ReadRows:['Excel','pFQ30UOg0bf5izwl6dmyts4SKiIbpXMAxRE7ePcnx7E'],
  Excel_ReadSheet:['Excel','xHI0HsqAGgwoBDana88GuUcLA7uPK7whmsOISPebQU4'],
  Excel_ReadCellsRange:['Excel','f_5XdkxFh6IGvRElqT-RlajcbsU4vBB1qVsvj4xl-lY'],
  Excel_GetSheetsList:['Excel','kC_SdQahM9SVfr5lVFCScQ5ttSz2vWv4HdDTmKoMXkY'],
  Excel_ConvertToJSON:['Excel','SFvLsLuNVbwHkcVFHYXOYfuXd_N6C34Kz9zE7lfcYjM'],
  Excel_FindCell:['Excel','2odUSv0I0172spU8a-4g12qMf3xJFJ7nZkIegXNiSjE'],
  Excel_FindCells:['Excel','CnrTsub3jgfn1Il7PqcH3sQBGjATkGD6770WWW21I4k'],
  Excel_GetFormulaFromCell:['Excel','ABDwyIX2VIemkmMTwJdUgk4H3Un7jTG_lT04JfQdrLY'],
  Excel_GetCellStyle:['Excel','yrtE3ekcEs65EOR8EHtdl2-_fCw0KV9HAEkLPVlGZdI'],
  Excel_GetCellStyles:['Excel','BiHkAPnDZ8ObUgxn5tmhKqkf3siEivumy3goAR0rZ2M'],
  Excel_GetColumnWidth:['Excel','FalIbzrvPTTB048pOmpii6mgEsAEDq5XxD_wUU1QRxM'],
  Excel_GetRowHeight:['Excel','idcJTDLwK-4ENCc8Q8vb3MqVh8bvk-vMSIeAF9IsOR8'],
  filesystem_readfile:['FileSystem','dHZ9kIrMMXb772FzK5fk_s9Dvnp1GuVXPq8zLhfYNHo'],
  filesystem_fileinfo:['FileSystem','qo4FWNsefVyCoGsw-tD8Szq26ot7-Rt-T4aWrDOMlHM'],
  filesystem_file_to_list:['FileSystem','gqOFX2FfOOecyxaZib_GEUM1f3OszVieK3sonuADxDo'],
  asyncfunction_wait:['FunctionAsyncCall','415YY0qpC3orFulxucK59wPebEhxoBAV5kiHPUePOYI'],
  asyncfunction_result:['FunctionAsyncCall','xzRRUsMezJ8Qa-2ls1YWKrJ2dTJuWu07msgrgF8U48c'],
  imageprocessingload:['ImageProcessing','ols-CmHU9Jwi-7cZcBhbbeLG5bgBQHRZahAcTiJhDx0'],
  imageprocessingdelete:['ImageProcessing','PIyJ0FFgEYYoUzYW8EbloepAcX6Or2kyID9ROGcqPb0'],
  imageprocessingcreate:['ImageProcessing','QBRExD8Frbj2maS9Zqo0XMVMZ6Ajsk0f1-5MQU6gcZM'],
  imageprocessingconvert:['ImageProcessing','ipGWR3Y1Ip2dpaTr25S1T-sqjCDKD3eWCslytYVGoN8'],
  imageprocessingsetpixel:['ImageProcessing','z7cmT8uwSu-YrruYOfeJt-4MaVt19Wt2yzYCdx65GgE'],
  imageprocessingresize:['ImageProcessing','Q40rrM7SuBSo4UKXCSJ1JZmTq0c78thG0e_48jJsRAA'],
  imageprocessinginsert:['ImageProcessing','yXzimLiAAp80Fxo_bWajBaXm4yWNv4S9vzsGewNGYSM'],
  imageprocessingfill:['ImageProcessing','10fzXY41hQ9DD20t5lgB4aGBEaIdyNFWFokmRcQrjzY'],
  imageprocessingtext:['ImageProcessing','HLgbAjca1Scf1IoYUWxQ2_-u4gQC0VIOxtfQhKcCisY'],
  read_qr_code:['QRCode','b6YwrtJ27u3MUcqoUschZJ65D_K9BmoItkFhLBDN2ZI'],
  read_qr_code_element:['QRCode','9M9bYaV9G_KW9CY-BlxRt4AnXBqMHi7hsFX2ozkNSHc'],
  create_qr_code:['QRCode','YLddZlZMhs8smU6jPwA6k3s-fdj0l_ID_8bih94fnqA'],
  RegexpFirst:['RegularExpression','Kq0yZXuzSdiT_6XTU_3cjW0mS-2w5-9HKVJP_yaf4rc'],
  GetResouceLocation:['Resources','LrNfJscvQhlg_Afb6QRSXZfKgx4tWpUMIf7YXJ4TBW4'],
  ResourceLength:['Resources','SRS-WI0OoWCAc5eSv3YLRjU6eI6MpBhn4RO8GRYxdPU'],
  split_to_lines:['String','QyxyoHKRA5pcvhzQClHEWxf0VTW9zWC0JUazMqcE0G0'],
  parse_csv_string:['String','1oX0oMywpXCpA5ujlW_GJVaQpe17OLJ_Esebk__wfUc'],
  ThreadSync_SemaphoreInfo:['ThreadSync','Bvt7BYKMbXU69eWqbWjm0KXPSw4i78tFtKAnElpTEVI'],
  normalize_url:['URL','_R8mjPvdq4hDpTc1Cgdp-stHGTGIfj-fWkfYRH4Gto8'],
  parse_url:['URL','Te9-T7Ha6XinbuH_x3m9wmpZKxKetv8dfj9kyqUxZKo'],
  generate_url:['URL','G3apK6_zAbWSxar-MD_vYoXOTPxqeE488JUTKTGa1gg'],
  change_url:['URL','E0vIKSp7c6zJCdlFLk66pYgflIlef69_mDO7GJOGU58'],
  punycode:['URL','bJcr4fZ2k9rC7YO_xmTV2w8QC19xxbpQrvv-GBFzg5c'],
  url_component:['URL','IIUnLnpFbqgPjshXH-MtW8FPD6msAGIk5f0-yD8Abd0']
};
const optional=new Set(['Archive','Checksum','Excel']);
const dataTypes=['txt','csv','json','xml','tsv','md','log'];
const resourceActions=new Set(['ResourceLength','GetResouceLocation']);
async function read(dir,name) {
  if (typeof name!=='string' || !/^[\w.-]+\.js(?:on)?$/.test(name)) throw Error('Invalid BAS module file name');
  const file=join(dir,name);
  const info=await lstat(file);
  if (!info.isFile() || info.size>3*1024*1024) throw Error('Invalid BAS module file');
  return (await readFile(file,'utf8')).replace(/^\uFEFF/,'').replace(/\r\n/g,'\n').trim();
}

function controls(module,action,ui,select) {
  const required=new Set(Array.from(select.matchAll(/\bif\s*\(\s*(\w+)\[["']original["']\](?:\.length)?\s*===?\s*0\s*\)/g),
    m=>m[1]==='TextString'?'Text':m[1]));
  const fields=[];
  if (action==='read_qr_code_element')
    fields.push({id:'Selector',type:'constr',class:'string',classes:['string'],data:'',required:true});
  const pattern=/\$\(['"]#(variable_constructor|input_constructor|resource_constructor|checkbox|radio|combobox)['"]\)\.html\(\)\)\(\s*\{([\s\S]*?)\}\s*\)\s*%>/g;
  for (const [,kind,body] of ui.matchAll(pattern)) {
    const id=/\bid\s*:\s*["'](\w+)["']/.exec(body)?.[1];
    if (!id || fields.some(f=>f.id===id)) return;
    if (module==='URL' && ['username','password'].includes(id)) continue;
    if (action==='create_qr_code' && id==='filepath') continue; // Return base64 only.
    if (kind==='variable_constructor') {
      // The first capture/column is a single BAS variable. The full set is
      // available in GroupsAsList or ResultAsList.
      const data=id==='VariablesList'?'CSV_FIRST_ITEM':/\bdefault_variable\s*:\s*["']([A-Z_0-9]+)/.exec(body)?.[1];
      if (!data) return;
      fields.push({id,type:'var',data,required:true});
    } else if (kind==='checkbox' || kind==='radio') {
      fields.push({id,type:'check',data:/\bchecked\s*:\s*true/.test(body)});
    } else if (kind==='combobox') {
      const choices=Array.from(body.matchAll(/\bvalue:\s*"(\w+)"/g),m=>({value:m[1],label:m[1]}));
      if (!choices.length) return;
      fields.push({id,type:'select',choices,data:choices[0].value});
    } else if (kind==='resource_constructor') {
      fields.push({id,type:'constr',class:'string',classes:['string'],data:'',required:true,resourceName:true});
    } else {
      let mode=/\bdefault_selector\s*:\s*["'](string|int|expression)["']/.exec(body)?.[1];
      if (!mode) return;
      const literal=mode==='int'?/\bvalue_number\s*:\s*(-?\d+|"")/.exec(body)?.[1]:
        /\bvalue_string\s*:\s*("(?:\\.|[^"\\])*")/.exec(body)?.[1];
      // Fixed separator and URL pattern defaults don't need an executable
      // editor expression. Explicit overrides are plain string values.
      let data=mode==='expression' || literal===undefined?'':String(JSON.parse(literal));
      if (mode==='expression' && id!=='ThreadId') mode='string';
      const field={id,type:'constr',class:mode,data};
      if (required.has(id)) field.required=true;
      if (module==='Excel' && ['SheetIndexOrName','ColumnIndexOrName'].includes(id))
        field.classes=['int','string','expression'];
      if (module==='FileSystem' && id==='Value' || module==='Checksum' && id==='filePath') field.dataFile=dataTypes;
      if (module==='Archive' && id==='ArchivePath') field.dataFile=['zip','7z','rar'];
      if (module==='Excel') {
        if (id==='FilePath') {
          field.workbook=true;
          field.classes=['string'];
          if (Object.hasOwn(generatedBooks,action)) {
            field.generatedBook=true;
            field.example='data/output/mcp-example.xlsx';
          }
        }
        if (action==='Excel_DeleteRows' && ['FromRow','ToRow'].includes(id)) field.required=true;
        if (id==='SheetList' || id==='ResourceList') {
          field.required=true;
          field.label='Одно локальное имя из CreateResource в этом потоке. Сначала выполните экспорт в новую книгу.';
          field.example='Example';
        }
        if (action==='Excel_SetFormulaToCell' && id==='Formula') field.example='(2+3)*4';
        if (action==='Excel_ConvertFromJSON' && id==='Data')
          field.example='{"sheets":[{"name":"Sheet1","data":[ ["Item",2] ]}]}';
        if (Object.hasOwn(workbookWriters,action)) {
          if (id==='FilePath') field.outputBook=true;
          // A worker revision must carry the actual values that were checked.
          // An expression or late-bound variable could change between checks.
          field.classes=['SheetIndexOrName','SheetIndex','NewSheetIndex','ColumnIndexOrName'].includes(id)
            ? ['int','string'] : [mode];
        }
      }
      if (field.dataFile) field.classes=['string'];
      fields.push(field);
    }
  }
  return fields;
}

// The reviewed select handlers bind placeholders to controls via local
// variables. A few have output aliases (ErrorString -> Error, etc.).
function placeholders(select) {
  const ids=new Map();
  for (const [,name,id] of select.matchAll(/\bvar\s+(\w+)\s*=\s*(?:GetInputConstructorValue\(\s*|(?:this\.\$el\.find|\$)\(\s*#?)["']#?(\w+)/g)) ids.set(name,id);
  const pairs=select.split('_.template(').at(-1).split('})')[0];
  const map=new Map();
  for (const [,name,value] of pairs.matchAll(/(?:\{|,)\s*["']?(\w+)["']?\s*:\s*(?:["']VAR_["']\s*\+\s*)?(\w+)/g)) {
    map.set(name,ids.get(value) || value);
  }
  return map;
}

function render(module,action,code,fields,select) {
  const map=placeholders(select);
  // All timeouts below are the stock BAS defaults without per-step overrides.
  code=code.replaceAll('<%= timeout_value() || 60000 %>','60000').replaceAll('<%= timeout_waiter() %>','');
  if (syncWriter(action)) {
    if (map.get('Sync')!=='BrowserAutomationStudio_UsesWaitCode') return;
    code=code.replace('<%= Sync %>','true');
  }
  if (resourceActions.has(action)) map.set('key','ResourceName');
  if (action==='RegexpFirst' || action==='parse_csv_string') {
    code=code.replace(/<% var list = variable\.split\(","\) %>/,'')
      .replace(/<% for\(var i = 0;i < list\.length; i\+\+\)\{ %>([\s\S]*?)<% } %>/,'$1')
      .replaceAll('<%= i %>','0')
      .replace(/VAR_<%= list\[(?:0|i)\] %>/g,action==='RegexpFirst'?'{{Result}}':'{{VariablesList}}')
      .replace('VAR_<%= all %>','{{ResultAsList}}');
  }
  if (action==='split_to_lines') {
    code=code.replace(/<%if\(limit!=='""'\)\{%>,<%= limit %><%}%>/,',({{limit}} || 0)')
      .replace('<%= separator %>','({{separator}} === "" ? /\\r?\\n/ : {{separator}})');
  }
  if (action==='read_qr_code_element') {
    // The pinned module uses the same CSS GetPath contract as screenshot.
    // Assign only the decoded, non-authentication text to the worker variable.
    code=code.replace('<%= waiter %>','_SELECTOR = {{Selector}};\nwait_element(_SELECTOR)!')
      .replaceAll('<%= path %>','get_element_selector(_SELECTOR, false)')
      .replace('_qr.read(_result())',
        '(function(s){if(typeof s !== "string" || /(?:otpauth|wifi|fido|openid|oauth|login|password|token|secret|session|bearer|private[_-]?key|api[_-]?key|credential|2fa|totp|hotp|cookie|authorization|:\\/\\/[^\\/?#]*@)/i.test(s))'+
        ' throw Error("Unsupported QR payload"); return s;})(_qr.read(_result()))');
  }
  if (action==='create_qr_code') {
    code='{{Save}} = _qr.create({{data}}, {ecc:{{ecc}}, scale:{{scale}}, border:{{border}}})';
  }
  if (module==='Checksum') {
    code=code.replace(/<% if\(base64==true\).*?<% } %>/,'"inputEncoding":({{Check}} ? "base64" : "utf8"),')
      .replace(/<% if\(outputLength.*?<% } %>/,'"outputLength":({{outputLength}} === "" ? void 0 : {{outputLength}}),')
      .replace(/<% if\(\[.*?<% } %>/,'String({{outputEncoding}}).replace(/ encoded$/, "")');
  }
  if (action==='punycode' || action==='url_component') {
    const branches=code.match(/<% if\(encode\) \{ %>\s*(.*?)\s*<% }else\{ %>\s*(.*?)\s*<% } %>/s);
    if (!branches) return;
    code='if ({{Select}} === "encode") {\n'+branches[1]+'\n} else {\n'+branches[2]+'\n}';
  }
  if (action==='parse_url') code=code.split('\n').filter(line=>!/<%= (username|password) %>/.test(line)).join('\n');
  if (action==='change_url' || action==='generate_url') {
    const options='(function(p){for(var k in p) if(p[k]==="") delete p[k]; return p;})'+
      '({protocol:{{protocol}},host:{{host}},port:{{port}},pathname:{{path}},query:{{query}},hash:{{hash}}})';
    code=code.replace(/\{<%= \[\["protocol".*?%>\}/,()=>options);
  }
  if (action==='normalize_url') {
    code=code.replace('<%= force_http %>','(!{{Check11}} && {{Check2}})')
      .replace('<%= force_https %>','(!{{Check11}} && {{Check3}})')
      .replace('<%= remove_query_parameters %>','({{remove_query_parameters}} || [/^utm_\\w+/i])')
      .replace('<%= remove_directory_index %>','({{remove_directory_index}} || [/^index\\.[a-z]+$/])');
  }
  code=code.replace(/<%=\s*(\w+)\s*%>/g,(token,key)=>map.has(key)?'{{'+map.get(key)+'}}':token);
  for (const field of fields) {
    const ref='{{'+field.id+'}}';
    if (field.workbook) {
      const path=phase=>'('+workbookPath.toString()+')('+ref+','+!!field.outputBook+','+
        !!field.generatedBook+','+JSON.stringify(phase)+')';
      // Check the final typed parameters in the prepared project as well,
      // before BAS can open the book. Never pass a source fragment as data.
      const args=fields.map(f=>JSON.stringify(f.id)+':{{'+f.id+'}}').join(',');
      const checks=[];
      if (field.outputBook) checks.push('('+workbookFields.toString()+')({'+args+'},'+JSON.stringify(action)+')');
      const extra=workbookChecks[action];
      if (extra) checks.push('('+extra[0].toString()+')({{'+extra[1]+'}})');
      checks.push(path(action==='Excel_CreateFile'?'create':'access'));
      code=code.replaceAll(ref,()=>'('+checks.join(',')+')');
      // Register only after the synchronous creation callback and a second
      // filesystem check. A failed or interrupted create grants no ownership.
      if (action==='Excel_CreateFile') code+='\n;'+path('created')+';';
      if (action==='Excel_ExportFromResources') {
        const entry=resourceLookup('{{ResourceList}}');
        const list='('+exportRows.toString()+')('+entry+','+checkItem.toString()+')';
        const target='"ResourceList":({{ResourceList}})';
        if (code.split(target).length!==2) return;
        code=code.replace(target,()=>'"ResourceList":('+list+')');
        code+='\n;('+markExport.toString()+')('+entry+',{{FilePath}});';
      }
      if (action==='Excel_ImportToResources') {
        const entry=resourceLookup('{{SheetList}}');
        const config='('+checkConfig.toString()+')({{SuccessNumber}},{{FailNumber}},{{SimultaneousUsage}},{{Interval}},{{Check}},{{Check2}})';
        const name='('+importSheet.toString()+')('+entry+',{{FilePath}},'+config+')';
        // Inspect exactly the CSV list that the pinned import function reads
        // before it clears the worker's resource. Never pass a user sheet ID.
        const read='_call_function(Excel_ReadSheet,{"FilePath":'+path('access')+',"SheetIndexOrName":'+name+
          ',"DataFormat":"CSV list","Timeout":60000})!\n';
        const list='('+importRows.toString()+')('+entry+','+checkItem.toString()+',_result_function())';
        const target='"SheetList":({{SheetList}})';
        if (code.split(target).length!==2) return;
        code=read+code.replace(target,()=>'"SheetList":('+list+')');
        code+='\n;('+finishImport.toString()+')('+entry+');';
      }
    } else if (field.dataFile) {
      const pattern='^data\\/[A-Za-z0-9_\\u0400-\\u04ff -]+\\.(?:'+field.dataFile.join('|')+')$';
      code=code.replaceAll(ref,()=>'(function(p){if(typeof p !== "string" || !/'+pattern+'/i.test(p))'+
        ' throw Error("Invalid data file"); return p;})('+ref+')');
    }
  }
  const used=new Set(Array.from(code.matchAll(/\{\{(\w+)\}\}/g),m=>m[1]));
  if (used.size!==fields.length || fields.some(f=>!used.has(f.id)) || /<%|%>/.test(code)) return;
  return code.trim();
}

async function extract(dir,module,action) {
  if (action.code?.length!==1) return;
  const name=action.name;
  const [ui,select,source]=await Promise.all([action.interface,action.select,action.code[0].file].map(f=>read(dir,f)));
  const digest=createHash('sha256').update([name,ui,select,source].join('\n')).digest('base64url');
  if (digest!==approved[name][1]) return;
  const fields=controls(module,name,ui,select);
  if (!fields?.length) return;
  const code=render(module,name,source,fields,select);
  if (!code) return;
  return {action:name,module,fields,code,...(optional.has(module)?{requiresModule:true}:{}),
    ...(name==='read_qr_code_element'?{selectorId:'Selector'}:{}),
    ...(/\b_call_function\b|ScriptWorker\.GetTotalLength/.test(code)?{trustedCall:true}:{})};
}

async function moduleForms(root,module) {
  const dir=join(root,'modules',module);
  try {
    if (!(await lstat(dir)).isDirectory()) return [];
    const {actions,embeddeddata,engine}=JSON.parse(await read(dir,'manifest.json'));
    if (!Array.isArray(actions) || actions.length>100) return [];
    if (module==='Excel') {
      if (engine?.length!==1 || engine[0]!=='engine.js' || !Array.isArray(embeddeddata)) return [];
      const contents=[await read(dir,'engine.js'),...embeddeddata.flatMap(r=>[r.DataName,r.Data])];
      const normalized=contents.map(s=>s.replace(/^\uFEFF/,'').replace(/\r\n/g,'\n').trim()).join('\n');
      if (createHash('sha256').update(normalized).digest('base64url')!==excelEngine) return [];
    }
    const selected=actions.filter(a=>Object.hasOwn(approved,a.name) && approved[a.name][0]===module);
    const forms=await Promise.all(selected.map(a=>extract(dir,module,a).catch(()=>undefined)));
    return forms.filter(Boolean);
  } catch {
    return [];
  }
}

export async function extraForms(root) {
  const modules=new Set(Object.values(approved).map(([name])=>name));
  return (await Promise.all(Array.from(modules,m=>moduleForms(root,m)))).flat();
}
