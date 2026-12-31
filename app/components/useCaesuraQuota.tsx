import { useCallback, useEffect, useRef, useState } from "react";
import { readQuota, type Quota } from "../lib/caesura-quota";
import { forgetToken, loadToken, rememberToken } from "../lib/caesura-credential";
import { CAESURA_PATH, speakData, type DEFAULTS } from "../lib/caesura";
import { synthesizeCaesura } from "../lib/caesura-transport";
import styles from "./CaesuraStudio.module.css";

function time(seconds: number) {
  return Math.floor(seconds / 60) + " 分 " + Math.floor(seconds % 60) + " 秒";
}

type Session = { token: string; controller: AbortController };
type StorageState = "none" | "saved" | "unavailable" | "clear-failed";

export function useCaesuraQuota() {
  const input = useRef<HTMLInputElement>(null);
  const session = useRef<Session | null>(null);
  const channel = useRef<BroadcastChannel | null>(null);
  const [quota, setQuota] = useState<Quota | null>(null);
  const [message, setMessage] = useState("");
  const [checking, setChecking] = useState(true);
  const [connected, setConnected] = useState(false);
  const [remember, setRemember] = useState(true);
  const [storage, setStorage] = useState<StorageState>("none");

  const reset = useCallback(() => {
    session.current?.controller.abort();
    session.current = null;
    if (input.current) input.current.value = "";
    setQuota(null);
    setConnected(false);
    setStorage("none");
    setMessage("");
  }, []);

  const check = useCallback(async (active: Session, mode: "save" | "once" | "refresh") => {
    setChecking(true);
    setMessage("");
    try {
      const result = await readQuota(active.token, active.controller.signal);
      if (session.current !== active) return;
      if (mode === "save") {
        try {
          await rememberToken(active.token, active.controller.signal);
          if (session.current === active) setStorage("saved");
        } catch {
          if (session.current === active) setStorage("unavailable");
        }
      }
      if (session.current === active) {
        setConnected(true);
        setQuota(result);
      }
    } catch (e) {
      if (session.current !== active) return;
      // An offline refresh must not erase an already verified credential.
      if (mode !== "refresh") session.current = null;
      else setQuota(null);
      setMessage(e instanceof TypeError || e instanceof DOMException ? "无法连接 Hugging Face，请检查网络。" : (e as Error).message);
    } finally {
      if (!active.controller.signal.aborted) setChecking(false);
    }
  }, []);

  useEffect(() => {
    let disposed = false;
    let version = 0;
    async function restore() {
      const attempt = ++version;
      try {
        const token = await loadToken();
        if (disposed || attempt !== version) return;
        if (!token) { setChecking(false); return; }
        const active = { token, controller: new AbortController() };
        session.current = active;
        setStorage("saved");
        setConnected(true);
        await check(active, "refresh");
      } catch {
        if (disposed || attempt !== version) return;
        setStorage("unavailable");
        setChecking(false);
      }
    }

    function cleared() {
      version++;
      reset();
      setChecking(false);
    }
    function onShow(event: PageTransitionEvent) {
      if (!event.persisted) return;
      reset();
      setChecking(true);
      void restore();
    }
    // Send only a deletion notice, never the token, to other open tabs.
    let notices: BroadcastChannel | null = null;
    try {
      notices = new BroadcastChannel("caesura-logout");
    } catch { /* Some browsers disallow cross-tab notifications. */ }
    channel.current = notices;
    notices?.addEventListener("message", cleared);
    window.addEventListener("pageshow", onShow);
    void restore();
    return () => {
      disposed = true;
      window.removeEventListener("pageshow", onShow);
      notices?.close();
      channel.current = null;
      session.current?.controller.abort();
      session.current = null;
    };
  }, [check, reset]);

  function connect() {
    if (checking) return;
    const active = { token: input.current?.value.trim() ?? "", controller: new AbortController() };
    if (input.current) input.current.value = "";
    session.current = active;
    void check(active, remember ? "save" : "once");
  }

  function refresh() {
    if (session.current && !checking) void check(session.current, "refresh");
  }

  async function disconnect() {
    reset();
    setChecking(true);
    try {
      if (storage !== "none") {
        await forgetToken();
        channel.current?.postMessage("cleared");
      }
    } catch {
      setStorage("clear-failed");
      setMessage("本页已断开，但未能删除本机记录。请重试或清除此网站数据。");
    } finally {
      setChecking(false);
    }
  }

  async function generate(payload: typeof DEFAULTS & { text: string }, signal: AbortSignal) {
    if (checking || (connected && !quota)) throw new Error("请先刷新个人额度。");
    if (!quota) {
      if (input.current?.value.trim()) throw new Error("请先点击「连接并查询额度」，或清空 Token 使用匿名额度。");
      return fetch(CAESURA_PATH, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload), signal,
      });
    }
    const active = session.current;
    if (!active) throw new Error("个人连接已断开，请重新连接。");
    const combined = AbortSignal.any([signal, active.controller.signal]);
    const available = await readQuota(active.token, combined);
    combined.throwIfAborted();
    setQuota(available);
    // The author's Space reserves up to 60 GPU seconds per job.
    if (available.current < 60) throw new Error("剩余额度不足本段预留的 60 秒，请等额度重置后继续。");
    const data = speakData(payload);
    if (!data) throw new Error("请检查稿件及声音设置。");
    return synthesizeCaesura(data, combined, active.token);
  }

  const panel = <div className={styles.account}>
    <strong>{quota ? "已连接 · 个人额度" : checking ? "正在检查个人额度…" : connected ? "个人额度待确认" : "匿名共享额度"}</strong>
    {connected ? <>
      {storage === "saved" && <p>已在此浏览器记住，下次自动连接。</p>}
      {storage === "none" && <p>仅本次使用，离开后不保存。</p>}
      {quota && <p aria-live="polite">剩余 {time(quota.current)} / {time(quota.base)}（GPU 时间）<br />
        {quota.resetsAt ? "重置时间：" + new Date(quota.resetsAt).toLocaleString("zh-CN", { timeZone: "Asia/Shanghai", hour12: false }) + "（北京时间）" : "本轮尚未开始计时"}
      </p>}
      <button type="button" disabled={checking} onClick={refresh}>{checking ? "查询中…" : "刷新额度"}</button>
      <button type="button" onClick={disconnect}>断开并清除</button>
    </> : <details>
      <summary>使用我的 Hugging Face 额度</summary>
      <p>浏览器直连 Hugging Face。共用设备请取消勾选，避免他人使用你的额度。</p>
      <label>Hugging Face Token
        <input ref={input} type="password" autoComplete="off" spellCheck={false} autoCapitalize="none"
          placeholder="粘贴 hf_ 开头的 Read Token" disabled={checking} />
      </label>
      <label className={styles.remember}>
        <input type="checkbox" checked={remember} onChange={e => setRemember(e.target.checked)} disabled={checking} />
        在此浏览器记住我
      </label>
      <button type="button" disabled={checking} onClick={connect}>{checking ? "验证中…" : "连接并查询额度"}</button>
    </details>}
    {storage === "unavailable" && <p role="alert">本机存储不可用，当前连接仅在本页有效。</p>}
    {message && <p role="alert">{message}</p>}
    {!connected && (storage === "clear-failed" || storage === "unavailable") &&
      <button type="button" disabled={checking} onClick={disconnect}>清除本机记录</button>}
  </div>;
  return { panel, checking: checking || (connected && !quota), generate, refresh: quota ? refresh : undefined };
}
