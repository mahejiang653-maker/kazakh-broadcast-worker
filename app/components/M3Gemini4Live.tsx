"use client";

import { useEffect, useRef, useState } from "react";
import {
  LIVE_MODEL, LIVE_1_MODEL, LIVE_PATH, LiveError, MAX_SCRIPT_CHARACTERS, VOICES,
  liveTranscriptStatus, prepareLiveSegments, scriptLength,
} from "../lib/gemini4-live-protocol.mjs";
import { readLiveStream } from "../lib/gemini4-live-stream.mjs";

type Mode = "auto" | "whole";
type Status = { configured: boolean; accessConfigured: boolean };
type Result = {
  url: string;
  source: string[];
  metadata: Awaited<ReturnType<typeof readLiveStream>>["metadata"];
};
const TRANSCRIPT_LABELS = {
  matches: "转录文字一致",
  segmentation: "仅分词差异",
  short: "转录偏短 · 核听本段",
  differs: "转录内容有差异 · 核听本段",
  unavailable: "缺少转录",
};

function playbackTime(seconds: number) {
  const minutes = Math.floor(seconds / 60);
  return minutes + ":" + String(Math.floor(seconds % 60)).padStart(2, "0");
}

function errorText(error: unknown) {
  if (error instanceof LiveError) {
    const details = error.details as { providerReason?: string } | undefined;
    return [error.message, error.code, details?.providerReason].filter(Boolean).join(" · ");
  }
  return error instanceof Error ? error.message : "Live 请求失败。";
}

export default function M3Gemini4Live({ sourceText, model = LIVE_MODEL }: { sourceText: string; model?: typeof LIVE_MODEL | typeof LIVE_1_MODEL }) {
  const modelName = model === LIVE_1_MODEL ? "Gemini Live 1" : "Gemini 4 Live";
  const [status, setStatus] = useState<Status | "unavailable" | null>(null);
  const [voice, setVoice] = useState<string>(VOICES[0].id);
  const [mode, setMode] = useState<Mode>("auto");
  const [token, setToken] = useState("");
  const [phase, setPhase] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<Result | null>(null);
  const request = useRef<AbortController | null>(null);
  const resultUrl = useRef<string | null>(null);
  const player = useRef<HTMLAudioElement | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    void fetch(LIVE_PATH + "/status", { cache: "no-store", signal: controller.signal })
      .then(response => {
        if (!response.ok) throw new Error("Live 状态查询失败。");
        return response.json();
      })
      .then(payload => {
        if (!controller.signal.aborted) {
          setStatus({ configured: payload.configured === true, accessConfigured: payload.accessConfigured === true });
        }
      })
      .catch(() => { if (!controller.signal.aborted) setStatus("unavailable"); });
    return () => {
      controller.abort();
      request.current?.abort();
      request.current = null;
      if (resultUrl.current) URL.revokeObjectURL(resultUrl.current);
    };
  }, []);

  const characters = scriptLength(sourceText);
  const canRequest = Boolean(status && status !== "unavailable" && status.configured &&
    status.accessConfigured && token.trim().length >= 32 && !busy);
  const canGenerate = canRequest && Boolean(sourceText.trim()) && characters <= MAX_SCRIPT_CHARACTERS;

  async function submit(action: "probe" | "generate") {
    if (request.current || (action === "generate" ? !canGenerate : !canRequest)) return;
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    setError("");
    setPhase(action === "probe" ? "正在检查 Google WebSocket…" : `正在连接 ${modelName}…`);
    try {
      const source = action === "generate" ? prepareLiveSegments(sourceText, mode) : [];
      const response = await fetch(LIVE_PATH + "/" + action, {
        method: "POST",
        redirect: "error",
        headers: { "Content-Type": "application/json", Authorization: "Bearer " + token.trim() },
        body: JSON.stringify({ model, voice, ...(action === "generate" && { text: sourceText, mode }) }),
        signal: controller.signal,
      });
      if (action === "probe") {
        const payload = await response.json();
        if (!response.ok) throw new LiveError(payload.code, payload.error, payload.details);
        if (!payload.websocket.setupComplete) {
          throw new LiveError(payload.websocket.code, payload.websocket.error, payload.websocket.details);
        }
        if (!controller.signal.aborted) setPhase("Google WebSocket 已连接，可以试读。");
        return;
      }

      const { audio, metadata } = await readLiveStream(response, event => {
        if (controller.signal.aborted) return;
        if (event.type === "segment" || event.type === "receiving") {
          const progress = "正在生成第 " + event.segment + " / " + event.total + " 段";
          setPhase(event.type === "receiving" ? progress + " · 已接收 " + event.seconds?.toFixed(1) + " 秒" : progress);
        }
      });
      if (controller.signal.aborted) return;
      if (metadata.model !== model || metadata.voice !== voice || metadata.segmentSeconds.length !== source.length) {
        throw new LiveError("STREAM_INTEGRITY", "音频返回的模型、音色或段数与提交内容不一致。");
      }
      const url = URL.createObjectURL(new Blob([audio], { type: "audio/wav" }));
      if (resultUrl.current) URL.revokeObjectURL(resultUrl.current);
      resultUrl.current = url;
      setResult({ url, metadata, source });
      setPhase("WAV 音频已生成");
    } catch (caught) {
      if (request.current !== controller) return;
      if (controller.signal.aborted) setPhase("已取消");
      else {
        setPhase("");
        setError(errorText(caught));
      }
    } finally {
      if (request.current === controller) {
        request.current = null;
        setBusy(false);
      }
    }
  }

  function playFrom(seconds: number) {
    if (!player.current) return;
    player.current.currentTime = seconds;
    void player.current.play().catch(() => setError("无法开始试听，请使用播放器或下载 WAV。"));
  }

  const connectionText = status === null ? "正在检查服务配置…" :
    status === "unavailable" ? "无法读取 Live 服务配置，请刷新页面。" :
    !status.configured ? "Worker 尚未读取到 GEMINI_API_KEY。" :
    !status.accessConfigured ? "请在正式 Worker 的 Variables and Secrets 中配置 GEMINI4_LIVE_ACCESS_TOKEN。" : "";

  return (
    <div aria-label={`M3 ${modelName}`}>
      <div className="gemini-live-grid">
        <div className="field-block">
          <label htmlFor="gemini-live-voice">Live 音色</label>
          <select id="gemini-live-voice" value={voice} disabled={busy} onChange={event => setVoice(event.target.value)}>
            {VOICES.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
          </select>
        </div>
        <div className="field-block">
          <label htmlFor="gemini-live-mode">生成模式</label>
          <select id="gemini-live-mode" value={mode} disabled={busy} onChange={event => setMode(event.target.value as Mode)}>
            <option value="auto">自动分段 · 同一会话</option>
            <option value="whole">整篇生成</option>
          </select>
        </div>
        <div className="field-block">
          <label htmlFor="gemini-live-token">Live 共用访问令牌</label>
          <input id="gemini-live-token" type="password" autoComplete="off" value={token}
            maxLength={505} disabled={busy} onChange={event => { setToken(event.target.value); setError(""); }} />
        </div>
      </div>

      {(error || phase || connectionText || characters > MAX_SCRIPT_CHARACTERS) ? (
        <div className="gemini-live-status" role="status">
          {connectionText && <p>{connectionText}</p>}
          {characters > MAX_SCRIPT_CHARACTERS && <p>{modelName} 单稿上限为 5000 字符。</p>}
          {phase && <p>{phase}</p>}
          {error && <p className="error-message" role="alert">{error}</p>}
        </div>
      ) : null}

      <div className="gemini-live-actions">
        <button type="button" className="text-action" disabled={!canRequest} onClick={() => void submit("probe")}>检查连接</button>
        {busy && <button type="button" className="text-action" onClick={() => request.current?.abort()}>取消</button>}
      </div>
      <button type="button" className="generate-button" disabled={!canGenerate} onClick={() => void submit("generate")}>
        <span className="button-icon" aria-hidden="true">{busy ? <i className="spinner" /> : <i className="play-triangle" />}</span>
        <span>
          <strong>生成 M3 · {modelName}</strong>
          <small>{mode === "auto" ? "同一会话自动分段" : "整篇"} · 24 kHz WAV</small>
        </span>
        <span className="button-arrow" aria-hidden="true">→</span>
      </button>

      {result && (
        <div className="result-panel has-audio">
          <p>{result.metadata.durationSeconds.toFixed(1)} 秒音频 · 耗时 {(result.metadata.elapsedMs / 1000).toFixed(1)} 秒 · 标准付费价折算 US$ {result.metadata.cost.usd.toFixed(3)}</p>
          {sourceText !== result.source.join("") && <p>当前播放的是上一次稿件。</p>}
          <div className="audio-ready">
            <audio ref={player} controls aria-label={`${modelName} 音频`} src={result.url} preload="metadata" />
            <a className="download-link" href={result.url} download={model === LIVE_MODEL ? "qazaq-radio-m3-gemini4-live.wav" : "qazaq-radio-m3-gemini-live-1.wav"}>下载 WAV</a>
          </div>
          {result.source.map((part, index) => {
            const transcript = result.metadata.transcripts[index] ?? "";
            const start = result.metadata.segmentSeconds.slice(0, index).reduce((sum, seconds) => sum + seconds, 0);
            return (
              <details key={index} className="gemini-live-segments">
                <summary>第 {index + 1} 段 · {playbackTime(start)} · {TRANSCRIPT_LABELS[liveTranscriptStatus(part, transcript)]}</summary>
                <button type="button" className="text-action" onClick={() => playFrom(start)}>从本段开始试听</button>
                <div className="gemini-live-grid">
                  <label className="field-block">提交的原文<textarea lang="kk" value={part} readOnly /></label>
                  <label className="field-block">Google 音频转录<textarea lang="kk" value={transcript || "Google 未返回此段的转录。"} readOnly /></label>
                </div>
              </details>
            );
          })}
        </div>
      )}
    </div>
  );
}
