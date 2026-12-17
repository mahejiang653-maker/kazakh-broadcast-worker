import {
  LiveError, LIVE_MODEL, liveLimits, DEFAULT_LIVE_THINKING_LEVEL, normalizeLiveThinkingLevel,
  PCM_BYTES_PER_SECOND, scriptLength, setup, turn, wav, wavHeader,
} from "./gemini4-live-protocol.mjs";

export const LIVE_UPGRADE_URL = "https://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent";
export const SETUP_TIMEOUT_MS = 15_000;
export const SESSION_TIMEOUT_MS = 550_000;
const IDLE_TIMEOUT_MS = 40_000;
const MAX_FRAME_CHARS = 2_000_000;

function providerDetail(value, apiKey = "") {
  if (typeof value !== "string") return undefined;
  return (apiKey ? value.replaceAll(apiKey, "[redacted]") : value).slice(0, 700)
    .replace(/AIza[0-9A-Za-z_-]{15,}/g, "[redacted]")
    .replace(/(?:https?|wss):[^\s]+/gi, "[URL]")
    .replace(/(?:api[_ -]?key|authorization|access[_ -]?token)\s*[:=]\s*[^\s,;]+/gi, "[redacted]")
    .replace(/[\x00-\x1F\x7F]+/g, " ").trim().slice(0, 320) || undefined;
}

export function describeLiveTransportError(error, apiKey) {
  const name = typeof error?.name === "string" && /^[A-Za-z]+Error$/.test(error.name) ? error.name : "Error";
  const cause = error?.cause;
  const networkCode = typeof cause?.code === "string" && /^[A-Z0-9_]+$/.test(cause.code) ? cause.code : undefined;
  const providerReason = providerDetail([error?.message, cause?.message].filter(value => typeof value === "string").join(" | "), apiKey);
  return { errorName: name, ...(networkCode && { networkCode }), ...(providerReason && { providerReason }) };
}

export async function connectLive(apiKey, signal, fetchImpl = fetch) {
  const timer = new AbortController();
  const timeout = setTimeout(() => timer.abort(), SETUP_TIMEOUT_MS);
  const signals = signal ? [signal, timer.signal] : [timer.signal];
  try {
    const response = await fetchImpl(LIVE_UPGRADE_URL, {
      headers: { Upgrade: "websocket", "x-goog-api-key": apiKey },
      redirect: "manual",
      signal: AbortSignal.any(signals),
    });
    if (response.status !== 101 || !("webSocket" in response) || !response.webSocket) {
      let reason;
      if (response.headers?.get("Content-Type")?.includes("application/json")) {
        const error = await response.json().catch(() => null);
        reason = providerDetail(error?.error?.message, apiKey);
      } else {
        await response.body?.cancel().catch(() => {});
      }
      throw new LiveError("UPGRADE_REJECTED", "Google 拒绝了 WebSocket 握手。", {
        httpStatus: response.status, ...(reason && { providerReason: reason }),
      });
    }
    return response.webSocket;
  } catch (error) {
    if (error instanceof LiveError) throw error;
    if (signal?.aborted) throw new LiveError("CANCELLED", "WebSocket 连接已取消。");
    if (timer.signal.aborted) throw new LiveError("UPGRADE_TIMEOUT", "连接 Google WebSocket 超时。");
    throw new LiveError("UPGRADE_FAILED", "无法连接 Google WebSocket。", describeLiveTransportError(error, apiKey));
  } finally {
    clearTimeout(timeout);
  }
}

function readAudio(part) {
  const data = part.inlineData;
  if (!data) return null;
  const [type, ...parameters] = (data.mimeType ?? "").toLowerCase().split(";").map(value => value.trim());
  const metadata = new Map(parameters.map(parameter => parameter.split("=").map(value => value.trim())));
  if (type !== "audio/pcm" || (metadata.get("rate") ?? "24000") !== "24000" ||
      (metadata.get("channels") ?? "1") !== "1" || !data.data) {
    throw new LiveError("UNEXPECTED_AUDIO_FORMAT", "Google 返回的音频格式不是 24 kHz 单声道 PCM。");
  }
  try {
    return Uint8Array.from(atob(data.data), byte => byte.charCodeAt(0));
  } catch {
    throw new LiveError("INVALID_AUDIO_DATA", "Google 返回的音频分片无法解码。");
  }
}

/**
 * Run text turns sequentially on one socket. With no turns this performs only
 * the setup exchange, so it can check model access before enabling synthesis.
 */
export function collectLive(socket, texts, voice, options = {}) {
  const {
    model = LIVE_MODEL, thinkingLevel = DEFAULT_LIVE_THINKING_LEVEL, signal, onEvent = () => {},
    timeoutMs = liveLimits(model).sessionTimeoutMs, idleTimeoutMs = thinkingLevel === DEFAULT_LIVE_THINKING_LEVEL ? IDLE_TIMEOUT_MS : 120_000,
    setupTimeoutMs = SETUP_TIMEOUT_MS, maxPcmBytes = liveLimits(model).maxPcmBytes,
    chunkedAudio = false,
  } = typeof options === "number" ? { timeoutMs: options } : options;
  const limits = liveLimits(model);
  const level = normalizeLiveThinkingLevel(thinkingLevel);
  const backgroundThinking = level !== DEFAULT_LIVE_THINKING_LEVEL;
  if (!Array.isArray(texts) || texts.length > limits.maxSegments ||
      texts.some(text => typeof text !== "string") ||
      texts.reduce((sum, text) => sum + scriptLength(text), 0) > limits.maxCharacters) {
    throw new LiveError("INVALID_TEXT", "稿件超出实验版长度或段数限制。");
  }
  const turns = texts.map(text => turn(text, model));
  const initial = setup(voice, model, { probe: !turns.length, thinkingLevel: level });
  const started = performance.now();

  return new Promise((resolve, reject) => {
    const chunks = [];
    const transcripts = [];
    const usage = [];
    const segmentSeconds = [];
    let segment = -1;
    let bytes = 0;
    let segmentOffset = 0;
    let transcriptParts = [];
    let transcriptLength = 0;
    let segmentUsage = null;
    let done = false;
    let draining = false;
    let firstAudioMs = null;
    let lastProgress = 0;
    let idleTimer;
    let queue = Promise.resolve();

    const hardTimer = setTimeout(() => fail("SESSION_TIMEOUT", "生成超过会话时限。"), timeoutMs);
    const setupTimer = setTimeout(() => fail("SETUP_TIMEOUT", "Google 未确认会话配置。"), setupTimeoutMs);
    function fail(code, message, details = {}) {
      finish(new LiveError(code, message, { segment: segment + 1, ...details }));
    }

    function finish(error) {
      if (done) return;
      done = true;
      clearTimeout(hardTimer);
      clearTimeout(setupTimer);
      clearTimeout(idleTimer);
      signal?.removeEventListener("abort", abort);
      for (const [name, listener] of Object.entries(listeners)) socket.removeEventListener(name, listener);
      try { socket.close(1000); } catch { /* The upstream may already have closed. */ }
      if (error) {
        reject(error);
        return;
      }
      try {
        let audio = null;
        const audioChunks = chunkedAudio && bytes ? [wavHeader(bytes, model), ...chunks] : null;
        if (bytes && !chunkedAudio) {
          const pcm = new Uint8Array(bytes);
          let offset = 0;
          for (const chunk of chunks) {
            pcm.set(chunk, offset);
            offset += chunk.length;
          }
          audio = wav(pcm, model);
        }
        resolve({
          audio, audioChunks, transcripts, usage, segmentSeconds, bytes, firstAudioMs,
          durationSeconds: bytes / PCM_BYTES_PER_SECOND,
          elapsedMs: Math.round(performance.now() - started),
          setupComplete: true,
        });
      } catch (error) {
        reject(error);
      }
    }

    function resetIdleTimer() {
      clearTimeout(idleTimer);
      idleTimer = setTimeout(() => fail("SEGMENT_IDLE_TIMEOUT", "这一段的音频流长时间没有进展。"), idleTimeoutMs);
    }

    function sendNext() {
      segment += 1;
      if (segment === turns.length) {
        finish();
        return;
      }
      if (draining) {
        fail("GO_AWAY", "Google 连接即将结束，剩余段落未发送。");
        return;
      }
      segmentOffset = bytes;
      transcriptParts = [];
      transcriptLength = 0;
      segmentUsage = null;
      resetIdleTimer();
      onEvent({ type: "segment", segment: segment + 1, total: turns.length });
      socket.send(JSON.stringify(turns[segment]));
    }

    async function receive(event) {
      if (done) return;
      const data = event.data;
      if ((data?.size ?? data?.byteLength ?? data?.length ?? 0) > MAX_FRAME_CHARS) {
        fail("FRAME_LIMIT", "Google 的单个消息超出接收上限。");
        return;
      }
      const raw = typeof data === "string" ? data : new TextDecoder().decode(
        data instanceof Blob ? await data.arrayBuffer() : data,
      );
      if (done) return;
      let message;
      try { message = JSON.parse(raw); } catch {
        fail("INVALID_MESSAGE", "Google 返回了无法解析的 WebSocket 消息。");
        return;
      }
      if (!message || typeof message !== "object" || Array.isArray(message)) {
        fail("INVALID_MESSAGE", "Google 返回了无法识别的 WebSocket 消息。");
        return;
      }
      if (message.error) {
        const status = message.error.code;
        fail("UPSTREAM_ERROR", "Google 拒绝了当前会话或生成请求。",
          { ...(Number.isInteger(status) && { googleCode: status }), providerReason: providerDetail(message.error.message) });
        return;
      }
      if (message.goAway) {
        draining = true;
        if (segment < 0) fail("GO_AWAY", "Google 在确认会话前发出了关闭通知。");
        return;
      }
      if (message.setupComplete) {
        if (segment !== -1) {
          fail("DUPLICATE_SETUP", "WebSocket 收到了重复的会话确认。");
          return;
        }
        clearTimeout(setupTimer);
        onEvent({ type: "connected" });
        sendNext();
        return;
      }

      if (message.usageMetadata && segment >= 0) {
        segmentUsage = { ...segmentUsage, ...message.usageMetadata };
      }
      const content = message.serverContent;
      if (!content) return;
      if (segment < 0 || content.interrupted || content.waitingForInput) {
        fail("INTERRUPTED_TURN", "Google 中断了朗读或等待了额外输入。");
        return;
      }
      for (const part of content.modelTurn?.parts ?? []) {
        if (part.thought === true) continue;
        const chunk = readAudio(part);
        if (!chunk) continue;
        bytes += chunk.length;
        if (bytes > maxPcmBytes) {
          fail("AUDIO_LIMIT", "音频超过本次试验的时长上限。");
          return;
        }
        chunks.push(chunk);
        resetIdleTimer();
        const now = Math.round(performance.now() - started);
        if (firstAudioMs === null || now - lastProgress >= 750) {
          firstAudioMs ??= now;
          lastProgress = now;
          onEvent({ type: "receiving", segment: segment + 1, total: turns.length, seconds: bytes / PCM_BYTES_PER_SECOND });
        }
      }
      // Transcription is an independent event stream; consume it before any
      // interaction-status branch, including the final IDLE event.
      const transcriptionText = content.outputTranscription?.text;
      if (typeof transcriptionText === "string" && transcriptionText.length) {
        transcriptParts.push(transcriptionText);
        transcriptLength += transcriptionText.length;
        resetIdleTimer();
      }
      if (transcriptLength > 2 * limits.maxCharacters) {
        fail("TRANSCRIPT_LIMIT", "转录超出了本次实验的长度限制。");
        return;
      }
      if (content.interactionStatus === "IN_PROGRESS") {
        resetIdleTimer();
        return;
      }
      // Background reasoning may complete an intermediate utterance before the
      // request is finished; only IDLE marks the end of a thinking turn.
      if (backgroundThinking) {
        if (content.interactionStatus !== "IDLE") return;
      } else if (!content.turnComplete && content.interactionStatus !== "IDLE") {
        return;
      }
      const segmentBytes = bytes - segmentOffset;
      if (!segmentBytes || segmentBytes % 2) {
        fail("INCOMPLETE_AUDIO", "该段未收到完整的 PCM 音频。");
        return;
      }
      transcripts.push(transcriptParts.join(""));
      usage.push(segmentUsage);
      segmentSeconds.push(segmentBytes / PCM_BYTES_PER_SECOND);
      sendNext();
    }

    function abort() { fail("CANCELLED", "生成已取消。"); }
    function append(action) {
      queue = queue.then(action).catch(error => {
        if (error instanceof LiveError) fail(error.code, error.message, error.details);
        else fail("LIVE_PROTOCOL_ERROR", "处理 Google Live 会话失败。");
      });
    }
    const listeners = {
      message: event => append(() => receive(event)),
      error: () => append(() => fail("WEBSOCKET_ERROR", "WebSocket 发生网络错误。")),
      close: event => append(() => fail("PREMATURE_CLOSE", "Google 在音频完成前关闭了连接。", { closeCode: event.code, providerReason: providerDetail(event.reason) })),
    };
    for (const [name, listener] of Object.entries(listeners)) socket.addEventListener(name, listener);
    signal?.addEventListener("abort", abort, { once: true });
    if (signal?.aborted) {
      abort();
      return;
    }
    try {
      socket.accept?.();
      if (socket.readyState !== undefined && socket.readyState !== 1) {
        fail("WEBSOCKET_NOT_OPEN", "WebSocket 未进入已连接状态。");
        return;
      }
      socket.send(JSON.stringify(initial));
    } catch {
      fail("SETUP_SEND_FAILED", "无法发送 WebSocket 会话配置。");
    }
  });
}
