import { createHash } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { build } from "rolldown";
import { LIVE_PATH, LiveError, prepareLiveSegments, scriptLength } from "../experiments/gemini4-live-protocol.mjs";
import { readLiveStream } from "../experiments/gemini4-live-stream.mjs";

const action = process.argv[2] ?? "prepare";
const directory = resolve(process.argv[3] ?? "work/gemini4-live");
const study = "gemini4-live-kazakh-v1";
const voice = "Charon";
const model = "gemini-4-live";
const fixture = await readFile(new URL("../tests/fixtures/m3-real-13-news.txt", import.meta.url), "utf8");
const introduction = "Сәлем тораптастар, баршаңызға қайырлы таң. төменде алдыңғы жылдары әлемде болған он маңызды оқиғаға бірге назар аударайық.";
const closing = "Осымен бүгінгі кескіннің барлық мазмұны айақталды, Ертең қайта кездескенше сау-сәлемет болыңыздар, Сонімен бірге тораптастардың көптеп жолдап, тарқатып қоюын үміт етемін, сіздердің қолдауларыңыз — менің ең үлкен қозғаушы күшім.";
const manuscript = [introduction, ...fixture.trim().split(/\n\s*\n/u).slice(1, 11), closing].join("\n\n");
if (scriptLength(manuscript) < 4800 || scriptLength(manuscript) > 5000) throw new Error("Historical news transcript must contain 4800–5000 characters.");

function excerpt(size) {
  const chars = Array.from(manuscript);
  for (let start = 0; start + size < chars.length; start++) {
    if (start && (!/\s/u.test(chars[start - 1]) || /\s/u.test(chars[start]))) continue;
    if (!/\s/u.test(chars[start + size - 1]) && /\s/u.test(chars[start + size])) {
      return chars.slice(start, start + size).join("");
    }
  }
  throw new Error(`No word-aligned ${size}-character excerpt.`);
}

const standardJobs = [
  { label: "short", text: "Сәлем тораптастар, баршаңызға қайырлы таң. Бүгін Іле өңіріндегі жаңалықтарға назар аударайық.", mode: "whole" },
  { label: "500", text: excerpt(500), mode: "whole" },
  { label: "1500", text: excerpt(1500), mode: "whole" },
  { label: "3000", text: excerpt(3000), mode: "auto" },
  { label: "B-live-whole", text: manuscript, mode: "whole" },
  { label: "C-live-session", text: manuscript, mode: "auto" },
  { label: "A-m3-flash-b", text: manuscript, mode: "whole", baseline: true },
];
const profile = process.argv[4] ?? "full";
const profiles = {
  full: standardJobs,
  "short-turns": standardJobs.filter(job => ["1500", "3000"].includes(job.label)).map(job => ({ ...job, mode: "auto" })),
  "full-length-session": standardJobs.filter(job => job.label === "C-live-session"),
  "cadence-samples": standardJobs.filter(job => ["500", "1500"].includes(job.label))
    .map(job => job.label === "1500" ? { ...job, mode: "auto" } : job),
  "voice-comparison": ["Algieba", "Schedar"].map(voice => ({
    label: `1500-${voice.toLowerCase()}`, text: excerpt(1500), mode: "auto", voice,
  })),
};
if (!Object.hasOwn(profiles, profile)) throw new Error("Unknown benchmark profile.");
const jobs = profiles[profile];
const sha256 = value => createHash("sha256").update(value).digest("hex");
const specification = jobs.map(job => ({
  label: job.label, scriptSha256: sha256(job.text), characters: scriptLength(job.text),
  segments: prepareLiveSegments(job.text, job.mode).map(scriptLength),
  model: job.baseline ? "gemini-3.8-flash-tts" : model, voice: job.voice ?? voice,
  ...(job.baseline && { m3DiagnosticMode: "legacy-default", playbackSpeed: 1 }),
}));
await mkdir(directory, { recursive: true });
await writeFile(join(directory, "manuscript.txt"), manuscript + "\n");
await writeFile(join(directory, "specification.json"), JSON.stringify({ study, specification }, null, 2));

const reportPath = join(directory, "results.json");
const report = await readFile(reportPath, "utf8").then(JSON.parse, err => {
  if (err.code === "ENOENT") return { study, samples: {} };
  throw err;
});
async function record() {
  const temporary = reportPath + ".tmp";
  await writeFile(temporary, JSON.stringify(report, null, 2));
  await rename(temporary, reportPath);
}

if (action === "prepare") {
  console.log(JSON.stringify({ study, specification }, null, 2));
} else if (action === "run") {
  const origin = new URL(process.env.GEMINI4_LIVE_SITE ?? "https://kazakh-broadcast-worker-gemini4-live.mahejiang653.workers.dev");
  const expectedHost = "kazakh-broadcast-worker-gemini4-live.mahejiang653.workers.dev";
  if (origin.protocol !== "https:" || origin.hostname !== expectedHost || origin.username || origin.password || origin.port) {
    throw new Error("Live synthesis is restricted to the independently deployed test Worker.");
  }
  const token = process.env.GEMINI4_LIVE_ACCESS_TOKEN?.trim();
  if (!token || token.length < 32) throw new Error("Missing experiment access token.");
  const doFetch = (route, payload, timeout) => fetch(new URL(`${LIVE_PATH}/${route}`, origin), {
    method: "POST", redirect: "error", signal: AbortSignal.timeout(timeout),
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  const checked = await doFetch("probe", { model, voice }, 35_000);
  const probe = await checked.json().catch(() => ({}));
  console.log(JSON.stringify({ step: "probe", httpStatus: checked.status, ...probe }));
  report.probe = { httpStatus: checked.status, ...probe };
  await record();
  if (!checked.ok || !probe.websocket?.setupComplete) {
    throw new Error("Live API setup did not succeed. See recorded probe response.");
  }

  const failed = [];
  for (const [index, job] of jobs.entries()) {
    const target = join(directory, job.label + ".wav");
    const expected = specification[index];
    const prior = report.samples[job.label];
    if (prior && prior.scriptSha256 !== expected.scriptSha256) throw new Error("Test script differs from the recorded run.");
    if (prior?.state === "complete" && prior.audioSha256 === sha256(await readFile(target))) {
      console.log(JSON.stringify({ sample: job.label, state: "reused" }));
      continue;
    }
    // An ambiguous disconnect may already have spent quota. Preserve the
    // failure and require a fresh output directory for an intentional rerun.
    if (prior) throw new Error(`Recorded ${job.label} attempt state: ${prior.state}`);
    const row = { ...expected, state: "started", startedAt: new Date().toISOString() };
    report.samples[job.label] = row;
    await record();
    const started = performance.now();
    try {
      const route = job.baseline ? "baseline" : "generate";
      const payload = { text: job.text, mode: job.mode, voice: expected.voice, model };
      let response = await doFetch(route, payload, 590_000);
      for (let retry = 0; retry < 5 && response.status === 503; retry += 1) {
        const problem = await response.clone().json().catch(() => null);
        if (problem?.code !== "AUTH_UNCONFIGURED") break;
        // An unbound token is rejected before reserving quota or opening the synthesis session.
        await response.body?.cancel();
        console.log(JSON.stringify({ sample: job.label, state: "waiting-for-access-binding" }));
        await delay(5_000);
        response = await doFetch(route, payload, 590_000);
      }
      row.httpStatus = response.status;
      let audio;
      if (job.baseline) {
        if (!response.ok || !response.headers.get("Content-Type")?.startsWith("audio/wav")) {
          const body = await response.json().catch(() => ({}));
          throw new LiveError(body?.code ?? "M3_BASELINE_FAILED", body?.error ?? "M3 baseline returned no WAV.");
        }
        audio = new Uint8Array(await response.arrayBuffer());
        row.firstAudioMs = Number(response.headers.get("X-M3-First-Audio-Ms")) || null;
        row.wireElapsedMs = Number(response.headers.get("X-M3-Total-Ms")) || null;
        row.upstreamCalls = Number(response.headers.get("X-M3-TTS-Requests")) || null;
      } else {
        const result = await readLiveStream(response);
        if (result.metadata.voice !== expected.voice || result.metadata.model !== expected.model) {
          throw new LiveError("MISMATCHED_AUDIO_CONFIG", "The returned model or voice differs from the benchmark specification.");
        }
        audio = result.audio;
        row.live = result.metadata;
        row.upstreamCalls = 1;
      }
      await writeFile(target, audio);
      row.audioSha256 = sha256(audio);
      row.state = "complete";
    } catch (caught) {
      row.state = "failed";
      row.error = caught instanceof LiveError ? { code: caught.code, message: caught.message, details: caught.details }
        : { code: caught?.name ?? "ERROR", message: "The request did not return a complete sample." };
      failed.push(job.label);
      console.error(JSON.stringify({ sample: job.label, error: row.error }));
    } finally {
      row.elapsedMs = Math.round(performance.now() - started);
      await record();
      console.log(JSON.stringify({ sample: job.label, state: row.state, elapsedMs: row.elapsedMs, httpStatus: row.httpStatus }));
    }
    if (row.state === "failed" && (index < 4 || ["UNAUTHORIZED", "DAILY_LIMIT", "GEMINI_KEY_MISSING"].includes(row.error.code) ||
        [401, 403, 429].includes(row.error.details?.httpStatus ?? row.httpStatus) ||
        [401, 403, 429].includes(row.error.details?.googleCode))) break;
  }
  if (failed.length) process.exitCode = 1;
} else if (action !== "analyze") {
  throw new Error("Usage: node scripts/gemini4-live-benchmark.mjs prepare|run|analyze [directory]");
}

if (action === "analyze" || action === "run") {
  const bundle = join(directory, ".m3-audio.mjs");
  await build({ input: "app/lib/m3-audio.ts", platform: "node", output: { file: bundle, format: "esm" } });
  const { analyzeM3Pcm, compareM3Voice, decodeM3Audio } = await import(pathToFileURL(bundle).href);
  const rows = [];
  for (const job of jobs) {
    const row = report.samples[job.label];
    if (row?.state !== "complete") continue;
    const audio = await readFile(join(directory, job.label + ".wav"));
    if (row.audioSha256 !== sha256(audio)) throw new Error("The recorded WAV changed.");
    const pcm = decodeM3Audio(audio, "audio/wav");
    const durationSeconds = pcm.byteLength / 48_000;
    const parts = Array.from({ length: 3 }, (_, index) => analyzeM3Pcm(pcm, index * durationSeconds / 3, (index + 1) * durationSeconds / 3));
    const asr = await readFile(join(directory, job.label + ".asr.txt"), "utf8").catch(() => "");
    const transcript = asr || row.live?.transcripts?.join(" ") || "";
    rows.push({
      label: job.label, durationSeconds, elapsedMs: row.elapsedMs, realTimeFactor: row.elapsedMs / 1000 / durationSeconds,
      firstAudioMs: row.live?.firstAudioMs ?? row.firstAudioMs ?? null, upstreamCalls: row.upstreamCalls,
      paidTierEstimate: row.live?.cost ?? { usd: durationSeconds * 0.000225 + scriptLength(job.text) * 0.65 * 0.50 / 1e6, basis: "duration-estimate-Dec-2026" },
      providerBilledUsd: null,
      thirds: parts.map((part, index) => ({
        ...part, relativeToFirst: index ? compareM3Voice(parts[0], part) : null,
      })),
      transcriptSource: asr ? "external ASR file" : transcript ? "Gemini Live output transcription" : null,
      transcriptAgreement: transcript ? agreement(job.text, transcript) : null,
    });
  }
  const analyzed = { study, rows, notes: [
    "The three recordings use the same verbatim manuscript and a shared preset. M3 uses its existing B pipeline.",
    "F0, voiced RMS, spectral centroid and MFCC are acoustic measures. Speaker embeddings and age ratings require independent evaluation.",
    "Transcript edit rates measure agreement with the recognizer output. Pronunciation, stress, breaths and dialect need listening review.",
    "USD estimates use Standard paid rates for comparison. Verify any actual billing in the Google project.",
  ] };
  await writeFile(join(directory, "analysis.json"), JSON.stringify(analyzed, null, 2));
  for (const row of rows) {
    const { thirds, ...metrics } = row;
    console.log(JSON.stringify({ ...metrics, thirds: thirds.map(part => ({
      voicedFrames: part.voicedFrames, f0Median: part.f0Median, rmsDb: part.rmsDb,
      relativeToFirst: part.relativeToFirst,
    })) }));
  }
  console.log(JSON.stringify({ study, analyzedSamples: rows.length }));
}

function agreement(original, recognized) {
  const words = text => text.normalize("NFC").toLocaleLowerCase("kk").match(/[\p{L}\p{N}]+/gu) ?? [];
  const left = words(original), right = words(recognized);
  return { wordErrorRate: edits(left, right), characterErrorRate: edits(Array.from(left.join("")), Array.from(right.join(""))) };
}

function edits(reference, hypothesis) {
  const previous = Uint16Array.from({ length: hypothesis.length + 1 }, (_, index) => index);
  const current = new Uint16Array(previous.length);
  for (const [row, term] of reference.entries()) {
    current[0] = row + 1;
    for (const [column, item] of hypothesis.entries()) {
      current[column + 1] = Math.min(current[column] + 1, previous[column + 1] + 1, previous[column] + Number(term !== item));
    }
    previous.set(current);
  }
  return reference.length ? previous.at(-1) / reference.length : null;
}
