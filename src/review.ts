// ① 静かになった会話の振り返り：後で確かめること（付箋）と、申し出（候補）を拾う
import type { PluginMessage } from "@karakuri/plugin-sdk";
import { normalize, parseAfterMarker, renderMessages, str } from "./text.js";
import { formatLocal, parseLocal, tomorrowAt } from "./time.js";

export type ReviewType = "check_later" | "remind" | "promise" | "offer";

export interface ReviewItem {
  type: ReviewType;
  text: string;
  topic: string;
  /** きっかけの発言 */
  basis: { messageId: string; quote: string; at: string };
  /** offer 以外：いつ確かめるか */
  dueAt?: string;
}

export interface ReviewResult {
  items: ReviewItem[];
  rejected: { text: string; reason: string }[];
}

/** 1 回の振り返りで拾う上限 */
export const MAX_ITEMS = 3;
const MIN_QUOTE = 4;
const MAX_DAYS = 14;
const DEFAULT_CHECK_TIME = "09:00";

export function reviewPrompt(o: { context: PluginMessage[]; fresh: PluginMessage[]; now: Date; tz: string; sensitive: boolean; open: string[]; preferences?: string[] }): { system: string; text: string } {
  const system = [
    "あなたは、ユーザーと Bot の会話を後から読み返す係です。会話が静かになった今、「後で Bot から声をかけると、ユーザーが助かること」を拾います。",
    "拾うのは、会話ではっきり言われたことだけです。推測・願望・仮の話・冗談・答えて終わった質問・雑談からは拾いません。何も拾わないのが普通です。",
    "",
    "種類：",
    "- check_later：ユーザーが「〜が来るはず」「〜の結果待ち」など、後で状況が変わると言ったこと。変わった頃に確かめる",
    "- remind：ユーザーが期限や予定を言ったこと（「金曜までに出す」）。期限の前に思い出させる",
    "- promise：Bot（自分）が「後で確認します」「明日また調べます」と約束したこと",
    "- offer：Bot が先に調べたり下書きしたりしておくと助かりそうなこと（「来週の京都、何も決めてない」）。調べてよいか聞く申し出になる",
    "",
    "決まり：",
    "- quote は、根拠の発言から一字一句そのまま写す（8〜40 字）。promise は Bot（自分）の発言、ほかはユーザーの発言から写す",
    "- 「本人以外が書いた文」（知らせ・外部チャット）は根拠にしない",
    sensitive(false),
    "- when は確かめる地方時（YYYY-MM-DDTHH:mm）。「明日」「金曜」などは、その発言の日時を基準に直す。言われていなければ null（翌朝になる）。今から 14 日より先は拾わない",
    "- text は後で Bot が読んで分かる 1 文（60 字まで）。topic は話題の短い名前（「見積もり」「京都旅行」）",
    "- すでに登録してある付箋と同じことは拾わない",
    "- 最大 3 件",
    "",
    "書き方：まず「下書き:」として、振り返る部分の発言を 1 件 1 行で見て、拾う／拾わないとその理由を短く書く。最後に「結果:」に続けて JSON の配列だけを書く。何もなければ []。",
    '結果: [{"type": "check_later", "text": "…", "topic": "…", "quote": "…", "when": "2026-12-22T09:00"}]',
  ].join("\n");
  return {
    system: o.sensitive ? system.replace(sensitive(false), sensitive(true)) : system,
    text: [
      `今：${formatLocal(o.now, o.tz)}（${o.tz}）`,
      "",
      ...(o.context.length ? ["これまでの流れ（参考。ここからは拾わない）：", renderMessages(o.context, o.tz), ""] : []),
      "振り返る部分：",
      renderMessages(o.fresh, o.tz, o.context.length + 1),
      "",
      `登録してある付箋：${o.open.length ? o.open.map((t) => `\n- ${t}`).join("") : "なし"}`,
      ...(o.preferences?.length ? ["", "ユーザーの好み（守る）：", ...o.preferences.map((p) => `- ${p}`)] : []),
    ].join("\n"),
  };
}

function sensitive(on: boolean): string {
  return on ? "- 感情・健康・人間関係・お金の話も、はっきり言われたことなら拾ってよい" : "- 感情・健康・人間関係・お金の話は拾わない";
}

/** モデルの答えを、引用と日時をコードで確かめてから受け取る */
export function readReview(answer: string, o: { fresh: PluginMessage[]; now: Date; tz: string; open: string[] }): ReviewResult {
  const raw = parseAfterMarker(answer, "[");
  if (!Array.isArray(raw)) throw new Error("答えが配列ではありません");
  const items: ReviewItem[] = [];
  const rejected: ReviewResult["rejected"] = [];
  const seen = new Set(o.open.map(normalize));
  const hasUser = o.fresh.some((m) => m.author.type === "user");
  for (const r of raw as Record<string, unknown>[]) {
    const text = str(r?.text, 120);
    const reject = (reason: string) => rejected.push({ text: text ?? JSON.stringify(r).slice(0, 120), reason });
    const type = r?.type;
    if (type !== "check_later" && type !== "remind" && type !== "promise" && type !== "offer") {
      reject("種類が違う");
      continue;
    }
    const quote = str(r.quote, 200);
    if (!text || !quote) {
      reject("text か quote がない");
      continue;
    }
    if (items.length >= MAX_ITEMS) {
      reject("上限を超えた");
      continue;
    }
    const q = normalize(quote);
    if (q.length < MIN_QUOTE) {
      reject("引用が短すぎる");
      continue;
    }
    const wanted = type === "promise" ? "assistant" : "user";
    const src = o.fresh.find((m) => m.author.type === wanted && normalize(m.text).includes(q));
    if (!src) {
      reject(type === "promise" ? "Bot の発言に引用がない" : "ユーザーの発言に引用がない");
      continue;
    }
    if (type === "promise" && !hasUser) {
      reject("ユーザーの発言がないやりとりの約束");
      continue;
    }
    if (seen.has(normalize(text))) {
      reject("同じ付箋がある");
      continue;
    }
    let dueAt: string | undefined;
    if (type !== "offer") {
      const when = str(r.when, 30);
      const at = when ? parseLocal(when, o.tz) : tomorrowAt(o.now, o.tz, DEFAULT_CHECK_TIME);
      if (!at) {
        reject("when が読めない");
        continue;
      }
      if (at.getTime() <= o.now.getTime()) {
        reject("when が過ぎている");
        continue;
      }
      if (at.getTime() > o.now.getTime() + MAX_DAYS * 86_400_000) {
        reject("14 日より先");
        continue;
      }
      dueAt = at.toISOString();
    }
    seen.add(normalize(text));
    items.push({ type, text, topic: str(r.topic, 40) ?? text.slice(0, 20), basis: { messageId: src.id, quote, at: src.at }, ...(dueAt ? { dueAt } : {}) });
  }
  return { items, rejected };
}
