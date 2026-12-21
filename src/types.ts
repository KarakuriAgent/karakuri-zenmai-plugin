// ぜんまいが持つデータの形

export interface MutedTopic {
  topic: string;
  reason: string;
  at: string;
  /** この日時まで止める。なければ解除するまで */
  until?: string;
}

export interface Config {
  /** 振り返りと判断に使う、karakuri に登録したモデル。なければ振り返らない */
  modelId?: string;
  /** 見守る Bot。karakuri の設定で、この Bot の会話を読む許可（allowedBots）も要る */
  botIds: string[];
  /** 影の運用：判断を記録するだけで、Bot には届けない */
  shadow: boolean;
  /** 頼まれていない知らせを 1 日に届ける上限 */
  dailyLimit: number;
  /** 静かな時間（地方時 hh:mm）。この間は頼まれていない知らせを届けない */
  quietStart: string;
  quietEnd: string;
  /** 最後のやりとりからこの分だけ静かになったら振り返る */
  idleMinutes: number;
  /** 見回りの時刻（地方時 hh:mm）。急がない知らせは、ここでまとめて判断する */
  sweepTimes: string[];
  /** 知らせを届ける Bot。空なら、候補の元になった会話の Bot に届ける */
  deliverTo?: string;
  /** 空ならサーバーのタイムゾーン */
  timezone?: string;
  /** 感情・健康・人間関係・お金の話も拾う */
  sensitive: boolean;
  /** ユーザーの好み（ユーザーが書いたか、提案を承認したもの）。振り返りと判断に添える */
  preferences: string[];
  /** 止めている話題 */
  mutedTopics: MutedTopic[];
}

export const DEFAULT_CONFIG: Config = {
  botIds: [],
  shadow: true,
  dailyLimit: 3,
  quietStart: "23:00",
  quietEnd: "07:00",
  idleMinutes: 20,
  sweepTimes: ["08:00", "13:00", "19:00"],
  sensitive: false,
  preferences: [],
  mutedTopics: [],
};

export interface Basis {
  messageId?: string;
  quote: string;
  at?: string;
}

/** 後で 1 度だけ確かめること */
export interface FollowUp {
  id: string;
  botId: string;
  text: string;
  /** 話題（止めた話題と照らす） */
  topic?: string;
  /** きっかけの発言 */
  basis?: Basis;
  dueAt: string;
  /** ユーザーに頼まれたもの（道具で作った）。頼まれたものは関門を通さず、必ず届ける */
  requested: boolean;
  createdBy: "tool" | "review";
  status: "open" | "done" | "cancelled";
  createdAt: string;
  firedAt?: string;
  /** 見回りで、待っていたことが起きたと分かった（その候補の ID） */
  resolvedBy?: string;
}

export type CandidateStatus = "pending" | "held" | "delivered" | "shadow" | "dropped" | "expired" | "merged";
export type Reaction = "replied" | "tapped" | "ignored" | "rejected";
/** 影の運用・黙ったものに、ユーザーが付けた印（問題集になる） */
export type Label = "want" | "skip";

/** 届けるかもしれない知らせ */
export interface Candidate {
  id: string;
  botId: string;
  source: "review" | "followup" | "sweep";
  /** reminder：思い出させる／offer：先に手伝う申し出／change：待っていたことが起きた */
  kind: "reminder" | "offer" | "change";
  /** today は空いたらすぐ判断する。whenever は見回りの時刻にまとめる */
  urgency: "today" | "whenever";
  topic: string;
  /** 同じ知らせを重ねないための鍵。コードで作る */
  dedupeKey: string;
  summary: string;
  basis?: Basis;
  /** 本人以外が書いた文から作った（見回りの change） */
  external?: boolean;
  notBefore?: string;
  expiresAt: string;
  status: CandidateStatus;
  decision?: { stage: "code" | "model"; reason: string; at: string };
  /** 判断にかけた回数（読めない答えが続いたら諦める） */
  attempts: number;
  /** 最後にモデルが「今ではない」とした日時 */
  laterAt?: string;
  /** 最後に判断にかけたときにモデルへ渡した文（問題集に使う） */
  judgedWith?: { system: string; text: string };
  createdAt: string;
  deliveredAt?: string;
  /** 届けた Bot（元の会話の Bot と違うとき） */
  deliveredTo?: string;
  inboxId?: string;
  reaction?: Reaction;
  reactionAt?: string;
  label?: Label;
}

/** 反応から作った、好みの提案。ユーザーが承認したものだけが効く */
export interface Suggestion {
  id: string;
  text: string;
  reason: string;
  status: "pending" | "approved" | "rejected";
  at: string;
}

/** Bot ごとの状態 */
export interface BotState {
  /** ここまで振り返った最後のメッセージ */
  lastReviewedId?: string;
  lastReviewAt?: string;
  /** 最後の振り返りがモデルに届かなかった */
  lastReviewFailed?: boolean;
  /** 最後の振り返りで拾ったもの・捨てたもの（画面に出す） */
  lastReview?: { at: string; picked: string[]; rejected: string[] };
  /** 最後に済ませた見回りの枠（2026-12-21 08:00） */
  lastSweepSlot?: string;
  /** ここまで見回った最後のメッセージ */
  lastSweptId?: string;
  lastSweep?: { at: string; slot: string; note: string };
}
