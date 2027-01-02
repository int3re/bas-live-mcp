import { analyzeHttp, scrub } from './http-analysis.mjs';

const MASK = '[redacted]';
const MAX_BODY = 512 * 1024;
const allowedHeaders = new Set(['content-type', 'content-length', 'content-encoding', 'retry-after']);
const privateNames = /password|passwd|passphrase|secret|token|authorization|cookie|session|apikey|accesskey|privatekey|signature|csrf|xsrf|credential|authcode|verificationcode|securitycode|onetimecode|refreshkey|cardnumber|creditcard|clientkey|authkey|userkey|email|telephone|phone|пароль|токен|секрет|^(?:auth|pass|pwd|key|sid|jwt|otp|pin|cvv|cvc|bearer|login|username|pan|ssn|codeverifier|codechallenge)$/i;
export function sensitive(name) {
  if (name.includes('%')) {
    try { name = decodeURIComponent(name); } catch { return true; }
    if (name.includes('%')) return true;
  }
  return privateNames.test(name.replace(/[^a-zа-яё0-9]/gi, ''));
}
const opaque = /[A-Za-z0-9+_~-]{32,}={0,2}|\b\d{12,19}\b/g;
const string = value => typeof value === 'string' ? value : '';
const length = (n, fallback) => Number.isSafeInteger(n) && n >= fallback ? n : fallback;

// BAS versions use both maps and arrays of header lines or name/value pairs.
function headersOf(input) {
  const headers = {};
  function add(name, value) {
    const key = string(name).toLowerCase().trim();
    if (!allowedHeaders.has(key)) return;
    if (Array.isArray(value)) value = value[0];
    if (!['string','number'].includes(typeof value)) return;
    const val = String(value).trim().slice(0, 256);
    if (/[\r\n]/.test(val)) return;
    if (key === 'content-type' && headers[key] && headers[key] !== val) {
      headers[key] = 'application/octet-stream';
    } else headers[key] = val;
  }
  const entries = typeof input === 'string' ? input.split(/\r?\n/) :
    Array.isArray(input) ? input : Object.entries(input || {});
  for (const entry of entries) {
    if (typeof entry === 'string') {
      const colon = entry.indexOf(':');
      if (colon > 0) add(entry.slice(0,colon),entry.slice(colon + 1));
    } else if (Array.isArray(entry)) add(entry[0],entry[1]);
    else if (entry) add(entry.name || entry.key,entry.value);
  }
  return headers;
}

export function safeAddress(input) {
  try {
    const url = new URL(string(input));
    if (!/^https?:$/.test(url.protocol)) return '';
    let hideNext = false;
    const path = url.pathname.split('/').map(segment => {
      if (!segment) return '';
      const decoded = decodeURIComponent(segment);
      const hide = hideNext || /[?#@;=&%/]/.test(decoded) || decoded.length >= 40;
      hideNext = sensitive(decoded) || /^(?:keys|reset|invite|verify|auth|oauth2?)$/i.test(decoded);
      return hide ? MASK : segment.replace(opaque,MASK);
    }).join('/');
    return (url.origin + path).slice(0,512);
  } catch { return ''; }
}

// Scrub before the preview is clipped. Suppress ambiguous encoded and nested values.
function diagnostic(value) {
  if (/-----BEGIN |@|(?:%[0-9a-f]{2}){2}|["']\s*:\s*["'{[]/i.test(value)) return MASK;
  if (/(?:cookie|authorization|credential|passwd|password|token|signature|secret|api[\s_-]*key|csrf|xsrf|session|пароль|токен)\s*['"]?\s*[:=]/i.test(value)) return MASK;
  return scrub(value).replace(/[?#][^\s"']*/g,'').replace(opaque,MASK);
}

// Bound both recursion and work before serializing a preview of arbitrary nested data.
function jsonSample(value) {
  let budget = 300, truncated = false;
  function walk(item, depth) {
    if (depth > 8 || --budget < 0) { truncated=true; return '…'; }
    if (typeof item === 'string') {
      if (/^\s*[\[{]/.test(item) || /^[^=&\s]{1,80}=/.test(item)) return MASK;
      return diagnostic(item);
    }
    if (item === null || typeof item !== 'object') return item;
    if (Array.isArray(item) && typeof item[0] === 'string' && sensitive(item[0])) return MASK;
    if ([item.name,item.key,item.id,item.field,item.header].some(name => typeof name === 'string' && sensitive(name))) return MASK;
    const out = Array.isArray(item) ? [] : Object.create(null);
    for (const key of Object.keys(item)) {
      if (budget <= 0) { truncated=true; break; }
      const cleanKey = diagnostic(key).slice(0,100);
      if (sensitive(key)) { out[cleanKey]=MASK; budget--; }
      else out[cleanKey] = walk(item[key],depth + 1);
    }
    return out;
  }
  return {value:walk(value,0),truncated};
}

function formatBody(headers, body, chars, partial, limit) {
  const bodyChars = length(chars,body.length);
  const cut = Boolean(partial) || bodyChars > body.length || body.length > MAX_BODY;
  const text = body.slice(0,MAX_BODY).trim();
  const type = (headers['content-type'] || '').split(';')[0].trim();
  const info = {headers,bodyChars,truncated:cut,kind:'empty',preview:''};
  const hidden = kind => ({...info,kind,truncated:true});
  if (!text) return info;
  if (/^(?:multipart\/|application\/x-www-form-urlencoded)/.test(type) ||
      /^(?:--[^\n]{1,100}\r?\nContent-Disposition:|[^=&\s]{1,128}=)/i.test(text)) return hidden('form');
  if (text.includes('\0')) return hidden('binary');
  if (/[/+]json$/.test(type) || ((!type || type === 'text/plain') && /^[\[{]/.test(text))) {
    info.kind = 'json';
    try {
      if (cut) throw Error();
      const original = JSON.parse(text);
      const sample = jsonSample(original);
      const report = analyzeHttp({status:200, headers:{'content-type':'application/json'},
        body:JSON.stringify(sample.value)}, {previewChars:limit});
      if (report.json) info.json = report.json;
      if (info.json && Array.isArray(original) && info.json.type === 'array') info.json.length = original.length;
      if (report.parseError) info.parseError = report.parseError;
      info.truncated = report.truncated || sample.truncated;
      info.preview = report.preview;
    } catch { info.parseError = cut ? 'Получена только часть JSON.' : 'Некорректный JSON.'; }
    return info;
  }
  // Remove forms and script content before projecting visible text. Never send raw HTML.
  if (type === 'text/html' || /^<(?:!doctype html|html|head|body|title)\b/i.test(text)) {
    const title = text.match(/<title\b[^<>]*>([^<]{1,512})<\/title\s*>/i)?.[1];
    const visible = text.replace(/<(form|textarea|select|head|svg|script|style|template|noscript)\b[^<>]*>[\s\S]*?(?:<\/\1\s*>|$)/gi,' ')
      .replace(/<!--[\s\S]*?(?:-->|$)/g,' ').replace(/<[^<>]*(?:>|$)/g,' ').replace(/\s+/g,' ').trim();
    const preview = diagnostic(visible);
    return {...info,kind:'html',preview:preview.slice(0,limit),truncated:cut || preview.length>limit,
      ...(title && limit ? {title:diagnostic(title).slice(0,Math.min(200,limit))} : {})};
  }
  if ((type && type !== 'text/plain') || /^</.test(text)) return hidden('binary');
  const preview = diagnostic(text);
  return {...info,kind:'text',truncated:cut || preview.length > limit,preview:preview.slice(0,limit)};
}

/** Project a BAS event onto a fixed diagnostic schema. Never retain the raw message. */
export function formatTraffic(raw, previewChars=1200) {
  const limit = Number.isFinite(previewChars) ? Math.min(8000,Math.max(0,Math.floor(previewChars))) : 1200;
  const source = ['browser','client'].includes(raw.source) ? raw.source : 'unknown';
  const method = /^[A-Za-z-]{1,20}$/.test(string(raw.method)) ? raw.method.toUpperCase() : 'UNKNOWN';
  const url = safeAddress(raw.url);
  const requestHeaders = analyzeHttp({status:200,headers:headersOf(raw.requestHeaders)}).headers;
  const {headers, status, reason, ok, hint, retryAfterSeconds} =
    analyzeHttp({status:raw.status,headers:headersOf(raw.responseHeaders)});
  const request = formatBody(requestHeaders,string(raw.requestBody),raw.requestLength,raw.requestTruncated,limit);
  const response = {status,reason,ok,...formatBody(headers,string(raw.body),raw.fullLength,raw.truncated,limit)};
  if (hint) response.hint = hint;
  if (retryAfterSeconds !== undefined) response.retryAfterSeconds = retryAfterSeconds;
  if (string(raw.error)) response.error = diagnostic(raw.error.slice(0,4096)).slice(0,400);
  const event = {source,method,url,status,request,response};
  if (raw.finalUrl) event.finalUrl = safeAddress(raw.finalUrl);
  if (Number.isFinite(raw.durationMs) && raw.durationMs >= 0) event.durationMs=raw.durationMs;
  return event;
}
