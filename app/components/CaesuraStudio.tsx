"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useCaesuraQuota } from "./useCaesuraQuota";
import { DEFAULTS, EMOTIONS, planCaesura, VOICES } from "../lib/caesura";
import { audioSummary, decodeWav, joinOmniWavs } from "../lib/omnivoice-lab";
import styles from "./CaesuraStudio.module.css";

export default function CaesuraStudio({ sourceText }: { sourceText: string }) {
  const [settings, setSettings] = useState(DEFAULTS);
  const account = useCaesuraQuota();
  return <CaesuraJob account={account} key={JSON.stringify([sourceText, settings])} sourceText={sourceText}
    settings={settings} setSettings={setSettings} />;
}

function CaesuraJob({ sourceText, settings, setSettings, account }: {
  account: ReturnType<typeof useCaesuraQuota>;
  sourceText: string;
  settings: typeof DEFAULTS;
  setSettings: (value: typeof DEFAULTS) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(0);
  const [error, setError] = useState("");
  const [url, setUrl] = useState("");
  const controller = useRef<AbortController | null>(null);
  const audio = useRef<Blob[]>([]);
  const plan = useMemo(() => {
    try { return { parts: sourceText.trim() ? planCaesura(sourceText) : [], error: "" }; }
    catch (e) { return { parts: [], error: (e as Error).message }; }
  }, [sourceText]);

  useEffect(() => () => { controller.current?.abort(); controller.current = null; }, []);
  useEffect(() => () => { if (url) URL.revokeObjectURL(url); }, [url]);

  async function run() {
    if (account.checking || controller.current || !plan.parts.length) return;
    const task = new AbortController();
    controller.current = task;
    const saved = audio.current;
    setBusy(true);
    setError("");
    setUrl("");
    if (saved.length === plan.parts.length) { saved.length = 0; setDone(0); }
    try {
      for (const part of plan.parts.slice(saved.length)) {
        const result = await account.generate({ ...settings, text: part.text }, task.signal);
        if (!result.ok) throw new Error((await result.json().catch(() => null))?.error || "服务暂时不可用。");
        const blob = await result.blob();
        const { samples } = decodeWav(await blob.arrayBuffer());
        if (audioSummary(samples).speechSeconds < 0.08) throw new Error("这一段没有可用的语音。");
        if (task.signal.aborted) return;
        saved.push(blob);
        setDone(saved.length);
      }
      const file = saved.length === 1 ? saved[0] : await joinOmniWavs(
        plan.parts.map(({ boundary }, i) => ({ boundary, audio: saved[i] })),
      );
      if (!task.signal.aborted) setUrl(URL.createObjectURL(file));
    } catch (e) {
      if (task.signal.aborted) setError("已停止。继续时会保留本页已完成的段落。");
      else setError((saved.length < plan.parts.length ? "第 " + (saved.length + 1) + " 段：" : "合成失败：") +
        (e instanceof TypeError ? "网络连接失败，请重试。" : (e as Error).message));
    } finally {
      if (controller.current === task) {
        controller.current = null;
        setBusy(false);
        void account.refresh?.();
      }
    }
  }

  const total = plan.parts.length;
  const resume = done > 0 && done < total;
  return (
    <section className={styles.panel} aria-label="Caesura 1.3">
      <h3>Caesura 1.3</h3>
      <p>自动识别哈萨克语、俄语和英语。新闻稿建议使用平稳语气，减少即兴语气词。</p>
      <fieldset className={styles.connection} disabled={busy}>{account.panel}</fieldset>
      <fieldset disabled={busy}>
        <label>主播音色
          <select value={settings.voice} onChange={e => setSettings({ ...settings, voice: e.target.value })}>
            {Object.entries(VOICES).map(([group, voices]) => <optgroup key={group} label={group}>
              {voices.map(v => <option key={v} value={v}>{v[0].toUpperCase() + v.slice(1)} · {group}</option>)}
            </optgroup>)}
          </select>
        </label>
        <label>情绪
          <select value={settings.emotion} onChange={e => setSettings({ ...settings, emotion: e.target.value })}>
            {Object.entries(EMOTIONS).map(([v, label]) => <option key={v} value={v}>{label}</option>)}
          </select>
        </label>
        <label>表达方式
          <select value={settings.level} onChange={e => setSettings({ ...settings, level: Number(e.target.value) })}>
            <option value="0">平稳 · 新闻</option><option value="1">生动 · 对话</option><option value="2">活泼 · 故事</option>
          </select>
        </label>
        <label>表达引导强度
          <select value={settings.strength} onChange={e => setSettings({ ...settings, strength: Number(e.target.value) })}>
            {[1, 1.5, 2, 2.5, 3].map(n => <option key={n} value={n}>{n === 1 ? "1 · 关闭引导" : n}</option>)}
          </select>
        </label>
      </fieldset>
      <p>点击生成会将稿件逐段发送到 <a href="https://huggingface.co/spaces/manifestro/caesura" target="_blank" rel="noreferrer">作者的公开服务</a>。请勿输入敏感内容。修改稿件或设置将清除当前进度和音频。</p>
      <button className="generate-button" type="button" disabled={!total || (!busy && account.checking)}
        onClick={() => busy ? controller.current?.abort() : void run()}>
        <span className="button-icon">{busy ? "■" : "▶"}</span>
        <span><strong>{busy ? "停止生成" : url ? "重新生成" : resume ? "从第 " + (done + 1) + " 段继续" : "生成 Caesura 配音"}</strong>
          <small aria-live="polite">{total ? "已完成 " + done + " / " + total + " 段 · 24 kHz WAV" : "在上方输入稿件"}</small></span>
      </button>
      {(plan.error || error) && <p role="alert">{plan.error || error}</p>}
      {url && <div className="audio-ready">
        <audio controls src={url} preload="metadata" />
        <a className="download-link" href={url} download={"caesura-1.3-" + settings.voice + ".wav"}>↓ 下载 WAV</a>
      </div>}
    </section>
  );
}
