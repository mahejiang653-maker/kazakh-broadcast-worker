"use client";
import { useEffect, useRef, useState } from "react";

const PRESETS = ["adam","alex","erik","jonah","murdock","ruskin","lindsey","louise","mary","becky","celine"];
const SAMPLE = "Сәлем тораптастар, баршаңызға қайырлы таң. Бүгінгі маңызды жаңалықтарға бірге назар аударайық. Бірінші. Елімізде жаңа технологиялар дамып келеді.";
function wavHeader(bytes: number) {
  const buffer = new ArrayBuffer(44), view = new DataView(buffer);
  const write = (offset: number, s: string) => { for (let i=0; i<s.length; i++) view.setUint8(offset+i,s.charCodeAt(i)); };
  write(0,"RIFF"); view.setUint32(4,36+bytes,true); write(8,"WAVE"); write(12,"fmt ");
  view.setUint32(16,16,true); view.setUint16(20,1,true); view.setUint16(22,1,true);
  view.setUint32(24,24000,true); view.setUint32(28,48000,true); view.setUint16(32,2,true); view.setUint16(34,16,true);
  write(36,"data"); view.setUint32(40,bytes,true); return buffer;
}
export default function HiggsStudio({ sourceText }: { sourceText: string }) {
  const [status,setStatus] = useState<{configured?:boolean;accessConfigured?:boolean}|null>(null);
  const [pin,setPin] = useState(""), [text,setText] = useState(SAMPLE), [voice,setVoice] = useState("adam"), [custom,setCustom] = useState("");
  const [speed,setSpeed] = useState("normal"), [emotion,setEmotion] = useState("neutral"), [expressive,setExpressive] = useState("normal");
  const [paragraphPause,setParagraphPause] = useState(false), [normalize,setNormalize] = useState(false), [autoLanguage,setAutoLanguage] = useState(false);
  const [file,setFile] = useState<File|null>(null), [refText,setRefText] = useState(""), [title,setTitle] = useState("Kazakh news"), [consent,setConsent] = useState(false);
  const [busy,setBusy] = useState(false), [error,setError] = useState(""), [seconds,setSeconds] = useState(0), [audio,setAudio] = useState("");
  const controller = useRef<AbortController|null>(null);
  useEffect(() => { fetch("/api/higgs-status",{cache:"no-store"}).then(r=>r.ok?r.json():null).then(setStatus).catch(()=>setStatus(null)); },[]);
  useEffect(() => () => { if (audio) URL.revokeObjectURL(audio); },[audio]);
  useEffect(() => () => controller.current?.abort(),[]);
  const count = Array.from(text.trim()).length;
  const available = !!status?.configured && !!status?.accessConfigured;
  async function post(path:string,data:object,signal:AbortSignal) {
    const res = await fetch(path,{method:"POST",headers:{"Content-Type":"application/json",Authorization:"Bearer "+pin.trim()},body:JSON.stringify(data),signal});
    if (!res.ok) { const err = await res.json().catch(()=>({})); throw new Error(err.error || "HTTP "+res.status); } return res;
  }
  async function generate() {
    if (controller.current || !available || !pin || !count || count>6000 || (voice==="custom" && !custom.trim())) return;
    const abort = new AbortController(); controller.current=abort; setBusy(true); setError(""); setSeconds(0); setAudio("");
    try {
      const res = await post("/api/higgs-tts",{text,voice:voice==="custom"?custom.trim():voice,speed,emotion,expressive,paragraphPause,normalize,autoLanguage},abort.signal);
      if (!res.body || res.headers.get("X-Higgs-Sample-Rate")!=="24000") throw new Error("无有效音频流。");
      const reader = res.body.getReader(), chunks: ArrayBuffer[]=[]; let bytes=0;
      try {
        while (true) { const {done,value}=await reader.read(); if(done) break; if(value){bytes+=value.byteLength; if(bytes>60_000_000){await reader.cancel();throw new Error("音频超过安全大小限制。");} chunks.push(new Uint8Array(value).buffer);setSeconds(Math.floor(bytes/48000));} }
      } finally { reader.releaseLock(); }
      if (!bytes || bytes%2) throw new Error("音频为空或PCM样本不完整，请检查连接。");
      setAudio(URL.createObjectURL(new Blob([wavHeader(bytes),...chunks],{type:"audio/wav"})));
    } catch(e) { setError(abort.signal.aborted?"已取消；已经生成的部分可能计费。":e instanceof Error?e.message:"生成失败"); }
    finally { controller.current=null;setBusy(false); }
  }
  async function clone() {
    if(controller.current || !available || !pin || !file || !refText.trim() || !consent) return;
    if(file.size>2_000_000){setError("参考录音最大2MB。");return;}
    const abort=new AbortController();controller.current=abort;setBusy(true);setError("");
    try {
      const refAudio=await new Promise<string>((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve(String(reader.result));reader.onerror=()=>reject(new Error("读取录音失败"));reader.readAsDataURL(file);});
      const res=await post("/api/higgs-voice",{refAudio,refText,title,consent},abort.signal);
      const result=await res.json();if(!result.voiceId)throw new Error("未收到 Voice ID。");
      setCustom(result.voiceId);setVoice("custom");setFile(null);
    } catch(e){setError(e instanceof Error?e.message:"创建失败");}finally{controller.current=null;setBusy(false);}
  }
  const field={display:"block",marginBottom:12}, full={display:"block",width:"100%",boxSizing:"border-box" as const};
  return <section id="higgs-tts" aria-label="M4 Higgs TTS" style={{margin:"2rem auto",padding:"1.5rem",maxWidth:920,border:"1px solid #64748b",borderRadius:18}}>
    <h2>M4 · Higgs TTS 3.1（实验）</h2>
    <p>哈萨克语全文一次提交，服务器内部流式合成；固定音色，原始24kHz WAV，无自动重试。先试听短文，再测试整篇。</p>
    <p role="status">{!status?"服务状态尚未确认":!status.configured?"API密钥未配置":!status.accessConfigured?"私人访问密码未配置（至少12字符）":"服务端配置已就绪，尚未验证API额度"}</p>
    <label style={field}>私人访问密码 <input type="password" autoComplete="off" value={pin} onChange={e=>setPin(e.target.value)} /></label>
    <button type="button" disabled={busy} onClick={()=>setText(sourceText)}>载入主文稿（不截断）</button>
    <label style={field}>哈萨克语正文<textarea rows={8} style={full} value={text} onChange={e=>setText(e.target.value)}/><small>{count}/6000字符；按 $0.014/千字符参考价约 ${(count*0.014/1000).toFixed(3)}，实际以 Boson 账单为准。</small></label>
    <label style={field}>固定音色 <select value={voice} onChange={e=>setVoice(e.target.value)}>{PRESETS.map(v=><option key={v} value={v}>{v}</option>)}<option value="custom">自定义 Voice ID</option></select></label>
    {voice==="custom" && <label style={field}>Voice ID <input style={full} value={custom} onChange={e=>setCustom(e.target.value)} placeholder="voice_..."/></label>}
    <label style={field}>语速 <select value={speed} onChange={e=>setSpeed(e.target.value)}><option value="normal">原速</option><option value="slow">慢速</option><option value="fast">快速</option></select></label>
    <label style={field}>情绪 <select value={emotion} onChange={e=>setEmotion(e.target.value)}><option value="neutral">自然</option><option value="determination">坚定</option><option value="contentment">平和</option></select></label>
    <label style={field}>表现力 <select value={expressive} onChange={e=>setExpressive(e.target.value)}><option value="normal">原始</option><option value="high">增强</option><option value="low">克制</option></select></label>
    <label style={field}><input type="checkbox" checked={paragraphPause} onChange={e=>setParagraphPause(e.target.checked)}/> 段间停顿</label>
    <label style={field}><input type="checkbox" checked={normalize} onChange={e=>setNormalize(e.target.checked)}/> 自动文本规范化（默认关闭以保留新闻原稿）</label>
    <label style={field}><input type="checkbox" checked={autoLanguage} onChange={e=>setAutoLanguage(e.target.checked)}/> 混合语言自动检测（默认固定 kaz）</label>
    <button type="button" disabled={busy||!available||!pin||!count||count>6000||(voice==="custom"&&!custom.trim())} onClick={generate}>{busy?"处理中…":"生成 Higgs 音频"}</button>
    {busy && <button type="button" onClick={()=>controller.current?.abort()}>取消</button>}
    <p aria-live="polite">已接收音频：{seconds} 秒</p>
    {error&&<p role="alert">{error}</p>}
    {audio&&<div><audio controls src={audio}/><a href={audio} download="higgs-tts-31.wav">下载 WAV</a></div>}
    <details style={{marginTop:16}}><summary>声音克隆 · 注册专属 Voice ID</summary><p>上传自己或经授权的干净录音，建议5–30秒；录音及文字将发送给 Boson，并在其账户保存。</p>
    <label style={field}>声音名称<input value={title} maxLength={100} onChange={e=>setTitle(e.target.value)}/></label>
    <label style={field}>参考音频（最多2MB）<input type="file" accept="audio/*" onChange={e=>setFile(e.target.files?.[0]||null)}/></label>
    <label style={field}>参考音频准确原文<textarea style={full} rows={3} maxLength={2000} value={refText} onChange={e=>setRefText(e.target.value)}/></label>
    <label style={field}><input type="checkbox" checked={consent} onChange={e=>setConsent(e.target.checked)}/> 我拥有该声音的使用权并同意上传至 Boson</label>
    <button type="button" disabled={busy||!available||!pin||!file||!refText.trim()||!consent} onClick={clone}>注册 Voice ID</button>
    </details>
  </section>;
}
