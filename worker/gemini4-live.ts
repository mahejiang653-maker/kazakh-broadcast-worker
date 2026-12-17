import { Buffer } from "node:buffer";
import {
  LIVE_MODEL, LIVE_1_MODEL, isLiveModel, LIVE_PATH, LiveError, MAX_AUDIO_SECONDS, MAX_SCRIPT_CHARACTERS, MAX_SEGMENTS, liveLimits, LIVE_THINKING_LEVELS, DEFAULT_LIVE_THINKING_LEVEL, normalizeLiveThinkingLevel,
  voicesForModel, estimateLiveCost, prepareLiveSegments, scriptLength, setup,
} from "../app/lib/gemini4-live-protocol.mjs";
import { collectLive, connectLive, describeLiveTransportError } from "../app/lib/gemini4-live-session.mjs";

export type GeminiLiveEnv = {
  GEMINI_API_KEY?: string;
};

type Budget = { day: string; attempts: number; probes?: number; active?: { id: string; expires: number } };
type BudgetTransaction = {
  get<T>(key: string): Promise<T | undefined>;
  put<T>(key: string, value: T): Promise<void>;
};
export type LiveStorage = {
  transaction<T>(callback: (tx: BudgetTransaction) => Promise<T>): Promise<T>;
};
const BUDGET_KEY = "gemini4-live-budget-v1";
const DAILY_ATTEMPTS = 8;
const DAILY_PROBES = 8;
const MAX_BODY_BYTES = 160_000;
const responseHeaders = { "Cache-Control": "no-store, no-transform", "X-Content-Type-Options": "nosniff" };

export function liveStatus(env: GeminiLiveEnv) {
  return Response.json({
    model: LIVE_MODEL, models: [LIVE_MODEL, LIVE_1_MODEL], jurisdiction: "eu",
    configured: Boolean(env.GEMINI_API_KEY?.trim()),
    accessRequired: false, dailyAttempts: DAILY_ATTEMPTS, dailyProbes: DAILY_PROBES,
    maxCharacters: MAX_SCRIPT_CHARACTERS, maxSegments: MAX_SEGMENTS, maxAudioSeconds: MAX_AUDIO_SECONDS,
    thinkingLevels: LIVE_THINKING_LEVELS.map(item => item.id), defaultThinkingLevel: DEFAULT_LIVE_THINKING_LEVEL,
    modelLimits: { [LIVE_MODEL]: liveLimits(LIVE_MODEL), [LIVE_1_MODEL]: liveLimits(LIVE_1_MODEL) },
  }, { headers: responseHeaders });
}

function problem(status: number, code: string, error: string) {
  return Response.json({ code, error }, { status, headers: responseHeaders });
}

export function guardLiveRequest(request: Request): Response | null {
  if (request.method !== "POST") return problem(405, "INVALID_METHOD", "请使用 POST。");
  const origin = request.headers.get("Origin");
  if (origin && origin !== new URL(request.url).origin) return problem(403, "INVALID_ORIGIN", "该操作仅限本站。");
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

async function reserve(storage: LiveStorage, probe = false, model = LIVE_MODEL) {
  return storage.transaction(async tx => {
    const now = Date.now();
    const day = new Date(now).toISOString().slice(0, 10);
    const previous = await tx.get<Budget>(BUDGET_KEY);
    if (previous?.active && previous.active.expires > now) {
      return { error: problem(409, "GENERATION_BUSY", "已有音频正在生成。") };
    }
    const attempts = previous?.day === day ? previous.attempts : 0;
    const probes = previous?.day === day ? previous.probes ?? 0 : 0;
    if (probe ? probes >= DAILY_PROBES : attempts >= DAILY_ATTEMPTS) return { error: problem(429, "DAILY_LIMIT", probe ? "今日 Live 连接检查额度已用完。" : "今日 Live 模型本站共用生成额度已用完。") };
    const id = crypto.randomUUID();
    await tx.put<Budget>(BUDGET_KEY, { day, attempts: attempts + (probe ? 0 : 1), probes: probes + (probe ? 1 : 0), active: { id, expires: now + (probe ? 600_000 : liveLimits(model).sessionTimeoutMs + 50_000) } });
    return { id };
  });
}

async function release(storage: LiveStorage, id: string) {
  await storage.transaction(async tx => {
    const budget = await tx.get<Budget>(BUDGET_KEY);
    if (budget?.active?.id === id) await tx.put<Budget>(BUDGET_KEY, { day: budget.day, attempts: budget.attempts, probes: budget.probes ?? 0 });
  });
}

function safeError(error: unknown) {
  return error instanceof LiveError
    ? { code: error.code, error: error.message, details: error.details }
    : { code: "LIVE_INTERNAL_ERROR", error: "Gemini 4 Live 服务处理失败。" };
}

async function probeLive(apiKey: string, model: string, voice: string, thinkingLevel: string, signal: AbortSignal) {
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
    .then(socket => collectLive(socket, [], voice, { model, thinkingLevel, signal, timeoutMs: 16_000 }))
    .then(() => ({ setupComplete: true }))
    .catch((error: unknown) => ({ setupComplete: false, ...safeError(error) }));
  const [discovery, websocket] = await Promise.all([discovered, connected]);
  return Response.json({ model, voice, thinkingLevel, discovery, websocket, audioAccessVerified: false }, { headers: responseHeaders });
}

function streamLive(request: Request, apiKey: string, model: string, voice: string, thinkingLevel: string, segments: string[], storage: LiveStorage, id: string) {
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
          const result = await collectLive(socket, segments, voice, { model, thinkingLevel, onEvent: (event: object) => send(event), signal, chunkedAudio: true });
          if (!result.audioChunks || !result.bytes) throw new LiveError("INCOMPLETE_AUDIO", "未收到所请求的音频。");
          const audioChunks: Uint8Array[] = result.audioChunks;
          const cost = estimateLiveCost(result.usage, result.durationSeconds, scriptLength(segments.join("")), segments.length);
          const metadata = {
            type: "done", bytes: result.bytes + 44, transcripts: result.transcripts,
            segmentSeconds: result.segmentSeconds, durationSeconds: result.durationSeconds,
            firstAudioMs: result.firstAudioMs === null ? null : connectedAt - started + result.firstAudioMs,
            elapsedMs: Date.now() - started, model, voice, thinkingLevel, cost,
          };
          // The audio is emitted only after every turn validated. pull() sends
          // one bounded piece at a time so slow clients cannot queue a full WAV.
          frames = (function* () {
            let offset = 0;
            for (const chunk of audioChunks) {
              for (let index = 0; index < chunk.length; index += 48_000) {
                const part = chunk.subarray(index, index + 48_000);
                yield { type: "wav", offset, data: Buffer.from(part).toString("base64") };
                offset += part.length;
              }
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
  const blocked = guardLiveRequest(request);
  if (blocked) return blocked;
  const path = new URL(request.url).pathname;
  if (path !== LIVE_PATH + "/generate" && path !== LIVE_PATH + "/probe") {
    return problem(404, "NOT_FOUND", "Gemini 4 Live 接口不存在。");
  }
  const apiKey = env.GEMINI_API_KEY?.trim();
  if (apiKey && /[^\x21-\x7e]/u.test(apiKey)) {
    return problem(503, "GEMINI_KEY_FORMAT", "Gemini API Key 包含空白或无效字符。");
  }
  if (!apiKey) return problem(503, "GEMINI_KEY_MISSING", "此环境未绑定 GEMINI_API_KEY。");

  let voice: string;
  let model: string;
  let thinkingLevel: string;
  let segments: string[] = [];
  const probe = path === LIVE_PATH + "/probe";
  try {
    const body = await readBody(request);
    if (body.model !== undefined && (typeof body.model !== "string" || !isLiveModel(body.model))) {
      throw new LiveError("INVALID_MODEL", "请选择 Gemini 4 Live 或 Gemini Live 1。");
    }
    model = typeof body.model === "string" ? body.model : LIVE_MODEL;
    voice = typeof body.voice === "string" ? body.voice : voicesForModel(model)[0].id;
    thinkingLevel = normalizeLiveThinkingLevel(body.thinkingLevel);
    setup(voice, model, { thinkingLevel });
    if (!probe) {
      if (typeof body.text !== "string") throw new LiveError("INVALID_TEXT", "请输入哈萨克语稿件。");
      segments = prepareLiveSegments(body.text, body.mode, body.segments, model);
    }
  } catch (error) {
    return Response.json(safeError(error), { status: 400, headers: responseHeaders });
  }

  if (request.signal.aborted) return problem(499, "CANCELLED", "请求已取消。");
  const attempt = await reserve(storage, probe, model).catch(() => null);
  if (!attempt) return problem(503, "BUDGET_UNAVAILABLE", "无法确认 Gemini 4 Live 生成额度。");
  if (attempt.error) return attempt.error;

  if (probe) {
    try { return await probeLive(apiKey, model, voice, thinkingLevel, request.signal); }
    finally { try { await release(storage, attempt.id); } catch { /* Lease expires automatically. */ } }
  }
  return streamLive(request, apiKey, model, voice, thinkingLevel, segments, storage, attempt.id);
}
