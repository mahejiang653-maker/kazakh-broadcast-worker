import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { WebSocketServer } from "ws";
import { collectLive, connectLive, LIVE_UPGRADE_URL } from "../app/lib/gemini4-live-session.mjs";
import { LIVE_1_VOICES, LIVE_1_MODEL, LIVE_MODEL, liveLimits, LIVE_THINKING_LEVELS, DEFAULT_LIVE_THINKING_LEVEL, voicesForModel, voiceDisplayName, liveVoiceLabel, AUTO_SEGMENT_CHARACTERS, MAX_SEGMENTS, estimateLiveCost, liveTranscriptStatus, prepareLiveSegments, scriptLength, setup, wav } from "../app/lib/gemini4-live-protocol.mjs";
import { readLiveStream } from "../app/lib/gemini4-live-stream.mjs";

class FakeSocket extends EventTarget {
  sent = [];
  closed = false;
  send(value) { this.sent.push(JSON.parse(value)); }
  close() { this.closed = true; }
  emit(data) {
    const payload = data instanceof Blob ? data : JSON.stringify(data);
    this.dispatchEvent(new MessageEvent("message", { data: payload }));
  }
}
const tick = () => new Promise(resolve => setImmediate(resolve));
const audioPart = (data = "AAA=", mimeType = "audio/pcm;rate=24000") => ({ inlineData: { mimeType, data } });
const sendFinal = (socket, text, parts = [audioPart()]) => socket.emit({
  serverContent: { modelTurn: { parts }, outputTranscription: { text }, turnComplete: true },
});

test("current model, Kazakh language and fixed voice in first setup frame", () => {
  const message = setup("Charon");
  assert.equal(message.setup.model, "models/gemini-4-live");
  assert.equal(message.setup.generationConfig.speechConfig.languageCode, "kk");
  assert.deepEqual(message.setup.generationConfig.responseModalities, ["AUDIO"]);
  assert.deepEqual(message.setup.outputAudioTranscription, {});
  assert.throws(() => setup("Charon", "gemini-4-live-translate"), { code: "INVALID_MODEL" });
  assert.throws(() => setup("voice_not_enabled"), { code: "INVALID_VOICE" });
});

test("Gemini Live 1 is selected explicitly without changing the default", async () => {
  const message = setup("Charon", "gemini-live-1");
  assert.equal(message.setup.model, "models/gemini-live-1");
  assert.equal(message.setup.generationConfig.speechConfig.languageCode, "kk");
  assert.equal(setup("Charon").setup.model, "models/gemini-4-live");
  assert.throws(() => setup("Charon", "gemini-live-duplex-1"), { code: "INVALID_MODEL" });
  const socket = new FakeSocket();
  const task = collectLive(socket, ["Сәлем."], "Charon", { model: "gemini-live-1" });
  assert.equal(socket.sent[0].setup.model, "models/gemini-live-1");
  socket.emit({ setupComplete: {} });
  sendFinal(socket, "Сәлем.");
  const result = await task;
  assert.deepEqual(result.transcripts, ["Сәлем."]);
  assert.ok(result.audio);
});

test("Live 1 has 10 official male and 10 female presets without changing Gemini 4 Live", () => {
  assert.equal(LIVE_1_VOICES.length, 20);
  assert.equal(new Set(LIVE_1_VOICES.map(item => item.id)).size, 20);
  assert.equal(LIVE_1_VOICES.filter(item => item.gender === "male").length, 10);
  assert.equal(LIVE_1_VOICES.filter(item => item.gender === "female").length, 10);
  assert.equal(voicesForModel(LIVE_MODEL).length, 6);
  assert.equal(voicesForModel(LIVE_1_MODEL)[0].id, "Charon");
  for (const voice of LIVE_1_VOICES) {
    const message = setup(voice.id, LIVE_1_MODEL).setup;
    assert.equal(message.generationConfig.speechConfig.voiceConfig.prebuiltVoiceConfig.voiceName, voice.id);
    assert.doesNotMatch(message.systemInstruction.parts[0].text, /single male newsreader|mid-low register/);
  }
  assert.match(setup("Charon", LIVE_MODEL).setup.systemInstruction.parts[0].text, /single male newsreader/);
  assert.throws(() => setup("Erinome", LIVE_MODEL), { code: "INVALID_VOICE" });
  assert.throws(() => setup("Puck", LIVE_1_MODEL), { code: "INVALID_VOICE" });
});

test("voice labels mark gender without changing provider voice IDs", () => {
  assert.equal(voiceDisplayName("Charon", "male"), "Charon（男）");
  assert.equal(voiceDisplayName("Kore", "female"), "Kore（女）");
  assert.equal(voiceDisplayName("Kore（女）", "female"), "Kore（女）");
  assert.equal(voiceDisplayName("Unknown", undefined), "Unknown");
  assert.equal(liveVoiceLabel({ id: "Charon", gender: "male", label: "Charon · 资讯播报" }), "Charon（男） · 资讯播报");
  for (const model of [LIVE_MODEL, LIVE_1_MODEL]) {
    for (const voice of voicesForModel(model)) {
      assert.ok(["male", "female"].includes(voice.gender));
      assert.ok(liveVoiceLabel(voice).startsWith(voice.id + (voice.gender === "male" ? "（男）" : "（女）")));
      assert.equal(setup(voice.id, model).setup.generationConfig.speechConfig.voiceConfig.prebuiltVoiceConfig.voiceName, voice.id);
    }
  }
});

test("Live 1 accepts 15000 characters without increasing Gemini 4 Live limits", async () => {
  const text = "Сәлем. ".repeat(2200).slice(0, 15000);
  assert.equal(scriptLength(text), 15000);
  assert.equal(liveLimits(LIVE_MODEL).maxCharacters, 5000);
  assert.equal(liveLimits(LIVE_1_MODEL).maxCharacters, 15000);
  assert.equal(liveLimits(LIVE_1_MODEL).maxAudioSeconds, 1800);
  assert.throws(() => prepareLiveSegments(text, "auto"), { code: "INVALID_TEXT" });
  assert.throws(() => prepareLiveSegments(text + "а", "auto", [], LIVE_1_MODEL), { code: "INVALID_TEXT" });
  const segments = prepareLiveSegments(text, "auto", [], LIVE_1_MODEL);
  assert.equal(segments.join(""), text);
  assert.ok(segments.length <= 15);
  assert.ok(segments.every(part => scriptLength(part) <= 1500));
  assert.deepEqual(prepareLiveSegments(text, "whole", [], LIVE_1_MODEL), [text]);
  const socket = new FakeSocket();
  const task = collectLive(socket, [text], "Charon", { model: LIVE_1_MODEL, chunkedAudio: true });
  socket.emit({ setupComplete: {} });
  sendFinal(socket, text);
  const result = await task;
  assert.equal(result.audio, null);
  assert.equal(result.bytes, 2);
  assert.deepEqual(Buffer.concat(result.audioChunks.map(chunk => Buffer.from(chunk))), Buffer.from(wav(new Uint8Array(2))));
  assert.equal(result.transcripts[0], text);
});

test("both Live models transmit all four thinking levels and reject unsupported levels", () => {
  assert.equal(DEFAULT_LIVE_THINKING_LEVEL, "MINIMAL");
  assert.deepEqual(LIVE_THINKING_LEVELS.map(item => item.id), ["MINIMAL", "LOW", "MEDIUM", "HIGH"]);
  for (const model of [LIVE_MODEL, LIVE_1_MODEL]) {
    assert.equal(setup("Charon", model).setup.generationConfig.thinkingConfig.thinkingLevel, "MINIMAL");
    for (const { id } of LIVE_THINKING_LEVELS) {
      assert.deepEqual(setup("Charon", model, { thinkingLevel: id }).setup.generationConfig.thinkingConfig, { thinkingLevel: id });
      assert.deepEqual(setup("Charon", model, { probe: true, thinkingLevel: id }).setup.generationConfig.thinkingConfig, { thinkingLevel: id });
    }
    for (const value of ["XHIGH", "", null, 1]) {
      assert.throws(() => setup("Charon", model, { thinkingLevel: value }), { code: "INVALID_THINKING_LEVEL" });
    }
  }
});

test("background thinking waits for IDLE before sending the next manuscript segment", async () => {
  const socket = new FakeSocket();
  const task = collectLive(socket, ["Сәлем.", "Хабар."], "Charon", { model: LIVE_1_MODEL, thinkingLevel: "HIGH" });
  assert.equal(socket.sent[0].setup.generationConfig.thinkingConfig.thinkingLevel, "HIGH");
  socket.emit({ setupComplete: {} });
  await tick();
  socket.emit({ serverContent: { modelTurn: { parts: [{ thought: true, text: "hidden" }] }, turnComplete: true, interactionStatus: "IN_PROGRESS" } });
  await tick();
  assert.equal(socket.sent.length, 2);
  // Transcription can arrive independently from the audio and the final IDLE.
  socket.emit({ serverContent: { modelTurn: { parts: [audioPart()] } } });
  socket.emit({ serverContent: { outputTranscription: { text: "Сә" } } });
  socket.emit({ serverContent: { outputTranscription: { text: "лем." }, turnComplete: true, interactionStatus: "IDLE" } });
  await tick();
  assert.equal(socket.sent.length, 3);
  // The server event uses outputTranscription; outputAudioTranscription is only a setup field.
  socket.emit({ serverContent: { modelTurn: { parts: [audioPart()] }, outputTranscription: { text: "Хабар." }, turnComplete: true, interactionStatus: "IDLE" } });
  const result = await task;
  assert.deepEqual(result.transcripts, ["Сәлем.", "Хабар."]);
  assert.equal(result.bytes, 4);
});

test("transcript comparison separates tokenization from text mismatches and missing output", () => {
  const reference = "Сәлем, тораптастар! Іле өңірі.";
  assert.equal(liveTranscriptStatus(reference, "сәлем тораптастар, іле өңірі"), "matches");
  assert.equal(liveTranscriptStatus(reference, "Сәлем, торап тастар! Іле өңірі."), "segmentation");
  assert.equal(liveTranscriptStatus(reference, "Сәлем, торап-тастар! Іле өңірі."), "segmentation");
  assert.equal(liveTranscriptStatus(reference, "Сәлем, тораптастар!"), "short");
  assert.equal(liveTranscriptStatus(reference, "Сәлем, тораптастар! Деле өңірі."), "differs");
  assert.equal(liveTranscriptStatus(reference, "Тораптастар, Іле өңірі."), "differs");
  assert.equal(liveTranscriptStatus(reference, "Сәлем, тораптастар! Іле өңірі. Сәлем!"), "differs");
  assert.equal(liveTranscriptStatus(reference, "Сәлем, тораптастар! Өңірі Іле."), "differs");
  assert.equal(liveTranscriptStatus(reference, "…"), "unavailable");
});

test("cloud upgrade passes the key in a header and retains the upstream status", async () => {
  const socket = new FakeSocket();
  const fetcher = async (url, options) => {
    assert.equal(url, LIVE_UPGRADE_URL);
    assert.equal(new URL(url).search, "");
    assert.equal(options.headers.Upgrade, "websocket");
    assert.equal(options.headers["x-goog-api-key"], "unit-test-only");
    assert.equal(options.redirect, "manual");
    return { status: 101, webSocket: socket };
  };
  assert.equal(await connectLive("unit-test-only", undefined, fetcher), socket);
  await assert.rejects(connectLive("unit-test-only", undefined, async () => new Response(null, { status: 403 })),
    { code: "UPGRADE_REJECTED", details: { httpStatus: 403 } });
});

test("network diagnostics preserve the cause and redact the bound credential", async () => {
  const key = "test-secret-that-must-never-be-logged";
  const error = new TypeError("network request failed", {
    cause: Object.assign(new Error(`invalid header contains ${key}`), { code: "ERR_INVALID_CHAR" }),
  });
  await assert.rejects(connectLive(key, undefined, async () => { throw error; }), {
    code: "UPGRADE_FAILED",
    details: {
      errorName: "TypeError", networkCode: "ERR_INVALID_CHAR",
      providerReason: "network request failed | invalid header contains [redacted]",
    },
  });
});

test("handshake-only probe sends setup and no generation turn", async () => {
  const socket = new FakeSocket();
  const result = collectLive(socket, [], "Charon");
  assert.equal(socket.sent.length, 1);
  assert.equal(socket.sent[0].setup.systemInstruction, undefined);
  socket.emit({ setupComplete: {} });
  assert.equal((await result).audio, null);
  assert.equal(socket.sent.length, 1);
  assert.ok(socket.closed);
});

test("two text turns run in sequence on a real local WebSocket", async () => {
  const server = new WebSocketServer({ host: "127.0.0.1", port: 0 });
  await once(server, "listening");
  const spoken = [];
  server.on("connection", client => {
    client.on("message", buffer => {
      const incoming = JSON.parse(buffer.toString());
      if (incoming.setup) {
        client.send(JSON.stringify({ setupComplete: {} }));
        return;
      }
      const text = incoming.clientContent.turns[0].parts[0].text;
      spoken.push(text);
      client.send(JSON.stringify({ serverContent: { modelTurn: { parts: [audioPart("Ewo="), audioPart("AwQ=")] } } }));
      client.send(JSON.stringify({ serverContent: { outputTranscription: { text } } }));
      client.send(JSON.stringify({ serverContent: { generationComplete: true } }));
      client.send(JSON.stringify({ serverContent: { turnComplete: true, interactionStatus: "IDLE" } }));
    });
  });
  try {
    const socket = new WebSocket(`ws://127.0.0.1:${server.address().port}`);
    await once(socket, "open");
    const input = ["Сәлем.", "Қайырлы таң."];
    const result = await collectLive(socket, input, "Charon", 2000);
    assert.deepEqual(spoken, input);
    assert.deepEqual(result.transcripts, input);
    assert.deepEqual([...result.audio.subarray(44)], [19, 10, 3, 4, 19, 10, 3, 4]);
  } finally {
    for (const client of server.clients) client.terminate();
    await new Promise(resolve => server.close(resolve));
  }
});

test("near-5000 character delivery preserves every turn, audio block and transcript in order", async () => {
  const units = Array.from({ length: 12 }, (_, i) => `${i + 1}. ${"Бүгін хабар жаңартылды. ".repeat(17)}\n\n`);
  const text = units.join("");
  assert.ok(text.length >= 4800 && text.length <= 5000);
  const segments = prepareLiveSegments(text, "auto");
  assert.ok(segments.length > 1);
  assert.ok(segments.length <= MAX_SEGMENTS);
  assert.ok(segments.every(part => part.trim() && scriptLength(part) <= AUTO_SEGMENT_CHARACTERS));
  assert.equal(segments.join(""), text);
  assert.deepEqual(prepareLiveSegments(text, "manual", segments), segments);
  assert.throws(() => prepareLiveSegments(text, "manual", [...segments].reverse()), { code: "INVALID_SEGMENTS" });

  const socket = new FakeSocket();
  const task = collectLive(socket, segments, "Charon");
  socket.emit({ setupComplete: {} });
  await tick();
  const expected = [];
  for (const [i, part] of segments.entries()) {
    assert.equal(socket.sent.length, i + 2);
    assert.equal(socket.sent.at(-1).clientContent.turns[0].parts[0].text, part);
    const frame = Buffer.from([i, 91, 67, 255]);
    expected.push(...frame);
    socket.emit(new Blob([JSON.stringify({
      serverContent: { modelTurn: { parts: [audioPart(frame.toString("base64"))] }, outputTranscription: { text: part } },
    })]));
    socket.emit({ serverContent: { generationComplete: true } });
    await tick();
    assert.equal(socket.sent.length, i + 2);
    socket.emit({ serverContent: { turnComplete: true, interactionStatus: "IDLE" } });
    await tick();
  }
  const result = await task;
  assert.deepEqual(result.transcripts, segments);
  assert.deepEqual([...result.audio.subarray(44)], expected);
  assert.ok(socket.closed);
});

test("a transcript-only or odd-byte segment fails the whole take", async () => {
  for (const parts of [[], [audioPart("AA==")]]) {
    const socket = new FakeSocket();
    const rejection = assert.rejects(collectLive(socket, ["Сәлем.", "Қайырлы таң."], "Charon"), { code: "INCOMPLETE_AUDIO" });
    socket.emit({ setupComplete: {} });
    sendFinal(socket, "Сәлем.");
    sendFinal(socket, "Қайырлы таң.", parts);
    await rejection;
    assert.ok(socket.closed);
  }
});

test("unexpected sample rate, invalid base64 and bounded PCM are rejected", async () => {
  const cases = [
    { part: audioPart("AAA=", "audio/pcm;rate=16000"), code: "UNEXPECTED_AUDIO_FORMAT" },
    { part: audioPart("!oops"), code: "INVALID_AUDIO_DATA" },
    { part: audioPart("AAECAw=="), code: "AUDIO_LIMIT" },
  ];
  for (const { part, code } of cases) {
    const socket = new FakeSocket();
    const rejected = assert.rejects(collectLive(socket, ["Сәлем."], "Charon", { maxPcmBytes: 2 }), { code });
    socket.emit({ setupComplete: {} });
    sendFinal(socket, "Сәлем.", [part]);
    await rejected;
  }
});

test("invalid input frames, early interruption and abnormal closure are distinct", async () => {
  for (const [code, callback] of [
    ["INVALID_MESSAGE", socket => socket.emit(new Blob(["{ truncated"]))],
    ["INTERRUPTED_TURN", socket => socket.emit({ serverContent: { interrupted: true } })],
    ["PREMATURE_CLOSE", socket => socket.dispatchEvent(Object.assign(new Event("close"), { code: 1006 }))],
    ["WEBSOCKET_ERROR", socket => socket.dispatchEvent(new Event("error"))],
    ["GO_AWAY", socket => { socket.emit({ goAway: { timeLeft: "10s" } }); sendFinal(socket, "Сәлем."); }],
  ]) {
    const socket = new FakeSocket();
    const rejected = assert.rejects(collectLive(socket, ["Сәлем.", "Қайырлы таң."], "Charon"), { code });
    socket.emit({ setupComplete: {} });
    callback(socket);
    await rejected;
    assert.equal(socket.sent.length, 2);
    assert.ok(socket.closed);
  }
});

test("setup, idle and whole-session timeouts close the socket", async () => {
  for (const [code, options, acknowledged] of [
    ["SETUP_TIMEOUT", { setupTimeoutMs: 8 }, false],
    ["SEGMENT_IDLE_TIMEOUT", { idleTimeoutMs: 8 }, true],
    ["SESSION_TIMEOUT", { timeoutMs: 8 }, true],
  ]) {
    const socket = new FakeSocket();
    const rejected = assert.rejects(collectLive(socket, ["Сәлем."], "Charon", options), { code });
    if (acknowledged) socket.emit({ setupComplete: {} });
    await rejected;
    assert.ok(socket.closed);
  }
});

test("client cancellation tears down the active WebSocket", async () => {
  const abort = new AbortController();
  const socket = new FakeSocket();
  const rejected = assert.rejects(collectLive(socket, ["Сәлем."], "Charon", { signal: abort.signal }), { code: "CANCELLED" });
  socket.emit({ setupComplete: {} });
  await tick();
  abort.abort();
  await rejected;
  assert.ok(socket.closed);
});

test("WAV framing and estimated paid-tier cost", () => {
  const audio = wav(new Uint8Array([0, 1, 2, 3]));
  const header = new DataView(audio.buffer);
  assert.equal(header.getUint32(24, true), 24000);
  assert.equal(header.getUint16(22, true), 1);
  assert.equal(header.getUint16(34, true), 16);
  assert.equal(header.getUint32(4, true), 40);
  assert.equal(header.getUint32(40, true), 4);
  assert.throws(() => wav(new Uint8Array(1)), { code: "INVALID_PCM" });
  const cost = estimateLiveCost([{
    promptTokenCount: 100, responseTokenCount: 50, responseTokensDetails: [{ modality: "AUDIO", tokenCount: 50 }],
  }], 0, 0, 1);
  assert.equal(cost.basis, "google-usage");
  assert.equal(cost.usd, 0.000675);
  assert.equal(estimateLiveCost([], 360, 4900, 4).basis, "duration-estimate");
});

test("browser stream rejects missing, repeated, reordered and truncated WAV chunks", async () => {
  const audio = Buffer.from(wav(new Uint8Array([0, 1, 2, 3])));
  const packet = (offset, bytes) => ({ type: "wav", offset, data: bytes.toString("base64") });
  const head = packet(0, audio.subarray(0, 44));
  const tail = packet(44, audio.subarray(44));
  const done = {
    type: "done", bytes: audio.length, transcripts: ["Бүгін."], segmentSeconds: [0.001],
    durationSeconds: 0.001, elapsedMs: 80, cost: { usd: 0.01 },
  };
  const response = (...events) => new Response(events.map(event => JSON.stringify(event) + "\n").join(""), {
    headers: { "Content-Type": "application/x-ndjson" },
  });
  const valid = await readLiveStream(response(head, tail, done));
  assert.deepEqual(Buffer.from(valid.audio), audio);
  for (const packets of [[tail, head, done], [head, head, tail, done], [head, done]]) {
    await assert.rejects(readLiveStream(response(...packets)), { code: "STREAM_INTEGRITY" });
  }
  for (const invalid of [[-1], [0.03], ["0.001"]]) {
    await assert.rejects(readLiveStream(response(head, tail, { ...done, segmentSeconds: invalid })),
      { code: "STREAM_INTEGRITY" });
  }
  await assert.rejects(readLiveStream(response(head, tail)), { code: "STREAM_INCOMPLETE" });
});
