import {OMNI_LOCK,parseVoice,buildInstruct,decodeWav,audioSummary,sha256} from '../app/lib/omnivoice-lab';
import type {OmniModel,VoiceDesign,OmniSettings,OmniSharedStatus} from '../app/lib/omnivoice-lab';

type Env={OMNIVOICE_KAZAKH_LAB_ENABLED?:string;OMNIVOICE_KAZAKH_STUDIO_ENABLED?:string;OMNIVOICE_SERVICE_URL?:string;OMNIVOICE_SERVICE_TOKEN?:string};
type Reference={audioBase64:string;hash?:string;text:string;authorized:boolean;source?:string};
const checked=new Map<OmniModel,{expires:number;status:OmniSharedStatus}>();
const json=(value:unknown,status=200)=>Response.json(value,{status,headers:{'Cache-Control':'no-store'}});
const isModel=(value:unknown):value is OmniModel=>value==='legacy'||value==='base'||value==='kazakh';
class NotAdmitted extends Error{
  constructor(message:string,public code:string,public status:number){super(message);}
}
async function limitedBytes(r:Response|Request,max:number){
  if(!r.body)throw new Error('没有收到数据。');const reader=r.body.getReader(),pieces:Uint8Array[]=[];let size=0;
  try{while(true){const {value,done}=await reader.read();if(done)break;size+=value.length;if(size>max)throw new Error('数据超过允许大小。');pieces.push(value);}}
  finally{await reader.cancel().catch(()=>{});reader.releaseLock();}
  const output=new Uint8Array(size);let at=0;for(const p of pieces){output.set(p,at);at+=p.length;}return output;
}
async function remote(url:string,init:RequestInit,signal:AbortSignal,ms=30000){
  // Older Workers compatibility dates reject redirect:'error' before I/O.
  // Manual mode never follows a Location; reject it here on both runtimes.
  const response=await fetch(url,{...init,redirect:'manual',signal:AbortSignal.any([signal,AbortSignal.timeout(ms)])});
  if(response.status>=300&&response.status<400){await response.body?.cancel();throw new Error('推理服务返回意外重定向；请求已停止。');}
  return response;
}

export async function callGradio(base:string,api:string,data:unknown[],signal:AbortSignal){
  const submit=await remote(`${base}/gradio_api/call/${api}`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({data})},signal);
  if(submit.status===429){await submit.body?.cancel();throw new NotAdmitted('公共服务暂未接收本段，请稍后继续。','submit-busy',429);}
  if(!submit.ok)throw new Error(`公共推理服务连接失败（${submit.status}）。`);
  const submitted=await submit.json() as {event_id?:string};if(!submitted.event_id||!/^[a-zA-Z0-9_-]{8,100}$/u.test(submitted.event_id))throw new Error('未返回有效任务编号。');
  const result=await remote(`${base}/gradio_api/call/${api}/${submitted.event_id}`,{headers:{Accept:'text/event-stream'}},signal,240000);
  if(!result.ok)throw new Error(`公共 GPU 返回 ${result.status}。`);
  const raw=new TextDecoder().decode(await limitedBytes(result,2*1024*1024));let event='',final:unknown=null;
  for(const line of raw.split(/\r?\n/u)){
    if(line.startsWith('event:'))event=line.slice(6).trim();
    if(line.startsWith('data:')&&event==='error'){
      const detail=line.slice(5).trim();
      if(!detail||detail==='null')throw new Error('公共 GPU 生成失败，上游没有提供错误详情。已完成段落会保留，可稍后重试此段。');
      throw new Error(`公共 GPU 生成失败：${detail.slice(0,400)}`);
    }
    if(line.startsWith('data:')&&event==='complete')final=JSON.parse(line.slice(5));
  }
  return downloadResult(base,final,signal);
}

async function downloadResult(base:string,final:unknown,signal:AbortSignal){
  if(!Array.isArray(final)||!final[0]||typeof final[0]!=='object'){
    const detail=Array.isArray(final)&&typeof final[1]==='string'?final[1].slice(0,400):'';
    throw new Error(detail?`没有收到完整音频：${detail}`:'没有收到完整音频，上游没有提供错误详情。已完成段落会保留，可稍后重试此段。');
  }
  const url=String(final[0].url??'');const parsed=new URL(url);
  if(parsed.origin!==new URL(base).origin||!parsed.pathname.startsWith('/gradio_api/file='))throw new Error('推理服务返回无效音频地址。');
  const audio=await remote(url,{},signal,60000);if(!audio.ok)throw new Error(`音频下载失败（${audio.status}）。`);
  return limitedBytes(audio,32*1024*1024);
}
// Gradio's /call endpoint reduces ZeroGPU refusals to "error: null". The
// named functions below are pinned to the reviewed Space's SSE v3 configuration.
const kazakhQueue={_clone_fn:1,_design_fn:3,tts:4,clone:5} as const;
async function queueKazakh(fn:keyof typeof kazakhQueue,data:unknown[],signal:AbortSignal){
  const base=OMNI_LOCK.models.kazakh.baseUrl,session=crypto.randomUUID().replaceAll('-','');
  const submit=await remote(`${base}/gradio_api/queue/join`,{
    method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({data,fn_index:kazakhQueue[fn],session_hash:session,trigger_id:null}),
  },signal);
  if(submit.status===429||submit.status===503)throw new NotAdmitted('共享推理队列暂未接收本段，请稍后继续。','submit-busy',429);
  if(!submit.ok)throw new Error(`共享队列连接失败（${submit.status}）。`);
  const {event_id}=await submit.json() as {event_id?:string};
  if(!event_id||!/^[a-zA-Z0-9_-]{8,100}$/u.test(event_id))throw new Error('共享队列未返回有效任务编号。');
  const events=await remote(`${base}/gradio_api/queue/data?session_hash=${session}`,{headers:{Accept:'text/event-stream'}},signal,240000);
  if(!events.ok||!events.body)throw new Error(`无法接收共享队列结果（${events.status}）。`);
  const reader=events.body.getReader(),decoder=new TextDecoder();
  let pending='',size=0;
  try{
    while(true){
      const {done,value}=await reader.read();if(done)break;
      size+=value.length;
      if(size>2*1024*1024)throw new Error('共享队列响应过长。');
      const lines=(pending+decoder.decode(value,{stream:true})).split(/\r?\n/u);
      pending=lines.pop()??'';
      for(const line of lines){
        if(!line.startsWith('data:'))continue;
        const event=JSON.parse(line.slice(5));
        if(event.event_id!==event_id||event.msg!=='process_completed')continue;
        const output=event.output;
        if(event.success!==true){
          const reason=String(output?.error??'');
          if(output?.title==='ZeroGPU quota exceeded'||/exceeded (?:your |the )?(?:daily )?(?:ZeroGPU|GPU) (?:runs limit|quota)/iu.test(reason))
            throw new NotAdmitted('免费 GPU 额度已用完。本段不计重试，请在额度恢复后继续。','space-quota',429);
          throw new Error('共享 GPU 生成失败。已保存其他段落，请稍后重试此段。');
        }
        return downloadResult(base,output.data,signal);
      }
    }
    throw new Error('共享推理连接提前结束，请检查本段。');
  }finally{await reader.cancel().catch(()=>{});reader.releaseLock();}
}

async function sharedStatus(model:OmniModel,signal:AbortSignal):Promise<OmniSharedStatus>{
  const config=OMNI_LOCK.models[model],cached=checked.get(model);
  if(cached&&Date.now()<cached.expires)return cached.status;
  let status:OmniSharedStatus;
  try{
    const response=await remote(`https://huggingface.co/api/spaces/${config.space}`,{},signal,10000);
    if(!response.ok){await response.body?.cancel();throw new Error('space metadata unavailable');}
    const meta=await response.json() as {sha?:string;models?:string[];runtime?:{sha?:string;stage?:string}};
    const stage=meta.runtime?.stage;
    if(stage==='PAUSED')status={ready:false,code:'space-paused',message:'公共演示已暂停；已完成段落会保留。'};
    else if(stage==='RUNTIME_ERROR'||stage==='BUILD_ERROR'||stage==='CONFIG_ERROR')status={ready:false,code:'space-runtime-error',message:'公共演示启动失败，推理尚未开始。服务恢复后可继续任务。'};
    else if(stage!=='RUNNING')status={ready:false,code:'space-starting',message:'公共演示尚未就绪；可稍后检查状态。'};
    else if(meta.sha!==config.spaceRevision||meta.runtime?.sha!==config.spaceRevision||(model==='kazakh'&&meta.models?.[0]!==config.id))status={ready:false,code:'space-revision-changed',message:'公共演示版本与已验证版本不一致，重新核验前暂停生成。'};
    else status={ready:true,code:'ready'};
  }catch(error){
    if(signal.aborted)throw error;
    status={ready:false,code:'space-unreachable',message:'暂时无法核对公共演示状态；已完成段落会保留。'};
  }
  checked.set(model,{expires:Date.now()+(status.ready?60000:12000),status});
  return status;
}
function referenceBytes(reference:Reference){
  if(reference.authorized!==true||typeof reference.text!=='string'||!reference.text.trim()||reference.text.length>3000)throw new Error('需要本人或已授权参考声音及准确文字（不超过 3,000 字符）。');
  if(typeof reference.audioBase64!=='string'||reference.audioBase64.length>2*1024*1024)throw new Error('参考音频过大或无效。');
  const raw=atob(reference.audioBase64),bytes=Uint8Array.from(raw,c=>c.charCodeAt(0)),wav=decodeWav(bytes.buffer),stats=audioSummary(wav.samples);
  if(stats.seconds<3||stats.seconds>30||stats.speechSeconds<1||stats.clippedFraction>.0025)throw new Error('参考音频应为 3–30 秒单人清晰声音，不能静音或明显削波。');
  return bytes;
}

function dedicatedService(env:Env){
  const token=env.OMNIVOICE_SERVICE_TOKEN?.trim();
  if(!env.OMNIVOICE_SERVICE_URL||!token)return null;
  try{
    const url=new URL(env.OMNIVOICE_SERVICE_URL);
    return url.protocol==='https:'&&!url.username&&!url.password&&!url.search&&!url.hash?{base:url.href.replace(/\/$/u,''),token}:null;
  }catch{return null;}
}

export async function handleOmniLab(request:Request,env:Env,studio=false):Promise<Response>{
  const sharedStudio=studio&&env.OMNIVOICE_KAZAKH_STUDIO_ENABLED==='shared';
  if(studio?!sharedStudio&&env.OMNIVOICE_KAZAKH_STUDIO_ENABLED!=='true':env.OMNIVOICE_KAZAKH_LAB_ENABLED!=='true')
    return json(studio?{enabled:false,code:'studio-disabled',error:'OmniVoice Kazakh 尚未启用；已完成的段落会保留。'}:{enabled:false,error:'OmniVoice 实验功能未启用。'},404);
  const dedicated=dedicatedService(env);
  if(studio&&!sharedStudio&&!dedicated)return json({enabled:false,dedicated:false,error:'尚未连接专用推理服务。',code:'dedicated-unconfigured'},503);
  if(request.method==='GET'){
    if(sharedStudio){
      const target=OMNI_LOCK.models.kazakh;
      const model=new URL(request.url).searchParams.get('model');
      if(model!==null&&model!=='kazakh')return json({error:'无效模型。'},400);
      return json({enabled:true,dedicated:false,transport:'shared',model:target.id,space:target.space,
        spaceRevision:target.spaceRevision,modelRevisionAttested:false,
        sharedStatus:model?await sharedStatus('kazakh',request.signal):undefined});
    }
    if(studio)return json({enabled:true,dedicated:true,model:OMNI_LOCK.models.kazakh.id,revision:OMNI_LOCK.models.kazakh.revision});
    const model=new URL(request.url).searchParams.get('model');
    if(model!==null&&!isModel(model))return json({error:'无效模型。'},400);
    const status=model?await sharedStatus(model,request.signal):undefined;
    return json({enabled:true,version:OMNI_LOCK.version,models:OMNI_LOCK.models,dedicated:!!dedicated,shared:{seed:false,persistentClonePrompt:false,modelRevisionAttested:false},sharedStatus:status,scope:'noncommercial-research'});
  }
  if(request.method!=='POST')return json({error:'不支持此方法。'},405);
  let body:Record<string,unknown>,voice:VoiceDesign,settings:OmniSettings,ref:Reference|null,refBytes:Uint8Array|null=null,model:OmniModel,mode:'design'|'clone',transport:'shared'|'dedicated';
  try{
    body=JSON.parse(new TextDecoder().decode(await limitedBytes(request,3*1024*1024)));
    if(!body||typeof body!=='object'||Array.isArray(body))throw new Error('请求内容无效。');
    if(!isModel(body.model))throw new Error('无效模型。');model=body.model;
    if(studio&&(model!=='kazakh'||body.transport!==(sharedStudio?'shared':'dedicated')))throw new Error('当前配音服务与请求不匹配，请刷新页面。');
    if(sharedStudio&&body.sharedConsent!==true)return json({error:'请先确认将稿件及所选参考发送至共享推理服务。'},403);
    if(sharedStudio&&body.spaceRevision!==OMNI_LOCK.models.kazakh.spaceRevision)return json({error:'服务已更新，请刷新页面后继续。',code:'space-revision-changed'},409);
    if(model==='kazakh'&&body.usage!=='noncommercial-research')return json({error:'该模型限非商业用途，请先确认使用场景。'},403);
    transport=body.transport as typeof transport;if(transport!=='shared'&&transport!=='dedicated')throw new Error('无效推理服务。');
    mode=body.mode as typeof mode;if(mode!=='design'&&mode!=='clone')throw new Error('无效声音模式。');
    if(typeof body.text!=='string'||!body.text.trim()||body.text.length>15000||body.text.includes('\u0000'))throw new Error('稿件应为 1–15,000 字符，不能含 NUL。');
    voice=parseVoice(body.voice as VoiceDesign);settings=body.settings as OmniSettings;
    if(!settings||!Number.isInteger(settings.steps)||settings.steps<8||settings.steps>40||!Number.isFinite(settings.guidance)||settings.guidance<1||settings.guidance>4||!Number.isFinite(settings.speed)||settings.speed<.7||settings.speed>1.2||typeof settings.denoise!=='boolean')throw new Error('无效推理参数。');
    if(settings.seed!==null&&(!Number.isInteger(settings.seed)||settings.seed<0||settings.seed>2147483647))throw new Error('种子必须为空或 0–2147483647 的整数。');
    if(transport==='shared'&&settings.seed!==null)throw new Error('公共演示不提供种子控制；请留空或使用专用服务。');
    ref=body.reference?body.reference as Reference:null;if(mode==='clone'&&!ref)throw new Error('需要已授权参考声音。');
    if(ref){refBytes=referenceBytes(ref);if(ref.hash!==undefined&&ref.hash!==await sha256(refBytes.buffer as ArrayBuffer))throw new Error('参考音频与已保存的指纹不一致，请重新选择参考。');}
  }catch(error){return json({error:error instanceof Error?error.message:'参数无效。'},400);}
  try{
    let bytes:Uint8Array,provenance='shared-demo-space-locked-not-weight-attested';
    if(transport==='dedicated'){
      if(!dedicated)throw new NotAdmitted('尚未配置专用 OmniVoice 推理服务。','dedicated-unconfigured',503);
      const response=await remote(`${dedicated.base}/v1/synthesize`,{method:'POST',headers:{'Content-Type':'application/json',Authorization:`Bearer ${dedicated.token}`},body:JSON.stringify({...body,voice,instruct:buildInstruct(voice),settings,reference:ref,revision:OMNI_LOCK.models[model].revision})},request.signal,300000);
      if(!response.ok){
        const detail=await response.json().catch(()=>null) as {error?:string;detail?:string;code?:string}|null;
        if(response.status===429&&detail?.code==='gpu-busy')throw new NotAdmitted('专用 GPU 正在处理其他段落，请稍后继续。','gpu-busy',429);
        if(response.status===503&&detail?.code==='model-access-unavailable')throw new NotAdmitted('专用服务无法读取固定模型权重。获得访问权限后可继续任务。','model-access-unavailable',503);
        return json({error:detail?.error??detail?.detail??`专用推理返回 ${response.status}。`},response.status);
      }
      if(response.headers.get('X-Omni-Revision')!==OMNI_LOCK.models[model].revision)throw new Error('专用服务模型版本不一致。');
      bytes=await limitedBytes(response,32*1024*1024);provenance='dedicated-pinned';
    }else{
      const status=await sharedStatus(model,request.signal);
      if(!status.ready)throw new NotAdmitted(status.message,status.code,status.code==='space-revision-changed'?409:503);
      const base=OMNI_LOCK.models[model].baseUrl;
      const paceFactor:Record<string,number>={'very slow':.75,slow:.9,moderate:1,fast:1.1,'very fast':1.2};
      const speed=model!=='kazakh'?Math.max(.7,Math.min(1.2,settings.speed*paceFactor[voice.pace])):settings.speed;
      const instruct=model!=='kazakh'?[voice.gender,voice.age,voice.pitch].join(', '):buildInstruct(voice);
      const useDefaults=settings.steps===32&&settings.guidance===2&&settings.denoise&&speed===1;
      if(ref&&refBytes){
        const form=new FormData();form.set('files',new Blob([refBytes as BlobPart],{type:'audio/wav'}),'reference.wav');
        const upload=await remote(`${base}/gradio_api/upload`,{method:'POST',body:form},request.signal,60000);
        if(!upload.ok)throw new Error(`参考音频上传失败（${upload.status}）。`);
        const paths=await upload.json() as string[];
        if(!Array.isArray(paths)||typeof paths[0]!=='string'||!/^\/tmp\/gradio\/[a-f0-9]{32,128}\/reference\.wav$/u.test(paths[0]))throw new Error('参考音频上传返回无效路径。');
        const file={path:paths[0],meta:{_type:'gradio.FileData'},orig_name:'reference.wav'};
        const args=[body.text,'Kazakh',file,ref.text,model==='kazakh'&&ref.source==='upload'?null:instruct,settings.steps,settings.guidance,settings.denoise,speed,null,true,true];
        if(model!=='kazakh')bytes=await callGradio(base,'_clone_fn',args,request.signal);
        else if(useDefaults&&ref.source==='upload')bytes=await queueKazakh('clone',[body.text,file,ref.text,'Kazakh'],request.signal);
        else bytes=await queueKazakh('_clone_fn',args,request.signal);
      }else if(model==='kazakh'&&useDefaults){
        // The trilingual Space exposes a stable public TTS contract for its default sampler.
        bytes=await queueKazakh('tts',[body.text,voice.gender,voice.age,voice.pitch,voice.pace,voice.timbre,voice.quality,'Kazakh'],request.signal);
      }else{
        const baseLabels:Record<string,string>={male:'Male / 男',female:'Female / 女',child:'Child / 儿童',teenager:'Teenager / 少年','young adult':'Young Adult / 青年','middle-aged':'Middle-aged / 中年',elderly:'Elderly / 老年','very low pitch':'Very Low Pitch / 极低音调','low pitch':'Low Pitch / 低音调','moderate pitch':'Moderate Pitch / 中音调','high pitch':'High Pitch / 高音调','very high pitch':'Very High Pitch / 极高音调'};
        const tags=model!=='kazakh'?[baseLabels[voice.gender],baseLabels[voice.age],baseLabels[voice.pitch],'Auto','Auto','Auto']:[voice.gender,voice.age,voice.pitch,voice.pace,voice.timbre,voice.quality];
        const args=[body.text,'Kazakh',settings.steps,settings.guidance,settings.denoise,speed,null,true,true,...tags];
        bytes=model==='kazakh'?await queueKazakh('_design_fn',args,request.signal):await callGradio(base,'_design_fn',args,request.signal);
      }
    }
    decodeWav(bytes.buffer as ArrayBuffer);
    return new Response(bytes as BodyInit,{headers:{'Content-Type':'audio/wav','Cache-Control':'no-store','X-Content-Type-Options':'nosniff','X-Omni-Model':OMNI_LOCK.models[model].id,'X-Omni-Provenance':provenance,...(transport==='dedicated'?{'X-Omni-Revision':OMNI_LOCK.models[model].revision}:{'X-Omni-Space-Revision':OMNI_LOCK.models[model].spaceRevision})}});
  }catch(error){
    if(request.signal.aborted)return json({error:'任务已取消。'},499);
    if(error instanceof NotAdmitted)return json({error:error.message,code:error.code},error.status);
    return json({error:error instanceof Error?error.message:'推理失败。'},502);
  }
}
