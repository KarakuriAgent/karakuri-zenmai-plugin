// Bot の道具：付箋（後で 1 度だけ確かめて伝える）
import type { ToolDriver } from "@karakuri/plugin-sdk";
import type { Engine } from "./engine.js";
import { formatLocal, parseLocal } from "./time.js";

export const FOLLOW_UP = "follow_up";
const MAX_MINUTES = 14 * 24 * 60;

const reply = (text: string, isError = false) => ({ content: [{ type: "text" as const, text }], ...(isError ? { isError: true } : {}) });

export function createToolDriver(engine: () => Engine | undefined): ToolDriver {
  return {
    kind: "zenmai",
    label: "ぜんまい",
    description: "後で 1 度だけ確かめて、結果をユーザーに伝える付箋",
    multiple: false,
    fields: [],
    parseConfig: () => ({}),
    discover: async () => [
      {
        name: FOLLOW_UP,
        label: "付箋",
        description: [
          "後で 1 度だけ確かめて、結果をユーザーに伝える付箋を作る。決めた時刻に、あなたがもう一度起こされる。",
          "ユーザーに「後で確認して」「明日また教えて」と頼まれたとき、またはユーザーが後で結果を知りたいはずの話をしたとき（「見積もりは明日来るはず」など）に使う。聞かずに作ってよく、作ったら一言伝える。",
          "14 日以内の 1 回だけ。毎日・毎週の繰り返しには予定（save_schedule）を使う。ユーザーが始めたやりとりの中でだけ使える。",
          "時刻は at（ユーザーの地方時 YYYY-MM-DDTHH:mm）か after_minutes のどちらか 1 つ。",
        ].join("\n"),
        inputSchema: {
          type: "object",
          properties: {
            text: { type: "string", description: "そのとき何を確かめて伝えるか。後で読んで分かる 1 文" },
            at: { type: "string", description: "確かめる日時（ユーザーの地方時）。例：2026-12-22T09:00" },
            after_minutes: { type: "integer", description: "今から何分後に確かめるか" },
          },
          required: ["text"],
        },
        defaultAction: "allow",
      },
    ],
    execute: async (_p, tool, raw, ctx) => {
      if (tool !== FOLLOW_UP) return reply(`'${tool}' という道具はありません`, true);
      // 予定・知らせ・外部チャットから始まった実行では作らない（自分で自分を起こし続けないため）
      if (ctx.origin !== "user") return reply("付箋は、ユーザーが始めたやりとりの中でだけ作れます。必要ならユーザーに伝えてください", true);
      const e = engine();
      if (!e) return reply("ぜんまいがまだ動いていません", true);
      const a = (raw ?? {}) as Record<string, unknown>;
      const text = typeof a.text === "string" ? a.text.trim().slice(0, 300) : "";
      if (!text) return reply("text を指定してください", true);
      const tz = e.tz();
      const hasAt = typeof a.at === "string" && a.at.trim() !== "";
      const hasAfter = a.after_minutes !== undefined && a.after_minutes !== null && a.after_minutes !== "";
      if (hasAt === hasAfter) return reply("時刻は at か after_minutes のどちらか 1 つを指定してください", true);
      let due: Date | undefined;
      if (hasAfter) {
        const n = Number(a.after_minutes);
        if (!Number.isInteger(n) || n < 1 || n > MAX_MINUTES) return reply(`after_minutes は 1 以上 ${MAX_MINUTES} 以下の整数で指定してください`, true);
        due = new Date(e.current().getTime() + n * 60_000);
      } else {
        due = parseLocal(String(a.at), tz);
        if (!due) return reply("at は YYYY-MM-DDTHH:mm の形で指定してください", true);
      }
      try {
        const f = e.addRequested(ctx.agentId, text, due);
        return reply(`付箋を作りました（${f.id}）。${formatLocal(f.dueAt, tz)} に確かめます`);
      } catch (err) {
        return reply(err instanceof Error ? err.message : String(err), true);
      }
    },
  };
}
