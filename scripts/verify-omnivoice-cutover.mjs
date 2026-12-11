import { randomInt } from "node:crypto";
import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";

const lock = JSON.parse(await readFile(new URL("../config/omnivoice-kazakh.json", import.meta.url), "utf8"));
const target = lock.models.kazakh;
const MAX_WAV_BYTES = 1_500_000;

async function checkWav(response) {
  if (!response.body) throw new Error("The synthesis probe returned no audio.");
  const chunks = [];
  const reader = response.body.getReader();
  let size = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > MAX_WAV_BYTES) throw new Error("The synthesis probe WAV was larger than expected.");
      chunks.push(value);
    }
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
  const data = Buffer.concat(chunks, size);
  if (data.length < 44 || data.toString("ascii", 0, 4) !== "RIFF" || data.toString("ascii", 8, 12) !== "WAVE" || data.readUInt32LE(4) !== size - 8)
    throw new Error("Invalid WAV from the synthesis probe.");
  let format = false;
  let wave;
  for (let at = 12; at + 8 <= size;) {
    const tag = data.toString("ascii", at, at + 4);
    const length = data.readUInt32LE(at + 4);
    const start = at + 8;
    const end = start + length;
    if (end > size) throw new Error("The synthesis probe WAV is truncated.");
    if (tag === "fmt " && length >= 16) {
      format = data.readUInt16LE(start) === 1 && data.readUInt16LE(start + 2) === 1 &&
        data.readUInt32LE(start + 4) === 24_000 && data.readUInt16LE(start + 14) === 16;
    }
    if (tag === "data") wave = data.subarray(start, end);
    at = end + (length % 2);
  }
  if (!format || !wave || wave.length % 2 || wave.length < 48_000) throw new Error("Expected at least one second of 24 kHz mono PCM16.");
  let active = 0;
  for (let at = 0; at < wave.length; at += 2) if (Math.abs(wave.readInt16LE(at)) > 164) active++;
  if (active < 2_400) throw new Error("The synthesis probe WAV is mostly silent.");
  return wave.length / 48_000;
}

export async function verifyOmniCutover(env = process.env, fetchImpl = fetch) {
  const token = env.OMNIVOICE_SERVICE_TOKEN?.trim();
  if (!env.OMNIVOICE_SERVICE_URL || !token) throw new Error("Existing inference service is not configured (OMNIVOICE_SERVICE_URL / OMNIVOICE_SERVICE_TOKEN).");
  const url = new URL(env.OMNIVOICE_SERVICE_URL);
  if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash)
    throw new Error("The inference service requires a clean HTTPS base URL.");
  const base = url.href.replace(/\/$/u, "");
  const headers = { Authorization: `Bearer ${token}` };
  const health = await fetchImpl(`${base}/health`, { headers, redirect: "error", signal: AbortSignal.timeout(15_000) });
  if (!health.ok) throw new Error(`Inference health check returned HTTP ${health.status}.`);
  const metadata = await health.json();
  if (metadata?.version !== lock.version || metadata?.modelRevisions?.kazakh !== target.revision)
    throw new Error("Inference service does not report the pinned OmniVoice Kazakh revision.");
  if (metadata.noncommercialConfirmed !== true || metadata.authorizationConfigured !== true)
    throw new Error("Inference service must confirm noncommercial use and require authorization.");
  const keys = ["gender", "age", "pitch", "pace", "timbre", "quality"];
  const voice = Object.fromEntries(lock.presets[0].instruct.split(", ").map((value, i) => [keys[i], value]));
  const response = await fetchImpl(`${base}/v1/synthesize`, {
    method: "POST", headers: { ...headers, "Content-Type": "application/json" }, redirect: "error", signal: AbortSignal.timeout(240_000),
    body: JSON.stringify({
      model: "kazakh", revision: target.revision, mode: "design", voice, usage: "noncommercial-research",
      text: "Сәлем тораптастар. Бүгінгі жаңалықтарға назар аударайық.",
      settings: { steps: 16, guidance: 2, speed: 1, denoise: true, seed: randomInt(2 ** 31) },
    }),
  });
  if (!response.ok) throw new Error(`Pinned-model synthesis probe returned HTTP ${response.status}.`);
  if (response.headers.get("X-Omni-Revision") !== target.revision || response.headers.get("X-Omni-Cache") !== "false")
    throw new Error("The probe did not return a fresh WAV from the pinned weights.");
  const seconds = await checkWav(response);
  return { model: target.id, revision: target.revision, seconds };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const result = await verifyOmniCutover();
    console.log(`Verified ${result.model}@${result.revision}: ${result.seconds.toFixed(2)} s of fresh audio.`);
  } catch (error) {
    console.error(`OmniVoice production switch blocked: ${error.message}`);
    process.exitCode = 1;
  }
}
