import { formatTraffic } from './traffic-format.mjs';
import {maskResponse} from './browser-output.mjs';

const MAX_BYTES = 512 * 1024;
const MAX_PENDING = 1024;
const MAX_READS = 16;
const resourceTypes = new Set(['Document','Stylesheet','Image','Media','Font','Script','TextTrack',
  'XHR','Fetch','Prefetch','EventSource','WebSocket','Manifest','SignedExchange','Ping',
  'CSPViolationReport','Preflight','FedCM','Other']);
export const resourceType = type => resourceTypes.has(type) ? type : 'Other';
const readable = type => /^(?:text\/(?:html|plain|json)|application\/(?:[\w.-]+\+)?json)$/i.test(type);
const bytes = n => Number.isSafeInteger(n) && n > 0 ? n : 0;
const mime = s => typeof s === 'string' ? s.split(';',1)[0].trim().toLowerCase() : '';

const MAX_RESPONSE=8*1024*1024;
const textResponse=type=>/^(?:text\/(?:html|plain|json|xml|css|javascript|csv)|application\/(?:[\w.-]+\+)?(?:json|xml|javascript))$/i.test(type);
function decode(result,limit=MAX_BYTES) {
  const data = result?.body;
  if (typeof data !== 'string') return null;
  if (!result.base64Encoded) return Buffer.byteLength(data) <= limit ? data : null;
  if (data.length > 4 * Math.ceil(limit / 3) || !/^[a-zA-Z0-9+/]*={0,2}$/.test(data)) return null;
  const buffer = Buffer.from(data, 'base64');
  if (buffer.length > limit || buffer.toString('base64') !== data) return null;
  return new TextDecoder('utf-8', { fatal:true }).decode(buffer);
}

// Only projections returned by formatTraffic survive an event. Never keep a CDP
// message, original URL, raw header map or postData in an in-flight entry.
export class BrowserEvents {
  #pending = new Map();
  #reads = new Set();
  #handles = new Map();
  #byRequest = new Map();
  #closed = false;
  #emit;
  #getBody;
  #preview;

  constructor({emit, getBody, previewChars=1200}) {
    this.#emit = emit;
    this.#getBody = getBody;
    this.#preview = previewChars;
  }

  handle(sessionId, method, params, target) {
    const requestId = params?.requestId;
    if (this.#closed || typeof requestId !== 'string' || requestId.length > 512 ||
        (sessionId != null && (typeof sessionId !== 'string' || sessionId.length > 512))) return;
    const key = JSON.stringify([sessionId,requestId]);
    const prior = this.#pending.get(key);
    if (method === 'Network.requestWillBeSent') {
      this.#forget(this.#byRequest.get(key));
      if (prior) {
        this.#pending.delete(key);
        if (params.redirectResponse) {
          this.#headers(prior,params.redirectResponse);
          this.#finish(prior, params.timestamp, 'response', 'redirect');
        } else this.#finish(prior, params.timestamp, 'failed', 'replaced');
      }
      const req = params.request;
      if (typeof req?.url !== 'string' || !/^https?:\/\//i.test(req.url)) return;
      const post = typeof req.postData === 'string' ? req.postData : '';
      const hasBody = Boolean(req.hasPostData || post);
      const skip = hasBody && (!post || Buffer.byteLength(post) > MAX_BYTES);
      const formatted = formatTraffic({source:'browser', method:req.method, url:req.url, requestHeaders:req.headers,
        requestBody:skip ? '' : post, requestLength:post.length, requestTruncated:skip},this.#preview);
      if (target) {
        formatted.targetId=target.targetId;
        formatted.targetType=target.type;
        formatted.pageId=target.pageId;
      }
      formatted.resourceType=resourceType(params.type);
      if (this.#pending.size >= MAX_PENDING) {
        const [oldKey,old] = this.#pending.entries().next().value;
        this.#pending.delete(oldKey);
        this.#finish(old,params.timestamp,'failed','capacity');
      }
      const entry = {sessionId,requestId, id:'browser-' + crypto.randomUUID(), time:Date.now(),
        timestamp:params.timestamp, formatted, received:0, encoded:0};
      this.#pending.set(key,entry);
      this.#emit({id:entry.id,phase:'request',time:entry.time,...formatted});
      return;
    }
    if (!prior) return;
    if (method === 'Network.requestServedFromCache') prior.formatted.fromCache=true;
    if ((method === 'Network.responseReceived' || method === 'Network.loadingFailed') && params.type)
      prior.formatted.resourceType=resourceType(params.type);
    if (method === 'Network.responseReceived') this.#headers(prior,params.response);
    if (method === 'Network.dataReceived') {
      prior.received += bytes(params.dataLength);
      prior.encoded += bytes(params.encodedDataLength);
    }
    if (method === 'Network.loadingFailed') {
      this.#pending.delete(key);
      const error = /^net::ERR_[A-Z0-9_]{1,80}$/.test(params.errorText) ? params.errorText :
        (params.canceled ? 'cancelled' : 'loading failed');
      this.#finish(prior,params.timestamp,'failed',error);
    }
    if (method !== 'Network.loadingFinished') return;
    this.#pending.delete(key);
    prior.encoded = bytes(params.encodedDataLength) || prior.encoded;
    const {method:verb} = prior.formatted;
    const empty=verb==='HEAD' || [204,205,304].includes(prior.status);
    if (this.#getBody && (empty || (textResponse(prior.type) &&
        Math.max(prior.received,prior.encoded,Number(prior.headers?.['content-length'] || 0))<=MAX_RESPONSE))) {
      if (this.#handles.size>=1024) this.#forget(this.#handles.keys().next().value);
      this.#handles.set(prior.id,{key,sessionId,requestId,empty,mime:prior.type,status:prior.status,
        pageId:prior.formatted.pageId,targetId:prior.formatted.targetId});
      this.#byRequest.set(key,prior.id);
    }
    if (verb === 'HEAD' || [204,205,304].includes(prior.status))
      return this.#finish(prior,params.timestamp,'response');
    let skip;
    if (!readable(prior.type)) skip = 'content-type';
    else if (Math.max(prior.received,prior.encoded,Number(prior.headers?.['content-length'] || 0)) > MAX_BYTES)
      skip = 'size';
    else if (!this.#getBody || this.#reads.size >= MAX_READS) skip = 'capacity';
    if (skip) return this.#finish(prior,params.timestamp,'response',skip);
    return this.#read(prior,params.timestamp);
  }

  #headers(entry,response) {
    if (!response) return;
    if (typeof response.fromDiskCache==='boolean' || typeof response.fromPrefetchCache==='boolean')
      entry.formatted.fromCache=entry.formatted.fromCache===true || response.fromDiskCache===true || response.fromPrefetchCache===true;
    if (typeof response.fromServiceWorker==='boolean') entry.formatted.fromServiceWorker=response.fromServiceWorker;
    const {status,response:{headers}} = formatTraffic({status:response.status,responseHeaders:response.headers},0);
    const fallback = mime(response.mimeType);
    if (!headers['content-type'] && readable(fallback)) headers['content-type'] = fallback;
    entry.status = status;
    entry.headers = headers;
    entry.type = mime(headers['content-type']);
    entry.encoded = bytes(response.encodedDataLength);
  }

  async #read(entry,timestamp) {
    this.#reads.add(entry);
    let body;
    try { body = decode(await this.#getBody(entry.sessionId,entry.requestId)); }
    catch { body = null; }
    if (!this.#reads.delete(entry)) return;
    this.#finish(entry,timestamp,'response',body == null ? 'unavailable' : '',body || '');
  }

  #finish(entry,timestamp,phase,reason='',body='') {
    const {id,formatted} = entry;
    const elapsed = (timestamp - entry.timestamp) * 1000;
    const durationMs = Math.max(0,Number.isFinite(elapsed) ? Math.round(elapsed) : Date.now()-entry.time);
    const {status,response} = formatTraffic({status:entry.status,responseHeaders:entry.headers,body,
      truncated:Boolean(reason),error:phase==='failed' ? reason : ''},this.#preview);
    response.receivedBytes = entry.received;
    response.encodedBytes = entry.encoded;
    if (phase === 'response' && reason) response.bodyUnavailable = reason;
    this.#emit({id,phase,time:Date.now(),...formatted,status,response,durationMs});
  }

  #forget(id) {
    const h=this.#handles.get(id);
    if (h) { this.#handles.delete(id); this.#byRequest.delete(h.key); }
  }

  // Keep opaque locators only. Fetch once on demand from Chromium's own
  // bounded buffer. An expired body is never requested again over HTTP.
  async response({id,pageId}) {
    const h=this.#handles.get(id);
    if (!h || (pageId && pageId!==h.pageId))
      throw Error('Нет завершённого текстового ответа в этой вкладке. Проверьте id, worker и размер (до 8 МиБ).');
    let body;
    try { body=h.empty?'':decode(await this.#getBody(h.sessionId,h.requestId),MAX_RESPONSE); }
    catch { body=null; }
    if (body===null || this.#handles.get(id)!==h)
      throw Error('Chromium не предоставил это тело ответа. Запрос не повторялся.');
    return {id,status:h.status,mime:h.mime,pageId:h.pageId,targetId:h.targetId,
      content:maskResponse(body,h.mime)};
  }

  detach(sessionId) {
    for (const [id,h] of this.#handles) if (h.sessionId===sessionId) this.#forget(id);
    for (const [k,v] of this.#pending) if (v.sessionId === sessionId) this.#pending.delete(k);
    for (const v of this.#reads) if (v.sessionId === sessionId) this.#reads.delete(v);
  }

  close() {
    this.#closed = true;
    this.#handles.clear();
    this.#byRequest.clear();
    this.#pending.clear();
    this.#reads.clear();
  }
}
