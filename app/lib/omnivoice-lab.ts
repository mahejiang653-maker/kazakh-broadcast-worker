import lock from '../../config/omnivoice-kazakh.json';

export const OMNI_LOCK = lock;
export const OMNI_STUDIO_PATH = '/api/omnivoice-kazakh';
export const OMNI_LAB_PATH = '/api/omnivoice-lab';
export type OmniEndpoint = typeof OMNI_STUDIO_PATH | typeof OMNI_LAB_PATH;
export function studioTransport(value:unknown):OmniTransport|null {
  if(!value||typeof value!=='object')return null;
  const status=value as Record<string,unknown>,target=lock.models.kazakh;
  if(status.enabled!==true||status.model!==target.id)return null;
  if(status.dedicated===true&&status.revision===target.revision)return 'dedicated';
  if(status.dedicated===false&&status.transport==='shared'&&status.spaceRevision===target.spaceRevision
    &&status.space===target.space&&status.modelRevisionAttested===false)return 'shared';
  return null;
}
export const isOmniStudioEnabled=(value:unknown)=>studioTransport(value)!==null;
export const SLOT_KEYS = ['gender','age','pitch','pace','timbre','quality'] as const;
export type VoiceDesign = Record<typeof SLOT_KEYS[number], string>;
export type OmniModel = 'legacy' | 'base' | 'kazakh';
export type OmniTransport = 'shared' | 'dedicated';
export type OmniSharedStatus = {ready:true;code:'ready'}|{ready:false;code:'space-paused'|'space-starting'|'space-runtime-error'|'space-unreachable'|'space-revision-changed';message:string};
export type OmniBoundary = 'sentence' | 'paragraph' | 'end';
export type OmniChunk = {text:string;start:number;end:number;boundary:OmniBoundary};
export type OmniSettings = {steps:number;guidance:number;denoise:boolean;speed:number;seed:number|null};
export type OmniReference = {hash:string;text:string;audio:Blob;authorized:boolean;source:'upload'|'synthetic'};
export type OmniJobSpec = {
  text:string;model:OmniModel;transport:OmniTransport;mode:'design'|'clone';voice:VoiceDesign;
  settings:OmniSettings;strategy:'whole'|'semantic';targetSeconds:number;reference:OmniReference|null;
  anchorDesign:boolean;plannerVersion?:2;
};

export function parseVoice(value: string | VoiceDesign): VoiceDesign {
  const parts=typeof value==='string' ? value.split(',').map(s=>s.trim()) : SLOT_KEYS.map(k=>value?.[k]);
  if(parts.length!==6)throw new Error('需要六个声音属性（six slots）。');
  const out={} as VoiceDesign;
  SLOT_KEYS.forEach((key,i)=>{
    if(!(lock.slots[key] as string[]).includes(parts[i]))throw new Error(`无效的 ${key==='pace'?'speed / 语速':key} 属性。`);
    out[key]=parts[i];
  });
  return out;
}
export function buildInstruct(voice:VoiceDesign){const checked=parseVoice(voice);return SLOT_KEYS.map(k=>checked[k]).join(', ');}
export const NEWS_VOICES=lock.presets.map(p=>({...p,voice:parseVoice(p.instruct)}));

const CUES=/^(?:Бірінші|Екінші|Үшінші|Төртінші|Бесінші|Алтыншы|Жетінші|Сегізінші|Тоғызыншы|Оныншы|Он бірінші|Он екінші|Он үшінші)[.:]$/iu;
// Preserve source offsets and whitespace. Boundaries are punctuation/paragraphs,
// never UTF-16 or character-budget slices of a word/name/date.
export function estimateOmniSeconds(text:string){
  const words=text.trim().split(/\s+/u);
  // Use both word and character measures: a long Kazakh compound must not
  // count as a single short beat. This is a planning estimate, not a duration override.
  return Math.max(text.trim().length/15.5,words.filter(Boolean).length/2.25);
}
type PlanOptions={strategy:'whole'|'semantic';targetSeconds:number;plannerVersion?:2;anchorFirst?:boolean};
export function planOmniJob(spec:OmniJobSpec){
  return planOmniText(spec.text,{strategy:spec.strategy,targetSeconds:spec.targetSeconds,plannerVersion:spec.plannerVersion,anchorFirst:spec.mode==='design'&&spec.anchorDesign});
}
export function planOmniText(text:string,options:PlanOptions):OmniChunk[]{
  if(!text.trim())throw new Error('请先输入哈萨克语文本。');
  if(text.length>15000)throw new Error('稿件不能超过 15,000 字符。');
  if(options.strategy==='whole')return [{text,start:0,end:text.length,boundary:'end'}];
  if(!Number.isFinite(options.targetSeconds))throw new Error('无效的分段目标长度。');
  const target=Math.max(20,Math.min(45,options.targetSeconds))*2.25;
  const units:OmniChunk[]=[];let start=0;
  const boundary=(end:number,kind:OmniBoundary)=>{if(end>start){units.push({text:text.slice(start,end),start,end,boundary:kind});start=end;}};
  for(let i=0;i<text.length;i++){
    if(text[i]==='\n'&&/^\n\s*\n/u.test(text.slice(i))){
      const n=text.slice(i).match(/^\n\s*\n/u)![0].length;
      const content=text.slice(start,i).trim();
      if(options.plannerVersion!==2||(content&&!CUES.test(content)))boundary(i+n,'paragraph');
      i+=n-1;continue;
    }
    if(!/[.!?…]/u.test(text[i]))continue;
    if(text[i]==='.'&&/\d/u.test(text[i-1]??'')&&/\d/u.test(text[i+1]??''))continue;
    const prefix=text.slice(start,i+1).trim();
    if(text[i]==='.'&&/(?:^|\s)(?:[A-ZА-ЯӘҒҚҢӨҰҮҺІ]|ж|қ|обл|ауд|т\.б|т\.с\.с)\.$/u.test(prefix))continue;
    if(CUES.test(prefix))continue;
    let end=i+1;while(end<text.length&&/[.!?…»”"')\]]/u.test(text[end]))end++;
    if(end<text.length&&!/\s/u.test(text[end]))continue;
    const whitespace=text.slice(end).match(/^\s*/u)![0];
    if(whitespace.includes('\n\n')||/\n\s*\n/u.test(whitespace))boundary(end+whitespace.length,'paragraph');
    else boundary(end+whitespace.length,'sentence');
    i=end+whitespace.length-1;
  }
  boundary(text.length,'end');
  if(options.plannerVersion===2)return groupOmniUnits(text,units,options);
  // V1 stays unchanged for tasks already saved in a browser or evaluation ledger.
  const chunks:OmniChunk[]=[];
  const empty=():OmniChunk=>({text:'',start:0,end:0,boundary:'sentence'});
  let current=empty(),words=0,sentences=0;
  for(const unit of units){
    if(unit.text.length>1600)throw new Error('自然语义单元过长，请在完整句子或语义边界补充标点；不会截断单词。');
    const count=unit.text.trim().split(/\s+/u).length;
    if(current.text&&(words+count>target||sentences>=3||current.text.length+unit.text.length>1600)){
      chunks.push(current);current=empty();words=0;sentences=0;
    }
    current={text:current.text+unit.text,start:current.text?current.start:unit.start,end:unit.end,boundary:unit.boundary};
    words+=count;sentences++;
    if(unit.boundary==='paragraph'){chunks.push(current);current=empty();words=0;sentences=0;}
  }
  if(current.text)chunks.push(current);
  if(chunks.length)chunks[chunks.length-1].boundary='end';
  return chunks;
}

function groupOmniUnits(text:string,units:OmniChunk[],options:PlanOptions):OmniChunk[]{
  const target=Math.max(20,Math.min(45,options.targetSeconds));
  const limit=target*.92; // Headroom for pauses and variation in speaking rate.
  const maxSentences=target<=20?3:target<=30?4:6;
  const result:OmniChunk[]=[];
  const span=(a:OmniChunk,b:OmniChunk):OmniChunk=>({start:a.start,end:b.end,text:text.slice(a.start,b.end),boundary:b.boundary});
  let group:OmniChunk[]=[];
  for(const unit of units){
    if(unit.text.length>1600)throw new Error('自然语义单元过长，请在完整句子或语义边界补充标点；不会截断单词。');
    group.push(unit);
    if(unit.boundary!=='paragraph'&&unit!==units[units.length-1])continue;
    // Minimize the number of blocks first, then prefer balanced lengths over
    // adding a short orphan sentence at the end of each news item.
    const cost=new Array<number>(group.length+1).fill(Infinity),endAt=new Array<number>(group.length);
    cost[group.length]=0;
    for(let i=group.length-1;i>=0;i--){
      const cap=result.length===0&&i===0&&options.anchorFirst?Math.min(limit,23):limit;
      for(let j=i;j<Math.min(group.length,i+maxSentences);j++){
        const block=span(group[i],group[j]),duration=estimateOmniSeconds(block.text);
        if(j>i&&(block.text.length>1600||duration>cap))break;
        const score=10000+(cap-Math.min(cap,duration))**2+cost[j+1];
        if(score<cost[i]){cost[i]=score;endAt[i]=j+1;}
      }
    }
    for(let i=0;i<group.length;i=endAt[i])result.push(span(group[i],group[endAt[i]-1]));
    group=[];
  }
  if(options.anchorFirst&&result.length>1&&estimateOmniSeconds(result[0].text)<4){
    const first=span(result[0],result[1]);
    if(first.text.length<=1600&&estimateOmniSeconds(first.text)<=26)result.splice(0,2,first);
  }
  if(result.length>128)throw new Error('完整语义块超过 128 个，请将稿件按新闻条目分成两个任务。');
  if(result.length)result[result.length-1].boundary='end';
  return result;
}

export async function sha256(value:string|ArrayBuffer){
  const data=typeof value==='string'?new TextEncoder().encode(value):value;
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',data))).map(n=>n.toString(16).padStart(2,'0')).join('');
}
export async function jobFingerprint(spec:OmniJobSpec){
  return sha256(JSON.stringify({version:lock.version,model:spec.model,revision:lock.models[spec.model].revision,tokenizer:lock.tokenizer.revision,
    ...(spec.model==='kazakh'&&spec.transport==='shared'?{spaceRevision:lock.models.kazakh.spaceRevision}:{}),
    text:spec.text,voice:buildInstruct(spec.voice),settings:spec.settings,mode:spec.mode,transport:spec.transport,
    strategy:spec.strategy,targetSeconds:spec.targetSeconds,anchorDesign:spec.anchorDesign,...(spec.plannerVersion?{plannerVersion:spec.plannerVersion}:{}),
    reference:spec.reference?{hash:spec.reference.hash,text:spec.reference.text,authorized:spec.reference.authorized}:null}));
}

export function encodeWav(samples:Float32Array,sampleRate=24000):Blob{
  const bytes=new ArrayBuffer(44+samples.length*2),v=new DataView(bytes);
  const ascii=(at:number,s:string)=>{for(let i=0;i<s.length;i++)v.setUint8(at+i,s.charCodeAt(i));};
  ascii(0,'RIFF');v.setUint32(4,bytes.byteLength-8,true);ascii(8,'WAVE');ascii(12,'fmt ');v.setUint32(16,16,true);
  v.setUint16(20,1,true);v.setUint16(22,1,true);v.setUint32(24,sampleRate,true);v.setUint32(28,sampleRate*2,true);v.setUint16(32,2,true);v.setUint16(34,16,true);
  ascii(36,'data');v.setUint32(40,samples.length*2,true);
  for(let i=0;i<samples.length;i++){if(!Number.isFinite(samples[i]))throw new Error('WAV 包含无效样本。');v.setInt16(44+i*2,Math.round(Math.max(-1,Math.min(1,samples[i]))*32767),true);}
  return new Blob([bytes],{type:'audio/wav'});
}
export function decodeWav(buffer:ArrayBuffer):{samples:Float32Array;sampleRate:number}{
  const b=new Uint8Array(buffer),v=new DataView(buffer),tag=(at:number)=>String.fromCharCode(...b.subarray(at,at+4));
  if(b.length<44||tag(0)!=='RIFF'||tag(8)!=='WAVE'||v.getUint32(4,true)+8>b.length)throw new Error('无效或不完整 WAV。');
  let format=0,channels=0,rate=0,bits=0,data:Uint8Array|null=null;
  for(let offset=12;offset+8<=b.length;){
    const size=v.getUint32(offset+4,true),end=offset+8+size;if(end>b.length)throw new Error('WAV 传输不完整。');
    if(tag(offset)==='fmt '&&size>=16){format=v.getUint16(offset+8,true);channels=v.getUint16(offset+10,true);rate=v.getUint32(offset+12,true);bits=v.getUint16(offset+22,true);}
    if(tag(offset)==='data')data=b.subarray(offset+8,end);
    offset=end+size%2;
  }
  if(!data?.length||channels!==1||rate!==24000||!((format===1&&bits===16)||(format===3&&bits===32))||data.length%(bits/8))throw new Error('仅支持完整的 24 kHz 单声道 PCM WAV。');
  const dv=new DataView(data.buffer,data.byteOffset,data.byteLength),samples=new Float32Array(data.length/(bits/8));
  for(let i=0;i<samples.length;i++){samples[i]=format===1?dv.getInt16(i*2,true)/32768:dv.getFloat32(i*4,true);if(!Number.isFinite(samples[i]))throw new Error('WAV 包含无效样本。');}
  return {samples,sampleRate:rate};
}
export function audioSummary(samples:Float32Array,sampleRate=24000){
  let peak=0,sum=0,clipped=0,activeSum=0,activeSamples=0,first=samples.length,last=0;
  const hop=Math.round(sampleRate*.01);
  for(let at=0;at<samples.length;at+=hop){
    let energy=0;const end=Math.min(samples.length,at+hop);
    for(let i=at;i<end;i++){const x=samples[i];peak=Math.max(peak,Math.abs(x));sum+=x*x;energy+=x*x;if(Math.abs(x)>.999)clipped++;}
    if(Math.sqrt(energy/(end-at))>.0032){activeSum+=energy;activeSamples+=end-at;first=Math.min(first,at);last=end;}
  }
  return {seconds:samples.length/sampleRate,peak,rms:Math.sqrt(sum/Math.max(1,samples.length)),speechRms:Math.sqrt(activeSum/Math.max(1,activeSamples)),clippedFraction:clipped/Math.max(1,samples.length),leadingSeconds:first/sampleRate,trailingSeconds:(samples.length-last)/sampleRate,speechSeconds:activeSamples/sampleRate};
}
export async function joinOmniWavs(parts:{audio:Blob;boundary:OmniBoundary}[]):Promise<Blob>{
  if(!parts.length)throw new Error('没有可合成的完整音频。');
  const decoded=[];
  for(const part of parts){const wav=decodeWav(await part.audio.arrayBuffer());decoded.push({...part,...wav,stats:audioSummary(wav.samples)});}
  const levels=decoded.map(p=>p.stats.speechRms).filter(x=>x>.0032).sort((a,b)=>a-b);
  const target=levels[Math.floor(levels.length/2)]??.1,pieces:Float32Array[]=[];
  for(let i=0;i<decoded.length;i++){
    const p=decoded[i],out=new Float32Array(p.samples.length);
    // At most 1.5 dB per piece: level matching, without timbre filters or pitch shifts.
    const gain=p.stats.speechRms>.0032?Math.max(.8414,Math.min(1.1885,target/p.stats.speechRms)):1;
    for(let n=0;n<out.length;n++)out[n]=p.samples[n]*gain;
    const fade=Math.min(48,out.length>>1);for(let n=0;n<fade;n++){out[n]*=n/fade;out[out.length-1-n]*=n/fade;}
    pieces.push(out);
    if(i<decoded.length-1){const next=decoded[i+1],desired=p.boundary==='paragraph'?.38:.22;
      const gap=Math.max(0,desired-p.stats.trailingSeconds-next.stats.leadingSeconds);if(gap)pieces.push(new Float32Array(Math.round(gap*24000)));}
  }
  const all=new Float32Array(pieces.reduce((sum,p)=>sum+p.length,0));let at=0,peak=0;
  for(const piece of pieces){all.set(piece,at);at+=piece.length;for(const x of piece)peak=Math.max(peak,Math.abs(x));}
  const gain=peak>.96?.96/peak:1;for(let i=0;i<all.length;i++)all[i]*=gain;
  return encodeWav(all);
}
