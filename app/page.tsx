"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import CaesuraStudio from "./components/CaesuraStudio";
import OmniVoiceStudio from "./components/OmniVoiceStudio";
import PiperLocalStudio from "./components/PiperLocalStudio";
import FishS21TestStudio from "./components/FishS21TestStudio";
import HiggsStudio from "./components/HiggsStudio";
import M3Gemini4Live from "./components/M3Gemini4Live";
import { LIVE_MODEL, LIVE_1_MODEL, liveLimits, scriptLength, voiceDisplayName } from "./lib/gemini4-live-protocol.mjs";
import { M3LivePreview, M3LiveError, receiveM3LiveAudio, type M3LiveTimings } from "./lib/m3-live-client";
import { M3_VERSION, prepareM3Text, type M3TextMode, type M3DiagnosticMode } from "./lib/m3-script";
import { auditM3Transcript, type M3TranscriptAudit } from "./lib/m3-transcript-audit";

const SAMPLE_TEXT =
  "Сәлем тораптастар! Бүгінгі маңызды жаңалықтарға назар аударайық. Ел ішінде және әлемде болған басты оқиғаларды бірге шоламыз.";

const MAX_CHARACTERS = 15000;
const M3_PUBLIC_VERSION = M3_VERSION.match(/v\d+/i)?.[0].toUpperCase() ?? "未知";

const EDGE_VOICES = [
  {
    id: "kk-KZ-DauletNeural",
    name: "Дәулет",
    meta: "原版男声 · 真人新闻播报优化 · 纯哈萨克语推荐",
    mark: "D",
  },
  {
    id: "kk-KZ-AigulNeural",
    name: "Айгүл",
    meta: "原版女声 · 纯哈萨克语推荐",
    mark: "A",
  },
  {
    id: "edge-unified-male",
    name: "统一男声",
    meta: "中哈同音色 · 多语言",
    mark: "M",
  },
  {
    id: "edge-unified-female",
    name: "统一女声",
    meta: "中哈同音色 · 多语言",
    mark: "F",
  },
  {
    id: "edge-young-male",
    name: "青年男声",
    meta: "Brian · 较年轻听感 · 多语言",
    mark: "B",
  },
  {
    id: "edge-mature-male",
    name: "成熟男声",
    meta: "Andrew · 较成熟听感 · 多语言",
    mark: "R",
  },
  {
    id: "edge-young-female",
    name: "青年女声",
    meta: "Ava · 较年轻听感 · 多语言",
    mark: "V",
  },
  {
    id: "edge-mature-female",
    name: "成熟女声",
    meta: "Emma · 较成熟听感 · 多语言",
    mark: "E",
  },
] as const;

const GEMINI_MODELS = [
  {
    id: "gemini-3.8-flash-tts",
    name: "Gemini 3.8 Flash TTS",
    note: "15,000 字符 · 强制整篇一次请求 · 不分段",
  },
  {
    id: "gemini-3.8-flash-lite-tts",
    name: "Gemini 3.8 Flash-Lite TTS",
    note: "15,000 字符 · 强制整篇一次请求 · 不分段",
  },
  {
    id: LIVE_MODEL,
    name: "Gemini 4 Live",
    note: "5,000 字符 · 整篇或同一会话分段",
  },
  {
    id: LIVE_1_MODEL,
    name: "Gemini Live 1",
    note: "5,000 字符 · 整篇或同一会话分段 · 新版实时语音",
  },
] as const;

type GeminiVoice = {
  id: string;
  name: string;
  gender?: string;
  pitch?: string;
  accent?: string;
  context?: string;
  language?: string;
  description?: string;
  type?: string;
};

const M3_ANCHOR_TOKEN = "m3-persistent-anchor";

const M3_CURRENT_ANCHOR: GeminiVoice = {
  id: M3_ANCHOR_TOKEN,
  name: "M3 固定哈萨克男主播（Voice Design）",
  gender: "male",
  language: "kk-KZ",
  type: "prompted",
  description: "持久 voice_ 声纹 ID · 默认新闻主播 · 首次使用需初始化",
};

const GEMINI_NAMED_VOICES: GeminiVoice[] = [
  { id: "Achernar", name: "Achernar", gender: "female", type: "prebuilt", description: "Soft · 柔和" },
  { id: "Iapetus", name: "Iapetus", gender: "male", type: "prebuilt", description: "Clear · 清晰，建议先试" },
  { id: "Schedar", name: "Schedar", gender: "male", type: "prebuilt", description: "Even · 平稳，建议先试" },
  { id: "Achird", name: "Achird", gender: "male", type: "prebuilt", description: "Friendly · 亲和，建议先试" },
  { id: "Algenib", name: "Algenib", gender: "male", type: "prebuilt", description: "Gravelly · 沙哑粗粝" },
  { id: "Algieba", name: "Algieba", gender: "male", type: "prebuilt", description: "Smooth · 顺滑" },
  { id: "Alnilam", name: "Alnilam", gender: "male", type: "prebuilt", description: "Firm · 坚定" },
  { id: "Aoede", name: "Aoede", gender: "female", type: "prebuilt", description: "Breezy · 轻盈" },
  { id: "Autonoe", name: "Autonoe", gender: "female", type: "prebuilt", description: "Bright · 明亮" },
  { id: "Callirrhoe", name: "Callirrhoe", gender: "female", type: "prebuilt", description: "Easy-going · 轻松自然" },
  { id: "Charon", name: "Charon", gender: "male", type: "prebuilt", description: "Informative · 资讯播报" },
  { id: "Despina", name: "Despina", gender: "female", type: "prebuilt", description: "Smooth · 顺滑" },
  { id: "Enceladus", name: "Enceladus", gender: "male", type: "prebuilt", description: "Breathy · 气声" },
  { id: "Erinome", name: "Erinome", gender: "female", type: "prebuilt", description: "Clear · 清晰" },
  { id: "Fenrir", name: "Fenrir", gender: "male", type: "prebuilt", description: "Excitable · 激昂" },
  { id: "Gacrux", name: "Gacrux", gender: "female", type: "prebuilt", description: "Mature · 成熟稳重" },
  { id: "Kore", name: "Kore", gender: "female", type: "prebuilt", description: "Firm · 坚定" },
  { id: "Laomedeia", name: "Laomedeia", gender: "female", type: "prebuilt", description: "Upbeat · 明快" },
  { id: "Leda", name: "Leda", gender: "female", type: "prebuilt", description: "Youthful · 青春" },
  { id: "Orus", name: "Orus", gender: "male", type: "prebuilt", description: "Firm · 坚定" },
  { id: "Puck", name: "Puck", gender: "male", type: "prebuilt", description: "Upbeat · 明快" },
  { id: "Pulcherrima", name: "Pulcherrima", gender: "female", type: "prebuilt", description: "Forward · 有力度" },
  { id: "Rasalgethi", name: "Rasalgethi", gender: "male", type: "prebuilt", description: "Informative · 资讯播报" },
  { id: "Sadachbia", name: "Sadachbia", gender: "male", type: "prebuilt", description: "Lively · 活泼" },
  { id: "Sadaltager", name: "Sadaltager", gender: "male", type: "prebuilt", description: "Knowledgeable · 知识型" },
  { id: "Sulafat", name: "Sulafat", gender: "female", type: "prebuilt", description: "Warm · 温暖" },
  { id: "Umbriel", name: "Umbriel", gender: "male", type: "prebuilt", description: "Easy-going · 轻松自然" },
  { id: "Vindemiatrix", name: "Vindemiatrix", gender: "female", type: "prebuilt", description: "Gentle · 温和" },
  { id: "Zephyr", name: "Zephyr", gender: "female", type: "prebuilt", description: "Bright · 明亮" },
  { id: "Zubenelgenubi", name: "Zubenelgenubi", gender: "male", type: "prebuilt", description: "Casual · 日常自然" },
];

const PRESETS = [
  { id: "news", label: "标准新闻", note: "连续主持 · 条目开场与收尾", rateFactor: 1.01 },
  { id: "calm", label: "沉稳长稿", note: "长稿连续 · 沉稳主持", rateFactor: 0.97 },
  { id: "bulletin", label: "简明快讯", note: "连续快讯 · 紧凑转场", rateFactor: 1.045 },
  { id: "expressive", label: "生动播报", note: "连续主持 · 动态表现", rateFactor: 1.01 },
  { id: "story", label: "故事版", note: "逐词情绪分析 · 自然句间呼吸 · 段落停留", rateFactor: 1 },
] as const;

const SPEED_PRESETS = [0.7, 0.8, 0.9, 0.95, 1, 1.05, 1.1, 1.2] as const;

const TONE_PRESETS = [
  {
    id: "natural",
    label: "自然真实",
    note: "平衡、接近原声",
    stability: 0.5,
    similarityBoost: 0.75,
    style: 0,
    speakerBoost: true,
  },
  {
    id: "broadcast",
    label: "新闻播音",
    note: "稳定、清晰、有分量",
    stability: 0.72,
    similarityBoost: 0.82,
    style: 0.08,
    speakerBoost: true,
  },
  {
    id: "expressive",
    label: "情绪丰富",
    note: "更有自然起伏",
    stability: 0.28,
    similarityBoost: 0.72,
    style: 0.35,
    speakerBoost: true,
  },
  {
    id: "dramatic",
    label: "强表现力",
    note: "起伏更明显",
    stability: 0.18,
    similarityBoost: 0.65,
    style: 0.55,
    speakerBoost: true,
  },
] as const;

const ELEVEN_V3_DIRECTION_TAGS = [
  { token: "[短停顿]", label: "短停顿", note: "轻微换气" },
  { token: "[长停顿]", label: "长停顿", note: "段落停留" },
  { token: "[开心]", label: "开心", note: "更明亮" },
  { token: "[悲伤]", label: "悲伤", note: "更低沉" },
  { token: "[惊讶]", label: "惊讶", note: "抬高语气" },
  { token: "[生气]", label: "生气", note: "增强力度" },
  { token: "[害怕]", label: "紧张", note: "更谨慎" },
  { token: "[厌恶]", label: "厌恶", note: "明显排斥" },
  { token: "[平静]", label: "平静", note: "克制稳定" },
  { token: "[耳语]", label: "耳语", note: "压低声线" },
  { token: "[叹气]", label: "叹气", note: "自然呼吸" },
  { token: "[轻笑]", label: "轻笑", note: "轻微笑声" },
  { token: "[清嗓]", label: "清嗓", note: "播音前动作" },
] as const;


type Engine = "edge" | "eleven" | "gemini" | "higgs" | "omnivoice" | "piper" | "caesura";
type PresetId = (typeof PRESETS)[number]["id"];
type EmotionAnalysisStatus = "idle" | "analyzing" | "completed" | "failed";
type VoiceDirectorStatus = "idle" | "analyzing" | "completed" | "failed";
type VoiceDirectorDecision = {
  index: number;
  text: string;
  emotion: string;
  label: string;
  confidence: number;
  intensity: number;
  reason: string;
  applied: boolean;
  actionTag?: string | null;
};
type VoiceDirectorResult = {
  status: "completed";
  mode: "news-safe";
  sentenceCount: number;
  taggedCount: number;
  counts: Record<string, number>;
  decisions: VoiceDirectorDecision[];
  directedText: string;
};
type ElevenVoice = {
  id: string;
  name: string;
  gender: string;
  accent: string;
  age?: string;
  useCase?: string;
  category: string;
  previewUrl?: string;
};

function formatDuration(seconds: number) {
  if (seconds < 60) return `约 ${seconds} 秒`;
  const minutes = Math.floor(seconds / 60);
  const remainder = seconds % 60;
  return `约 ${minutes} 分 ${remainder} 秒`;
}

function describeElevenVoice(item: ElevenVoice) {
  const details = [
    item.gender,
    item.age,
    item.accent,
    item.useCase,
    item.category,
  ].filter(Boolean);
  return details.length ? details.join(" · ") : "ElevenLabs 声线";
}

function percent(value: number) {
  return `${Math.round(value * 100)}%`;
}

function signed(value: number, suffix = "%") {
  const rounded = Math.round(value * 10) / 10;
  return `${rounded > 0 ? "+" : ""}${rounded}${suffix}`;
}

const DIRECTOR_EMOTION_LABELS: Record<string, string> = {
  happy: "开心",
  angry: "生气",
  sad: "悲伤",
  afraid: "害怕",
  disgusted: "厌恶",
  melancholic: "忧郁",
  surprised: "惊讶",
  calm: "平静",
};

const INDEX_EMOTION_OPTIONS = [
  ["happy", "开心"],
  ["angry", "生气"],
  ["sad", "悲伤"],
  ["afraid", "害怕"],
  ["disgusted", "厌恶"],
  ["melancholic", "忧郁"],
  ["surprised", "惊讶"],
  ["calm", "平静"],
] as const;


type SafeRangeProps = {
  ariaLabel: string;
  min: number;
  max: number;
  step: number;
  value: number;
  onValueChange: (value: number) => void;
};

function SafeRange({ ariaLabel, min, max, step, value, onValueChange }: SafeRangeProps) {
  const dragArmedRef = useRef(false);
  const keyboardArmedRef = useRef(false);

  return (
    <input
      aria-label={ariaLabel}
      type="range"
      min={min}
      max={max}
      step={step}
      value={value}
      onPointerDown={(event) => {
        const rect = event.currentTarget.getBoundingClientRect();
        const span = Math.max(1, max - min);
        const fraction = Math.min(1, Math.max(0, (value - min) / span));
        const edgePadding = 12;
        const usableWidth = Math.max(1, rect.width - edgePadding * 2);
        const thumbX = rect.left + edgePadding + usableWidth * fraction;
        const tolerance = event.pointerType === "touch" ? 30 : 20;

        if (Math.abs(event.clientX - thumbX) > tolerance) {
          dragArmedRef.current = false;
          event.preventDefault();
          return;
        }

        dragArmedRef.current = true;
      }}
      onPointerUp={() => {
        dragArmedRef.current = false;
      }}
      onPointerCancel={() => {
        dragArmedRef.current = false;
      }}
      onKeyDown={() => {
        keyboardArmedRef.current = true;
      }}
      onKeyUp={() => {
        keyboardArmedRef.current = false;
      }}
      onBlur={() => {
        dragArmedRef.current = false;
        keyboardArmedRef.current = false;
      }}
      onChange={(event) => {
        if (!dragArmedRef.current && !keyboardArmedRef.current) return;
        onValueChange(Number(event.target.value));
      }}
      style={{
        width: "100%",
        accentColor: "var(--mint)",
        touchAction: "pan-y",
      }}
    />
  );
}

export default function Home() {
  const [text, setText] = useState(SAMPLE_TEXT);
  const [engine, setEngine] = useState<Engine>("gemini");
  const [voice, setVoice] = useState<string>("m3-persistent-anchor");
  const [preset, setPreset] = useState<PresetId>("news");
  const [speed, setSpeed] = useState(1);
  const [edgePitch, setEdgePitch] = useState(0);
  const [edgeVolume, setEdgeVolume] = useState(0);
  const [stability, setStability] = useState(0.5);
  const [similarityBoost, setSimilarityBoost] = useState(0.75);
  const [style, setStyle] = useState(0);
  const [speakerBoost, setSpeakerBoost] = useState(true);
  const [elevenVoices, setElevenVoices] = useState<ElevenVoice[]>([]);
  const [isLoadingVoices, setIsLoadingVoices] = useState(false);
  const [geminiModel, setGeminiModel] = useState<(typeof GEMINI_MODELS)[number]["id"]>(
    "gemini-3.8-flash-tts",
  );
  const isGemini4Live = engine === "gemini" && (geminiModel === LIVE_MODEL || geminiModel === LIVE_1_MODEL);
  const characterCount = engine === "higgs" ? Array.from(text.trim()).length : isGemini4Live ? scriptLength(text) : text.length;
  const characterLimit = engine === "higgs" ? 6000 : isGemini4Live ? liveLimits(geminiModel).maxCharacters : MAX_CHARACTERS;
  const [geminiVoices, setGeminiVoices] = useState<GeminiVoice[]>([
    M3_CURRENT_ANCHOR,
    ...GEMINI_NAMED_VOICES,
  ]);
  const [isLoadingGeminiVoices, setIsLoadingGeminiVoices] = useState(false);
  const [geminiVoiceWarning, setGeminiVoiceWarning] = useState("");
  const [geminiNamedVoiceCount, setGeminiNamedVoiceCount] = useState(GEMINI_NAMED_VOICES.length);
  const [geminiVoiceSearch, setGeminiVoiceSearch] = useState("");
  const [geminiConfigured, setGeminiConfigured] = useState<boolean | null>(null);
  const [m3ServerVersion, setM3ServerVersion] = useState<string | null>(null);
  const [m3TextMode, setM3TextMode] = useState<M3TextMode>("clean");
  const [m3DiagnosticMode, setM3DiagnosticMode] = useState<M3DiagnosticMode>("legacy-default");
  const m3PreparedPreview = useMemo(() => prepareM3Text(text.trim(), m3TextMode), [text, m3TextMode]);
  const [isGenerating, setIsGenerating] = useState(false);
  const [audioProgress, setAudioProgress] = useState("");
  const [m3ReceivedSeconds, setM3ReceivedSeconds] = useState(0);
  const [m3PreviewPlaying, setM3PreviewPlaying] = useState(false);
  const m3PreviewRef = useRef<M3LivePreview | null>(null);
  const generationController = useRef<AbortController | null>(null);
  const [audioUrl, setAudioUrl] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [generatedAt, setGeneratedAt] = useState("");
  const [m3Timing, setM3Timing] = useState<M3LiveTimings | null>(null);
  const [m3VoiceTimeline, setM3VoiceTimeline] = useState<{
    status: string; windowsScanned: number; advisoryWindows: number;
    longestMultiCueRun: number; maxPitchSemitones: number;
    firstSustainedStart: number | null;
  } | null>(null);
  function captureM3VoiceTimeline(data: unknown) {
    const payload = data as { voiceTimeline?: unknown; server?: { voiceTimeline?: unknown } } | null;
    const raw = payload?.voiceTimeline ?? payload?.server?.voiceTimeline;
    if (raw && typeof raw === "object" && "status" in raw) {
      setM3VoiceTimeline(raw as typeof m3VoiceTimeline);
    }
  }
  const [m3PreviewWarning, setM3PreviewWarning] = useState("");
  const [m3SafeSeconds, setM3SafeSeconds] = useState(0);
  const [m3Diagnostic, setM3Diagnostic] = useState<{ audio: string | null; json: string; filename: string } | null>(null);
  const [m3ActualTextForQa, setM3ActualTextForQa] = useState<string | null>(null);
  const [m3ExternalTranscript, setM3ExternalTranscript] = useState("");
  const [m3TranscriptAudit, setM3TranscriptAudit] = useState<M3TranscriptAudit | null>(null);
  const m3DiagnosticRef = useRef<{ audio: string | null; json: string; filename: string } | null>(null);
  function saveM3Diagnostic(raw: Blob | null, details: unknown) {
    const previous = m3DiagnosticRef.current;
    if (previous?.audio) URL.revokeObjectURL(previous.audio);
    if (previous?.json) URL.revokeObjectURL(previous.json);
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    const voiceLabel = voice.replace(/[^A-Za-z0-9_-]/g, "-").slice(0, 50);
    const filename = `m3-${m3DiagnosticMode}-${voiceLabel}-${stamp}`;
    const urls = { audio: raw ? URL.createObjectURL(raw) : null, json: URL.createObjectURL(new Blob([JSON.stringify(details, null, 2)], { type: "application/json" })), filename };
    m3DiagnosticRef.current = urls; setM3Diagnostic(urls);
  }
  const [audioSettingsDirty, setAudioSettingsDirty] = useState(false);
  const [emotionAnalysisStatus, setEmotionAnalysisStatus] = useState<EmotionAnalysisStatus>("idle");
  const [emotionSentenceCount, setEmotionSentenceCount] = useState(0);
  const [voiceDirectorStatus, setVoiceDirectorStatus] = useState<VoiceDirectorStatus>("idle");
  const [voiceDirectorResult, setVoiceDirectorResult] = useState<VoiceDirectorResult | null>(null);
  const [voiceDirectorError, setVoiceDirectorError] = useState("");
  const [voiceDirectorUndoText, setVoiceDirectorUndoText] = useState<string | null>(null);
  const [edgeDirectorEnabled, setEdgeDirectorEnabled] = useState(true);
  const [edgeFineFocusEnabled, setEdgeFineFocusEnabled] = useState(true);
  const [edgeLongFormEnabled, setEdgeLongFormEnabled] = useState(true);
  const audioUrlRef = useRef<string | null>(null);
  const textAreaRef = useRef<HTMLTextAreaElement | null>(null);

  const wordCount = useMemo(
    () => (text.trim() ? text.trim().split(/\s+/u).length : 0),
    [text],
  );

  const selectedElevenVoice = useMemo(
    () => elevenVoices.find((item) => item.id === voice) ?? null,
    [elevenVoices, voice],
  );

  const selectedGeminiVoice = useMemo(
    () => geminiVoices.find((item) => item.id === voice) ?? null,
    [geminiVoices, voice],
  );

  const filteredGeminiVoices = useMemo(() => {
    const query = geminiVoiceSearch.trim().toLowerCase();
    if (!query) return geminiVoices;
    return geminiVoices.filter((item) =>
      [voiceDisplayName(item.name, item.gender), item.description, item.type, item.gender]
        .filter(Boolean)
        .join(" ")
        .toLowerCase()
        .includes(query),
    );
  }, [geminiVoices, geminiVoiceSearch]);

  const selectedPreset = useMemo(
    () => PRESETS.find((item) => item.id === preset) ?? PRESETS[0],
    [preset],
  );

  const estimatedDuration = Math.max(
    2,
    Math.round(
      wordCount /
        (engine === "eleven"
          ? 2.35 * speed
          : engine === "gemini"
            ? 2.3 * speed
            : 2.4 * speed * selectedPreset.rateFactor),
    ),
  );

  useEffect(() => {
    if (engine !== "gemini") return;
    let active = true;
    setGeminiConfigured(null);
    setM3ServerVersion(null);
    void fetch("/api/gemini-status", { cache: "no-store" })
      .then((response) => response.json())
      .then((payload: { configured?: boolean; version?: string }) => {
        if (active) {
          setGeminiConfigured(Boolean(payload?.configured));
          setM3ServerVersion(typeof payload?.version === "string" ? payload.version : null);
        }
      })
      .catch(() => {
        if (active) {
          setGeminiConfigured(false);
          setM3ServerVersion(null);
        }
      });
    return () => {
      active = false;
    };
  }, [engine]);

  useEffect(() => {
    return () => {
      generationController.current?.abort();
      generationController.current = null;
      m3PreviewRef.current?.stop();
      m3PreviewRef.current = null;
      if (audioUrlRef.current) URL.revokeObjectURL(audioUrlRef.current);
      if (m3DiagnosticRef.current?.audio) URL.revokeObjectURL(m3DiagnosticRef.current.audio);
      if (m3DiagnosticRef.current?.json) URL.revokeObjectURL(m3DiagnosticRef.current.json);
    };
  }, []);

  useEffect(() => {
    const cleanText = text.trim();

    if (engine !== "edge" || !cleanText) {
      setEmotionAnalysisStatus("idle");
      setEmotionSentenceCount(0);
      return;
    }

    const controller = new AbortController();
    let active = true;
    setEmotionAnalysisStatus("idle");
    setEmotionSentenceCount(0);

    const timer = window.setTimeout(async () => {
      if (!active) return;
      setEmotionAnalysisStatus("analyzing");

      try {
        const response = await fetch("/api/edge-emotion-analysis", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ text: cleanText }),
          signal: controller.signal,
        });
        const payload = (await response.json().catch(() => null)) as
          | { status?: string; sentenceCount?: number }
          | null;

        if (!active) return;
        if (!response.ok || payload?.status !== "completed") {
          setEmotionAnalysisStatus("failed");
          setEmotionSentenceCount(0);
          return;
        }

        setEmotionSentenceCount(
          typeof payload.sentenceCount === "number" ? payload.sentenceCount : 0,
        );
        setEmotionAnalysisStatus("completed");
      } catch (caught) {
        if (!active || (caught instanceof DOMException && caught.name === "AbortError")) return;
        setEmotionAnalysisStatus("failed");
        setEmotionSentenceCount(0);
      }
    }, 800);

    return () => {
      active = false;
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [text, engine, preset]);

  function resetAudio() {
    m3PreviewRef.current?.stop();
    m3PreviewRef.current = null;
    setM3PreviewPlaying(false);
    setM3ReceivedSeconds(0);
    setM3SafeSeconds(0);
    setM3PreviewWarning("");
    if (generationController.current) {
      generationController.current.abort();
      generationController.current = null;
      setIsGenerating(false);
      setAudioProgress("");
    }
    if (audioUrlRef.current) {
      URL.revokeObjectURL(audioUrlRef.current);
      audioUrlRef.current = null;
    }
    setAudioUrl(null);
    setGeneratedAt("");
    setM3Timing(null);
    setM3VoiceTimeline(null);
    setM3ActualTextForQa(null);
    setM3ExternalTranscript("");
    setM3TranscriptAudit(null);
    setAudioSettingsDirty(false);
  }

  function markAudioSettingsDirty() {
    if (audioUrlRef.current) setAudioSettingsDirty(true);
  }

  function resetEmotionAnalysis() {
    setEmotionAnalysisStatus("idle");
    setEmotionSentenceCount(0);
  }

  function resetVoiceDirector() {
    setVoiceDirectorStatus("idle");
    setVoiceDirectorResult(null);
    setVoiceDirectorError("");
  }

  async function runVoiceDirector() {
    const cleanText = text.trim();
    if (!cleanText) {
      setVoiceDirectorError("请先输入稿件。");
      setVoiceDirectorStatus("failed");
      return;
    }

    setVoiceDirectorStatus("analyzing");
    setVoiceDirectorError("");

    try {
      const response = await fetch("/api/voice-director", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text: cleanText }),
      });
      const payload = (await response.json().catch(() => null)) as
        | (VoiceDirectorResult & { error?: string })
        | { status?: string; error?: string }
        | null;

      if (!response.ok || payload?.status !== "completed" || !("directedText" in payload)) {
        throw new Error(payload?.error || "AI 导演分析失败。");
      }

      setVoiceDirectorResult(payload as VoiceDirectorResult);
      setVoiceDirectorStatus("completed");
      setEdgeDirectorEnabled(true);
    } catch (caught) {
      setVoiceDirectorResult(null);
      setVoiceDirectorStatus("failed");
      setVoiceDirectorError(caught instanceof Error ? caught.message : "AI 导演分析失败。");
    }
  }

  function applyVoiceDirector() {
    if (!voiceDirectorResult?.directedText) return;
    setVoiceDirectorUndoText(text);
    setText(voiceDirectorResult.directedText);
    setError("");
    resetEmotionAnalysis();
    if (nextEngine === "gemini") {
      resetVoiceDirector();
      setVoiceDirectorUndoText(null);
    }
    resetAudio();
  }

  function undoVoiceDirector() {
    if (voiceDirectorUndoText === null) return;
    setText(voiceDirectorUndoText);
    setVoiceDirectorUndoText(null);
    resetVoiceDirector();
    resetEmotionAnalysis();
    resetAudio();
  }

  function updateVoiceDirectorDecision(
    index: number,
    patch: Partial<Pick<VoiceDirectorDecision, "emotion" | "intensity">>,
  ) {
    setVoiceDirectorResult((current) => {
      if (!current) return current;
      const decisions = current.decisions.map((item) => {
        if (item.index !== index) return item;
        const emotion = patch.emotion ?? item.emotion;
        const intensity = patch.intensity ?? item.intensity;
        return {
          ...item,
          ...patch,
          emotion,
          intensity,
          label: DIRECTOR_EMOTION_LABELS[emotion] ?? emotion,
        };
      });
      const counts = decisions.reduce<Record<string, number>>((result, item) => {
        result[item.emotion] = (result[item.emotion] ?? 0) + 1;
        return result;
      }, {});
      return { ...current, decisions, counts };
    });
    markAudioSettingsDirty();
  }

  async function loadElevenVoices() {
    setIsLoadingVoices(true);
    setError("");

    try {
      const response = await fetch("/api/eleven-voices", {
        method: "POST",
      });
      const payload = (await response.json().catch(() => null)) as
        | { error?: string; voices?: ElevenVoice[] }
        | null;

      if (!response.ok) {
        throw new Error(payload?.error || "无法读取 ElevenLabs 声线。");
      }

      const voices = Array.isArray(payload?.voices) ? payload.voices : [];
      if (!voices.length) throw new Error("没有读取到可用的 ElevenLabs 声线。");

      setElevenVoices(voices);
      setVoice((current) =>
        voices.some((item) => item.id === current) ? current : voices[0].id,
      );
    } catch (caught) {
      setElevenVoices([]);
      setVoice("");
      setError(
        caught instanceof Error
          ? caught.message
          : "无法读取 ElevenLabs 声线，请稍后再试。",
      );
    } finally {
      setIsLoadingVoices(false);
    }
  }

  async function loadGeminiVoices() {
    setIsLoadingGeminiVoices(true);
    setGeminiVoiceWarning("");
    setError("");

    try {
      const response = await fetch("/api/gemini-voices", { method: "POST" });
      const payload = (await response.json().catch(() => null)) as
        | {
            error?: string;
            warning?: string;
            voices?: GeminiVoice[];
            totalVoices?: number;
            totalMaleVoices?: number;
          }
        | null;
      if (!response.ok) throw new Error(payload?.error || "无法读取 Gemini 命名角色。");

      const catalog = Array.isArray(payload?.voices) && payload.voices.length
        ? [M3_CURRENT_ANCHOR, ...payload.voices]
        : [M3_CURRENT_ANCHOR, ...GEMINI_NAMED_VOICES];
      const seen = new Set<string>();
      const voices = [...catalog].filter((item) => {
        if (!item.id || seen.has(item.id)) return false;
        seen.add(item.id);
        return true;
      });

      setGeminiVoices(voices);
      setGeminiNamedVoiceCount(
        typeof payload?.totalVoices === "number"
          ? payload.totalVoices
          : typeof payload?.totalMaleVoices === "number"
            ? payload.totalMaleVoices
            : GEMINI_NAMED_VOICES.length,
      );
      setGeminiVoiceWarning(payload?.warning || "");
      setVoice((current) =>
        voices.some((item) => item.id === current) ? current : "Iapetus",
      );
    } catch (caught) {
      const voices = [M3_CURRENT_ANCHOR, ...GEMINI_NAMED_VOICES];
      setGeminiVoices(voices);
      setGeminiNamedVoiceCount(GEMINI_NAMED_VOICES.length);
      setGeminiVoiceWarning(
        caught instanceof Error
          ? `${caught.message} 已显示内置的官方命名角色列表。`
          : "读取 Gemini 命名角色失败，已显示内置官方列表。",
      );
      setVoice((current) => voices.some((item) => item.id === current) ? current : "Iapetus");
    } finally {
      setIsLoadingGeminiVoices(false);
    }
  }

  function selectEngine(nextEngine: Engine) {
    if (nextEngine === engine) return;
    setEngine(nextEngine);
    setVoice(
      nextEngine === "edge"
        ? EDGE_VOICES[0].id
        : nextEngine === "eleven"
          ? elevenVoices[0]?.id ?? ""
          : nextEngine === "gemini"
            ? "m3-persistent-anchor"
            : "",
    );
    setError("");
    resetEmotionAnalysis();
    resetAudio();

    if (nextEngine === "eleven" && !elevenVoices.length) {
      void loadElevenVoices();
    }

    if (nextEngine === "gemini") {
      void loadGeminiVoices();
    }

    if (nextEngine === "omnivoice" || nextEngine === "piper") {
      window.setTimeout(() => {
        document
          .getElementById(nextEngine === "omnivoice" ? "omnivoice" : "piper-local")
          ?.scrollIntoView({
            behavior: "smooth",
            block: "start",
          });
      }, 100);
    }
  }

  function applyTonePreset(item: (typeof TONE_PRESETS)[number]) {
    setStability(item.stability);
    setSimilarityBoost(item.similarityBoost);
    setStyle(item.style);
    setSpeakerBoost(item.speakerBoost);
    setError("");
    resetAudio();
  }

  async function generateAudio() {
    if (engine === "higgs" || engine === "caesura") return;
    const cleanText = text.trim();
    if (!cleanText) {
      setError("请先粘贴一段哈萨克语文本。");
      return;
    }
    if (cleanText.length > MAX_CHARACTERS) {
      setError(`文本不能超过 ${MAX_CHARACTERS} 个字符。`);
      return;
    }
    if (engine === "eleven" && !voice) {
      setError("请先读取并选择一个 ElevenLabs 声线。");
      return;
    }
    if (engine === "gemini" && !voice) {
      setError("请先选择一个 Gemini TTS 声线。");
      return;
    }

    setIsGenerating(true);
    setAudioProgress(
      engine === "gemini"
        ? "正在生成 Gemini 3.8 哈萨克语播音…"
        : engine === "eleven"
          ? "正在生成 ElevenLabs 高质量播音…"
          : "正在生成免费增强播音…",
    );
    setError("");
    generationController.current?.abort();
    const controller = new AbortController();
    generationController.current = controller;
    setM3ActualTextForQa(engine === "gemini" ? prepareM3Text(cleanText, m3TextMode) : null);
    setM3ExternalTranscript("");
    setM3TranscriptAudit(null);
    m3PreviewRef.current?.stop();
    m3PreviewRef.current = engine === "gemini" ? new M3LivePreview() : null;
    setM3PreviewPlaying(false);
    setM3ReceivedSeconds(0);
    setM3SafeSeconds(0);
    setM3PreviewWarning("");
    setM3Timing(null);
    setM3VoiceTimeline(null);

    try {
      // Emotion preflight is best-effort UI feedback only. Never block TTS on it:
      // the synthesis route runs the real full emotion/prosody plan itself.
      if (engine !== "edge") resetEmotionAnalysis();

      const isDauletNews = engine === "edge" && voice === "kk-KZ-DauletNeural" && !/\p{Script=Han}/u.test(cleanText);
      const payload = {
          text: cleanText,
          engine,
          voice,
          preset,
          speed,
          edgePitch,
          edgeVolume,
          stability,
          similarityBoost,
          style,
          speakerBoost,
          edgeFineFocus: engine === "edge" ? edgeFineFocusEnabled : false,
          edgeLongFormContinuity: engine === "edge" ? edgeLongFormEnabled : false,
          edgeNewsAudio: isDauletNews ? "pcm-stream-v1" : undefined,
          edgeEmotionOverrides:
            engine === "edge" && edgeDirectorEnabled && voiceDirectorStatus === "completed" && voiceDirectorResult
              ? voiceDirectorResult.decisions.map((item) => ({
                  index: item.index,
                  emotion: item.emotion,
                  intensity: Math.max(0, Math.min(1, item.intensity)),
                }))
              : [],
      };
      const requestPath = engine === "gemini" ? "/api/gemini-tts-live" : "/api/synthesize";
      const requestPayload =
        engine === "gemini"
          ? {
              text: cleanText,
              model: geminiModel,
              voice,
              speed,
              textMode: m3TextMode,
              diagnosticMode: m3DiagnosticMode,
            }
          : payload;
      const audioTools = isDauletNews ? await import("./lib/daulet-audio-client") : null;
      const cacheKey = audioTools ? await audioTools.dauletAudioCacheKey(payload) : null;
      let audioBlob = audioTools ? await audioTools.readDauletCache(cacheKey) : null;
      if (!audioBlob) {
        const response = await fetch(requestPath, {
          method: "POST",
          headers: {"Content-Type": "application/json"},
          body: JSON.stringify(requestPayload),
          signal: controller.signal,
        });

        if (!response.ok) {
          const failure = (await response.json().catch(() => null)) as
          | { error?: string }
          | null;
          throw new Error(failure?.error || "语音生成失败，请稍后再试。");
        }

        const optimizedStream = audioTools && response.headers.get("Content-Type")?.includes("application/x-daulet-pcm");
        if (engine === "gemini") {
          const preview = m3PreviewRef.current;
          if (!preview) throw new Error("M3 实时音频会话未初始化。");
          const live = await receiveM3LiveAudio(response, preview, (seconds, elapsedMs) => {
            if (controller.signal.aborted) return;
            setM3ReceivedSeconds(Math.floor(seconds));
            setM3SafeSeconds(Math.floor(preview.safeSeconds));
            setM3PreviewWarning(preview.warning);
            if (preview.warning) setM3PreviewPlaying(false);
            const minutes = Math.floor(seconds / 60);
            const remainder = String(Math.floor(seconds % 60)).padStart(2, "0");
            setAudioProgress(seconds > 0
              ? `收到 ${minutes}:${remainder} 原始 PCM · 尚未通过有效语音检查`
              : `等待 Google 开始输出声音 · 已等待 ${Math.round(elapsedMs / 1000)} 秒`);
          });
          audioBlob = live.audioBlob;
          setM3Timing(live.timings);
          setM3PreviewPlaying(false);
          saveM3Diagnostic(live.rawAudioBlob, live.diagnostics);
          captureM3VoiceTimeline(live.diagnostics);
        } else if (optimizedStream) {
          try {
            audioBlob = await audioTools.processDauletResponse(response, controller.signal, setAudioProgress);
          } catch (processingError) {
            if (controller.signal.aborted) throw processingError;
            // A Worker that fails after consuming PCM needs a fresh stream, but
            // must keep the same SSML, pitch, pauses and DSP as the normal path.
            setAudioProgress("正在使用兼容音质处理…");
            const fallbackResponse = await fetch("/api/synthesize", {
              method: "POST",
              headers: {"Content-Type": "application/json"},
              body: JSON.stringify(payload),
              signal: controller.signal,
            });
            if (!fallbackResponse.ok) {
              const failure = (await fallbackResponse.json().catch(() => null)) as
                | { error?: string }
                | null;
              throw new Error(failure?.error || "兼容模式生成失败，请稍后再试。");
            }
            if (!fallbackResponse.headers.get("Content-Type")?.includes("application/x-daulet-pcm")) {
              throw new Error("没有收到完整的优化音频，请重新生成。");
            }
            audioBlob = await audioTools.processDauletResponseOnMainThread(fallbackResponse, controller.signal, setAudioProgress);
          }
          if (audioBlob.size && !controller.signal.aborted) void audioTools.writeDauletCache(cacheKey, audioBlob);
        } else {
          audioBlob = await response.blob();
        }
      }
      if (controller.signal.aborted) return;
      if (!audioBlob.size) throw new Error("没有收到音频，请重新生成。");

      if (audioUrlRef.current) URL.revokeObjectURL(audioUrlRef.current);
      const nextUrl = URL.createObjectURL(audioBlob);
      audioUrlRef.current = nextUrl;
      setAudioUrl(nextUrl);
      setAudioSettingsDirty(false);
      setGeneratedAt(
        new Date().toLocaleTimeString("zh-CN", {
          hour: "2-digit",
          minute: "2-digit",
        }),
      );
    } catch (caught) {
      if (controller.signal.aborted) return;
      if (caught instanceof M3LiveError) { saveM3Diagnostic(caught.rawAudioBlob, caught.diagnostics); captureM3VoiceTimeline(caught.diagnostics); }
      if (engine === "gemini") {
        m3PreviewRef.current?.stop();
        m3PreviewRef.current = null;
        setM3PreviewPlaying(false);
        setM3ReceivedSeconds(0);
        setM3SafeSeconds(0);
        setM3PreviewWarning("");
      }
      setError(
        caught instanceof Error
          ? caught.message
          : engine === "eleven"
            ? "高质量语音服务暂时繁忙，请稍后重试。"
            : engine === "gemini"
              ? "Gemini TTS 暂时繁忙，请稍后重试。"
              : "免费语音服务暂时繁忙，请稍后重试。",
      );
    } finally {
      if (generationController.current === controller) {
        generationController.current = null;
        setIsGenerating(false);
        setAudioProgress("");
      }
    }
  }

  function clearText() {
    setText("");
    setError("");
    resetEmotionAnalysis();
    resetVoiceDirector();
    setVoiceDirectorUndoText(null);
    resetAudio();
  }

  function insertDirectionTag(token: string) {
    const textarea = textAreaRef.current;
    const start = textarea?.selectionStart ?? text.length;
    const end = textarea?.selectionEnd ?? start;
    const selected = text.slice(start, end);
    const insertion = selected ? `${selected}${token}` : token;
    const nextText = `${text.slice(0, start)}${insertion}${text.slice(end)}`;

    if (nextText.length > MAX_CHARACTERS) {
      setError(`加入标签后文本不能超过 ${MAX_CHARACTERS} 个字符。`);
      return;
    }

    setText(nextText);
    setError("");
    resetEmotionAnalysis();
    resetAudio();

    window.requestAnimationFrame(() => {
      if (!textarea) return;
      const nextCaret = start + insertion.length;
      textarea.focus();
      textarea.setSelectionRange(nextCaret, nextCaret);
    });
  }

  const speedControl = (label: string) => (
    <fieldset className="field-block">
      <legend>{label}</legend>
      <div className="textarea-wrap" style={{ padding: "16px 17px 12px" }}>
        <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
          <span style={{ minWidth: 48, fontWeight: 700, fontSize: 15 }}>
            {speed.toFixed(2)}×
          </span>
          <SafeRange
            ariaLabel={`${label}倍速`}
            min={0.7}
            max={1.2}
            step={0.01}
            value={speed}
            onValueChange={(nextValue) => {
              setSpeed(nextValue);
              markAudioSettingsDirty();
            }}
          />
        </div>
        <div className="preset-grid" style={{ marginTop: 14 }}>
          {SPEED_PRESETS.map((item) => (
            <button
              className={Math.abs(speed - item) < 0.001 ? "preset selected" : "preset"}
              type="button"
              key={item}
              onClick={() => {
                setSpeed(item);
                markAudioSettingsDirty();
              }}
              aria-pressed={Math.abs(speed - item) < 0.001}
            >
              <strong>{item.toFixed(item === 0.95 || item === 1.05 ? 2 : 1)}×</strong>
              <small>{item < 1 ? "更慢" : item > 1 ? "更快" : "原速"}</small>
            </button>
          ))}
        </div>
        <small style={{ display: "block", marginTop: 10 }}>
          防误触：请按住圆形滑块再拖动；轻点滑轨不会改变参数。
        </small>
        <div className="textarea-footer" style={{ margin: "12px -17px -12px" }}>
          <span>精细步进 0.01×</span>
          <span>0.70× – 1.20×</span>
        </div>
      </div>
    </fieldset>
  );

  return (
    <main className="site-shell">
      <div className="ambient ambient-one" />
      <div className="ambient ambient-two" />

      <header className="topbar">
        <a className="brand" href="#top" aria-label="返回顶部">
          <span className="brand-signal" aria-hidden="true">
            <i />
            <i />
            <i />
          </span>
          <span>
            <strong>QAZAQ</strong>
            <small>RADIO VOICE</small>
          </span>
        </a>
        <div className="top-status" aria-label="当前语音模式">
          <span className="status-dot" />
          {engine === "edge"
            ? "免费模式 1 · Edge TTS 增强"
            : engine === "eleven"
              ? "高质量模式 · ElevenLabs v3"
              : engine === "gemini"
                ? "M3 · 单主播角色"
                : engine === "higgs"
                  ? "M4 · Higgs TTS 3.1"
                  : engine === "caesura"
                  ? "Caesura 1.3 · 三语配音"
                  : engine === "omnivoice"
                  ? "免费模式 2 · OmniVoice"
                  : "免费模式 3 · Piper Local"}
        </div>
      </header>

      <section className="hero" id="top">
        <div className="hero-copy">
          <div className="eyebrow">
            <span>ҚАЗАҚША</span>
            <span className="eyebrow-line" />
            <span>KAZAKH TTS</span>
          </div>
          <h1>
            让哈萨克语，
            <em>像新闻一样</em>
            被听见。
          </h1>
          <p className="hero-description">
            现在提供七套哈萨克语播音引擎：免费模式 1 为 Edge TTS，免费模式 2 为 OmniVoice，免费模式 3 为浏览器本地 Piper M2，高质量模式为 ElevenLabs v3，M3 提供 Gemini 3.8 TTS、Gemini 4 Live 和 Gemini Live 1，M4 提供 Higgs TTS 3.1，Caesura 1.3 支持哈俄英三语。
          </p>
          <div className="feature-row" aria-label="功能特点">
            <span>Edge / OmniVoice / Piper / ElevenLabs / Gemini / Higgs / Caesura</span>
            <span>Edge / v3 中哈自动混读</span>
            <span>三种模式均可调倍速</span>
            <span>ISSAI 式表达标签</span>
            <span>Index 2.5 式情绪强度</span>
            <span>Fish S2 式句内重点</span>
            <span>VibeVoice 式长稿连续</span>
            <span>Edge 音调 / 音量</span>
            <span>MP3 下载</span>
          </div>

          <div className="broadcast-note">
            <div className="broadcast-index">01</div>
            <div>
              <strong>专为哈萨克语稿件设计</strong>
              <p>新闻、短视频旁白、通知与长稿均可使用</p>
            </div>
          </div>
        </div>

        <section className="studio-card" id="studio" aria-labelledby="studio-title">
          <div className="studio-head">
            <div>
              <p className="section-kicker">BROADCAST STUDIO</p>
              <h2 id="studio-title">播音工作台</h2>
            </div>
            <div className="format-badge">MP3 / WAV</div>
          </div>

          <div className="field-block">
            <div className="field-label-row">
              <label htmlFor="kazakh-text">哈萨克语稿件</label>
              <button className="text-action" type="button" onClick={clearText}>
                清空
              </button>
            </div>
            <div className="textarea-wrap">
              <textarea
                ref={textAreaRef}
                id="kazakh-text"
                value={text}
                maxLength={MAX_CHARACTERS}
                onChange={(event) => {
                  setText(event.target.value);
                  resetEmotionAnalysis();
                  resetVoiceDirector();
                  setVoiceDirectorUndoText(null);
                  if (error) setError("");
                }}
                placeholder="Осы жерге қазақша мәтінді енгізіңіз…"
                spellCheck={false}
                aria-describedby="character-count"
              />
              {engine === "eleven" ? (
                <div className="direction-panel" aria-label="ElevenLabs v3 表达控制">
                  <div className="direction-panel-head">
                    <div>
                      <strong>ISSAI 式表达控制</strong>
                      <small>句尾点情绪标签控制前一句；停顿与动作标签可直接插在需要的位置</small>
                    </div>
                    <span>v3</span>
                  </div>

                  <div className="director-card" aria-live="polite">
                    <div className="director-card-head">
                      <div>
                        <strong>AI 导演 · 新闻稳健</strong>
                        <small>逐句判断并参考 Index 2.5 八维情绪；战争、袭击等严肃内容默认保持平静，不自动表演化</small>
                      </div>
                      <button
                        className="director-run"
                        type="button"
                        onClick={() => void runVoiceDirector()}
                        disabled={voiceDirectorStatus === "analyzing" || !text.trim()}
                      >
                        {voiceDirectorStatus === "analyzing" ? "分析中…" : "分析整篇"}
                      </button>
                    </div>

                    {voiceDirectorStatus === "completed" && voiceDirectorResult ? (
                      <>
                        <div className="director-summary">
                          <span>已判断 {voiceDirectorResult.sentenceCount} 句</span>
                          <span>建议控制 {voiceDirectorResult.taggedCount} 句</span>
                          {Object.entries(voiceDirectorResult.counts)
                            .filter(([, count]) => count > 0)
                            .map(([emotion, count]) => (
                              <span key={emotion}>{DIRECTOR_EMOTION_LABELS[emotion] ?? emotion} {count}</span>
                            ))}
                        </div>
                        <div className="director-actions">
                          <button className="preset selected" type="button" onClick={applyVoiceDirector}>
                            <strong>应用到稿件</strong>
                            <small>只写入高置信度情绪标签</small>
                          </button>
                          {voiceDirectorUndoText !== null ? (
                            <button className="preset" type="button" onClick={undoVoiceDirector}>
                              <strong>撤销导演</strong>
                              <small>恢复应用前稿件</small>
                            </button>
                          ) : null}
                        </div>
                        <details className="director-details">
                          <summary>查看逐句导演判断</summary>
                          <div className="director-decision-list">
                            {voiceDirectorResult.decisions.map((item) => (
                              <div className="director-decision" key={item.index}>
                                <div>
                                  <strong>{item.index + 1}. {item.label}</strong>
                                  <span>{Math.round(item.confidence * 100)}%</span>
                                </div>
                                <p>{item.text}</p>
                                <small>{item.reason}{item.applied ? " · 将写入标签" : " · 保持自然基线"}</small>
                              </div>
                            ))}
                          </div>
                        </details>
                      </>
                    ) : voiceDirectorStatus === "failed" ? (
                      <div className="director-error">{voiceDirectorError || "AI 导演分析失败，请重试。"}</div>
                    ) : (
                      <div className="director-hint">先分析，不会自动改稿；确认后再点“应用到稿件”。</div>
                    )}
                  </div>

                  <div className="direction-grid">
                    {ELEVEN_V3_DIRECTION_TAGS.map((item) => (
                      <button
                        className="direction-chip"
                        type="button"
                        key={item.token}
                        onClick={() => insertDirectionTag(item.token)}
                        title={`${item.token} · ${item.note}`}
                      >
                        <strong>{item.label}</strong>
                        <small>{item.token}</small>
                      </button>
                    ))}
                  </div>
                  <div className="direction-panel-foot">
                    <span>生成时自动转换为 Eleven v3 Audio Tags</span>
                    <span>切回 Edge 时不会把这些标签念出来</span>
                  </div>
                </div>
              ) : null}
              {engine === "edge" ? (
                <>
                  <div
                    aria-live="polite"
                    style={{
                      display: "flex",
                      alignItems: "center",
                      gap: 8,
                      padding: "10px 17px",
                      borderTop: "1px solid var(--line)",
                      fontSize: 12,
                      fontWeight: 700,
                      color:
                        emotionAnalysisStatus === "completed"
                          ? "var(--mint)"
                          : emotionAnalysisStatus === "failed"
                            ? "#b42318"
                            : "var(--muted)",
                    }}
                  >
                    <span aria-hidden="true">
                      {emotionAnalysisStatus === "completed"
                        ? "✓"
                        : emotionAnalysisStatus === "failed"
                          ? "✕"
                          : emotionAnalysisStatus === "analyzing"
                            ? "◌"
                            : "○"}
                    </span>
                    <span>
                      {emotionAnalysisStatus === "completed"
                        ? `情绪分析完成${emotionSentenceCount ? ` · 已分析 ${emotionSentenceCount} 句` : ""}`
                        : emotionAnalysisStatus === "failed"
                          ? "情绪分析失败"
                          : emotionAnalysisStatus === "analyzing"
                            ? "正在分析全文情绪…"
                            : "等待输入完成后自动分析"}
                    </span>
                  </div>

                  <div className="edge-index-panel" aria-live="polite">
                    <div className="director-card-head">
                      <div>
                        <strong>Index 2.5 式情绪强度 · 免费版</strong>
                        <small>8 维情绪 + 0–100% 逐句强度。自动建议保持在约 60% 以下，优先保证新闻自然度。</small>
                      </div>
                      <button
                        className="director-run"
                        type="button"
                        onClick={() => void runVoiceDirector()}
                        disabled={voiceDirectorStatus === "analyzing" || !text.trim()}
                      >
                        {voiceDirectorStatus === "analyzing" ? "分析中…" : "分析整篇"}
                      </button>
                    </div>

                    <div className="vibe-continuity-card">
                      <div>
                        <strong>VibeVoice 式长稿连续性</strong>
                        <small>跨分块继承语速、音高与能量状态，减少长稿中途“重新开口”的感觉；正文和声线不会被改写。</small>
                      </div>
                      <button
                        className={edgeLongFormEnabled ? "director-toggle enabled" : "director-toggle"}
                        type="button"
                        onClick={() => {
                          setEdgeLongFormEnabled((current) => !current);
                          markAudioSettingsDirty();
                        }}
                      >
                        长稿连续：{edgeLongFormEnabled ? "开启" : "关闭"}
                      </button>
                      <div className="fish-focus-tags" aria-label="长稿连续性能力">
                        <span>跨块声学记忆</span>
                        <span>前后文双向平滑</span>
                        <span>主播状态继承</span>
                      </div>
                    </div>

                    <div className="fish-focus-card">
                      <div>
                        <strong>Fish S2 式句内重点</strong>
                        <small>自动给数字、伤亡数字、国家/机构名、转折与关键结论做轻量词级强调，不修改正文。</small>
                      </div>
                      <button
                        className={edgeFineFocusEnabled ? "director-toggle enabled" : "director-toggle"}
                        type="button"
                        onClick={() => {
                          setEdgeFineFocusEnabled((current) => !current);
                          markAudioSettingsDirty();
                        }}
                      >
                        句内重点：{edgeFineFocusEnabled ? "开启" : "关闭"}
                      </button>
                      <div className="fish-focus-tags" aria-label="自动句内重点类型">
                        <span>数字 / 单位</span>
                        <span>伤亡信息</span>
                        <span>国家 / 机构</span>
                        <span>转折 / 结论</span>
                      </div>
                    </div>

                    {voiceDirectorStatus === "completed" && voiceDirectorResult ? (
                      <>
                        <div className="director-summary">
                          <span>已分析 {voiceDirectorResult.sentenceCount} 句</span>
                          <span>8 维情绪</span>
                          <button
                            className={edgeDirectorEnabled ? "director-toggle enabled" : "director-toggle"}
                            type="button"
                            onClick={() => {
                              setEdgeDirectorEnabled((current) => !current);
                              markAudioSettingsDirty();
                            }}
                          >
                            情绪导演：{edgeDirectorEnabled ? "开启" : "关闭"}
                          </button>
                        </div>

                        <details className="director-details">
                          <summary>逐句调整情绪与强度</summary>
                          <div className="director-decision-list">
                            {voiceDirectorResult.decisions.map((item) => (
                              <div className="director-decision index-decision" key={item.index}>
                                <div>
                                  <strong>{item.index + 1}. {DIRECTOR_EMOTION_LABELS[item.emotion] ?? item.emotion}</strong>
                                  <span>{Math.round(item.intensity * 100)}%</span>
                                </div>
                                <p>{item.text}</p>
                                <div className="index-emotion-controls">
                                  <select
                                    aria-label={`第 ${item.index + 1} 句情绪`}
                                    value={item.emotion}
                                    onChange={(event) =>
                                      updateVoiceDirectorDecision(item.index, { emotion: event.target.value })
                                    }
                                  >
                                    {INDEX_EMOTION_OPTIONS.map(([value, label]) => (
                                      <option value={value} key={value}>{label}</option>
                                    ))}
                                  </select>
                                  <SafeRange
                                    ariaLabel={`第 ${item.index + 1} 句情绪强度`}
                                    min={0}
                                    max={1}
                                    step={0.05}
                                    value={item.intensity}
                                    onValueChange={(value) =>
                                      updateVoiceDirectorDecision(item.index, { intensity: value })
                                    }
                                  />
                                </div>
                                <small>{item.reason} · 建议 {Math.round(item.intensity * 100)}%</small>
                              </div>
                            ))}
                          </div>
                        </details>
                        <div className="director-hint">
                          这里不会改写稿件。下一次生成 Edge TTS 时直接把这些强度送入免费引擎；关闭“情绪导演”即可恢复原来的自动播音。
                        </div>
                      </>
                    ) : voiceDirectorStatus === "failed" ? (
                      <div className="director-error">{voiceDirectorError || "情绪导演分析失败，请重试。"}</div>
                    ) : (
                      <div className="director-hint">
                        点“分析整篇”后生成 8 维情绪和逐句强度；不分析也不影响原来的 Edge TTS。
                      </div>
                    )}
                  </div>
                </>
              ) : null}
              {engine === "gemini" && !isGemini4Live ? (
                <div
                  className="broadcast-note"
                  style={{ margin: "12px 17px 0" }}
                  aria-label="M3 干净输入模式"
                >
                  <div className="broadcast-index">M3</div>
                  <div>
                    <strong>M3 输入文字独立检查</strong>
                    <p>Edge 情绪、VibeVoice 和 Fish S2 参数不会进入 Gemini。默认只整理空格与换行；不会主动改动哈萨克语标点或插入停顿标签。可在下面查看 Google 实际接收的文字。</p>
                  </div>
                </div>
              ) : null}
              <div className="textarea-footer" id="character-count">
                <span>{wordCount ? `${wordCount} 个词${isGemini4Live ? "" : " · " + formatDuration(estimatedDuration)}` : "等待输入"}</span>
                <span className={characterCount > characterLimit * 0.9 ? "near-limit" : ""}>
                  {characterCount.toLocaleString("zh-CN")} / {characterLimit.toLocaleString("zh-CN")}
                </span>
              </div>
            </div>
          </div>

          <fieldset className="field-block">
            <legend>语音模式</legend>
            <div className="voice-grid">
              <label className={`voice-option ${engine === "edge" ? "selected" : ""}`}>
                <input
                  type="radio"
                  name="engine"
                  value="edge"
                  checked={engine === "edge"}
                  onChange={() => selectEngine("edge")}
                />
                <span className="voice-avatar">F</span>
                <span className="voice-copy">
                  <strong>免费模式</strong>
                  <small>Edge TTS · 长稿连续 / 句内重点 / 情绪强度 / 声线 / 倍速 / 音调 / 音量 / 中哈同音色混读</small>
                </span>
                <span className="radio-mark" aria-hidden="true" />
              </label>

              <label className={`voice-option ${engine === "eleven" ? "selected" : ""}`}>
                <input
                  type="radio"
                  name="engine"
                  value="eleven"
                  checked={engine === "eleven"}
                  onChange={() => selectEngine("eleven")}
                />
                <span className="voice-avatar">3</span>
                <span className="voice-copy">
                  <strong>高质量模式</strong>
                  <small>ElevenLabs v3 · 声线 / 倍速 / 音色 / 表达标签 / 中文自动识别</small>
                </span>
                <span className="radio-mark" aria-hidden="true" />
              </label>

              <label className={`voice-option ${engine === "gemini" ? "selected" : ""}`}>
                <input
                  type="radio"
                  name="engine"
                  value="gemini"
                  checked={engine === "gemini"}
                  onChange={() => selectEngine("gemini")}
                />
                <span className="voice-avatar">G</span>
                <span className="voice-copy">
                  <strong>M3 · 固定单主播角色</strong>
                  <small>Gemini 3.8 TTS / Gemini 4 Live / Gemini Live 1 · 单主播 · 官方男女角色 · 哈萨克语 WAV</small>
                </span>
                <span className="radio-mark" aria-hidden="true" />
              </label>

              <label className={`voice-option ${engine === "higgs" ? "selected" : ""}`}>
                <input type="radio" name="engine" value="higgs" checked={engine === "higgs"} onChange={() => selectEngine("higgs")} />
                <span className="voice-avatar">H</span>
                <span className="voice-copy">
                  <strong>M4 · Higgs TTS 3.1</strong>
                  <small>哈萨克语 · 全文流式生成 · 声音克隆 · WAV · 无需访问密码</small>
                </span>
                <span className="radio-mark" aria-hidden="true" />
              </label>

              <label className={`voice-option ${engine === "caesura" ? "selected" : ""}`}>
                <input type="radio" name="engine" value="caesura" checked={engine === "caesura"} onChange={() => selectEngine("caesura")} />
                <span className="voice-avatar">C</span>
                <span className="voice-copy">
                  <strong>Caesura 1.3</strong>
                  <small>哈萨克语 / 俄语 / 英语 · 23 个音色 · 情绪可调 · 共享或个人额度</small>
                </span>
                <span className="radio-mark" aria-hidden="true" />
              </label>

              <label className={`voice-option ${engine === "omnivoice" ? "selected" : ""}`}>
                <input
                  type="radio"
                  name="engine"
                  value="omnivoice"
                  checked={engine === "omnivoice"}
                  onChange={() => selectEngine("omnivoice")}
                />
                <span className="voice-avatar">O</span>
                <span className="voice-copy">
                  <strong>免费模式 2</strong>
                  <small>OmniVoice · 哈萨克语声音设计</small>
                </span>
                <span className="radio-mark" aria-hidden="true" />
              </label>

              <label className={`voice-option ${engine === "piper" ? "selected" : ""}`}>
                <input
                  type="radio"
                  name="engine"
                  value="piper"
                  checked={engine === "piper"}
                  onChange={() => selectEngine("piper")}
                />
                <span className="voice-avatar">P</span>
                <span className="voice-copy">
                  <strong>免费模式 3</strong>
                  <small>Piper Local · M2 青年感男声 · 专属新闻参数 · 浏览器本地生成</small>
                </span>
                <span className="radio-mark" aria-hidden="true" />
              </label>
            </div>
          </fieldset>

          {engine === "edge" ? (
            <>
              <fieldset className="field-block">
                <legend>选择播音员</legend>
                <div className="voice-grid">
                  {EDGE_VOICES.map((item) => (
                    <label
                      className={`voice-option ${voice === item.id ? "selected" : ""}`}
                      key={item.id}
                    >
                      <input
                        type="radio"
                        name="voice"
                        value={item.id}
                        checked={voice === item.id}
                        onChange={() => {
                          setVoice(item.id);
                          setError("");
                          resetAudio();
                        }}
                      />
                      <span className="voice-avatar">{item.mark}</span>
                      <span className="voice-copy">
                        <strong>{item.name}</strong>
                        <small>{item.meta}</small>
                      </span>
                      <span className="radio-mark" aria-hidden="true" />
                    </label>
                  ))}
                </div>
              </fieldset>

              {speedControl("倍速调节")}

              <fieldset className="field-block">
                <legend>音色与表现力</legend>
                <div className="preset-grid">
                  {PRESETS.map((item) => (
                    <button
                      className={preset === item.id ? "preset selected" : "preset"}
                      type="button"
                      key={item.id}
                      onClick={() => {
                        setPreset(item.id);
                        resetEmotionAnalysis();
                        setError("");
                        resetAudio();
                      }}
                      aria-pressed={preset === item.id}
                    >
                      <strong>{item.label}</strong>
                      <small>{item.note}</small>
                    </button>
                  ))}
                </div>

                <div className="textarea-wrap" style={{ padding: "16px 17px 12px", marginTop: 12 }}>
                  <label style={{ display: "block", marginBottom: 18 }}>
                    <div style={{ display: "flex", justifyContent: "space-between", gap: 12, marginBottom: 7 }}>
                      <strong>音调</strong>
                      <span>{signed(edgePitch)}</span>
                    </div>
                    <SafeRange
                      ariaLabel="Edge TTS 音调"
                      min={-20}
                      max={20}
                      step={1}
                      value={edgePitch}
                      onValueChange={(nextValue) => {
                        setEdgePitch(nextValue);
                        markAudioSettingsDirty();
                      }}
                    />
                    <small>降低更沉稳，提高更明亮；新闻建议 -5% 到 +5%</small>
                  </label>

                  <label style={{ display: "block", marginBottom: 8 }}>
                    <div style={{ display: "flex", justifyContent: "space-between", gap: 12, marginBottom: 7 }}>
                      <strong>音量</strong>
                      <span>{signed(edgeVolume, "dB")}</span>
                    </div>
                    <SafeRange
                      ariaLabel="Edge TTS 音量"
                      min={-8}
                      max={8}
                      step={0.5}
                      value={edgeVolume}
                      onValueChange={(nextValue) => {
                        setEdgeVolume(nextValue);
                        markAudioSettingsDirty();
                      }}
                    />
                    <small>整体增减播音强度；过高可能听起来偏硬</small>
                  </label>

                  <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12, marginTop: 10 }}>
                    <small>防误触：按住滑块拖动，点击滑轨不会跳值。</small>
                    <button
                      className="text-action"
                      type="button"
                      onClick={() => {
                        setEdgePitch(0);
                        setEdgeVolume(0);
                        markAudioSettingsDirty();
                      }}
                    >
                      恢复默认
                    </button>
                  </div>
                  <div className="textarea-footer" style={{ margin: "12px -17px -12px" }}>
                    <span>Edge SSML 实时调整</span>
                    <span>无需 ElevenLabs 额度</span>
                  </div>
                </div>
              </fieldset>


              <div className="broadcast-note">
                <div className="broadcast-index">EDGE</div>
                <div>
                  <strong>Edge TTS · 免费真人化模式</strong>
                  <p>支持 0.70×–1.20× 精细倍速、音调、音量和 4 种原生自然播音风格；新增长上下文合成与哈萨克语真人化文本前端，尽量减少长稿分段后的语气重置。可选择原版 Дәулет / Айгүл，或统一多语男声 / 女声。原版声线在纯哈萨克稿中保持原始音色；统一声线无论纯哈萨克文还是中哈混合稿都保持同一音色，中文仅切换普通话发音，不消耗 ElevenLabs 额度。</p>
                </div>
              </div>
            </>
          ) : engine === "eleven" ? (
            <>
              <div className="field-block">
                <div className="field-label-row">
                  <label htmlFor="eleven-voice">ElevenLabs 声线</label>
                  <button
                    className="text-action"
                    type="button"
                    onClick={loadElevenVoices}
                    disabled={isLoadingVoices}
                  >
                    {isLoadingVoices ? "读取中…" : elevenVoices.length ? "刷新全部声线" : "读取全部声线"}
                  </button>
                </div>
                <div className="textarea-wrap">
                  <select
                    id="eleven-voice"
                    value={voice}
                    disabled={!elevenVoices.length || isLoadingVoices}
                    onChange={(event) => {
                      setVoice(event.target.value);
                      setError("");
                      resetAudio();
                    }}
                    style={{
                      width: "100%",
                      border: 0,
                      outline: 0,
                      padding: "15px 17px",
                      background: "transparent",
                      color: "var(--ink)",
                      fontSize: 14,
                    }}
                  >
                    {!elevenVoices.length ? (
                      <option value="">{isLoadingVoices ? "正在读取 ElevenLabs 声线…" : "点击读取全部声线"}</option>
                    ) : null}
                    {elevenVoices.map((item) => (
                      <option key={item.id} value={item.id}>
                        {item.name} · {describeElevenVoice(item)}
                      </option>
                    ))}
                  </select>
                  <div className="textarea-footer">
                    <span>一次最多读取 500 条账号可用声线</span>
                    <span>{elevenVoices.length ? `已读取 ${elevenVoices.length} 条声线` : "ElevenLabs v3"}</span>
                  </div>
                </div>
                {selectedElevenVoice?.previewUrl ? (
                  <div className="broadcast-note" style={{ marginTop: 10 }}>
                    <div className="broadcast-index">▶</div>
                    <div style={{ width: "100%" }}>
                      <strong>试听当前声线原始示例</strong>
                      <audio
                        controls
                        src={selectedElevenVoice.previewUrl}
                        preload="none"
                        style={{ width: "100%", marginTop: 8 }}
                      >
                        您的浏览器不支持音频播放。
                      </audio>
                    </div>
                  </div>
                ) : null}
              </div>

              {speedControl("倍速调节")}

              <fieldset className="field-block">
                <legend>音色与表现力</legend>
                <div className="preset-grid">
                  {TONE_PRESETS.map((item) => (
                    <button
                      className="preset"
                      type="button"
                      key={item.id}
                      onClick={() => applyTonePreset(item)}
                    >
                      <strong>{item.label}</strong>
                      <small>{item.note}</small>
                    </button>
                  ))}
                </div>

                <div className="textarea-wrap" style={{ padding: "16px 17px 12px", marginTop: 12 }}>
                  <label style={{ display: "block", marginBottom: 16 }}>
                    <div style={{ display: "flex", justifyContent: "space-between", gap: 12, marginBottom: 7 }}>
                      <strong>稳定度</strong>
                      <span>{percent(stability)}</span>
                    </div>
                    <input
                      aria-label="稳定度"
                      type="range"
                      min="0"
                      max="1"
                      step="0.01"
                      value={stability}
                      onChange={(event) => {
                        setStability(Number(event.target.value));
                        resetAudio();
                      }}
                      style={{ width: "100%", accentColor: "var(--mint)" }}
                    />
                    <small>低：变化更灵活　高：更稳定一致</small>
                  </label>

                  <label style={{ display: "block", marginBottom: 16 }}>
                    <div style={{ display: "flex", justifyContent: "space-between", gap: 12, marginBottom: 7 }}>
                      <strong>声线相似度</strong>
                      <span>{percent(similarityBoost)}</span>
                    </div>
                    <input
                      aria-label="声线相似度"
                      type="range"
                      min="0"
                      max="1"
                      step="0.01"
                      value={similarityBoost}
                      onChange={(event) => {
                        setSimilarityBoost(Number(event.target.value));
                        resetAudio();
                      }}
                      style={{ width: "100%", accentColor: "var(--mint)" }}
                    />
                    <small>越高越贴近所选声线的原始音色</small>
                  </label>

                  <label style={{ display: "block", marginBottom: 14 }}>
                    <div style={{ display: "flex", justifyContent: "space-between", gap: 12, marginBottom: 7 }}>
                      <strong>风格强度</strong>
                      <span>{percent(style)}</span>
                    </div>
                    <input
                      aria-label="风格强度"
                      type="range"
                      min="0"
                      max="1"
                      step="0.01"
                      value={style}
                      onChange={(event) => {
                        setStyle(Number(event.target.value));
                        resetAudio();
                      }}
                      style={{ width: "100%", accentColor: "var(--mint)" }}
                    />
                    <small>越高表演感越强；新闻稿建议低到中等</small>
                  </label>

                  <button
                    className={speakerBoost ? "preset selected" : "preset"}
                    type="button"
                    onClick={() => {
                      setSpeakerBoost((current) => !current);
                      resetAudio();
                    }}
                    aria-pressed={speakerBoost}
                    style={{ width: "100%" }}
                  >
                    <strong>Speaker Boost：{speakerBoost ? "开启" : "关闭"}</strong>
                    <small>增强与所选声线的相似感</small>
                  </button>
                </div>
              </fieldset>


              <div className="broadcast-note">
                <div className="broadcast-index">V3</div>
                <div>
                  <strong>ElevenLabs v3 · 哈萨克语高质量模式</strong>
                  <p>支持最多 500 条账号声线、0.70×–1.20× 精细倍速，以及稳定度、声线相似度和风格强度等音色参数；检测到中文时自动使用 v3 的多语言识别，不再强制整段按哈萨克语解析。</p>
                </div>
              </div>
            </>
          ) : engine === "gemini" ? (
            <>
              <fieldset className="field-block">
                <legend>Gemini TTS 模型</legend>
                <div className="preset-grid">
                  {GEMINI_MODELS.map((item) => (
                    <button
                      className={geminiModel === item.id ? "preset selected" : "preset"}
                      type="button"
                      key={item.id}
                      onClick={() => {
                        setGeminiModel(item.id);
                        setError("");
                        resetAudio();
                      }}
                      aria-pressed={geminiModel === item.id}
                    >
                      <strong>{item.name}</strong>
                      <small>{item.note}</small>
                    </button>
                  ))}
                </div>
              </fieldset>

              {isGemini4Live ? (
                <M3Gemini4Live key={geminiModel} sourceText={text} model={geminiModel === LIVE_1_MODEL ? LIVE_1_MODEL : LIVE_MODEL} />
              ) : <>
              <div
                className="broadcast-note"
                style={{ marginTop: 12, borderColor: geminiConfigured === false ? "#f1b5ae" : undefined }}
                aria-live="polite"
              >
                <div className="broadcast-index">
                  {geminiConfigured === null ? "…" : geminiConfigured ? "✓" : "!"}
                </div>
                <div>
                  <strong>
                    {geminiConfigured === null
                      ? "正在检查 Gemini API 连接…"
                      : geminiConfigured
                        ? "Gemini 密钥已配置"
                        : "还差 GEMINI_API_KEY"}
                  </strong>
                  <p>
                    {geminiConfigured === null
                      ? "正在检查 Cloudflare Worker 是否已经读取到安全密钥。"
                      : geminiConfigured
                        ? "密钥已由服务端读取；能否生成以 Google 实际请求结果为准。API Key 不会发送到浏览器。"
                        : "代码和页面已经部署完成；请在 Cloudflare Worker 的 Variables and Secrets 中添加 Secret：GEMINI_API_KEY，然后重新部署。"}
                  </p>
                </div>
              </div>

              {m3ServerVersion ? (
                <p role="status" style={{ margin: "12px 0", fontSize: 12, lineHeight: 1.6 }}>
                  当前页面：{M3_PUBLIC_VERSION} · 服务端：{m3ServerVersion.match(/v\d+/i)?.[0].toUpperCase() ?? m3ServerVersion}
                  {m3ServerVersion === M3_VERSION
                    ? " · 版本一致"
                    : " · 版本不一致：请关闭旧网页并重新打开后再生成，避免旧界面与新服务端规则混用。"}
                </p>
              ) : null}

              <div className="broadcast-note" style={{ marginTop: 12 }}>
                <div className="broadcast-index">M3</div>
                <div>
                  <strong>M3 单次整篇 {M3_PUBLIC_VERSION} · 输入文本及生成接口诊断</strong>
                  <p>Flash / Flash-Lite 均保留 15,000 字符和一次整篇请求。V14 移除自动插入的编号停顿标签及其他隐式标点改写，可选择空格标准化或保留原文，直接核对真正发送的文字。不自动做两次 A/B 生成。</p>
                </div>
              </div>

              <div className="field-block">
                <div className="field-label-row">
                  <label htmlFor="m3-diagnostic-mode">M3 接口与温度诊断（手动单选）</label>
                </div>
                <select
                  id="m3-diagnostic-mode"
                  value={m3DiagnosticMode}
                  disabled={isGenerating}
                  onChange={(event) => {
                    setM3DiagnosticMode(event.target.value as M3DiagnosticMode);
                    resetAudio();
                    setError("");
                  }}
                  style={{ width: "100%", padding: 12, border: "1px solid var(--line)", borderRadius: 10, color: "var(--ink)", background: "var(--paper)" }}
                >
                  <option value="legacy-05">A · 原接口 GenerateContent · temperature 0.5（原配置）</option>
                  <option value="legacy-default">B · 原接口 GenerateContent · Google 默认温度</option>
                  <option value="interactions-default">C · 新接口 Interactions · Google 默认温度</option>
                </select>
                <p style={{ fontSize: 12, lineHeight: 1.7, opacity: 0.75, marginTop: 8 }}>
                  每次只运行你手动选择的一个配置，不会自动 A/B 测试，也不会在出错后切换接口或重试。
                  新旧接口均按整篇一次请求、一个固定角色、24 kHz 单声道 PCM 处理。
                  C 使用 Google 官方 Interactions 流式协议，实际兼容性仍需试听验证。
                </p>
              </div>

              <div className="field-block">
                <div className="field-label-row">
                  <label htmlFor="m3-text-mode">M3 发送给 Google 的文字</label>
                </div>
                <select
                  id="m3-text-mode"
                  value={m3TextMode}
                  disabled={isGenerating}
                  onChange={(event) => {
                    setM3TextMode(event.target.value as M3TextMode);
                    resetAudio();
                    setError("");
                  }}
                  style={{ width: "100%", padding: "12px", border: "1px solid var(--line)", borderRadius: 10, background: "var(--paper)", color: "var(--ink)" }}
                >
                  <option value="clean">空格标准化（推荐）· 不改标点、不插入停顿</option>
                  <option value="verbatim">原文保留 · 换行、标点和中间空格全部保留</option>
                </select>
                <p style={{ fontSize: 12, opacity: 0.75, marginTop: 8 }}>
                  不会自动调用 Gemini 进行双版本对比；每次点击生成仍只发起一次完整请求。
                </p>
                <details style={{ marginTop: 12, border: "1px solid var(--line)", borderRadius: 10, padding: 12 }}>
                  <summary style={{ cursor: "pointer", fontWeight: 600 }}>查看实际发送给 Google 的文本（免费预览）</summary>
                  <p style={{ margin: "10px 0", fontSize: 12, lineHeight: 1.6 }}>
                    输入 {text.trim().length} 字符 → 提交 {m3PreparedPreview.length} 字符。
                    {m3PreparedPreview === text.trim()
                      ? " 与原稿去除首尾空白后完全一致。"
                      : " 已发生空白字符整理；没有添加任何停顿标签或更改原有标点。"}
                  </p>
                  <textarea
                    readOnly
                    aria-label="实际提交给 Google 的 M3 文本"
                    value={m3PreparedPreview}
                    rows={7}
                    style={{ width: "100%", resize: "vertical", minHeight: 150, borderRadius: 8, padding: 10, border: "1px solid var(--line)", color: "var(--ink)", background: "transparent", fontSize: 14, lineHeight: 1.6 }}
                  />
                </details>
              </div>

              <div className="field-block">
                <div className="field-label-row">
                  <label htmlFor="gemini-voice">选择命名角色</label>
                  <button
                    className="text-action"
                    type="button"
                    onClick={() => void loadGeminiVoices()}
                    disabled={isLoadingGeminiVoices}
                  >
                    {isLoadingGeminiVoices ? "读取中…" : "刷新命名角色"}
                  </button>
                </div>

                <div className="textarea-wrap" style={{ padding: "14px 17px 12px" }}>
                  <input
                    aria-label="搜索 Gemini 命名角色"
                    type="search"
                    value={geminiVoiceSearch}
                    onChange={(event) => setGeminiVoiceSearch(event.target.value)}
                    placeholder="搜索角色名称、男、女…"
                    style={{
                      width: "100%",
                      border: "1px solid var(--line)",
                      borderRadius: 10,
                      outline: 0,
                      padding: "11px 12px",
                      background: "transparent",
                      color: "var(--ink)",
                      fontSize: 14,
                    }}
                  />

                  <select
                    id="gemini-voice"
                    value={voice}
                    disabled={isLoadingGeminiVoices}
                    onChange={(event) => {
                      setVoice(event.target.value);
                      setError("");
                      resetAudio();
                    }}
                    style={{
                      width: "100%",
                      border: "1px solid var(--line)",
                      borderRadius: 10,
                      outline: 0,
                      marginTop: 12,
                      padding: "13px 12px",
                      background: "transparent",
                      color: "var(--ink)",
                      fontSize: 14,
                    }}
                  >
                    {filteredGeminiVoices.length ? (
                      filteredGeminiVoices.map((item) => (
                        <option key={item.id} value={item.id}>
                          {voiceDisplayName(item.name, item.gender)}
                          {item.description ? ` · ${item.description}` : ""}
                        </option>
                      ))
                    ) : (
                      <option value={voice}>当前筛选没有结果</option>
                    )}
                  </select>

                  <div className="textarea-footer" style={{ margin: "12px -17px -12px" }}>
                    <span>{`官方命名角色 ${geminiNamedVoiceCount} 个`}</span>
                    <span>{selectedGeminiVoice?.description || "请选择一个角色"}</span>
                  </div>
                </div>

                {geminiVoiceWarning ? (
                  <p style={{ margin: "8px 2px 0", fontSize: 12, lineHeight: 1.6, opacity: 0.72 }}>
                    {geminiVoiceWarning}
                  </p>
                ) : null}
              </div>

              {speedControl("倍速调节")}

              <div className="broadcast-note">
                <div className="broadcast-index">1</div>
                <div>
                  <strong>1.00× 不再发送身份 / 风格提示</strong>
                  <p>标准 1.00× 时完全不发送 speechMetadata.style，只依赖当前选中的 voiceConfig。0.95×、1.05× 等非默认倍速仅发送一句极短的速度提示，不再包含身份、年龄、共鸣、音高、情绪等元指令。</p>
                </div>
              </div>

              <div className="broadcast-note">
                <div className="broadcast-index">G</div>
                <div>
                  <strong>M3 · 单次整篇 {M3_PUBLIC_VERSION} · 连续文本 + 实时试听</strong>
                  <p>整篇只调用 Google 一次。先检查每批音频再允许试听；遇到持续高频异常会暂停试听并保留原始诊断音频。微弱讲话不会按静音删除，只有确认的数字静音可缩短。声学检查不能代替全文逐字核对，也不能保证模型始终保持同一声线。</p>
                </div>
              </div>
              </>}
            </>
          ) : engine === "higgs" ? (
            <HiggsStudio sourceText={text} />
          ) : engine === "caesura" ? (
            <CaesuraStudio sourceText={text} />
          ) : engine === "omnivoice" ? (
            <>
              <div className="broadcast-note" style={{ marginTop: 24 }}>
                <div className="broadcast-index">OV</div>
                <div>
                  <strong>OmniVoice · 免费模式 2 已选中</strong>
                  <p>可在下方同步稿件，选择主播预设并调整声音和倍速。</p>
                </div>
              </div>
              <button
                className="generate-button"
                type="button"
                onClick={() =>
                  document.getElementById("omnivoice")?.scrollIntoView({ behavior: "smooth", block: "start" })
                }
              >
                <span className="button-icon" aria-hidden="true"><i className="play-triangle" /></span>
                <span>
                  <strong>进入 OmniVoice 控制区</strong>
                  <small>哈萨克语 · 声音设计与主播预设</small>
                </span>
                <span className="button-arrow" aria-hidden="true">→</span>
              </button>
            </>
          ) : (
            <>
              <div className="broadcast-note" style={{ marginTop: 24 }}>
                <div className="broadcast-index">P</div>
                <div>
                  <strong>Piper M2 · 免费模式 3 已选中</strong>
                  <p>完全非 Edge 的浏览器本地模式，现在只保留 M2，并加入和 Дәулет 相同思路的新闻预设、长句保护、数字清晰度与段落节奏优化。</p>
                </div>
              </div>
              <button
                className="generate-button"
                type="button"
                onClick={() =>
                  document.getElementById("piper-local")?.scrollIntoView({ behavior: "smooth", block: "start" })
                }
              >
                <span className="button-icon" aria-hidden="true"><i className="play-triangle" /></span>
                <span>
                  <strong>进入 Piper M2 播音控制区</strong>
                  <small>M2 单一主声线 · 五套播音预设 · 浏览器本地生成</small>
                </span>
                <span className="button-arrow" aria-hidden="true">→</span>
              </button>
            </>
          )}

          {engine !== "caesura" && engine !== "higgs" && engine !== "omnivoice" && engine !== "piper" && !isGemini4Live ? (
            <>
          {error ? (
            <div className="error-message" role="alert">
              <span>!</span>
              {error}
            </div>
          ) : null}

          <button
            className="generate-button"
            type="button"
            onClick={generateAudio}
            disabled={
              !text.trim() ||
              isGenerating ||
              ((engine === "eleven" || engine === "gemini") && !voice)
            }
          >
            <span className="button-icon" aria-hidden="true">
              {isGenerating ? <i className="spinner" /> : <i className="play-triangle" />}
            </span>
            <span>
              <strong>
                {isGenerating
                  ? engine === "eleven"
                    ? "正在生成高质量播音…"
                    : engine === "gemini"
                      ? audioProgress || "正在生成 M3 固定单角色播音…"
                      : audioProgress || "正在生成免费增强播音…"
                  : engine === "eleven"
                    ? voice
                      ? `生成 ElevenLabs v3 · ${speed.toFixed(2)}×`
                      : "正在等待 ElevenLabs 声线"
                    : engine === "gemini"
                      ? voice
                        ? `生成 M3 · ${selectedGeminiVoice ? voiceDisplayName(selectedGeminiVoice.name, selectedGeminiVoice.gender) : "哈萨克主播"} · ${geminiModel === "gemini-3.8-flash-tts" ? "Flash" : "Flash-Lite"} · ${speed.toFixed(2)}×`
                        : "正在等待 M3 主播"
                      : `生成 Edge TTS · ${speed.toFixed(2)}×`}
              </strong>
              <small>
                {isGenerating
                  ? "请保持页面开启"
                  : engine === "eleven"
                    ? "声线 + 倍速 + 音色参数 · 生成后可试听并下载 MP3"
                    : engine === "gemini"
                      ? "连续播报 · 固定主播约束 · 声线异常筛查 · 24 kHz WAV"
                      : "声线 + 倍速 + 音调 + 音量 · 免费生成 MP3"}
              </small>
            </span>
            <span className="button-arrow" aria-hidden="true">→</span>
          </button>

          {engine === "gemini" && isGenerating && m3ReceivedSeconds > 0 ? (
            <div className="broadcast-note" aria-live="polite">
              <div className="broadcast-index">LIVE</div>
              <div>
                <strong>已缓冲原始 PCM {Math.floor(m3ReceivedSeconds / 60)}:{String(m3ReceivedSeconds % 60).padStart(2, "0")}（全文未核验）</strong>
                <p>通过初步信号检查的试听缓冲：{m3SafeSeconds} 秒。仍为一次 Google 请求；声音活动不代表全文内容已核验。</p>
                {m3PreviewWarning ? <p role="status">{m3PreviewWarning}</p> : null}
                <button
                  className="text-action"
                  type="button"
                  disabled={Boolean(m3PreviewWarning)}
                  onClick={() => {
                    const preview = m3PreviewRef.current;
                    if (!preview) return;
                    if (m3PreviewPlaying) {
                      preview.stop();
                      setM3PreviewPlaying(false);
                    } else {
                      void preview.start().then(() => setM3PreviewPlaying(true)).catch(() => {
                        setError("当前浏览器无法开始实时试听，请等待完整 WAV。");
                      });
                    }
                  }}
                >
                  {m3PreviewPlaying ? "停止实时试听" : "边生成边试听"}
                </button>
              </div>
            </div>
          ) : null}

          {engine === "gemini" && m3Diagnostic ? (
            <div className="broadcast-note">
              <div className="broadcast-index">QA</div>
              <div>
                <p>本次原始音频仅供故障诊断，可能含异常信号或未完成内容；不会上传保存到服务器。文件名含接口模式和生成时间，便于比较 A/B/C。请在下一次生成前保存本次文件。</p>
                {m3Diagnostic.audio ? <a className="text-action" href={m3Diagnostic.audio} download={`${m3Diagnostic.filename}-original.wav`}>下载原始诊断 WAV</a> : null}
                {" · "}<a className="text-action" href={m3Diagnostic.json} download={`${m3Diagnostic.filename}-diagnostics.json`}>下载诊断数据</a>
              </div>
            </div>
          ) : null}

          {engine === "gemini" && (m3ActualTextForQa || text.trim()) ? (
            <div className="broadcast-note" style={{ marginTop: 12 }}>
              <div className="broadcast-index">TXT</div>
              <div style={{ minWidth: 0, width: "100%" }}>
                <strong>全文漏读／重复初筛（本地文字对照 · 0 次 Google 请求）</strong>
                <p>无需生成语音即可核对历史录音：把当时「实际发送给 Google 的文本」粘贴在上面的主编辑框，再把独立识别的哈萨克语转写文字粘贴到下面。本次已生成音频则优先采用冻结的实际请求文本。所有对照仅在浏览器内计算，不会发送至服务器；不能把文字匹配误当成声音逐字核验。</p>
                <textarea
                  aria-label="独立哈萨克语转写文字"
                  value={m3ExternalTranscript}
                  onChange={(e) => { setM3ExternalTranscript(e.target.value); setM3TranscriptAudit(null); }}
                  placeholder="粘贴独立语音识别得到的全文。不要粘贴原稿本身。"
                  rows={5}
                  style={{ width: "100%", marginTop: 8, padding: 10, borderRadius: 8, border: "1px solid var(--line)", background: "var(--paper)", color: "var(--ink)", font: "inherit" }}
                />
                <button
                  type="button"
                  className="text-action"
                  style={{ marginTop: 8 }}
                  disabled={!m3ExternalTranscript.trim()}
                  onClick={() => setM3TranscriptAudit(auditM3Transcript(m3ActualTextForQa ?? prepareM3Text(text.trim(), m3TextMode), m3ExternalTranscript))}
                >
                  核对 13 条新闻（不生成语音）
                </button>
                {m3TranscriptAudit ? (
                  <div style={{ marginTop: 10 }} aria-live="polite">
                    <p>
                      识别到 {m3TranscriptAudit.presentHeadings}/13 个不同编号 ·
                      缺少 {m3TranscriptAudit.missingHeadings.length} 个 ·
                      重复 {m3TranscriptAudit.duplicatedHeadings.length} 个 ·
                      内容疑似差异 {m3TranscriptAudit.reviewSections.length} 条 ·
                      需复听句子 {m3TranscriptAudit.sentenceReviewCount} 处。
                      开场：{m3TranscriptAudit.introLikelyPresent ? "存在文字" : "未能确认"}；
                      结尾：{m3TranscriptAudit.endingLikelyPresent ? "有告别关键词" : "未能确认"}。
                    </p>
                    <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
                      {m3TranscriptAudit.sections.map(s => (
                        <span key={s.index} style={{ border: "1px solid var(--line)", borderRadius: 6, padding: "4px 7px", fontSize: 12 }}>
                          {s.index}：
                          {s.status === "present" ? "已对照" : s.status === "review-text" ? "需复核" : s.status === "missing-heading" ? "缺编号" : s.status === "duplicate-heading" ? "重复编号" : "原稿缺编号"}
                          {s.similarity != null ? ` · ${Math.round(s.similarity * 100)}%` : ""}
                        </span>
                      ))}
                    </div>
                    {m3TranscriptAudit.sentenceReviewCount > 0 ? (
                      <div style={{ marginTop: 10, fontSize: 12 }}>
                        <strong>优先人工复听（最多显示前 20 处，均非确定漏读）：</strong>
                        <ul style={{ paddingLeft: 20, marginTop: 6 }}>
                          {m3TranscriptAudit.sections.flatMap(section =>
                            section.sentenceWarnings.map(item => ({
                              index: section.index, ...item,
                            }))
                          ).slice(0, 20).map((warning, i) => (
                            <li key={i}>
                              第 {warning.index} 条第 {warning.sentenceNumber} 句 · 字形近似 {Math.round(warning.bestSimilarity * 100)}%：
                              <span style={{ overflowWrap: "anywhere" }}>{warning.sourceExcerpt}</span>
                            </li>
                          ))}
                        </ul>
                      </div>
                    ) : null}
                    <p style={{ fontSize: 12, opacity: 0.8, marginTop: 10 }}>{m3TranscriptAudit.notice}</p>
                  </div>
                ) : null}
              </div>
            </div>
          ) : null}

          <div className={`result-panel ${audioUrl ? "has-audio" : ""}`} aria-live="polite">
            <div className="result-topline">
              <div>
                <span className="result-dot" />
                <strong>{audioUrl ? "音频已生成" : "音频播放器"}</strong>
              </div>
              {generatedAt ? <time>{generatedAt}</time> : <span>等待生成</span>}
            </div>

            {audioUrl && audioSettingsDirty ? (
              <p style={{ margin: "10px 0 0", fontSize: 12, lineHeight: 1.6, opacity: 0.72 }}>
                参数已修改 · 当前播放器仍保留上一次生成结果；重新生成后才会应用新参数。
              </p>
            ) : null}

            {engine === "gemini" && m3VoiceTimeline ? (
              <div className="broadcast-note" style={{ marginTop: 10 }} role="status">
                <div className="broadcast-index">QA</div>
                <div>
                  <strong>长篇主播一致性声学检查：{m3VoiceTimeline.status === "sustained-multi-cue-drift-risk" ? "存在持续多指标异常疑点" : m3VoiceTimeline.advisoryWindows > 0 ? "存在音高／语气变化，建议人工复听" : "未检测到持续异常"}</strong>
                  <p>
                    已分析 {m3VoiceTimeline.windowsScanned} 个时间窗口 · 需复核 {m3VoiceTimeline.advisoryWindows} 个 · 相对开头最大音高差 {(m3VoiceTimeline.maxPitchSemitones ?? 0).toFixed(1)} 半音
                    {m3VoiceTimeline.firstSustainedStart != null ? ` · 异常疑点起点约 ${Math.floor(m3VoiceTimeline.firstSustainedStart)} 秒` : ""}
                    。这不是声纹验证，也不代表逐字朗读完整；时间轴详情见诊断 JSON。
                  </p>
                </div>
              </div>
            ) : null}
            {audioUrl && engine === "gemini" && m3Timing ? (
              <p style={{ margin: "10px 0 0", fontSize: 12, lineHeight: 1.6, opacity: 0.72 }}>
                M3 耗时：首批音频 {m3Timing.firstAudioMs == null ? "未知" : (m3Timing.firstAudioMs / 1000).toFixed(1) + " 秒"} · Google 生成 {(m3Timing.upstreamMs / 1000).toFixed(1)} 秒 · 本站后处理 {(m3Timing.postprocessMs / 1000).toFixed(1)} 秒 · 总计 {(m3Timing.totalMs / 1000).toFixed(1)} 秒
              </p>
            ) : null}

            {audioUrl ? (
              <div className="audio-ready">
                <audio controls src={audioUrl} preload="metadata">
                  您的浏览器不支持音频播放。
                </audio>
                <a
                  className="download-link"
                  href={audioUrl}
                  download={engine === "gemini" ? "qazaq-radio-m3.wav" : "qazaq-radio.mp3"}
                >
                  <span aria-hidden="true">↓</span>
                  {engine === "gemini" ? "下载 WAV" : "下载 MP3"}
                </a>
              </div>
            ) : (
              <div className="empty-player">
                <div className="waveform" aria-hidden="true">
                  {[18, 30, 42, 24, 51, 34, 62, 38, 55, 28, 46, 22, 36, 54, 31, 44, 25, 34].map(
                    (height, index) => <i style={{ height }} key={`${height}-${index}`} />,
                  )}
                </div>
                <p>
                  {engine === "eleven"
                    ? "高质量音频生成后，播放器会出现在这里"
                    : engine === "gemini"
                      ? "M3 单主播哈萨克语音频生成后，播放器会出现在这里"
                      : "免费增强音频生成后，播放器会出现在这里"}
                </p>
              </div>
            )}
          </div>
            </>
          ) : null}
        </section>
      </section>

      <OmniVoiceStudio sourceText={text} />
      <PiperLocalStudio sourceText={text} />
      <FishS21TestStudio sourceText={text} />

      <footer>
        <p>QAZAQ RADIO VOICE · 哈萨克语播音生成器</p>
        <p>
          免费模式一基于 Edge TTS · 免费模式二使用 OmniVoice · 免费模式三使用 Piper + ISSAI KazakhTTS 浏览器本地推理 · 高质量模式使用 ElevenLabs v3 · M3 使用 Gemini 3.8 TTS、Gemini 4 Live 和 Gemini Live 1 · M4 使用 Higgs TTS 3.1 · Caesura 1.3 使用作者的公开服务，个人 Token 可在本浏览器加密保存 · 平台 API Key 仅保存在 Cloudflare 服务端 · {" "}
          <a href="https://github.com/linshenkx/edge-tts-openai-cf-worker" target="_blank" rel="noreferrer">
            查看免费通道开源项目
          </a>
        </p>
      </footer>
    </main>
  );
}
