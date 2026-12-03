import { createHash, timingSafeEqual } from "node:crypto";
import { Buffer } from "node:buffer";
import { handleM3Request } from "../app/lib/m3-handler";
import {
  LIVE_PATH, LiveError, MAX_AUDIO_SECONDS, MAX_SCRIPT_CHARACTERS, MAX_SEGMENTS, MODELS,
  VOICES, estimateLiveCost, prepareLiveSegments, scriptLength, setup,
} from "../experiments/gemini4-live-protocol.mjs";
import { collectLive, connectLive, describeLiveTransportError } from "../experiments/gemini4-live-session.mjs";

export type GeminiLiveEnv = {
  GEMINI4_LIVE_EXPERIMENT?: string;
  GEMINI4_LIVE_AUDIO_ENABLED?: string;
  GEMINI4_LIVE_ACCESS_TOKEN?: string;
  GEMINI_API_KEY?: string;
};

type Budget = { day: string; attempts: number; active?: { id: string; expires: number } };
type BudgetTransaction = {
  get<T>(key: string): Promise<T | undefined>;
  put<T>(key: string, value: T): Promise<void>;
};
export type LiveStorage = {
  transaction<T>(callback: (tx: BudgetTransaction) => Promise<T>): Promise<T>;
};
const BUDGET_KEY = "gemini4-live-budget-v1";
const DAILY_ATTEMPTS = 8;
const MAX_BODY_BYTES = 48_000;
const responseHeaders = { "Cache-Control": "no-store, no-transform", "X-Content-Type-Options": "nosniff" };

export function liveStatus(env: GeminiLiveEnv) {
  return Response.json({
    modelOptions: MODELS, voiceOptions: VOICES, jurisdiction: "eu",
    configured: Boolean(env.GEMINI_API_KEY?.trim()),
    accessConfigured: Boolean(env.GEMINI4_LIVE_ACCESS_TOKEN?.length && env.GEMINI4_LIVE_ACCESS_TOKEN.length >= 32),
    audioEnabled: env.GEMINI4_LIVE_AUDIO_ENABLED === "true",
    maxCharacters: MAX_SCRIPT_CHARACTERS, maxSegments: MAX_SEGMENTS, maxAudioSeconds: MAX_AUDIO_SECONDS,
  }, { headers: responseHeaders });
}

function problem(status: number, code: string, error: string) {
  return Response.json({ code, error }, { status, headers: responseHeaders });
}

export function guardLiveRequest(request: Request, env: GeminiLiveEnv): Response | null {
  if (env.GEMINI4_LIVE_EXPERIMENT !== "true") return problem(404, "LIVE_DISABLED", "此部署未启用 Live 实验模块。");
  if (request.method !== "POST") return problem(405, "INVALID_METHOD", "请使用 POST。");
  const origin = request.headers.get("Origin");
  if (origin && origin !== new URL(request.url).origin) return problem(403, "INVALID_ORIGIN", "该操作仅限本站。");
  const expected = env.GEMINI4_LIVE_ACCESS_TOKEN;
  if (!expected || expected.length < 32) return problem(503, "AUTH_UNCONFIGURED", "实验版访问令牌尚未配置。");
  const authorization = request.headers.get("Authorization") ?? "";
  const hash = (value: string) => createHash("sha256").update(value).digest();
  if (authorization.length > 512 || !timingSafeEqual(hash(authorization), hash(`Bearer ${expected}`))) {
    return problem(401, "UNAUTHORIZED", "实验版访问令牌无效。");
  }
  return null;
}

async function readBody(request: Request): Promise<Record<string, unknown>> {
  if (request.headers.get("Content-Type")?.split(";")[0].trim().toLowerCase() !== "application/json" || !request.body) {
    throw new LiveError("INVALID_REQUEST", "请提交 JSON 请求。");
  }
  const reader = request.body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let bytes = 0;
  let text = "";
  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      bytes += chunk.value.byteLength;
      if (bytes > MAX_BODY_BYTES) {
        await reader.cancel();
        throw new LiveError("BODY_LIMIT", "请求内容超出大小限制。");
      }
      text += decoder.decode(chunk.value, { stream: true });
    }
    const value: unknown = JSON.parse(text + decoder.decode());
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      throw new LiveError("INVALID_REQUEST", "请求必须是 JSON 对象。");
    }
    return value as Record<string, unknown>;
  } catch (error) {
    if (error instanceof LiveError) throw error;
    throw new LiveError("INVALID_REQUEST", "无法读取 JSON 请求。");
  } finally {
    reader.releaseLock();
  }
}

async function reserve(storage: LiveStorage) {
  return storage.transaction(async tx => {
    const now = Date.now();
    const day = new Date(now).toISOString().slice(0, 10);
    const previous = await tx.get<Budget>(BUDGET_KEY);
    if (previous?.active && previous.active.expires > now) {
      return { error: problem(409, "GENERATION_BUSY", "已有音频正在生成。") };
    }
    const attempts = previous?.day === day ? previous.attempts : 0;
    if (attempts >= DAILY_ATTEMPTS) return { error: problem(429, "DAILY_LIMIT", "当日实验生成额度已用完。") };
    const id = crypto.randomUUID();
    await tx.put<Budget>(BUDGET_KEY, { day, attempts: attempts + 1, active: { id, expires: now + 600_000 } });
    return { id };
  });
}

async function release(storage: LiveStorage, id: string) {
  await storage.transaction(async tx => {
    const budget = await tx.get<Budget>(BUDGET_KEY);
    if (budget?.active?.id === id) await tx.put<Budget>(BUDGET_KEY, { day: budget.day, attempts: budget.attempts });
  });
}

function safeError(error: unknown) {
  return error instanceof LiveError
    ? { code: error.code, error: error.message, details: error.details }
    : { code: "LIVE_INTERNAL_ERROR", error: "实验服务处理失败。" };
}

async function probeLive(apiKey: string, model: string, voice: string, signal: AbortSignal) {
  const url = new URL(`https://generativelanguage.googleapis.com/v1beta/models/${model}`);
  const discovered = fetch(url.toString(), {
    headers: { "x-goog-api-key": apiKey },
    signal: AbortSignal.any([signal, AbortSignal.timeout(12_000)]),
    redirect: "manual",
  }).then(async response => {
    const body: { name?: string; supportedGenerationMethods?: string[]; error?: { message?: string } } =
      await response.json().catch(() => ({}));
    return {
      httpStatus: response.status,
      listed: response.ok && body.name === `models/${model}`,
      methods: response.ok ? body.supportedGenerationMethods ?? [] : [],
      ...(body.error?.message && { details: describeLiveTransportError(new Error(body.error.message), apiKey) }),
    };
  }).catch((error: unknown) => ({
    listed: false, httpStatus: null, methods: [], details: describeLiveTransportError(error, apiKey),
  }));
  const connected = connectLive(apiKey, signal)
    .then(socket => collectLive(socket, [], voice, { model, signal, timeoutMs: 16_000 }))
    .then(() => ({ setupComplete: true }))
    .catch((error: unknown) => ({ setupComplete: false, ...safeError(error) }));
  const [discovery, websocket] = await Promise.all([discovered, connected]);
  return Response.json({ model, voice, discovery, websocket, audioAccessVerified: false }, { headers: responseHeaders });
}

function streamLive(request: Request, apiKey: string, model: string, voice: string, segments: string[], storage: LiveStorage, id: string) {
  const abort = new AbortController();
  const signal = AbortSignal.any([request.signal, abort.signal]);
  const encoder = new TextEncoder();
  const started = Date.now();
  let frames: Iterator<object> | undefined;
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      const send = (value: object) => {
        if (!abort.signal.aborted) controller.enqueue(encoder.encode(JSON.stringify(value) + "\n"));
      };

      send({ type: "connecting", total: segments.length });
      const heartbeat = setInterval(() => send({ type: "heartbeat", elapsedMs: Date.now() - started }), 10_000);
      void (async () => {
        try {
          const socket = await connectLive(apiKey, signal);
          const connectedAt = Date.now();
          const result = await collectLive(socket, segments, voice, { model, onEvent: (event: object) => send(event), signal });
          if (!result.audio) throw new LiveError("INCOMPLETE_AUDIO", "未收到所请求的音频。");
          const audio: Uint8Array = result.audio;
          const cost = estimateLiveCost(result.usage, result.durationSeconds, scriptLength(segments.join("")), segments.length);
          const metadata = {
            type: "done", bytes: audio.byteLength, transcripts: result.transcripts,
            segmentSeconds: result.segmentSeconds, durationSeconds: result.durationSeconds,
            firstAudioMs: result.firstAudioMs === null ? null : connectedAt - started + result.firstAudioMs,
            elapsedMs: Date.now() - started, model, voice, cost,
          };
          // The audio is emitted only after every turn validated. pull() sends
          // one bounded piece at a time so slow clients cannot queue a full WAV.
          frames = (function* () {
            for (let offset = 0; offset < audio.length; offset += 48_000) {
              yield { type: "wav", offset, data: Buffer.from(audio.subarray(offset, offset + 48_000)).toString("base64") };
            }
            yield metadata;
          })();
        } catch (error) {
          if (!abort.signal.aborted) frames = [{ type: "error", ...safeError(error) }][Symbol.iterator]();
        } finally {
          clearInterval(heartbeat);
          try { await release(storage, id); } catch { /* The persisted lease has a finite expiry. */ }
          flush(controller);
        }
      })();
    },
    pull(controller) { flush(controller); },
    cancel() { abort.abort(); },
  });

  function flush(controller: ReadableStreamDefaultController<Uint8Array>) {
    if (!frames || abort.signal.aborted || (controller.desiredSize ?? 0) <= 0) return;
    const next = frames.next();
    if (next.done) controller.close();
    else controller.enqueue(encoder.encode(JSON.stringify(next.value) + "\n"));
  }

  return new Response(stream, { headers: { ...responseHeaders, "Content-Type": "application/x-ndjson; charset=utf-8" } });
}

export async function handleGeminiLive(request: Request, env: GeminiLiveEnv, storage: LiveStorage) {
  const blocked = guardLiveRequest(request, env);
  if (blocked) return blocked;
  const path = new URL(request.url).pathname;
  const apiKey = env.GEMINI_API_KEY?.trim();
  if (apiKey && /[^\x21-\x7e]/u.test(apiKey)) {
    return problem(503, "GEMINI_KEY_FORMAT", "Gemini API Key 包含空白或无效字符。");
  }
  if (!apiKey) return problem(503, "GEMINI_KEY_MISSING", "此环境未绑定 GEMINI_API_KEY。");

  let model: string;
  let voice: string;
  let segments: string[];
  try {
    const body = await readBody(request);
    model = typeof body.model === "string" ? body.model : MODELS[0].id;
    voice = typeof body.voice === "string" ? body.voice : VOICES[0].id;
    setup(voice, model);
    if (path === `${LIVE_PATH}/probe`) return probeLive(apiKey, model, voice, request.signal);
    if (env.GEMINI4_LIVE_AUDIO_ENABLED !== "true") {
      return problem(403, "AUDIO_DISABLED", "实验环境尚未授权生成音频。");
    }
    if (typeof body.text !== "string") throw new LiveError("INVALID_TEXT", "请输入哈萨克语稿件。");
    segments = path === `${LIVE_PATH}/baseline`
      ? prepareLiveSegments(body.text, "whole")
      : prepareLiveSegments(body.text, body.mode, body.segments);
  } catch (error) {
    return Response.json(safeError(error), { status: 400, headers: responseHeaders });
  }

  if (request.signal.aborted) return problem(499, "CANCELLED", "请求已取消。");
  const attempt = await reserve(storage).catch(() => null);
  if (!attempt) return problem(503, "BUDGET_UNAVAILABLE", "无法确认实验额度。");
  if (attempt.error) return attempt.error;

  if (path === `${LIVE_PATH}/baseline`) {
    try {
      const baseline = new Request(request.url, {
        method: "POST", headers: { "Content-Type": "application/json" }, signal: request.signal,
        body: JSON.stringify({
          text: segments[0], voice, model: "gemini-3.8-flash-tts", speed: 1,
          textMode: "verbatim", diagnosticMode: "legacy-default",
        }),
      });
      return await handleM3Request(baseline, apiKey, "cloudflare-eu-jurisdiction", false);
    } finally {
      await release(storage, attempt.id).catch(() => {});
    }
  }
  return streamLive(request, apiKey, model, voice, segments, storage, attempt.id);
}
