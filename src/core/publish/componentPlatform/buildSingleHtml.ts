import type { PublishedCourseV4 } from '../../../shared/contracts/component-platform/published'
import { restoreSerializedResourcePool, serializeResourcePool } from '../../../shared/serializedResourcePool'

const escapeAttribute = (value: string) => value.replace(/[&<>"']/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]!)
const scriptLiteral = (value: string) => JSON.stringify(value).replace(/</g, '\\u003c')
interface HtmlResourceOptions { preparedAssetScriptUrl?: string; preparedFontScriptUrl?: string; fontFaceCssElementId?: string }

/** Only the actual entry rejection is fatal. Reports and unrelated browser events stay in the console. */
function earlyPlaybackScript(): string {
  return `(function(){
var diagnostic=document.getElementById('course-diagnostic');
window.__coursePlaybackDiagnostic=function(message,issue){
  var text='课件诊断：'+(issue&&issue.code?'['+issue.code+'] ':'')+message;
  if(issue&&issue.severity==='error')console.error(text);else console.warn(text);
};
window.__coursePlaybackFailure=function(error){
  if(window.__coursePlaybackFailed)return;
  window.__coursePlaybackFailed=true;window.__coursePlaybackError=error;
  diagnostic.hidden=false;diagnostic.setAttribute('role','alert');diagnostic.style.color='#b91c1c';
  diagnostic.textContent='课件加载失败：'+(error&&error.message?error.message:String(error));
};
window.addEventListener('error',function(event){
  if(event.target!==window&&(!event.target||event.target.tagName!=='SCRIPT'))return;
  window.__coursePlaybackDiagnostic(event.error||event.message||(event.target&&event.target.src?'脚本资源加载失败：'+event.target.src:'运行时错误'),{severity:'error',code:'browser-error'});
},true);
window.addEventListener('unhandledrejection',function(event){window.__coursePlaybackDiagnostic(event.reason,{severity:'error',code:'unhandled-rejection'});});
})();`
}

function singleHtml(payload: { title: string }, playerBundle: string, entry: string,
  options: HtmlResourceOptions): string {
  const serialized = serializeResourcePool(payload)
  const encoded = JSON.stringify(serialized.data).replace(/</g, '\\u003c')
  const pool = serialized.pool ? `<script id="course-resource-pool" type="application/json">${JSON.stringify(serialized.pool).replace(/</g, '\\u003c')}</script>` : ''
  const bundle = playerBundle.replace(/<\/script/gi, '<\\/script')
  const fontScript = options.preparedFontScriptUrl ? `<script src="${escapeAttribute(options.preparedFontScriptUrl)}"></script>` : ''
  const preparesNativeAssets = entry === 'CoursewareCompiledPlayer.mountCompiledCourse'
  const assetOption = options.preparedAssetScriptUrl ? `preparedAssetBytes:window.CoursewarePreparedAssetBytes,${preparesNativeAssets ? 'prepareAssetBytes:function(){return prepareAssetBytes(course.course.assets);},' : ''}` : ''
  // HTTP uses cacheable package files. Only file:// needs the classic-script
  // byte carrier, because fetch cannot read beside an extracted local document.
  const assetLoader = options.preparedAssetScriptUrl ? `var assetPreparation;
function loadAssetScript(){return new Promise(function(resolve,reject){
  var script=document.createElement('script');script.src=${scriptLiteral(options.preparedAssetScriptUrl)};
  script.onload=function(){if(!window.CoursewarePreparedAssetBytes){reject(new Error('资源脚本没有提供素材字节'));return;}resolve(window.CoursewarePreparedAssetBytes);};
  script.onerror=function(){reject(new Error('离线资源脚本加载失败'));};document.head.appendChild(script);
});}
function prepareAssetBytes(assets){
  if(window.CoursewarePreparedAssetBytes)return Promise.resolve(window.CoursewarePreparedAssetBytes);
  if(assetPreparation)return assetPreparation;
  if(location.protocol!=='file:'&&assets){
    var content=new Map();
    assetPreparation=Promise.all(Object.keys(assets).filter(function(id){return typeof assets[id].url==='string';}).map(function(id){
      var url=new URL(assets[id].url,document.baseURI).href,pending=content.get(url);
      if(!pending){pending=fetch(url).then(function(response){if(!response.ok)throw new Error('素材加载失败：'+url);return response.arrayBuffer();}).then(function(buffer){return new Uint8Array(buffer);});content.set(url,pending);}
      return pending.then(function(bytes){return [id,bytes];});
    })).then(function(entries){return window.CoursewarePreparedAssetBytes=Object.fromEntries(entries);}).catch(function(){
      window.__coursePlaybackDiagnostic('独立素材读取失败，改用随包提供的兼容资源。',{severity:'warning',code:'package-asset-fallback'});
      return loadAssetScript();
    });
    return assetPreparation;
  }
  return assetPreparation=loadAssetScript();
}` : ''
  // The Published entry consumes bytes directly; retain that existing contract.
  // Compiled playback can prepare its native-directory bytes at first use.
  const prepared = options.preparedAssetScriptUrl ? preparesNativeAssets ? `location.protocol==='file:'?prepareAssetBytes():Promise.resolve()` : 'prepareAssetBytes()' : 'Promise.resolve()'
  const fontOption = options.fontFaceCssElementId ? `fontFaceCss:window.CoursewarePreparedFontFaceCss||((document.getElementById(${scriptLiteral(options.fontFaceCssElementId)})||{}).textContent||"").replace(/url\\((['"]?)([^'")]+)\\1\\)/g,function(all,quote,url){return /^(?:data:|blob:|https?:|file:)/i.test(url)?all:'url('+JSON.stringify(new URL(url,document.baseURI).href)+')';}),` : ''
  const mount = `(function(){${assetLoader}window.coursePlayerReady=(${prepared}).then(function(){var element=document.getElementById('course-data'),pool=document.getElementById('course-resource-pool');var course=(${restoreSerializedResourcePool.toString()})(JSON.parse(element.textContent),pool?JSON.parse(pool.textContent):undefined);element.__courseDecodedPayload=course;return ${entry}(course,document.getElementById('course-root'),{${assetOption}${fontOption}report:function(message,issue){window.__coursePlaybackDiagnostic(message,issue);}});}).then(function(player){window.coursePlayer=player;return player;},function(error){window.__coursePlaybackFailure(error);throw error;});window.coursePlayerReady.catch(function(){});})();`
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeAttribute(payload.title)}</title><style>html,body{margin:0;width:100%;height:100%;background:#eef2f7}#course-root{width:100%;height:100%;overflow:hidden}#course-diagnostic{position:fixed;bottom:0;left:0;max-width:100%;box-sizing:border-box;padding:8px 12px;background:#fff;color:#475569;z-index:10000;pointer-events:none}</style></head><body><main id="course-root"></main><div id="course-diagnostic" hidden role="status" aria-live="polite"></div><script>${earlyPlaybackScript().replace(/<\/script/gi, '<\\/script')}</script><script id="course-data" type="application/json">${encoded}</script>${pool}<script>${bundle}</script>${fontScript}<script>${mount.replace(/<\/script/gi, '<\\/script')}</script></body></html>`
}

/** Fixed host template; source remains JSON data until the isolated runtime loads compiled ESM. */
export function buildComponentSingleHtml(payload: PublishedCourseV4, playerBundle: string, options: HtmlResourceOptions = {}): string {
  return singleHtml(payload, playerBundle, 'CoursewarePlayer.mountPublishedCourseV4', options)
}

/** Final delivery template consumes materialized compiled content and the shared runtime only. */
export function buildCompiledSingleHtml(artifact: import('./compiledContract').CompiledCoursePlayback, runtimeBundle: string, options: HtmlResourceOptions = {}): string {
  return singleHtml(artifact, runtimeBundle, 'CoursewareCompiledPlayer.mountCompiledCourse', options)
}
