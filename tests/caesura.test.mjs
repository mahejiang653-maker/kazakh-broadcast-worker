import test from "node:test";
import assert from "node:assert/strict";
import { readFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { build } from "rolldown";
import worker from "../dist/server/index.js";

const dir = await mkdtemp(join(tmpdir(), "caesura-"));
test.after(() => rm(dir, { recursive: true, force: true }));
const file = join(dir, "plan.mjs");
await build({ input: "app/lib/caesura.ts", platform: "node", output: { file, format: "esm" } });
const { DEFAULTS, planCaesura, speakData, VOICES } = await import(file);
const send = body => worker.fetch(new Request("https://studio.test/api/caesura", {
  method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
}), {}, { waitUntil() {} });
const text = "Бірінші. Құлжада бүгін күн ашық.";

test("Caesura preserves a long Kazakh manuscript and respects the Space limit", async () => {
  const news = await readFile("tests/fixtures/omnivoice-kazakh-4900.txt", "utf8");
  for (const source of [news, text + "\n\n" + "Көктоғай ауданында, ".repeat(50) + "аяқталды."]) {
    const parts = planCaesura(source);
    assert.ok(parts.length > 1);
    for (const part of parts) assert.ok(speakData({ ...DEFAULTS, text: part.text }));
    assert.deepEqual(parts.flatMap(p => p.text.split(/\s+/)), source.trim().split(/\s+/));
  }
  assert.equal(new Set(Object.values(VOICES).flat()).size, 23);
  assert.equal(planCaesura(text)[0].text, text);
});

test("rejects invalid voices and parameters before submitting any job", async t => {
  const spy = t.mock.method(globalThis, "fetch", () => assert.fail("unexpected network request"));
  for (const bad of [{ voice: "https://other.test" }, { level: 3 }, { text: "ә".repeat(601) }, { emotion: "toString" }]) {
    assert.equal((await send({ ...DEFAULTS, text, ...bad })).status, 400);
  }
  assert.equal(spy.mock.callCount(), 0);
});

test("uses /speak argument order, accepts heartbeats, and retrieves only trusted WAV paths", async t => {
  const host = "https://manifestro-caesura.hf.space/gradio_api";
  const path = "/tmp/gradio/" + "a".repeat(64) + "/audio.wav";
  let returned = path;
  const id = "b".repeat(32);
  const spy = t.mock.method(globalThis, "fetch", async (url, init) => {
    assert.equal(init.redirect, "manual");
    if (url === host + "/call/speak") {
      assert.deepEqual(JSON.parse(init.body).data, [text, "nurlan", null, 0, "auto (by the language)", 3, 42]);
      return Response.json({ event_id: id });
    }
    if (url === host + "/call/speak/" + id) {
      return new Response("event: heartbeat\ndata: null\n\nevent: complete\ndata: " +
        JSON.stringify([{ path: returned, url: "https://other.test" }]) + "\n\n");
    }
    assert.equal(url, host + "/file=" + path);
    const wav = Buffer.alloc(100);
    wav.write("RIFF"); wav.writeUInt32LE(92, 4); wav.write("WAVE", 8);
    return new Response(wav);
  });
  assert.equal((await send({ ...DEFAULTS, text })).headers.get("Content-Type"), "audio/wav");
  returned = "/tmp/gradio/../../file";
  assert.equal((await send({ ...DEFAULTS, text })).status, 502);
  assert.equal(spy.mock.callCount(), 5);
});

test("personal mode scopes the bearer token to HF quota and Space job calls only", async t => {
  const load = async name => {
    const file = join(dir, name + ".mjs");
    await build({ input: "app/lib/" + name + ".ts", platform: "node", output: { file, format: "esm" } });
    return import(file);
  };
  const { readQuota } = await load("caesura-quota");
  const { synthesizeCaesura } = await load("caesura-transport");
  const token = "hf_" + "test".repeat(8);
  const signal = new AbortController().signal;
  const host = "https://manifestro-caesura.hf.space/gradio_api";
  const id = "b".repeat(32), path = "/tmp/gradio/" + "a".repeat(64) + "/audio.wav";
  const seen = [];
  const spy = t.mock.method(globalThis, "fetch", async (url, init) => {
    seen.push([url, new Headers(init.headers).get("Authorization"), init.redirect, init.credentials]);
    if (url.startsWith("https://huggingface.co/")) return Response.json({base: 300, current: 202, resetsAt: null});
    if (url.endsWith("/speak")) return Response.json({ event_id: id });
    if (url.endsWith(id)) return new Response("event: complete\ndata: " + JSON.stringify([{ path }]) + "\n\n");
    return new Response(null, { status: 503 });
  });
  assert.deepEqual(await readQuota(token, signal), { base: 300, current: 202, resetsAt: null });
  await synthesizeCaesura(speakData({ ...DEFAULTS, text }), signal, token);
  assert.deepEqual(seen, [
    ["https://huggingface.co/api/spaces/zero-gpu/quota", "Bearer " + token, "error", "omit"],
    [host + "/call/speak", "Bearer " + token, "manual", "omit"],
    [host + "/call/speak/" + id, "Bearer " + token, "manual", "omit"],
    [host + "/file=" + path, null, "manual", "omit"],
  ]);
  spy.mock.mockImplementation(async () => new Response(token, { status: 401 }));
  await assert.rejects(readQuota(token, signal), /Token 无效/);
  const denied = await synthesizeCaesura(speakData({ ...DEFAULTS, text }), signal, token);
  assert.equal(denied.status, 401);
  assert.equal((await denied.text()).includes(token), false);
  assert.equal(spy.mock.callCount(), 6);
});
