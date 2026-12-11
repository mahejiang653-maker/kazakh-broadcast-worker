"use client";
import { useEffect, useRef, useState } from "react";

const PRESETS = ["adam","alex","erik","jonah","murdock","ruskin","lindsey","louise","mary","becky","celine"];
function wavHeader(bytes: number) {
  const buffer = new ArrayBuffer(44), view = new DataView(buffer);
  const write = (offset: number, s: string) => { for (let i=0; i<s.length; i++) view.setUint8(offset+i,s.charCodeAt(i)); };
  write(0,"RIFF"); view.setUint32(4,36+bytes,true); write(8,"WAVE"); write(12,"fmt ");
  view.setUint32(16,16,true); view.setUint16(20,1,true); view.setUint16(22,1,true);
  view.setUint32(24,24000,true); view.setUint32(28,48000,true); view.setUint16(32,2,true); view.setUint16(34,16,true);
  write(36,"data"); view.setUint32(40,bytes,true); return buffer;
}
export default function HiggsStudio({ sourceText }: { sourceText: string }) {
  const [status,setStatus] = useState<{configured?:boolean}|null>(null);
  const text = sourceText;
  const [voice,setVoice] = useState("adam"), [custom,setCustom] = useState("");
  const [speed,setSpeed] = useState("normal"), [emotion,setEmotion] = useState("neutral"), [expressive,setExpressive] = useState("normal");
  const [paragraphPause,setParagraphPause] = useState(false), [normalize,setNormalize] = useState(false), [autoLanguage,setAutoLanguage] = useState(false);
  const [file,setFile] = useState<File|null>(null), [refText,setRefText] = useState(""), [title,setTitle] = useState("Kazakh news"), [consent,setConsent] = useState(false);
  const [busy,setBusy] = useState(false), [error,setError] = useState(""), [seconds,setSeconds] = useState(0), [audio,setAudio] = useState("");
  const [generatedText,setGeneratedText] = useState("");
  const controller = useRef<AbortController|null>(null);
  useEffect(() => { fetch("/api/higgs-status",{cache:"no-store"}).then(r=>r.ok?r.json():null).then(setStatus).catch(()=>setStatus(null)); },[]);
  useEffect(() => () => { if (audio) URL.revokeObjectURL(audio); },[audio]);
  useEffect(() => () => controller.current?.abort(),[]);
  const count = Array.from(text.trim()).length;
  const available = !!status?.configured;
  async function post(path:string,data:object,signal:AbortSignal) {
    const res = await fetch(path,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(data),signal});
    if (!res.ok) { const err = await res.json().catch(()=>({})); throw new Error(err.error || "HTTP "+res.status); } return res;
  }
  async function generate() {
    if (controller.current || !available || !count || count>6000 || (voice==="custom" && !custom.trim())) return;
    const abort = new AbortController(); controller.current=abort; setBusy(true); setError(""); setSeconds(0); setAudio("");
    try {
      const res = await post("/api/higgs-tts",{text,voice:voice==="custom"?custom.trim():voice,speed,emotion,expressive,paragraphPause,normalize,autoLanguage},abort.signal);
      if (!res.body || res.headers.get("X-Higgs-Sample-Rate")!=="24000") throw new Error("无有效音频流。");
      const reader = res.body.getReader(), chunks: ArrayBuffer[]=[]; let bytes=0;
      try {
        while (true) { const {done,value}=await reader.read(); if(done) break; if(value){bytes+=value.byteLength; if(bytes>60_000_000){await reader.cancel();throw new Error("音频超过安全大小限制。");} chunks.push(new Uint8Array(value).buffer);setSeconds(Math.floor(bytes/48000));} }
      } finally { reader.releaseLock(); }
      if (!bytes || bytes%2) throw new Error("音频为空或PCM样本不完整，请检查连接。");
      setAudio(URL.createObjectURL(new Blob([wavHeader(bytes),...chunks],{type:"audio/wav"}))); setGeneratedText(text);
    } catch(e) { setError(abort.signal.aborted?"已取消；已经生成的部分可能计费。":e instanceof Error?e.message:"生成失败"); }
    finally { controller.current=null;setBusy(false); }
  }
  async function clone() {
    if(controller.current || !available || !file || !refText.trim() || !consent) return;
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
  return <div id="higgs-tts" aria-label="M4 Higgs TTS 正式模式">
    <fieldset className="field-block">
      <legend>Higgs TTS 模型</legend>
      <div className="preset-grid">
        <div className="preset selected"><strong>Higgs TTS 3.1</strong><small>固定音色 · 6000 字符 · 全文流式 · 24 kHz WAV</small></div>
      </div>
    </fieldset>
    <div className="broadcast-note" aria-live="polite"><div className="broadcast-index">{!status?"…":available?"✓":"!"}</div><div>
      <strong>{!status?"正在检查 Higgs API 配置":available?"Boson API 密钥已配置":"API 密钥未配置"}</strong>
      <p>直接使用上方哈萨克语稿件，无需另行复制或输入密码。按 $0.014/千字符参考价约 ${(count*0.014/1000).toFixed(3)}，以实际账单为准。</p>
    </div></div>
    <fieldset className="field-block"><legend>选择播音员</legend>
      <div className="gemini-live-grid"><label style={field}>固定音色 <select style={full} value={voice} onChange={e=>setVoice(e.target.value)}>{PRESETS.map(v=><option key={v} value={v}>{v}</option>)}<option value="custom">自定义 Voice ID</option></select></label>
      {voice==="custom" && <label style={field}>Voice ID <input style={full} value={custom} onChange={e=>setCustom(e.target.value)} placeholder="voice_..."/></label>}</div>
    </fieldset>
    <fieldset className="field-block"><legend>播音参数</legend>
      <div className="gemini-live-grid">
      <label style={field}>语速 <select value={speed} onChange={e=>setSpeed(e.target.value)}><option value="normal">原速</option><option value="slow">慢速</option><option value="fast">快速</option></select></label>
      <label style={field}>情绪 <select value={emotion} onChange={e=>setEmotion(e.target.value)}><option value="neutral">自然</option><option value="determination">坚定</option><option value="contentment">平和</option></select></label>
      <label style={field}>表现力 <select value={expressive} onChange={e=>setExpressive(e.target.value)}><option value="normal">原始</option><option value="high">增强</option><option value="low">克制</option></select></label></div>
      <div style={{display:"grid",gap:10,marginTop:12}}>
      <label><input type="checkbox" checked={paragraphPause} onChange={e=>setParagraphPause(e.target.checked)}/> 段间停顿</label>
      <label><input type="checkbox" checked={normalize} onChange={e=>setNormalize(e.target.checked)}/> 自动文本规范化（默认关闭）</label>
      <label><input type="checkbox" checked={autoLanguage} onChange={e=>setAutoLanguage(e.target.checked)}/> 混合语言自动检测（默认固定 kaz）</label></div>
    </fieldset>
    <div className="broadcast-note"><div className="broadcast-index">M4</div><div><strong>全文流式播音</strong><p>原稿一次提交，不自动重试，输出原始 PCM 转封装 WAV。</p></div></div>
    {count>6000 && <div className="error-message" role="alert">M4 最多支持 6000 字符，请缩短上方稿件。</div>}
    {error&&<div className="error-message" role="alert">{error}</div>}
    <button className="generate-button" type="button" disabled={busy||!available||!count||count>6000||(voice==="custom"&&!custom.trim())} onClick={generate}>
      <span className="button-icon" aria-hidden="true">{busy?<i className="spinner"/>:<i className="play-triangle"/>}</span>
      <span><strong>{busy?"正在生成 M4 播音…":"生成 M4 · Higgs TTS 3.1"}</strong><small>固定音色 · 哈萨克语 · WAV</small></span><span className="button-arrow" aria-hidden="true">→</span>
    </button>
    {busy && <button className="text-action" type="button" onClick={()=>controller.current?.abort()}>取消生成</button>}
    <div className="broadcast-note" aria-live="polite"><div className="broadcast-index">WAV</div><div><strong>{audio?"音频已生成":busy?"接收音频中":"音频播放器"}</strong><p>已接收音频：{seconds} 秒</p></div></div>
    {audio&&generatedText!==text&&<p role="status">稿件已修改；当前播放器保留上次生成结果。</p>}
    {audio?<div className="audio-ready"><audio controls src={audio}/><a className="download-link" href={audio} download="qazaq-radio-m4.wav">↓ 下载 WAV</a></div>:<div className="empty-player"><p>M4 音频生成后，播放器会出现在这里</p></div>}
    <details className="field-block" style={{marginTop:16}}><summary>声音克隆 · 注册专属 Voice ID</summary><p>上传自己或经授权的干净录音，建议5–30秒；录音及文字将发送给 Boson，并在其账户保存。</p>
    <label style={field}>声音名称<input value={title} maxLength={100} onChange={e=>setTitle(e.target.value)}/></label>
    <label style={field}>参考音频（最多2MB）<input type="file" accept="audio/*" onChange={e=>setFile(e.target.files?.[0]||null)}/></label>
    <label style={field}>参考音频准确原文<textarea style={full} rows={3} maxLength={2000} value={refText} onChange={e=>setRefText(e.target.value)}/></label>
    <label style={field}><input type="checkbox" checked={consent} onChange={e=>setConsent(e.target.checked)}/> 我拥有该声音的使用权并同意上传至 Boson</label>
    <button type="button" disabled={busy||!available||!file||!refText.trim()||!consent} onClick={clone}>注册 Voice ID</button>
    </details>
  </div>;
}
