import assert from "node:assert/strict";
import test from "node:test";

test("renders the Kazakh broadcast page", async () => {
  const workerUrl = new URL("../dist/server/index.js", import.meta.url);
  workerUrl.searchParams.set("test", `${process.pid}-${Date.now()}`);
  const { default: worker } = await import(workerUrl.href);

  const response = await worker.fetch(
    new Request("http://localhost/", {
      headers: { accept: "text/html" },
    }),
    {
      ASSETS: {
        fetch: async () => new Response("Not found", { status: 404 }),
      },
    },
    {
      waitUntil() {},
      passThroughOnException() {},
    },
  );

  assert.equal(response.status, 200);
  assert.match(
    response.headers.get("content-type") ?? "",
    /^text\/html\b/i,
  );
  const html = await response.text();
  assert.match(html, /<title>哈萨克语广播站<\/title>/i);
  assert.match(html, /QAZAQ/);
  assert.match(html, /KAZAKH TTS/);
  assert.match(html, /<legend>Gemini TTS 模型<\/legend>/);
  assert.match(html, /aria-pressed="true"><strong>Gemini 3\.8 Flash TTS<\/strong>/);
  assert.match(html, /aria-pressed="false"><strong>Gemini 4 Live<\/strong>/);
  assert.match(html, /<strong>Gemini 3\.8 Flash-Lite TTS<\/strong>/);
  assert.match(html, /aria-pressed="false"><strong>Gemini Live 1<\/strong>/);
  assert.ok(html.indexOf("<strong>Gemini 4 Live</strong>") < html.indexOf("<strong>Gemini Live 1</strong>"));
});

test("production Live models use the EU route without a user access token", async () => {
  const { default: worker } = await import("../dist/server/index.js");
  const origin = "https://kazakh-broadcast-worker.example";
  const path = "/api/gemini4-live";
  const text = "Сәлем тораптастар.";
  const context = { waitUntil() {}, passThroughOnException() {} };
  const send = (route, env, init) => worker.fetch(new Request(origin + path + route, init), env, context);
  let forwarded = 0;
  const env = {
    GEMINI_API_KEY: "fixture-key-for-test-only",
    M3_SESSIONS: {
      jurisdiction(region) {
        assert.equal(region, "eu");
        return {
          idFromName(name) {
            assert.equal(name, "gemini4-live-budget-v1");
            return name;
          },
          get(id) {
            assert.equal(id, "gemini4-live-budget-v1");
            return {
              async fetch(request) {
                forwarded++;
                assert.equal(new URL(request.url).pathname, path + "/generate");
                assert.equal(request.headers.get("Authorization"), null);
                const body = await request.json();
                assert.ok(["gemini-4-live", "gemini-live-1"].includes(body.model));
                assert.deepEqual(body, { model: body.model, voice: "Charon", text, mode: "auto", thinkingLevel: "HIGH" });
                return new Response("public EU route");
              },
            };
          },
        };
      },
    },
  };
  const status = await send("/status", env);
  assert.equal(status.status, 200);
  const statusBody = await status.json();
  assert.equal(statusBody.model, "gemini-4-live");
  assert.deepEqual(statusBody.models, ["gemini-4-live", "gemini-live-1"]);
  assert.equal(statusBody.accessRequired, false);
  assert.equal(statusBody.dailyAttempts, 8);
  assert.equal(statusBody.dailyProbes, 8);
  assert.deepEqual(statusBody.thinkingLevels, ["MINIMAL", "LOW", "MEDIUM", "HIGH"]);
  assert.equal(statusBody.defaultThinkingLevel, "MINIMAL");
  assert.equal(statusBody.maxCharacters, 5000);
  assert.equal(statusBody.modelLimits["gemini-4-live"].maxCharacters, 5000);
  assert.equal(statusBody.modelLimits["gemini-live-1"].maxCharacters, 15000);
  assert.equal((await send("/generate", {}, { method: "POST" })).status, 503);
  assert.equal((await send("/baseline", env, { method: "POST" })).status, 404);
  assert.equal((await send("/generate", env, {
    method: "POST",
    headers: { Origin: "https://other.example" },
  })).status, 403);
  assert.equal(forwarded, 0);

  for (const model of ["gemini-4-live", "gemini-live-1"]) {
    const response = await send("/generate", env, {
      method: "POST",
      headers: { Origin: origin, "Content-Type": "application/json" },
      body: JSON.stringify({ model, voice: "Charon", text, mode: "auto", thinkingLevel: "HIGH" }),
    });
    assert.equal(await response.text(), "public EU route");
  }
  assert.equal(forwarded, 2);
});
