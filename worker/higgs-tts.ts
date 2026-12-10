import { createHash, timingSafeEqual } from "node:crypto";
export type HiggsEnv = { BOSON_API_KEY?: string; KZ?: string; HIGGS_ACCESS_PIN?: string; GEMINI4_LIVE_ACCESS_TOKEN?: string; ELEVENLABS_ACCESS_PIN?: string };
const MODEL = "higgs-tts-3.1";
const MAX_TEXT = 6000;
const MAX_BODY = 3_000_000;
const BASE = "https://api.boson.ai/v1/audio";
const HEADERS = { "Cache-Control": "no-store, no-transform", "X-Content-Type-Options": "nosniff" };
const json = (data: object, status = 200) => Response.json(data, { status, headers: HEADERS });
function key(env: HiggsEnv) { return env.BOSON_API_KEY?.trim() || env.KZ?.trim(); }
function access(env: HiggsEnv) { return [env.HIGGS_ACCESS_PIN, env.GEMINI4_LIVE_ACCESS_TOKEN, env.ELEVENLABS_ACCESS_PIN].map(x => x?.trim()).find(x => x && x.length >= 12); }
export function higgsStatus(env: HiggsEnv) { return json({ model: MODEL, configured: Boolean(key(env)), accessConfigured: Boolean(access(env)), maxCharacters: MAX_TEXT }); }
function guard(request: Request, env: HiggsEnv) {
  if (!key(env) || !access(env)) return json({ error: "Higgs 密钥或私人访问密码未配置（至少12字符）。" }, 503);
  const origin = request.headers.get("Origin");
  if (origin && origin !== new URL(request.url).origin) return json({ error: "仅允许本站调用。" }, 403);
  const auth = request.headers.get("Authorization") ?? "";
  const hash = (s: string) => createHash("sha256").update(s).digest();
  if (auth.length > 512 || !timingSafeEqual(hash(auth), hash("Bearer " + access(env)))) return json({ error: "私人访问密码不正确。" }, 401);
  return null;
}
async function readBody(request: Request): Promise<Record<string, unknown>> {
  if (request.headers.get("Content-Type")?.split(";")[0].trim() !== "application/json" || !request.body) throw new Error("invalid");
  const reader = request.body.getReader(); const decoder = new TextDecoder("utf-8", { fatal: true });
  let body = "", size = 0;
  try { while (true) { const chunk = await reader.read(); if (chunk.done) break; size += chunk.value.byteLength; if (size > MAX_BODY) { await reader.cancel(); throw new Error("limit"); } body += decoder.decode(chunk.value, { stream: true }); }
    const result: unknown = JSON.parse(body + decoder.decode()); if (!result || typeof result !== "object" || Array.isArray(result)) throw new Error("invalid"); return result as Record<string, unknown>;
  } finally { reader.releaseLock(); }
}
const presets = new Set(["adam","alex","erik","jonah","murdock","ruskin","lindsey","louise","mary","becky","celine"]);
export function speechPayload(data: Record<string, unknown>) {
  const input = typeof data.text === "string" ? data.text.trim() : "";
  if (!input || Array.from(input).length > MAX_TEXT || !/[\p{L}\p{N}]/u.test(input)) throw new Error("请输入1–6000字符的正文。");
  const voice = typeof data.voice === "string" ? data.voice.trim() : "";
  if (!presets.has(voice) && !/^voice_[a-f0-9]{64}$/i.test(voice)) throw new Error("请选择官方音色或输入有效 Voice ID。");
  const speed = data.speed === "slow" ? "<|prosody:speed_slow|>" : data.speed === "fast" ? "<|prosody:speed_fast|>" : "";
  const emotion = data.emotion === "determination" ? "<|emotion:determination|>" : data.emotion === "contentment" ? "<|emotion:contentment|>" : "";
  const expressive = data.expressive === "high" ? "<|prosody:expressive_high|>" : data.expressive === "low" ? "<|prosody:expressive_low|>" : "";
  const text = data.paragraphPause === true ? input.replace(/\n\s*\n/g, "\n<|prosody:pause|>\n") : input;
  return { model: MODEL, input: emotion + speed + expressive + text, voice, ...(data.autoLanguage === true ? {} : { language: "kaz" }), normalize: data.normalize === true, stream: true, response_format: "pcm", timestamps: false };
}
export async function handleHiggs(request: Request, env: HiggsEnv, fetcher: typeof fetch = fetch) {
  if (request.method !== "POST") return json({ error: "请使用 POST。" }, 405);
  const blocked = guard(request, env); if (blocked) return blocked;
  let data: Record<string, unknown>; try { data = await readBody(request); } catch { return json({ error: "请求格式错误或过大。" }, 400); }
  const path = new URL(request.url).pathname;
  let payload: object; let endpoint: string;
  if (path === "/api/higgs-tts") { try { payload = speechPayload(data); } catch (e) { return json({ error: (e as Error).message }, 400); } endpoint = "/speech"; }
  else if (path === "/api/higgs-voice") {
    const audio = typeof data.refAudio === "string" ? data.refAudio : "";
    const transcript = typeof data.refText === "string" ? data.refText.trim() : "";
    const title = typeof data.title === "string" ? data.title.trim().slice(0,100) : "Kazakh news";
    if (data.consent !== true || !transcript || transcript.length > 2000 || audio.length > 2_800_000 || !/^data:audio\/(?:wav|wave|x-wav|mpeg|mp3|flac|aac|ogg|opus|mp4|x-m4a);base64,[A-Za-z0-9+/]+={0,2}$/.test(audio)) return json({ error: "需要已获授权的参考音频（最多2MB）和准确文字。" }, 400);
    payload = { ref_audio: audio, ref_text: transcript, title }; endpoint = "/voices";
  } else return json({ error: "未知接口。" }, 404);
  try {
    const upstream = await fetcher(BASE + endpoint, { method: "POST", headers: { Authorization: "Bearer " + key(env), "Content-Type": "application/json" }, body: JSON.stringify(payload), signal: request.signal, redirect: "error" });
    if (!upstream.ok) { await upstream.body?.cancel(); return json({ error: "Boson API HTTP " + upstream.status + "；请检查额度、音色或参数。", upstreamStatus: upstream.status }, 502); }
    if (endpoint === "/voices") { const result = await upstream.json() as { voice_id?: string }; if (!result.voice_id || !/^voice_[a-f0-9]{64}$/i.test(result.voice_id)) return json({ error: "未收到有效 Voice ID。" }, 502); return json({ voiceId: result.voice_id }); }
    if (!upstream.body || /json|text\/html/i.test(upstream.headers.get("Content-Type") || "")) return json({ error: "未收到 PCM 音频。" }, 502);
    return new Response(upstream.body, { headers: { ...HEADERS, "Content-Type": "application/octet-stream", "X-Higgs-Sample-Rate": "24000", "X-Higgs-Model": MODEL } });
  } catch { return json({ error: "Boson API 连接中断或失败。不会自动重试。" }, 502); }
}
