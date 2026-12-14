import {audioSummary,buildInstruct,decodeWav,jobFingerprint,joinOmniWavs,OMNI_LAB_PATH,OMNI_LOCK,planOmniJob,sha256} from './omnivoice-lab';
import type {OmniEndpoint,OmniJobSpec,OmniReference,OmniChunk,OmniSettings,OmniModel,OmniTransport,VoiceDesign} from './omnivoice-lab';

export type SegmentState={status:'pending'|'generating'|'complete'|'failed';attempts:number;error?:string;seconds?:number};
export type OmniJobState={id:string;version:string;status:'running'|'complete'|'paused'|'waiting'|'failed';chunks:OmniChunk[];segments:SegmentState[];anchor?:OmniReference;updated:number};
export type JobStorage={get<T>(key:string):Promise<T|undefined>;put(key:string,value:unknown):Promise<void>};
export type SegmentRequest={text:string;model:OmniModel;transport:OmniTransport;mode:'design'|'clone';voice:VoiceDesign;instruct:string;settings:OmniSettings;reference:OmniReference|null;index:number;attempt:number;jobId:string;usage:'noncommercial-research'};

export class OmniServiceWaitError extends Error{
  constructor(message:string,public code:string){super(message);this.name='OmniServiceWaitError';}
}
const waitStatuses:Record<string,number>={
  'space-paused':503,'space-starting':503,'space-runtime-error':503,'space-unreachable':503,'space-revision-changed':409,
  'dedicated-unconfigured':503,'model-access-unavailable':503,'studio-disabled':404,'gpu-busy':429,'submit-busy':429,'space-quota':429,
};
export function omniResponseError(data:unknown,status:number){
  const value=data as {error?:unknown;code?:unknown}|null;
  const message=typeof value?.error==='string'?value.error:`生成服务返回 ${status}。`;
  return typeof value?.code==='string'&&waitStatuses[value.code]===status?new OmniServiceWaitError(message,value.code):new Error(message);
}

export const browserJobStorage:JobStorage={
  async get<T>(key:string){const db=await openDb();try{return await new Promise<T|undefined>((resolve,reject)=>{const r=db.transaction('data').objectStore('data').get(key);r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);});}finally{db.close();}},
  async put(key:string,value:unknown){const db=await openDb();try{await new Promise<void>((resolve,reject)=>{const tx=db.transaction('data','readwrite');tx.objectStore('data').put(value,key);tx.oncomplete=()=>resolve();tx.onerror=()=>reject(tx.error);tx.onabort=()=>reject(tx.error??new Error('无法保存任务。'));});}finally{db.close();}},
};
async function openDb(){return new Promise<IDBDatabase>((resolve,reject)=>{const r=indexedDB.open('qazaq-omnivoice-lab-v1',1);r.onupgradeneeded=()=>r.result.createObjectStore('data');r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);r.onblocked=()=>reject(new Error('请关闭另一个配音页面后重试。'));});}
export async function readOmniJobState(spec:OmniJobSpec,store:JobStorage=browserJobStorage){
  return store.get<OmniJobState>(`job:${await jobFingerprint(spec)}`);
}

export async function runOmniJob(spec:OmniJobSpec,store:JobStorage,synthesize:(body:SegmentRequest,signal:AbortSignal)=>Promise<Blob>,onProgress:((state:OmniJobState)=>void)|undefined,signal:AbortSignal,retryIndex?:number){
  const check=()=>{if(signal.aborted)throw new Error('任务已暂停，已完成的段落已保存。');};check();
  if(spec.mode==='clone'&&(!spec.reference?.authorized||!spec.reference.text.trim()))throw new Error('需要本人或已授权的参考音频及准确文字。');
  const chunks=planOmniJob(spec);
  const id=await jobFingerprint(spec),key=`job:${id}`;
  // Persist the full condition as well as WAV parts, so a reload can restore
  // the manuscript, reference and settings without retyping a long article.
  await store.put('last-spec',spec);
  await store.put(`spec:${id}`,spec);
  let state=await store.get<OmniJobState>(key);
  if(!state)state={id,version:OMNI_LOCK.version,status:'running',chunks,segments:chunks.map(()=>({status:'pending',attempts:0})),updated:Date.now()};
  if(state.chunks.length!==chunks.length||state.version!==OMNI_LOCK.version||state.chunks.some((c,i)=>c.start!==chunks[i].start||c.end!==chunks[i].end||c.text!==chunks[i].text||c.boundary!==chunks[i].boundary))throw new Error('任务条件已变化，请新建任务。');
  if(retryIndex!==undefined){
    if(!Number.isInteger(retryIndex)||!state.segments[retryIndex])throw new Error('无效段落。');
    if(retryIndex===0&&spec.anchorDesign&&state.anchor)throw new Error('第一段是固定主播参考；更换参考需新建任务，避免后续音色条件混用。');
    if(retryIndex>0&&spec.mode==='design'&&spec.anchorDesign&&!state.anchor)throw new Error('需先生成首段固定参考，再重试后续段落。');
    if(state.segments[retryIndex].attempts>=2)throw new Error('本段已达到两次生成上限。');
  }
  const publish=async()=>{state!.updated=Date.now();await store.put(key,state);onProgress?.(structuredClone(state!));};
  state.status='running';await publish();
  try{
    const selected=retryIndex===undefined?chunks.keys():[retryIndex];
    for(const index of selected){
      check();let segment=state.segments[index];
      const partKey=`part:${id}:${index}`;
      const saved=segment.seconds!==undefined?await store.get<Blob>(partKey):undefined;
      if(segment.status==='complete'){
        if(saved&&retryIndex===undefined)continue;
        if(!saved){segment={...segment,status:'pending',seconds:undefined};state.segments[index]=segment;}
      }
      // An interrupted request may still finish into the server cache. Reuse
      // its attempt/seed identity after a hard reload instead of creating a variant.
      if(segment.status==='generating'){
        segment.attempts=Math.max(0,segment.attempts-1);
        segment.status=saved?'complete':'pending';
        if(saved&&retryIndex===undefined)continue;
      }
      if(segment.attempts>=2)throw new Error(`第 ${index+1} 段已达到两次上限；请检查服务或调整任务。`);
      segment.status='generating';segment.attempts++;segment.error=undefined;await publish();
      try{
        const reference=spec.reference??state.anchor??null;
        const audio=await synthesize({text:chunks[index].text,model:spec.model,transport:spec.transport,mode:reference?'clone':spec.mode,
          voice:spec.voice,instruct:buildInstruct(spec.voice),settings:spec.settings,reference,index,attempt:segment.attempts,jobId:id,usage:'noncommercial-research'},signal);
        check();const decoded=decodeWav(await audio.arrayBuffer()),stats=audioSummary(decoded.samples);
        const rate=chunks[index].text.trim().split(/\s+/u).length/stats.seconds;
        if(stats.seconds<.3||stats.speechSeconds<.2||stats.clippedFraction>.0025||rate<.12||rate>8)throw new Error('本段存在静音、削波或明显时长异常，请局部重试；完整性仍需听审/转写核验。');
        let anchor:OmniReference|undefined;
        if(index===0&&spec.mode==='design'&&spec.anchorDesign&&chunks.length>1){
          if(stats.seconds<3||stats.seconds>30||stats.speechSeconds<1)throw new Error('首段未达到 3–30 秒清晰语音要求。请调整首段语义长度，或使用固定参考克隆。');
          anchor={audio,hash:await sha256(await audio.arrayBuffer()),text:chunks[0].text,authorized:true,source:'synthetic'};
        }
        await store.put(partKey,audio);
        if(anchor)state.anchor=anchor;
        segment.status='complete';segment.seconds=stats.seconds;await publish();
      }catch(error){
        // No synthesis was admitted (or we were cancelled). Keep the original
        // attempt/seed for resume. Ambiguous failures after dispatch still count.
        const deferred=signal.aborted||error instanceof OmniServiceWaitError;
        if(deferred)segment.attempts=Math.max(0,segment.attempts-1);
        segment.status=saved?'complete':deferred?'pending':'failed';segment.error=error instanceof Error?error.message:'本段生成失败。';throw error;
      }
    }
    if(retryIndex!==undefined&&state.segments.some(segment=>segment.status!=='complete')){state.status='paused';await publish();return {audio:null,state};}
    check();const parts=[];
    for(let i=0;i<chunks.length;i++){const audio=await store.get<Blob>(`part:${id}:${i}`);if(!audio)throw new Error('音频不完整，不能导出。');parts.push({audio,boundary:chunks[i].boundary});}
    const audio=await joinOmniWavs(parts);check();state.status='complete';await publish();return {audio,state};
  }catch(error){state.status=signal.aborted?'paused':error instanceof OmniServiceWaitError?'waiting':'failed';await publish();throw error;}
}

export async function referencePayload(reference:OmniReference|null){
  if(!reference)return null;
  if(!reference.authorized)throw new Error('参考声音尚未确认授权。');
  const bytes=new Uint8Array(await reference.audio.arrayBuffer());let raw='';for(let i=0;i<bytes.length;i+=8192)raw+=String.fromCharCode(...bytes.subarray(i,i+8192));
  return {audioBase64:btoa(raw),hash:reference.hash,text:reference.text,authorized:reference.authorized,source:reference.source};
}
export async function synthesizeOmniSegment(body:SegmentRequest,signal:AbortSignal,endpoint:OmniEndpoint=OMNI_LAB_PATH,sharedConsent=false){
  const reference=await referencePayload(body.reference);
  const consent=body.transport==='shared'&&body.model==='kazakh'?{sharedConsent,spaceRevision:OMNI_LOCK.models.kazakh.spaceRevision}:{};
  const response=await fetch(endpoint,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({...body,reference,...consent}),signal});
  if(!response.ok)throw omniResponseError(await response.json().catch(()=>null),response.status);
  if(!response.headers.get('Content-Type')?.includes('audio/wav'))throw new Error('服务未返回 WAV 音频。');
  if(body.model==='kazakh'){
    const target=OMNI_LOCK.models.kazakh;
    const version=body.transport==='shared'?response.headers.get('X-Omni-Space-Revision'):response.headers.get('X-Omni-Revision');
    if(response.headers.get('X-Omni-Model')!==target.id||version!==(body.transport==='shared'?target.spaceRevision:target.revision))
      throw new Error('模型或服务版本发生变化，请刷新页面后再生成。');
  }
  return response.blob();
}
