import { LiveError, LIVE_MODEL, liveLimits, SAMPLE_RATE } from "./gemini4-live-protocol.mjs";

/**
 * @typedef {{ type: "done", bytes: number, transcripts: string[], segmentSeconds: number[],
 *   elapsedMs: number, firstAudioMs: number | null, durationSeconds: number, model: string, voice: string, thinkingLevel?: string,
 *   cost: { usd: number, basis: "google-usage" | "duration-estimate" } }} LiveDone
 * @typedef {{ type: string, segment?: number, total?: number, seconds?: number, elapsedMs?: number }} LiveProgress
 */

/**
 * @param {Response} response
 * @param {(event: LiveProgress) => void} [onEvent]
 * @param {string} [model]
 * @returns {Promise<{audio: Uint8Array<ArrayBuffer>, metadata: LiveDone}>}
 */
export async function readLiveStream(response, onEvent = () => {}, model = LIVE_MODEL) {
  if (!response.ok) {
    const body = await response.json().catch(() => null);
    throw new LiveError(body?.code ?? "HTTP_ERROR", body?.error ?? "请求实验服务器失败。", { ...body?.details, httpStatus: response.status });
  }
  if (!response.body || !response.headers.get("Content-Type")?.startsWith("application/x-ndjson")) {
    throw new LiveError("STREAM_MISSING", "实验服务器未返回音频数据流。");
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  const chunks = [];
  let bytes = 0;
  let pending = "";
  /** @type {LiveDone | null} */
  let metadata = null;
  let eof = false;

  function handleLine(line) {
    if (!line.trim()) return;
    if (metadata) throw new LiveError("STREAM_INTEGRITY", "音频完成后出现了额外消息。");
    const event = JSON.parse(line);
    if (event.type === "error") throw new LiveError(event.code, event.error, event.details);
    if (event.type === "wav") {
      if (event.offset !== bytes || typeof event.data !== "string" || event.data.length > 64_000) {
        throw new LiveError("STREAM_INTEGRITY", "音频分片出现缺失、重复或顺序错误。");
      }
      const chunk = Uint8Array.from(atob(event.data), value => value.charCodeAt(0));
      bytes += chunk.byteLength;
      if (!chunk.byteLength || bytes > liveLimits(model).maxPcmBytes + 44) {
        throw new LiveError("STREAM_INTEGRITY", "音频分片超出接收上限。");
      }
      chunks.push(chunk);
      return;
    }
    if (event.type === "done") {
      if (event.bytes !== bytes || bytes <= 44 ||
          !Array.isArray(event.transcripts) || !event.transcripts.every(value => typeof value === "string") ||
          !Array.isArray(event.segmentSeconds) || event.segmentSeconds.length !== event.transcripts.length ||
          !event.segmentSeconds.length || !event.segmentSeconds.every(value => Number.isFinite(value) && value > 0) ||
          !Number.isFinite(event.durationSeconds) || !Number.isFinite(event.elapsedMs) ||
          !Number.isFinite(event.cost?.usd)) {
        throw new LiveError("STREAM_INTEGRITY", "最终音频长度或转录信息与接收结果不一致。");
      }
      const segmentDuration = event.segmentSeconds.reduce((sum, seconds) => sum + seconds, 0);
      if (Math.abs(segmentDuration - event.durationSeconds) > 1 / SAMPLE_RATE) {
        throw new LiveError("STREAM_INTEGRITY", "各段音频时长与整篇时长不一致。");
      }
      metadata = event;
    }
    onEvent(event);
  }

  try {
    for (;;) {
      const result = await reader.read();
      if (result.done) {
        pending += decoder.decode();
        if (pending.trim()) handleLine(pending);
        eof = true;
        break;
      }
      pending += decoder.decode(result.value, { stream: true });
      let end;
      while ((end = pending.indexOf("\n")) >= 0) {
        if (end > 150_000) throw new LiveError("STREAM_INTEGRITY", "数据流单条消息超出接收上限。");
        handleLine(pending.slice(0, end));
        pending = pending.slice(end + 1);
      }
      if (pending.length > 150_000) throw new LiveError("STREAM_INTEGRITY", "数据流单条消息超出接收上限。");
    }
  } catch (error) {
    if (error instanceof LiveError || error?.name === "AbortError") throw error;
    throw new LiveError("STREAM_INTEGRITY", "读取音频数据流失败。");
  } finally {
    if (!eof) await reader.cancel().catch(() => {});
    reader.releaseLock();
  }

  if (!metadata) throw new LiveError("STREAM_INCOMPLETE", "音频流提前关闭。");
  const audio = new Uint8Array(bytes);
  let offset = 0;
  for (const chunk of chunks) {
    audio.set(chunk, offset);
    offset += chunk.byteLength;
  }
  const view = new DataView(audio.buffer);
  if (view.getUint32(0) !== 0x52494646 || view.getUint32(8) !== 0x57415645 ||
      view.getUint32(4, true) !== bytes - 8 || view.getUint32(24, true) !== SAMPLE_RATE ||
      view.getUint32(40, true) !== bytes - 44) {
    throw new LiveError("STREAM_INTEGRITY", "收到的 WAV 文件头与音频长度不一致。");
  }
  return { audio, metadata };
}
