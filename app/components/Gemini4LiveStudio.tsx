"use client";

import { useEffect, useRef, useState } from "react";
import {
  LIVE_PATH, LiveError, estimateLiveCost, liveTranscriptStatus, prepareLiveSegments, scriptLength,
} from "../../experiments/gemini4-live-protocol.mjs";
import { readLiveStream } from "../../experiments/gemini4-live-stream.mjs";

type Choice = { id: string; label: string };
type Config = {
  configured: boolean; accessConfigured: boolean; audioEnabled: boolean;
  maxCharacters: number; maxSegments: number; modelOptions: Choice[]; voiceOptions: Choice[];
};
type Details = { httpStatus?: number; closeCode?: number; googleCode?: number; segment?: number; providerReason?: string };
type Probe = {
  discovery: { listed: boolean; httpStatus: number | null };
  websocket: { setupComplete: boolean; code?: string; error?: string; details?: Details };
};
type AudioResult = {
  url: string;
  segments: string[];
  metadata: Awaited<ReturnType<typeof readLiveStream>>["metadata"];
  transcriptChecks: ReturnType<typeof liveTranscriptStatus>[];
};
type Mode = "whole" | "auto" | "manual";
const MODES: Record<Mode, string> = { whole: "整篇生成", auto: "自动分段 · 同一会话", manual: "手动分段 · 同一会话" };
const LIVE_TOKEN_STORAGE_KEY = "kazakh-broadcast-worker:gemini4-live:access-token";

function readStoredLiveToken() {
  if (typeof window === "undefined") return "";
  try {
    return window.localStorage.getItem(LIVE_TOKEN_STORAGE_KEY)?.trim() ?? "";
  } catch {
    return "";
  }
}

function writeStoredLiveToken(token: string) {
  if (typeof window === "undefined") return;
  try {
    const normalized = token.trim();
    if (normalized) window.localStorage.setItem(LIVE_TOKEN_STORAGE_KEY, normalized);
    else window.localStorage.removeItem(LIVE_TOKEN_STORAGE_KEY);
  } catch {
    // Private browsing or a storage policy may disable localStorage.
  }
}

const TRANSCRIPT_STATUS = { matches: "转录文字一致", differs: "转录有差异", unavailable: "缺少转录" };

function detailText(details?: Details) {
  return [
    details?.httpStatus && `HTTP ${details.httpStatus}`,
    details?.closeCode && `WebSocket ${details.closeCode}`,
    details?.googleCode && `Google ${details.googleCode}`,
    details?.segment && `第 ${details.segment} 段`,
    details?.providerReason,
  ].filter(Boolean).join(" · ");
}

function displayError(error: unknown) {
  if (error instanceof LiveError) return [error.message, error.code, detailText(error.details)].filter(Boolean).join(" · ");
  return error instanceof Error ? error.message : "实验服务请求失败。";
}

export default function Gemini4LiveStudio({ sourceText }: { sourceText: string }) {
  const [config, setConfig] = useState<Config | null>(null);
  const [model, setModel] = useState("gemini-4-live");
  const [voice, setVoice] = useState("Charon");
  const [mode, setMode] = useState<Mode>("whole");
  const [text, setText] = useState("");
  const [cuts, setCuts] = useState<number[]>([]);
  const [token, setToken] = useState("");
  const [rememberToken, setRememberToken] = useState(true);
  const [phase, setPhase] = useState("");
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const [probe, setProbe] = useState<Probe | null>(null);
  const [result, setResult] = useState<AudioResult | null>(null);
  const textarea = useRef<HTMLTextAreaElement>(null);
  const request = useRef<AbortController | null>(null);
  const resultUrl = useRef<string | null>(null);

  useEffect(() => {
    const storedToken = readStoredLiveToken();
    if (storedToken) setToken(storedToken);

    const abort = new AbortController();
    void fetch(`${LIVE_PATH}/status`, { cache: "no-store", signal: abort.signal })
      .then(response => response.ok ? response.json() : null)
      .then(setConfig)
      .catch(() => { /* This section is available on the experimental deployment. */ });
    return () => {
      abort.abort();
      request.current?.abort();
      if (resultUrl.current) URL.revokeObjectURL(resultUrl.current);
    };
  }, []);

  useEffect(() => {
    if (config && window.location.hash === "#gemini4-live") {
      document.getElementById("gemini4-live")?.scrollIntoView({ block: "start", behavior: "instant" });
    }
  }, [config]);

  if (!config) return null;
  const characters = scriptLength(text);
  const bound = [0, ...cuts, text.length];
  const manual = bound.slice(1).map((end, index) => text.slice(bound[index], end));
  let segments: string[] = [];
  if (text.trim()) {
    try { segments = prepareLiveSegments(text, mode, manual); } catch { /* Incomplete input cannot start a request. */ }
  }
  const seconds = text.trim().split(/\s+/u).length / 120 * 60;
  const estimate = segments.length ? estimateLiveCost([], seconds, characters, segments.length).usd : null;
  const available = config.configured && config.accessConfigured;
  const ready = available && token.trim().length > 0 && !pending;

  function changeText(value: string) {
    setText(value);
    setCuts([]);
    setError("");
  }

  function addCut() {
    const offset = textarea.current?.selectionStart ?? text.length;
    if (cuts.length >= (config?.maxSegments ?? 8) - 1 ||
        !text.slice(0, offset).trim() || !text.slice(offset).trim() ||
        cuts.includes(offset)) {
      setError("请将光标放在稿件内部的句末或段末。");
      return;
    }
    const next = [...cuts, offset].sort((a, b) => a - b);
    const ends = [0, ...next, text.length];
    if (!ends.slice(1).every((end, index) => text.slice(ends[index], end).trim())) {
      setError("每一段都需要包含可朗读的文字。");
      return;
    }
    setCuts(next);
    setError("");
  }

  async function submit(action: "probe" | "generate") {
    if (!ready || request.current || (action === "generate" && (!segments.length || !config?.audioEnabled))) return;
    const abort = new AbortController();
    request.current = abort;
    setPending(true);
    setError("");
    setPhase(action === "probe" ? "正在检查模型列表和 WebSocket…" : "正在连接 Google…");
    if (action === "probe") setProbe(null);
    else {
      setResult(null);
      if (resultUrl.current) URL.revokeObjectURL(resultUrl.current);
      resultUrl.current = null;
    }

    try {
      const response = await fetch(`${LIVE_PATH}/${action}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token.trim()}` },
        body: JSON.stringify(action === "probe" ? { model, voice } : { model, voice, text, mode, segments: mode === "manual" ? manual : undefined }),
        signal: abort.signal,
      });
      if (action === "probe") {
        const value = await response.json();
        if (!response.ok) throw new LiveError(value.code, value.error, { ...value.details, httpStatus: response.status });
        setProbe(value);
        setPhase(value.websocket.setupComplete ? "WebSocket 会话配置已通过" : "WebSocket 会话配置失败");
        return;
      }
      const { audio, metadata } = await readLiveStream(response, event => {
        if (event.type === "connected") setPhase("WebSocket 已连接");
        if (event.type === "segment") setPhase(`正在生成第 ${event.segment} / ${event.total} 段`);
        if (event.type === "receiving") setPhase(`第 ${event.segment} / ${event.total} 段 · 已接收 ${event.seconds?.toFixed(1)} 秒`);
      });
      const url = URL.createObjectURL(new Blob([audio], { type: "audio/wav" }));
      resultUrl.current = url;
      const transcriptChecks = segments.map((part, index) => liveTranscriptStatus(part, metadata.transcripts[index] ?? ""));
      setResult({ url, metadata, segments, transcriptChecks });
      setPhase(transcriptChecks.every(status => status === "matches")
        ? "WAV 音频已完成 · 转录文字与原稿一致"
        : "WAV 音频已完成 · 请核对原文与转录");
    } catch (caught) {
      if (abort.signal.aborted) setPhase("已取消");
      else {
        setPhase("请求失败");
        setError(displayError(caught));
      }
    } finally {
      request.current = null;
      setPending(false);
    }
  }

  return (
    <section className="studio-card gemini-live-studio" id="gemini4-live" aria-labelledby="gemini4-live-title">
      <div className="studio-head">
        <h2 id="gemini4-live-title">Gemini 4 Live（实验版）</h2>
      </div>

      <div className="gemini-live-grid">
        <div className="field-block">
          <label htmlFor="gemini4-live-model">模型</label>
          <select id="gemini4-live-model" value={model} disabled={pending} onChange={event => { setModel(event.target.value); setProbe(null); }}>
            {config.modelOptions.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
          </select>
        </div>
        <div className="field-block">
          <label htmlFor="gemini4-live-voice">预设音色</label>
          <select id="gemini4-live-voice" value={voice} disabled={pending} onChange={event => { setVoice(event.target.value); setProbe(null); }}>
            {config.voiceOptions.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
          </select>
        </div>
        <div className="field-block">
          <label htmlFor="gemini4-live-mode">生成模式</label>
          <select id="gemini4-live-mode" value={mode} disabled={pending} onChange={event => { setMode(event.target.value as Mode); setError(""); }}>
            {Object.entries(MODES).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select>
        </div>
        <div className="field-block">
          <label htmlFor="gemini4-live-token">实验版访问令牌</label>
          <input id="gemini4-live-token" type="password" autoComplete="off" value={token} disabled={pending}
            onChange={event => {
              const nextToken = event.target.value;
              setToken(nextToken);
              setProbe(null);
              if (rememberToken) writeStoredLiveToken(nextToken);
            }} />
          <div className="gemini-live-token-options" style={{ alignItems: "center", display: "flex", flexWrap: "wrap", gap: 10, marginTop: 8 }}>
            <label style={{ alignItems: "center", display: "inline-flex", fontSize: 12, fontWeight: 400, gap: 6, letterSpacing: 0 }}>
              <input
                type="checkbox"
                checked={rememberToken}
                disabled={pending}
                onChange={event => {
                  const nextRemember = event.target.checked;
                  setRememberToken(nextRemember);
                  if (nextRemember) writeStoredLiveToken(token);
                  else writeStoredLiveToken("");
                }}
                style={{ margin: 0, minHeight: 0, width: "auto" }}
              />
              在此浏览器记住我
            </label>
            {token && (
              <button
                className="text-action"
                type="button"
                disabled={pending}
                onClick={() => {
                  setToken("");
                  setProbe(null);
                  writeStoredLiveToken("");
                  setError("");
                  setPhase("已清除本浏览器保存的令牌");
                }}
              >
                清除已保存令牌
              </button>
            )}
          </div>
          <small style={{ color: "var(--muted)", display: "block", fontSize: 11, lineHeight: 1.5, marginTop: 6 }}>
            令牌只保存在当前浏览器本地，不会写入 GitHub 或 Cloudflare；勾选后重新打开页面会自动恢复。
          </small>
        </div>
      </div>

      <div className="field-block">
        <div className="field-label-row">
          <label htmlFor="gemini4-live-text">哈萨克语原稿</label>
          <button className="text-action" type="button" disabled={pending || scriptLength(sourceText) > config.maxCharacters}
            onClick={() => changeText(sourceText)}>复制工作台稿件</button>
        </div>
        <div className="textarea-wrap">
          <textarea id="gemini4-live-text" ref={textarea} lang="kk" value={text} disabled={pending}
            placeholder="Осы жерге қазақша мәтінді енгізіңіз…" spellCheck={false}
            onChange={event => changeText(event.target.value)} />
          <div className="textarea-footer">
            <span>{characters} / {config.maxCharacters} 字符</span>
            {segments.length > 0 && <span>{segments.length} 段 · 付费价折算 US$ {estimate?.toFixed(3)}</span>}
          </div>
        </div>
      </div>

      {mode === "manual" && (
        <div className="gemini-live-actions">
          <button className="text-action" type="button" disabled={pending || cuts.length >= config.maxSegments - 1} onClick={addCut}>在光标处分段</button>
          <button className="text-action" type="button" disabled={pending || !cuts.length} onClick={() => { setCuts(cuts.slice(0, -1)); setError(""); }}>撤掉最后一处分段</button>
        </div>
      )}
      {mode !== "whole" && (segments.length > 0 || (mode === "manual" && text.trim())) && (
        <details className="gemini-live-segments">
          <summary>{mode === "manual" ? manual.length : segments.length} 段预览</summary>
          <ol>{(mode === "manual" ? manual : segments).map((part, index) => <li key={index}>{part}</li>)}</ol>
        </details>
      )}

      <div className="gemini-live-actions">
        <button className="text-action" type="button" disabled={!ready} onClick={() => void submit("probe")}>检查 API 连接</button>
        <button className="text-action" type="button" disabled={!ready || !config.audioEnabled || !segments.length}
          onClick={() => void submit("generate")}>生成 WAV</button>
        {pending && <button className="text-action" type="button" onClick={() => request.current?.abort()}>取消</button>}
      </div>
      <div className="gemini-live-status" role="status" aria-live="polite">
        <p>{phase || (!config.configured ? "实验环境尚未绑定 Gemini API Key。" :
          !config.accessConfigured ? "实验环境尚未配置访问令牌。" :
          !config.audioEnabled ? "可检查 API 连接。音频生成待授权开启。" : "等待连接检查或生成。")}</p>
        {probe && <p>
          模型列表 {probe.discovery.listed ? "已找到" : `未确认${probe.discovery.httpStatus ? `（HTTP ${probe.discovery.httpStatus}）` : ""}`} ·
          WebSocket {probe.websocket.setupComplete ? "已收到 setupComplete · 音频生成权限待实测" : [probe.websocket.error, probe.websocket.code, detailText(probe.websocket.details)].filter(Boolean).join(" · ")}
        </p>}
        {error && <p role="alert">{error}</p>}
      </div>

      {result && <div className="gemini-live-result">
        <audio controls src={result.url} aria-label="Gemini Live 音频试听" />
        <div className="gemini-live-actions">
          <a className="text-action" download="gemini-live-kazakh.wav" href={result.url}>下载 WAV</a>
          <span>{result.metadata.durationSeconds.toFixed(1)} 秒音频 · 生成 {(result.metadata.elapsedMs / 1000).toFixed(1)} 秒</span>
          <span>付费价折算 US$ {result.metadata.cost.usd.toFixed(3)}（{result.metadata.cost.basis === "google-usage" ? "Google 用量" : "音频时长估算"}）</span>
        </div>
        {result.segments.map((part, index) => (
          <details key={index} open={index === 0} className="gemini-live-segments">
            <summary>第 {index + 1} 段 · {TRANSCRIPT_STATUS[result.transcriptChecks[index]]}</summary>
            <div className="gemini-live-grid">
              <label className="field-block">原文<textarea lang="kk" readOnly value={part} /></label>
              <label className="field-block">Google 音频转录<textarea lang="kk" readOnly value={result.metadata.transcripts[index] || "Google 未返回该段的转录。"} /></label>
            </div>
          </details>
        ))}
      </div>}
    </section>
  );
}
