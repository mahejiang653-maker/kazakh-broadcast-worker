// Read-only discovery and optional setup handshake. No text is sent to Live.
import { once } from "node:events";
import { WebSocket } from "ws";
import { collectLive, LIVE_UPGRADE_URL } from "./gemini4-live-session.mjs";

const key = process.env.GEMINI_API_KEY?.trim();
if (!key) {
  console.error(JSON.stringify({ discovery: "key_missing", setupComplete: null, audioAccessVerified: false }));
  process.exit(2);
}

const models = [];
let discovery = { httpStatus: null, matches: [] };
let setupComplete = null;
let closeCode = null;
try {
  let pageToken;
  do {
    const url = new URL("https://generativelanguage.googleapis.com/v1beta/models");
    url.searchParams.set("pageSize", "100");
    if (pageToken) url.searchParams.set("pageToken", pageToken);
    const response = await fetch(url, {
      headers: { "x-goog-api-key": key },
      signal: AbortSignal.timeout(15_000),
      redirect: "error",
    });
    discovery.httpStatus = response.status;
    if (!response.ok) break;
    const body = await response.json();
    models.push(...(body.models ?? []));
    pageToken = body.nextPageToken;
  } while (pageToken);
  discovery.matches = models.filter(model => /^models\/gemini-4.*live/i.test(model.name ?? "")).map(model => ({
    name: model.name,
    supportedGenerationMethods: model.supportedGenerationMethods,
    inputTokenLimit: model.inputTokenLimit,
    outputTokenLimit: model.outputTokenLimit,
  }));
} catch {
  discovery = { ...discovery, networkError: true };
}

if (process.argv.includes("--setup")) {
  const websocket = new WebSocket(LIVE_UPGRADE_URL.replace(/^https:/, "wss:"), {
    headers: { "x-goog-api-key": key }, handshakeTimeout: 15_000, maxPayload: 2_000_000,
  });
  const abort = AbortSignal.timeout(16_000);
  // The transport's text is omitted because it can include request URL or headers.
  websocket.on("error", () => {});
  try {
    await once(websocket, "open", { signal: abort });
    const result = await collectLive(websocket, [], "Charon", { timeoutMs: 16_000 });
    setupComplete = result.setupComplete;
  } catch (error) {
    setupComplete = false;
    closeCode = error?.details?.closeCode ?? null;
    websocket.terminate();
  }
}
console.log(JSON.stringify({ discovery, setupComplete, closeCode, audioAccessVerified: false }, null, 2));
if (!discovery.matches.some(model => model.name === "models/gemini-4-live") || setupComplete === false) process.exitCode = 1;
