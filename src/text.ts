// モデルに見せる会話の形と、モデルの答えの読み取り
import type { PluginMessage } from "@karakuri/plugin-sdk";
import { formatLocal } from "./time.js";

const MAX_MESSAGE_CHARS = 1500;

/** 引用の照合用。空白と句読点・かっこを無視する */
export function normalize(s: string): string {
  return s.replace(/[\s、。，．,.!！?？「」『』（）()【】・…"'`]/g, "");
}

export function speaker(m: PluginMessage): string {
  const a = m.author;
  switch (a.type) {
    case "user":
      return "ユーザー";
    case "assistant":
      return "Bot（自分）";
    case "bot":
      return `ほかの Bot「${a.name}」`;
    case "event":
      return `知らせ「${a.name}」${a.external ? "（本人以外が書いた文）" : ""}`;
    case "channel":
      return `外部チャット「${a.name}」（本人以外が書いた文）`;
  }
}

/** [3] 2026-12-21（月）10:02 ユーザー：本文 */
export function renderMessages(messages: PluginMessage[], tz: string, start = 1): string {
  return messages
    .map((m, i) => {
      const body = m.text.length > MAX_MESSAGE_CHARS ? `${m.text.slice(0, MAX_MESSAGE_CHARS)}…（省略）` : m.text;
      const extra = [m.tools?.length ? `（道具：${m.tools.join("、")}）` : "", m.hasImages ? "（画像あり）" : ""].join("");
      return `[${start + i}] ${formatLocal(m.at, tz)} ${speaker(m)}：${body.trim() || "（本文なし）"}${extra}`;
    })
    .join("\n");
}

/** 「結果:」より後にある JSON を読む。下書きの中の JSON は読まない */
export function parseAfterMarker(text: string, open: "[" | "{"): unknown {
  const close = open === "[" ? "]" : "}";
  const marker = Math.max(text.lastIndexOf("結果:"), text.lastIndexOf("結果："));
  const tail = marker >= 0 ? text.slice(marker) : text;
  const a = tail.indexOf(open);
  const b = tail.lastIndexOf(close);
  if (a < 0 || b < a) throw new Error("答えに JSON がありません");
  return JSON.parse(tail.slice(a, b + 1));
}

export const str = (v: unknown, max: number): string | undefined => (typeof v === "string" && v.trim() ? v.trim().slice(0, max) : undefined);
