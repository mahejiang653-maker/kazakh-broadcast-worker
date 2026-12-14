"use client";
import {useEffect,useMemo,useRef,useState} from 'react';
import {audioSummary,buildInstruct,encodeWav,estimateOmniSeconds,NEWS_VOICES,OMNI_LAB_PATH,OMNI_LOCK,OMNI_STUDIO_PATH,parseVoice,planOmniJob,sha256,SLOT_KEYS,studioTransport} from '../lib/omnivoice-lab';
import type {OmniJobSpec,OmniReference,OmniSharedStatus,VoiceDesign} from '../lib/omnivoice-lab';
import {browserJobStorage,OmniServiceWaitError,readOmniJobState,runOmniJob,synthesizeOmniSegment} from '../lib/omnivoice-job';
import type {OmniJobState} from '../lib/omnivoice-job';
import styles from './OmniVoiceKazakhLab.module.css';

const DEFAULT='Сәлем тораптастар. Бүгін шин-жиаң мен жүңгө жаңалықтарына назар аударайық. Құлжа, ұрумшы, бей жиың, шонжы ауданы, көктоғай ауданы және таңыртау туралы мәліметтерді бірге тыңдаймыз.';
const TITLES={gender:'性别',age:'年龄感',pitch:'音高',pace:'语速',timbre:'音色',quality:'声音质量'};
const LABELS:Record<string,string>={male:'男性',female:'女性',teenager:'青少年','young adult':'青年','middle-aged':'中年',elderly:'老年',child:'儿童','very low pitch':'极低','low pitch':'低','moderate pitch':'中等','high pitch':'高','very high pitch':'极高','very slow':'很慢',slow:'慢',moderate:'正常 / 自然',fast:'快','very fast':'很快',dark:'深沉',bright:'明亮',clear:'清晰','slightly-breathy':'轻微气声',breathy:'明显气声'};
type SavedVoice={id:string;name:string;voice:VoiceDesign;reference:OmniReference|null;mode:'design'|'clone'};
type Availability={enabled:boolean;dedicated:boolean;version?:string;sharedStatus?:OmniSharedStatus};
const JOB_LABELS={running:'正在生成',complete:'已完成',paused:'已暂停',waiting:'等待推理服务',failed:'等待检查 / 局部重试'};
const PART_LABELS={pending:'待生成',generating:'正在生成',complete:'已保存',failed:'生成失败'};

export default function OmniVoiceKazakhLab({sourceText,onBack,studio}:{sourceText?:string;onBack?:()=>void;studio?:OmniJobSpec['transport']}){
  const endpoint=studio?OMNI_STUDIO_PATH:OMNI_LAB_PATH;
  const [text,setText]=useState(sourceText??DEFAULT),[voice,setVoice]=useState<VoiceDesign>(NEWS_VOICES[0].voice);
  const [model,setModel]=useState<OmniJobSpec['model']>('kazakh'),[transport,setTransport]=useState<OmniJobSpec['transport']>(studio??'shared');
  const [mode,setMode]=useState<OmniJobSpec['mode']>('design'),[strategy,setStrategy]=useState<OmniJobSpec['strategy']>('semantic');
  const [seconds,setSeconds]=useState(30),[anchor,setAnchor]=useState(true),[steps,setSteps]=useState(32),[guidance,setGuidance]=useState(2),[speed,setSpeed]=useState(1),[denoise,setDenoise]=useState(true),[seed,setSeed]=useState('');
  const [reference,setReference]=useState<OmniReference|null>(null),[refText,setRefText]=useState(''),[authorized,setAuthorized]=useState(false),[refUrl,setRefUrl]=useState(''),[refInfo,setRefInfo]=useState('');
  const [usage,setUsage]=useState(false),[availability,setAvailability]=useState<Availability|null>(null),[error,setError]=useState(''),[message,setMessage]=useState('');
  const [plannerVersion,setPlannerVersion]=useState<2|undefined>(2);
  const [serviceProbe,setServiceProbe]=useState<{model:OmniJobSpec['model'];status:OmniSharedStatus}|null>(null),[probeCount,setProbeCount]=useState(0);
  const [busy,setBusy]=useState(false),[state,setState]=useState<OmniJobState|null>(null),[output,setOutput]=useState<Blob|null>(null),[outputUrl,setOutputUrl]=useState('');
  const [saved,setSaved]=useState<{id:string;name:string}[]>([]),[savedId,setSavedId]=useState(''),[name,setName]=useState('我的新闻男主播');
  const [lastSpec,setLastSpec]=useState<OmniJobSpec|null>(null);
  const controller=useRef<AbortController|null>(null);
  useEffect(()=>{
    const probe=new AbortController();
    fetch(endpoint,{cache:'no-store',signal:probe.signal}).then(async r=>{
      if(!r.ok)throw new Error('not enabled');
      const status=await r.json();
      if(studio&&studioTransport(status)!==studio)throw new Error('model mismatch');
      if(!probe.signal.aborted)setAvailability(status as Availability);
    }).catch(()=>{if(!probe.signal.aborted)setAvailability({enabled:false,dedicated:false});});
    return()=>{probe.abort();controller.current?.abort();};
  },[endpoint,studio]);
  useEffect(()=>{
    if(!availability?.enabled||transport!=='shared')return;
    const probe=new AbortController();
    setServiceProbe(null);
    fetch(`${endpoint}?model=${model}`,{cache:'no-store',signal:probe.signal})
      .then(async r=>{const data:Availability=await r.json();if(!r.ok||!data.sharedStatus)throw new Error('status unavailable');return data.sharedStatus;})
      .then(status=>{if(!probe.signal.aborted)setServiceProbe({model,status});})
      .catch(()=>{if(!probe.signal.aborted)setServiceProbe({model,status:{ready:false,code:'space-unreachable',message:'暂时无法核对公共演示状态。'}});});
    return()=>probe.abort();
  },[availability?.enabled,endpoint,model,transport,probeCount]);
  useEffect(()=>{if(sourceText!==undefined&&!controller.current)setText(sourceText);},[sourceText]);
  useEffect(()=>{try{const list=JSON.parse(localStorage.getItem('omnivoice-lab-profiles-v1')??'[]');if(Array.isArray(list))setSaved(list.filter(p=>p&&typeof p.id==='string'&&typeof p.name==='string').slice(0,20));}catch{/* Optional local list. */}},[]);
  useEffect(()=>{browserJobStorage.get<OmniJobSpec>('last-spec').then(p=>{if(p&&(!studio||(p.model==='kazakh'&&p.transport===studio)))setLastSpec(p);}).catch(()=>{});},[studio]);
  useEffect(()=>{if(!reference){setRefUrl('');return;}const u=URL.createObjectURL(reference.audio);setRefUrl(u);return()=>URL.revokeObjectURL(u);},[reference]);
  useEffect(()=>{if(!output){setOutputUrl('');return;}const u=URL.createObjectURL(output);setOutputUrl(u);return()=>URL.revokeObjectURL(u);},[output]);
  const spec=useMemo<OmniJobSpec>(()=>({text,model,transport,mode,voice,strategy,targetSeconds:seconds,anchorDesign:anchor,plannerVersion,
    settings:{steps,guidance,denoise,speed,seed:transport==='dedicated'&&seed.trim()?Number(seed):null},reference:mode==='clone'&&reference?{...reference,text:refText,authorized}:null}),
  [text,model,transport,mode,voice,strategy,seconds,anchor,plannerVersion,steps,guidance,denoise,speed,seed,reference,refText,authorized]);
  useEffect(()=>{
    let alive=true;setState(null);setOutput(null);setError('');
    if(text.trim())readOmniJobState(spec).then(stored=>{if(alive&&!controller.current&&stored)setState(stored);}).catch(()=>{});
    return()=>{alive=false;};
  },[spec,text]);
  const plan=useMemo(()=>{try{return {chunks:planOmniJob(spec),error:''};}catch(e){return {chunks:[],error:(e as Error).message};}},[spec]);
  const completed=state?.segments.filter(s=>s.status==='complete').length??0;
  const canAssemble=!!state&&completed===state.chunks.length;
  const shared=serviceProbe?.model===model?serviceProbe.status:null;
  const waitingForService=transport==='shared'?shared?.ready!==true:!availability?.dedicated;

  async function chooseReference(file:File|undefined){
    if(!file)return;setError('');setAuthorized(false);
    if(file.size>15*1024*1024){setError('参考文件不能超过 15 MB。');return;}
    try{
      const context=new AudioContext();let decoded:AudioBuffer;
      try{decoded=await context.decodeAudioData(await file.arrayBuffer());}finally{await context.close();}
      if(decoded.duration<3||decoded.duration>30)throw new Error('请选择 3–30 秒的单人参考，建议 5–10 秒。');
      const samples=new Float32Array(Math.round(decoded.duration*24000));
      for(let i=0;i<samples.length;i++){const at=i*decoded.sampleRate/24000,left=Math.floor(at),fraction=at-left;let x=0;
        for(let c=0;c<decoded.numberOfChannels;c++){const channel=decoded.getChannelData(c);x+=(channel[Math.min(left,channel.length-1)]*(1-fraction)+channel[Math.min(left+1,channel.length-1)]*fraction)/decoded.numberOfChannels;}
        samples[i]=x;
      }
      const stats=audioSummary(samples);if(stats.speechSeconds<1||stats.clippedFraction>.0025)throw new Error('参考声音静音过多或明显削波，请更换清晰单人录音。');
      const audio=encodeWav(samples),hash=await sha256(await audio.arrayBuffer());
      setReference({audio,hash,text:refText,authorized:false,source:'upload'});setRefInfo(`${stats.seconds.toFixed(1)} 秒 · 24 kHz 单声道 · 峰值 ${(20*Math.log10(Math.max(stats.peak,1e-9))).toFixed(1)} dBFS。是否为单人、无背景音乐仍需试听确认。`);
    }catch(e){setError((e as Error).message);}
  }
  async function saveVoice(){
    try{
      if(!name.trim())throw new Error('请填写预设名称。');
      const ref=reference?{...reference,text:refText,authorized}:null;
      if(mode==='clone'&&(!ref?.authorized||!ref.text.trim()))throw new Error('先确认参考声音授权并填写准确文字。');
      const id=savedId||crypto.randomUUID(),profile:SavedVoice={id,name:name.trim().slice(0,60),voice:parseVoice(voice),reference:ref,mode};
      await browserJobStorage.put(`profile:${id}`,profile);
      const list=[{id,name:profile.name},...saved.filter(p=>p.id!==id)].slice(0,20);localStorage.setItem('omnivoice-lab-profiles-v1',JSON.stringify(list));setSaved(list);setSavedId(id);setMessage('声音预设已保存在本机，可修改后再次保存。');
    }catch(e){setError((e as Error).message);}
  }
  async function loadVoice(id:string){
    setSavedId(id);if(!id)return;
    try{const p=await browserJobStorage.get<SavedVoice>(`profile:${id}`);if(!p)throw new Error('本机预设已不可用。');setVoice(parseVoice(p.voice));setName(p.name);setMode(p.mode);setReference(p.reference);setRefText(p.reference?.text??'');setAuthorized(!!p.reference?.authorized);setMessage('已载入同一声音与参考条件。');}
    catch(e){setError((e as Error).message);}
  }
  function restoreTask(){
    if(!lastSpec)return;const p=lastSpec;
    try{setText(p.text);setVoice(parseVoice(p.voice));setModel(p.model);setTransport(p.transport);setMode(p.mode);setStrategy(p.strategy);setSeconds(p.targetSeconds);setAnchor(p.anchorDesign);setPlannerVersion(p.plannerVersion);setSteps(p.settings.steps);setGuidance(p.settings.guidance);setSpeed(p.settings.speed);setDenoise(p.settings.denoise);setSeed(p.settings.seed===null?'':String(p.settings.seed));setReference(p.reference);setRefText(p.reference?.text??'');setAuthorized(!!p.reference?.authorized);setMessage('已恢复稿件、参考和推理条件。页面会显示已保存段落，可从断点继续。');}
    catch(e){setError((e as Error).message);}
  }
  async function generate(retryIndex?:number){
    if(busy||controller.current)return;setError('');setMessage('');setOutput(null);
    if(!availability?.enabled){setError(studio?'OmniVoice Kazakh 服务暂不可用。':'实验服务尚未启用。');return;}
    if(model==='kazakh'&&!usage){setError('请确认此次为非商业用途。');return;}
    if(plan.error){setError(plan.error);return;}
    if(mode==='clone'&&(!reference||!authorized||!refText.trim())){setError('需要本人或已授权参考声音及准确文字。');return;}
    const signalController=new AbortController();controller.current=signalController;setBusy(true);
    setLastSpec(spec);
    const run=async()=>{const result=await runOmniJob(spec,browserJobStorage,(body,signal)=>synthesizeOmniSegment(body,signal,endpoint,usage),setState,signalController.signal,retryIndex);setState(result.state);setOutput(result.audio);setMessage(result.audio?'整篇音频已完成。请检查本土词汇、漏读、重复及开头/中间/结尾音色。':'已更新选中段落。点击“生成 / 恢复此任务”继续其余段落。');};
    try{
      if(navigator.locks)await navigator.locks.request('qazaq-omnivoice-gpu',{ifAvailable:true},async lock=>{if(!lock)throw new Error('另一个页面正在生成 OmniVoice，请先完成或暂停该任务。');await run();});
      else await run();
    }catch(e){setError((e as Error).message);if(e instanceof OmniServiceWaitError&&transport==='shared')setProbeCount(n=>n+1);}
    finally{if(controller.current===signalController){controller.current=null;setBusy(false);}}
  }

  return <section className={styles.lab} id={studio?'omnivoice':'omnivoice-kazakh-lab'} aria-labelledby="omni-lab-title">
    <div className={styles.heading}><div><p className="section-kicker">{studio?'AI4KAZAKH · KK / RU / EN':'OMNIVOICE · 非商业研究测试'}</p><h2 id="omni-lab-title">{studio?'OmniVoice Kazakh 配音':'Kazakh 专项微调实验室'}</h2><p>{studio?'哈萨克语播报 · 六维声音设计、固定参考与长稿续传。':'六维声音设计、固定参考与长稿续传。网站原有微调模型保留为备用；声音属性不等同于永久音色锁定。'}</p></div>{onBack?<button type="button" onClick={onBack} disabled={busy}>返回原 OmniVoice</button>:<a href="/#omnivoice">返回现有配音网站</a>}</div>
    {availability&&!availability.enabled?<p role="status">{studio?'配音服务暂不可用，已保存的段落会保留。':'实验功能未启用；生产默认模型没有切换。'}</p>:null}
    <fieldset disabled={busy} className={styles.fields}>
      {lastSpec?<button type="button" onClick={restoreTask}>恢复上次任务设置（{lastSpec.text.length.toLocaleString()} 字符）</button>:null}
      {!studio?<div className={styles.grid}>
        <label>模型<select aria-label="OmniVoice 模型" value={model} onChange={e=>setModel(e.target.value as typeof model)}><option value="kazakh">OmniVoice Kazakh · 三语新版（哈语播报）</option><option value="legacy">网站原有模型 · KazakhTTS</option><option value="base">通用原版 k2-fsa/OmniVoice · 额外对照</option></select></label>
        <label>推理服务<select value={transport} onChange={e=>setTransport(e.target.value as typeof transport)}><option value="shared">免费公共演示 · 有配额和排队</option><option value="dedicated" disabled={!availability?.dedicated}>已有专用服务{availability?.dedicated?'':' · 尚未配置'}</option></select></label>
      </div>:null}
      {availability?.enabled&&transport==='shared'?<div className={`${styles.service} ${shared?.ready===false&&shared.code!=='space-starting'?styles.serviceDown:''}`}><span role="status">{shared?(shared.ready?'共享服务在线 · 免费额度以生成时为准。':shared.message):'正在检查公共演示状态…'}</span><button type="button" onClick={()=>setProbeCount(n=>n+1)} disabled={!shared}>检查服务状态</button></div>:null}
      <p className={styles.note}>{transport==='shared'?'免费共享 GPU 可能排队或限额。长稿逐段保存，后续段落复用参考录音。请勿提交敏感内容。':'专用服务按固定权重和 Tokenizer 版本运行，单 GPU 串行处理，复用已编码参考。'}</p>
      <label>哈萨克语稿件<textarea aria-label="OmniVoice Kazakh 稿件" rows={9} value={text} onChange={e=>setText(e.target.value)} spellCheck={false}/></label>
      <div className={styles.counter}><span>{text.length.toLocaleString()} / 15,000 字符 · {plan.chunks.length} 个完整语义块{strategy==='semantic'&&plan.chunks.length>0?` · 最长预计 ${Math.round(Math.max(...plan.chunks.map(c=>estimateOmniSeconds(c.text))))} 秒`:''}</span><button type="button" onClick={()=>{setText(sourceText??DEFAULT);setPlannerVersion(2);}}>同步主工作台稿件</button></div>
      {plannerVersion===undefined&&strategy==='semantic'?<p className={styles.note}>已保留原任务的分段，方便续传。 <button type="button" onClick={()=>{setPlannerVersion(2);setMessage('已用新版分段。原任务的音频和断点仍保留。');}}>用新版重新分段</button></p>:null}
      <div className={styles.presets}>{NEWS_VOICES.map(p=><button key={p.id} type="button" className={buildInstruct(voice)===p.instruct?styles.selected:''} onClick={()=>{setVoice(p.voice);setName(p.name);setSavedId('');}}><strong>{p.id} · {p.name}</strong></button>)}</div>
      <div className={styles.grid}>
        <label>声音模式<select value={mode} onChange={e=>setMode(e.target.value as typeof mode)}><option value="design">声音设计</option><option value="clone">固定参考声音克隆</option></select></label>
        <label>生成方式<select value={strategy} onChange={e=>setStrategy(e.target.value as typeof strategy)}><option value="semantic">智能语义分段 · 可续传 / 局部重试</option><option value="whole">整篇请求 · 模型内部自动分段</option></select></label>
      </div>
      <div className={styles.grid}>{SLOT_KEYS.map(key=><label key={key}>{TITLES[key]}<select aria-label={`OmniVoice ${TITLES[key]}`} value={voice[key]} disabled={(model!=='kazakh'&&(key==='timbre'||key==='quality'))||(mode==='clone'&&model==='kazakh'&&transport==='shared')} onChange={e=>setVoice({...voice,[key]:e.target.value})}>{OMNI_LOCK.slots[key].map(value=><option key={value} value={value}>{LABELS[value]} · {value}</option>)}</select></label>)}</div>
      {model!=='kazakh'?<p className={styles.note}>旧模型 / 通用原版只使用性别、年龄和音高标签；语速换算为原生 speed，音色与声音质量标签不应用于原版。</p>:null}
      {mode==='clone'&&model==='kazakh'&&transport==='shared'?<p className={styles.note}>固定参考模式以录音为准，不叠加声音设计标签。</p>:<details><summary>当前模型声音条件</summary><code>{model==='kazakh'?buildInstruct(voice):[voice.gender,voice.age,voice.pitch].join(', ')}</code></details>}
      {mode==='design'&&strategy==='semantic'?<label className={styles.check}><input type="checkbox" checked={anchor} onChange={e=>setAnchor(e.target.checked)}/>使用第一段建立固定虚拟主播参考，后续段落复用同一声音条件</label>:null}
      {mode==='clone'?<div className={styles.reference}><h3>固定主播参考声音</h3><label>上传参考录音<input aria-label="上传参考录音" type="file" accept="audio/*,.wav,.flac,.mp3" onChange={e=>void chooseReference(e.target.files?.[0])}/></label><p>建议 5–10 秒，最长 30 秒；一位说话人，无音乐。</p>{refUrl?<audio controls src={refUrl} aria-label="参考音频试听"/>:null}<p>{refInfo}</p><label>参考音频准确文字<textarea aria-label="参考音频文字" rows={3} value={refText} onChange={e=>setRefText(e.target.value)} spellCheck={false}/></label><label className={styles.check}><input type="checkbox" checked={authorized} onChange={e=>setAuthorized(e.target.checked)}/>我确认该参考声音属于本人或已获得授权</label></div>:null}
      <div className={styles.grid}>
        <label>语义块目标长度<select value={seconds} disabled={strategy==='whole'} onChange={e=>setSeconds(Number(e.target.value))}>{[20,30,45].map(n=><option value={n} key={n}>约 {n} 秒 · 完整句子优先</option>)}</select></label>
        <label>倍速<select value={speed} onChange={e=>setSpeed(Number(e.target.value))}>{[.7,.8,.9,.95,1,1.05,1.1,1.2].map(n=><option value={n} key={n}>{n.toFixed(2)}×</option>)}</select></label>
        <label>推理步数<select value={steps} onChange={e=>setSteps(Number(e.target.value))}>{[8,12,16,24,32,40].map(n=><option value={n} key={n}>{n}</option>)}</select></label>
        <label>Guidance<input type="number" min={1} max={4} step={.1} value={guidance} onChange={e=>setGuidance(Number(e.target.value))}/></label>
        <label>随机种子<input aria-label="OmniVoice 随机种子" type="number" min={0} max={2147483647} placeholder={transport==='shared'?'公共演示不支持':'可留空'} value={seed} disabled={transport==='shared'} onChange={e=>setSeed(e.target.value)}/></label>
        <label className={styles.check}><input type="checkbox" checked={denoise} onChange={e=>setDenoise(e.target.checked)}/>原生 Denoise 条件</label>
      </div>
      <details><summary>保存与复用我的声音预设</summary><div className={styles.grid}><label>本机已保存预设<select value={savedId} onChange={e=>void loadVoice(e.target.value)}><option value="">新预设</option>{saved.map(p=><option key={p.id} value={p.id}>{p.name}</option>)}</select></label><label>预设名称<input value={name} maxLength={60} onChange={e=>setName(e.target.value)}/></label></div><button type="button" onClick={()=>void saveVoice()}>保存 / 更新声音与参考</button><p>预设和断点保存在当前浏览器；清理站点数据会移除它们。</p></details>
      <label className={styles.check}><input aria-label="非商业研究测试确认" type="checkbox" checked={usage} onChange={e=>setUsage(e.target.checked)}/>{studio?'我确认此次仅用于非商业用途。':'此次仅用于非商业研究测试。'}{transport==='shared'?'我同意将稿件和所选参考音频发送到 Hugging Face 的 CCRss 共享服务。':''}</label>
      {model==='kazakh'?<p className={styles.note}><a href={`https://huggingface.co/${OMNI_LOCK.models.kazakh.id}`}>AI4Kazakh · OmniVoice KK/RU/EN</a>，基于 <a href="https://github.com/k2-fsa/OmniVoice">k2-fsa/OmniVoice</a>。音频仅限非商业使用，发布请署名并注明拼接等处理（<a href="https://creativecommons.org/licenses/by-nc/4.0/">CC BY-NC 4.0</a>）。{transport==='shared'?<a href={`https://huggingface.co/spaces/${OMNI_LOCK.models.kazakh.space}`}>共享服务</a>:null}</p>:null}
    </fieldset>
    {plan.error?<p role="alert" className={styles.error}>{plan.error}</p>:null}
    {error?<p role="alert" className={styles.error}>{error}</p>:null}
    {message?<p role="status">{message}</p>:null}
    <div className={styles.actions}><button className="generate-button" type="button" disabled={busy||!availability?.enabled||!!plan.error||(!canAssemble&&waitingForService)||(model==='kazakh'&&!usage)} onClick={()=>void generate()}>{busy?'正在生成…':canAssemble?'合成已保存的片段':'生成 / 恢复此任务'}</button>{busy?<button type="button" onClick={()=>controller.current?.abort()}>暂停并保留断点</button>:null}</div>
    {state?<div aria-live="polite"><p>{completed} / {state.chunks.length} 段 · {JOB_LABELS[state.status]}</p><progress aria-label="生成进度" max={state.chunks.length} value={completed}/><ol className={styles.segments}>{state.chunks.map((chunk,i)=><li key={i}><span>{i+1}. {chunk.text.trim().slice(0,75)}{chunk.text.length>75?'…':''}</span><small>{PART_LABELS[state.segments[i].status]} · 已尝试 {state.segments[i].attempts}/2{state.segments[i].seconds?` · ${state.segments[i].seconds!.toFixed(1)} 秒`:''}</small><button type="button" disabled={busy||waitingForService||state.segments[i].attempts===0||state.segments[i].attempts>=2||(i===0&&!!state.anchor)||(model==='kazakh'&&!usage)} onClick={()=>void generate(i)}>仅重试此段</button></li>)}</ol></div>:null}
    {outputUrl?<div className={styles.output}><h3>完整 OmniVoice 音频</h3><audio controls src={outputUrl} aria-label="OmniVoice Kazakh 完整音频"/><a className={styles.download} href={outputUrl} download={`omnivoice-${model}-${state?.id.slice(0,12)??'news'}.wav`}>下载完整 WAV</a></div>:null}
  </section>;
}
