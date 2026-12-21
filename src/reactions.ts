// 届けた知らせへの反応と、反応から作る好みの提案
import type { PluginMessage } from "@karakuri/plugin-sdk";
import { normalize, parseAfterMarker, str } from "./text.js";
import { formatLocal } from "./time.js";
import type { Candidate, Config, Reaction } from "./types.js";

/** 届けてからこの間にユーザーが話せば「返事あり」、話さなければ「反応なし」 */
export const REPLY_WINDOW_MS = 24 * 3600_000;
/** 同じ話題でこの回数続けて反応がなければ、その話題を止める */
export const IGNORED_IN_A_ROW = 3;
/** 自動で止める日数 */
export const AUTO_MUTE_DAYS = 14;

/** 会話の中から、この候補を届けた知らせを探す */
export function findDelivery(c: Candidate, messages: PluginMessage[]): number {
  const from = new Date(c.deliveredAt ?? c.createdAt).getTime() - 60_000;
  const head = normalize(c.summary).slice(0, 30);
  return messages.findIndex((m) => m.author.type === "event" && m.author.pluginId === "zenmai" && new Date(m.at).getTime() >= from && normalize(m.text).includes(head));
}

/** 届けた後の会話から反応を決める。まだ決められなければ undefined */
export function reactionOf(c: Candidate, messages: PluginMessage[], now: Date): Reaction | undefined {
  const i = findDelivery(c, messages);
  if (i < 0) return undefined;
  const at = new Date(messages[i]!.at).getTime();
  const replied = messages.slice(i + 1).some((m) => m.author.type === "user" && new Date(m.at).getTime() - at <= REPLY_WINDOW_MS);
  if (replied) return "replied";
  return now.getTime() - at > REPLY_WINDOW_MS ? "ignored" : undefined;
}

/** 同じ話題の、反応の決まった最後の数件がすべて「反応なし」か */
export function ignoredInARow(all: Candidate[], topic: string): boolean {
  const t = normalize(topic);
  const same = all
    .filter((c) => c.status === "delivered" && c.reaction && normalize(c.topic) === t)
    .sort((a, b) => (a.deliveredAt ?? "").localeCompare(b.deliveredAt ?? ""))
    .slice(-IGNORED_IN_A_ROW);
  return same.length === IGNORED_IN_A_ROW && same.every((c) => c.reaction === "ignored");
}

const REACTION_TEXT: Record<Reaction, string> = { replied: "返事があった", tapped: "「進めて」が押された", ignored: "反応がなかった", rejected: "「要らない」と言われた" };

/** 判断に添える、最近の受け入れと却下の例 */
export function examples(all: Candidate[], max = 6): string[] {
  return all
    .filter((c) => c.reaction || c.label)
    .slice(0, max)
    .map((c) => {
      const what = c.reaction ? `届けた → ${REACTION_TEXT[c.reaction]}` : c.label === "want" ? "届けなかった → ユーザーは「届けてほしかった」" : `${c.status === "shadow" ? "届けるとした" : "届けなかった"} → ユーザーは「黙っていてよい」`;
      return `「${c.summary}」（${c.topic}）：${what}`;
    });
}

export function suggestPrompt(o: { history: Candidate[]; c: Config; now: Date; tz: string }): { system: string; text: string } {
  return {
    system: [
      "あなたは、Bot が自分から話しかけるときの、ユーザーの好みをまとめる係です。",
      "これまでの知らせと、ユーザーの反応（返事・無視・「要らない」・印）から、次に気をつけることを最大 3 件、提案します。ユーザーが承認したものだけが使われます。",
      "提案は 1 文（60 字まで）で、拾う・黙る・伝え方のどれかについて具体的に書く（「家計簿アプリの話は、朝の見回りでまとめて伝える」）。根拠の薄いものは出さない。今の好みと同じものは出さない。",
      "書き方：まず「下書き:」として傾向を短く書く。最後に「結果:」に続けて JSON の配列だけを書く。なければ []。",
      '結果: [{"text": "…", "reason": "…"}]',
    ].join("\n"),
    text: [
      `今：${formatLocal(o.now, o.tz)}`,
      "",
      `今の好み：${o.c.preferences.length ? o.c.preferences.map((p) => `\n- ${p}`).join("") : "なし"}`,
      `止めている話題：${o.c.mutedTopics.map((m) => m.topic).join("、") || "なし"}`,
      "",
      "これまでの知らせ（新しい順）：",
      ...o.history.map((c) => `- ${formatLocal(c.decision?.at ?? c.createdAt, o.tz)}［${c.topic}］「${c.summary}」：${c.status === "delivered" ? `届けた${c.reaction ? `、${REACTION_TEXT[c.reaction]}` : ""}` : c.status === "shadow" ? "届けるとした（影）" : "届けなかった"}${c.label === "want" ? "、ユーザーは「届けてほしかった」" : c.label === "skip" ? "、ユーザーは「黙っていてよい」" : ""}`),
    ].join("\n"),
  };
}

export function readSuggestions(answer: string, current: string[]): { text: string; reason: string }[] {
  const raw = parseAfterMarker(answer, "[");
  if (!Array.isArray(raw)) throw new Error("答えが配列ではありません");
  const have = new Set(current.map(normalize));
  const out: { text: string; reason: string }[] = [];
  for (const r of raw as Record<string, unknown>[]) {
    const text = str(r?.text, 100);
    if (!text || have.has(normalize(text)) || out.length >= 3) continue;
    have.add(normalize(text));
    out.push({ text, reason: str(r?.reason, 200) ?? "" });
  }
  return out;
}
