const HOST = "https://manifestro-caesura.hf.space";
const SPEAK = HOST + "/gradio_api/call/speak";
const headers = { "Cache-Control": "no-store" };
export const fail = (error: string, status = 502) => Response.json({ error }, { status, headers });

export async function bounded(message: Request | Response, max: number) {
  const reader = message.body?.getReader();
  if (!reader || Number(message.headers.get("Content-Length")) > max) throw new Error("size");
  const chunks: Uint8Array[] = [];
  let size = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > max) {
      await reader.cancel();
      throw new Error("size");
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(size);
  let at = 0;
  for (const chunk of chunks) { bytes.set(chunk, at); at += chunk.length; }
  return bytes;
}

// Anonymous calls run in the Worker. Personal calls run in the browser only.
export async function synthesizeCaesura(data: unknown[], signal: AbortSignal, token?: string) {
  const decoder = new TextDecoder();
  const auth: Record<string, string> = token ? { Authorization: "Bearer " + token } : {};
  if (signal.aborted) return fail("已停止。", 499);
  const controller = new AbortController();
  const stop = () => controller.abort();
  const timer = setTimeout(stop, 150000);
  signal.addEventListener("abort", stop, { once: true });
  const remote = (url: string, init?: RequestInit) =>
    fetch(url, { ...init, redirect: "manual", signal: controller.signal,
      ...(token ? { credentials: "omit", cache: "no-store", referrerPolicy: "no-referrer" } : {}) });
  const busy = () => fail(token ? "个人额度不足或队列繁忙，请刷新额度后继续。" : "Caesura 共享额度不足或队列繁忙，请稍后继续。", 429);
  const denied = () => fail("Hugging Face 拒绝了访问，请断开后重新连接有效的 Token。", 401);
  try {
    const submit = await remote(SPEAK, {
      method: "POST", headers: { ...auth, "Content-Type": "application/json" }, body: JSON.stringify({ data }),
    });
    if (token && (submit.status === 401 || submit.status === 403)) return denied();
    if (submit.status === 429 || submit.status === 503) return busy();
    if (!submit.ok) return fail("Caesura 暂时无法接收稿件，请稍后再试。");
    const { event_id: id } = JSON.parse(decoder.decode(await bounded(submit, 4096)));
    if (typeof id !== "string" || !/^[a-f0-9]{32}$/.test(id)) return fail("Caesura 未返回有效任务编号。");
    const events = await remote(SPEAK + "/" + id, { headers: { ...auth, Accept: "text/event-stream" } });
    if (token && (events.status === 401 || events.status === 403)) return denied();
    if (events.status === 429) return busy();
    if (!events.ok) return fail("无法读取 Caesura 任务进度。");
    const stream = decoder.decode(await bounded(events, 65536)).replace(/\r\n/g, "\n");
    if (/^event: error/m.test(stream)) {
      if (/quota|queue is full|rate limit/i.test(stream)) return busy();
      return fail("共享推理任务未能完成，请稍后重试本段。", 503);
    }
    const result = stream.match(/^event: complete\ndata: (.+)$/m);
    if (!result) return fail("Caesura 任务中断，请重试本段。");
    const path = JSON.parse(result[1])?.[0]?.path;
    if (typeof path !== "string" || !/^\/tmp\/gradio\/[a-f0-9]{64}\/audio\.wav$/.test(path)) {
      return fail("Caesura 返回了无效的音频路径。");
    }
    const file = await remote(HOST + "/gradio_api/file=" + path);
    if (!file.ok) return fail("Caesura 音频下载失败。");
    const wav = await bounded(file, 6 * 1024 * 1024);
    if (wav.length < 44 || decoder.decode(wav.subarray(0, 4)) !== "RIFF" ||
        decoder.decode(wav.subarray(8, 12)) !== "WAVE" || new DataView(wav.buffer).getUint32(4, true) + 8 !== wav.length) {
      return fail("Caesura 音频不完整，请重试本段。");
    }
    return new Response(wav, { headers: { ...headers, "Content-Type": "audio/wav" } });
  } catch {
    return controller.signal.aborted ? fail("本段等待超时，请稍后继续。", 504) : fail("Caesura 连接中断或响应异常，请稍后继续。");
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", stop);
  }
}
