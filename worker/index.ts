/** Cloudflare Worker entry point for the Kazakh broadcast site. */
import handler from "vinext/server/app-router-entry";
import { higgsStatus, handleHiggs, type HiggsEnv } from "./higgs-tts";
import { fishStatus, handleFishTest } from "./fish-test";
import { independentFishStatus, handleIndependentFishTest } from "./fish-independent-test";
import { LIVE_PATH } from "../app/lib/gemini4-live-protocol.mjs";
import { guardLiveRequest, liveStatus, type GeminiLiveEnv } from "./gemini4-live";
import { CAESURA_PATH } from "../app/lib/caesura";
import { handleCaesura } from "./caesura";
import { handleOmniLab } from "./omnivoice-lab";
import { OMNI_LAB_PATH, OMNI_STUDIO_PATH } from "../app/lib/omnivoice-lab";
export { M3RegionalSession } from "./m3-regional-session";

type M3Namespace = {
  jurisdiction(region: "eu"): {
    newUniqueId(): unknown;
    idFromName(name: string): unknown;
    get(id: unknown): { fetch(request: Request): Promise<Response> };
  };
};

function withM2IsolationHeaders(response: Response) {
  const headers = new Headers(response.headers);
  // M2 Turbo V6: SharedArrayBuffer/WASM multi-threading requires a
  // cross-origin-isolated document. All Piper/ONNX/model assets are proxied
  // through this same Worker, so require-corp is safe for the app shell.
  headers.set("Cross-Origin-Opener-Policy", "same-origin");
  headers.set("Cross-Origin-Embedder-Policy", "require-corp");
  headers.set("Cross-Origin-Resource-Policy", "same-origin");
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

export default {
  async fetch(request: Request, env: Parameters<typeof handler.fetch>[1], ctx: Parameters<typeof handler.fetch>[2]) {
    const url = new URL(request.url);
    if (url.pathname === CAESURA_PATH) return withM2IsolationHeaders(await handleCaesura(request));
    if (url.pathname === "/api/higgs-status" && request.method === "GET") return withM2IsolationHeaders(higgsStatus(env as unknown as HiggsEnv));
    if (url.pathname === "/api/higgs-tts" || url.pathname === "/api/higgs-voice") return withM2IsolationHeaders(await handleHiggs(request, env as unknown as HiggsEnv));
    if (url.pathname === OMNI_LAB_PATH || url.pathname === OMNI_STUDIO_PATH) {
      return withM2IsolationHeaders(await handleOmniLab(request, env, url.pathname === OMNI_STUDIO_PATH));
    }
    if (url.pathname === "/api/fish-independent-status" && request.method === "GET") return withM2IsolationHeaders(independentFishStatus(env));
    if (url.pathname === "/api/fish-independent-test" && request.method === "POST") return withM2IsolationHeaders(await handleIndependentFishTest(request, env));
    if (url.pathname === "/api/fish-s21-status" && request.method === "GET") return withM2IsolationHeaders(fishStatus(env));
    if (url.pathname === "/api/fish-s21-test" && request.method === "POST") return withM2IsolationHeaders(await handleFishTest(request, env));
    if (url.pathname.startsWith(LIVE_PATH + "/")) {
      const liveEnv = (env ?? {}) as GeminiLiveEnv;
      if (url.pathname === LIVE_PATH + "/status" && request.method === "GET") {
        return withM2IsolationHeaders(liveStatus(liveEnv));
      }
      if (url.pathname !== LIVE_PATH + "/probe" && url.pathname !== LIVE_PATH + "/generate") {
        return withM2IsolationHeaders(new Response("Not found", { status: 404 }));
      }
      const blocked = guardLiveRequest(request);
      if (blocked) return withM2IsolationHeaders(blocked);
      const namespace = (env as { M3_SESSIONS?: M3Namespace }).M3_SESSIONS;
      if (!namespace) return withM2IsolationHeaders(Response.json({ error: "Gemini 4 Live 的 EU 区域绑定缺失。", code: "REGIONAL_BINDING_MISSING" }, { status: 503 }));
      const regional = namespace.jurisdiction("eu");
      return withM2IsolationHeaders(await regional.get(regional.idFromName("gemini4-live-budget-v1")).fetch(request));
    }
    const m3Generation = (url.pathname === "/api/gemini-tts" || url.pathname === "/api/gemini-tts-live") && request.method === "POST";
    if (m3Generation || (url.pathname === "/api/gemini-status" && request.method === "GET")) {
      const namespace = (env as { M3_SESSIONS?: M3Namespace }).M3_SESSIONS;
      if (!namespace) return withM2IsolationHeaders(Response.json({ error: "M3 服务端部署尚未就绪。", code: "M3_REGIONAL_BINDING_MISSING" }, { status: 503 }));
      const regional = namespace.jurisdiction("eu");
      const id = url.pathname === "/api/gemini-status" ? regional.idFromName("m3-status-v5") : regional.newUniqueId();
      return withM2IsolationHeaders(await regional.get(id).fetch(request));
    }
    const response = await handler.fetch(request, env, ctx);
    return withM2IsolationHeaders(response);
  },
};
