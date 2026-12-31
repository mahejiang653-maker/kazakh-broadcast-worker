// Run after npm run build and npx playwright install chromium --only-shell.
// Use a fresh browser profile, fake HF responses and no external network access.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright";
import worker from "../dist/server/index.js";

const site = "http://localhost/";
const quotaURL = "https://huggingface.co/api/spaces/zero-gpu/quota";
const token = "hf_" + "fixture".repeat(4);
const panel = page => page.locator('section[aria-label="Caesura 1.3"]');

async function openStudio(page) {
  await page.goto(site);
  await page.locator('label:has(input[value="caesura"])').click();
  await panel(page).waitFor();
}

test("remember only verified tokens; recover, retry and forget across browser sessions", async t => {
  const profile = await mkdtemp(join(tmpdir(), "caesura-test-"));
  let context, status = 401, checks = 0, leaks = 0;
  t.after(async () => {
    await context?.close();
    await rm(profile, { recursive: true, force: true });
  });
  const html = await (await worker.fetch(new Request(site, { headers: { accept: "text/html" } }),
    { ASSETS: { fetch: async () => new Response(null, { status: 404 }) } }, { waitUntil() {} })).text();

  async function launch() {
    context = await chromium.launchPersistentContext(profile, { viewport: { width: 390, height: 844 } });
    context.setDefaultTimeout(8000);
    await context.route("**/*", async route => {
      const req = route.request();
      if (req.url() === quotaURL) {
        checks++;
        if (req.headers().authorization !== "Bearer " + token) return route.abort();
        return route.fulfill({ status, headers: { "Access-Control-Allow-Origin": "*" },
          json: { base: 300, current: 300 - checks, resetsAt: null } });
      }
      if (req.headers().authorization || req.url().includes(token) || req.postData()?.includes(token)) leaks++;
      if (req.url() === site) return route.fulfill({ contentType: "text/html", body: html });
      if (req.url().startsWith(site + "assets/")) return route.fulfill({ path: "dist/client" + new URL(req.url()).pathname });
      return route.fulfill({ status: 404, json: {} });
    });
    const page = context.pages()[0];
    await openStudio(page);
    return page;
  }

  let page = await launch();
  const enter = async (remember = true) => {
    const box = panel(page);
    await box.getByText("匿名共享额度").waitFor();
    await box.locator("summary").click();
    const choice = box.getByRole("checkbox");
    assert.equal(await choice.isChecked(), true);
    if (!remember) await choice.uncheck();
    await box.locator('input[type="password"]').fill(token);
    await box.getByText("连接并查询额度").click();
  };
  await enter();
  await panel(page).getByText(/Token 无效/).waitFor();
  await openStudio(page);
  await panel(page).getByText("匿名共享额度").waitFor();
  assert.equal(checks, 1);
  status = 200;
  await enter();
  await panel(page).getByText(/已在此浏览器记住/).waitFor();
  assert.equal(await page.evaluate(async secret => {
    const db = await new Promise(resolve => {
      const open = indexedDB.open("qazaq-caesura-v1");
      open.onsuccess = () => resolve(open.result);
    });
    const request = db.transaction("credentials").objectStore("credentials").get("huggingface");
    const saved = await new Promise(resolve => { request.onsuccess = () => resolve(request.result); });
    db.close();
    return saved.key.extractable === false && saved.ciphertext instanceof ArrayBuffer &&
      ![JSON.stringify(saved), JSON.stringify(localStorage), JSON.stringify(sessionStorage),
        new TextDecoder().decode(saved.ciphertext), document.body.innerHTML].some(s => s.includes(secret));
  }, token), true);

  await context.close();
  page = await launch();
  await panel(page).getByText("已连接 · 个人额度").waitFor();
  assert.equal(checks, 3);
  await page.locator('label:has(input[value="edge"])').click();
  await page.locator('label:has(input[value="caesura"])').click();
  await panel(page).getByText("已连接 · 个人额度").waitFor();
  assert.equal(checks, 4);
  status = 503;
  await openStudio(page);
  await panel(page).getByText("个人额度待确认").waitFor();
  status = 200;
  await panel(page).getByText("刷新额度").click();
  await panel(page).getByText("已连接 · 个人额度").waitFor();

  const other = await context.newPage();
  await openStudio(other);
  await panel(other).getByText("已连接 · 个人额度").waitFor();
  await panel(page).getByText("断开并清除").click();
  await panel(other).getByText("匿名共享额度").waitFor();
  await openStudio(page);
  await enter(false);
  await panel(page).getByText(/仅本次使用/).waitFor();
  await openStudio(page);
  await panel(page).getByText("匿名共享额度").waitFor();
  assert.equal(checks, 8);

  await page.addInitScript(() => {
    Object.defineProperty(window, "indexedDB", { get() { throw new DOMException("denied", "SecurityError"); } });
    Object.defineProperty(window, "BroadcastChannel", { value: undefined });
  });
  await openStudio(page);
  await enter();
  await panel(page).getByText("已连接 · 个人额度").waitFor();
  await panel(page).getByText(/本机存储不可用/).waitFor();
  assert.equal(await page.evaluate(s => JSON.stringify(localStorage).includes(s)), false);
  assert.equal(leaks, 0);
});
