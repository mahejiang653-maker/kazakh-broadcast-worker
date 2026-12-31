import { useEffect, useRef, useState } from "react";
import { readQuota, type Quota } from "../lib/caesura-quota";
import { CAESURA_PATH, speakData, type DEFAULTS } from "../lib/caesura";
import { synthesizeCaesura } from "../lib/caesura-transport";
import styles from "./CaesuraStudio.module.css";

function time(seconds: number) {
  return Math.floor(seconds / 60) + " 分 " + Math.floor(seconds % 60) + " 秒";
}

export function useCaesuraQuota() {
  const input = useRef<HTMLInputElement>(null);
  const session = useRef<{ token: string; controller: AbortController } | null>(null);
  const [quota, setQuota] = useState<Quota | null>(null);
  const [message, setMessage] = useState("");
  const [checking, setChecking] = useState(false);

  function disconnect() {
    session.current?.controller.abort();
    session.current = null;
    if (input.current) input.current.value = "";
    setChecking(false);
    setQuota(null);
    setMessage("");
  }

  useEffect(() => {
    window.addEventListener("pagehide", disconnect);
    return () => {
      window.removeEventListener("pagehide", disconnect);
      session.current?.controller.abort();
      session.current = null;
    };
  }, []);

  async function connect() {
    const existing = session.current;
    const active = existing ?? { token: input.current?.value.trim() ?? "", controller: new AbortController() };
    if (input.current) input.current.value = "";
    session.current = active;
    setChecking(true);
    setMessage("");
    try {
      const result = await readQuota(active.token, active.controller.signal);
      if (session.current === active) setQuota(result);
    } catch (e) {
      if (session.current !== active) return;
      if (!existing) session.current = null;
      setMessage(e instanceof TypeError || e instanceof DOMException ? "无法连接 Hugging Face，请检查网络。" : (e as Error).message);
    } finally {
      if (!active.controller.signal.aborted) setChecking(false);
    }
  }

  async function generate(payload: typeof DEFAULTS & { text: string }, signal: AbortSignal) {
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
    <strong>{quota ? "已连接 · 个人额度" : "匿名共享额度"}</strong>
    {quota ? <>
      <p aria-live="polite">剩余 {time(quota.current)} / {time(quota.base)}（GPU 时间）<br />
        {quota.resetsAt ? "重置时间：" + new Date(quota.resetsAt).toLocaleString("zh-CN", { timeZone: "Asia/Shanghai", hour12: false }) + "（北京时间）" : "本轮尚未开始计时"}
      </p>
      <button type="button" disabled={checking} onClick={connect}>{checking ? "查询中…" : "刷新额度"}</button>
      <button type="button" onClick={disconnect}>断开并清除</button>
    </> : <details>
      <summary>使用我的 Hugging Face 额度</summary>
      <p>Token 仅在本页临时使用，由浏览器直连 Hugging Face。刷新或切换引擎后需重新连接。</p>
      <label>Hugging Face Token
        <input ref={input} type="password" autoComplete="off" spellCheck={false} autoCapitalize="none"
          placeholder="粘贴 hf_ 开头的 Read Token" disabled={checking} />
      </label>
      <button type="button" disabled={checking} onClick={connect}>{checking ? "验证中…" : "连接并查询额度"}</button>
    </details>}
    {message && <p role="alert">{message}</p>}
  </div>;
  return { panel, checking, generate, refresh: quota ? () => session.current && connect() : undefined };
}
