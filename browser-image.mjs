import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {join} from 'node:path';

const maxChars=4*Math.ceil(8*1024*1024/3);
const helper=fileURLToPath(new URL('./browser-mask.ps1',import.meta.url));
const failed=()=>Error('Не удалось безопасно скрыть поля на снимке. Изображение не отправлено.');

// Keep screenshots off disk. The Windows helper only decodes the captured
// image and fills rectangles. It has no desktop or browser automation API.
function maskPixels(payload,signal) {
  return new Promise((resolve,reject)=>{
    const cmd=join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe');
    const child=spawn(cmd,['-NoLogo','-NoProfile','-NonInteractive','-File',helper],{
      windowsHide:true,stdio:['pipe','pipe','ignore'],timeout:12000,signal
    });
    let data='';
    child.stdout.setEncoding('ascii');
    child.stdout.on('data',s=>{data+=s;if (data.length>maxChars) child.kill();});
    const fail=()=>reject(failed());
    child.on('error',fail);
    child.stdin.on('error',fail);
    child.stdout.on('error',fail);
    child.on('close',code=>{
      if (code!==0 || !data || data.length>maxChars || !/^[a-zA-Z0-9+/]+={0,2}$/.test(data)) return fail();
      resolve(data);
    });
    child.stdin.end(JSON.stringify(payload));
  });
}

export function screenshotRect(metrics,layout,fullPage) {
  const view=metrics.cssVisualViewport;
  const content=metrics.cssContentSize;
  const box=layout.rect || (fullPage?content:{x:view.pageX,y:view.pageY,width:view.clientWidth,height:view.clientHeight});
  const x=Math.max(0,Math.floor(box.x)),y=Math.max(0,Math.floor(box.y));
  const width=Math.ceil(Math.min(content.x+content.width,box.x+box.width))-x;
  const height=Math.ceil(Math.min(content.y+content.height,box.y+box.height))-y;
  const ratio=Math.max(1,layout.dpr,view.scale*layout.dpr);
  if (![x,y,width,height,ratio].every(Number.isFinite) || width<=0 || height<=0 ||
      width*height*ratio*ratio>24000000 || Math.max(width,height)*ratio>32000)
    throw Error('Область снимка пуста или слишком велика. Выберите меньший элемент или видимую область.');
  return {x,y,width,height};
}

export function maskRects(clip,boxes) {
  const masks=new Map();
  for (const b of boxes) {
    if (![b.x,b.y,b.width,b.height].every(Number.isFinite)) throw failed();
    const left=Math.max(0,b.x-clip.x-4),top=Math.max(0,b.y-clip.y-4);
    const right=Math.min(clip.width,b.x-clip.x+b.width+4),bottom=Math.min(clip.height,b.y-clip.y+b.height+4);
    if (right>left && bottom>top) {
      const rect=[left,top,right,bottom];
      masks.set(rect.join(','),rect);
    }
  }
  return [...masks.values()];
}

export async function captureImage(p,call,read,signal,mask=maskPixels) {
  const before=await read();
  const clip=screenshotRect(await call('Page.getLayoutMetrics'),before,p.fullPage);
  const options={format:p.format,fromSurface:true,captureBeyondViewport:Boolean(p.fullPage||p.selector)};
  if (options.captureBeyondViewport) options.clip={...clip,scale:1};
  if (p.format==='jpeg') options.quality=p.quality??85;
  const image=await call('Page.captureScreenshot',options);
  if (!image?.data || image.data.length>maxChars)
    throw Error('Снимок пуст или превышает 8 МиБ. Выберите JPEG либо меньшую область.');
  const after=await read();
  const current=screenshotRect(await call('Page.getLayoutMetrics'),after,p.fullPage);
  if (before.dpr!==after.dpr || Object.keys(clip).some(k=>clip[k]!==current[k]))
    throw Error('Во время снимка изменилась область страницы. Снимок отброшен.');
  const rects=maskRects(clip,[...before.masks,...after.masks]);
  const data=rects.length || p.annotations?.length?await mask({data:image.data,rects,clip,format:p.format,
    labels:p.annotations,quality:options.quality},signal):image.data;
  return {clip,maskedRegions:rects.length,scope:p.selector?'element':p.fullPage?'page':'viewport',
    image:{type:'image',data,mimeType:'image/'+p.format}};
}
