import type { PluginEventInput, PluginGenerateInput, PluginMessage } from "@karakuri/plugin-sdk";
import { Engine, type Host } from "../src/engine.js";
import { Store } from "../src/store.js";

export const TZ = "Asia/Tokyo";
export const silent = { debug() {}, info() {}, warn() {}, error() {} };

export const user = (id: string, text: string, at: string): PluginMessage => ({ id, author: { type: "user" }, text, at });
export const bot = (id: string, text: string, at: string): PluginMessage => ({ id, author: { type: "assistant" }, text, at });
export const notice = (id: string, text: string, at: string, name = "メール"): PluginMessage => ({ id, author: { type: "event", name, external: true }, text, at });
/** ぜんまいが届けた知らせ（会話に残る形） */
export const zenmai = (id: string, text: string, at: string): PluginMessage => ({ id, author: { type: "event", name: "ぜんまい", pluginId: "zenmai", external: false }, text, at });

/** 時計と karakuri を差し替えた ぜんまい */
export function rig(start = "2026-12-21T03:00:00Z") {
  let now = new Date(start);
  let n = 0;
  const store = new Store(":memory:");
  store.saveConfig({ ...store.config(), botIds: ["alice"], modelId: "m1", timezone: TZ });
  const messages: PluginMessage[] = [];
  const delivered: PluginEventInput[] = [];
  const calls: PluginGenerateInput[] = [];
  let answer = (_i: PluginGenerateInput) => "結果: []";
  const host: Host = {
    history: async (_b, q = {}) => {
      const end = q.before ? messages.findIndex((m) => m.id === q.before) : messages.length;
      const limit = q.limit ?? 20;
      return { messages: messages.slice(Math.max(0, end - limit), end), hasMore: end - limit > 0 };
    },
    generate: async (i) => {
      calls.push(i);
      return { text: answer(i), truncated: false };
    },
    deliver: async (i) => {
      delivered.push(i);
      return { accepted: true, inboxId: `inb${delivered.length}` };
    },
    bots: async () => [{ id: "alice", name: "アリス" }],
    models: async () => [{ id: "m1", name: "M1", providerId: "p", contextWindow: 8000, maxTokens: 1000, input: ["text"] }],
  };
  const engine = new Engine({ store, logger: silent, now: () => now, id: (p) => `${p}${++n}` });
  engine.attach(host);
  return {
    store,
    engine,
    messages,
    delivered,
    calls,
    setAnswer: (f: (i: PluginGenerateInput) => string) => (answer = f),
    host,
    advance: (minutes: number) => (now = new Date(now.getTime() + minutes * 60_000)),
    at: () => now,
  };
}

