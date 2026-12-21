import { describe, expect, it } from "vitest";
import { readJudgement } from "../src/judge.js";
import { readReview } from "../src/review.js";
import { formatLocal, inQuietHours, parseLocal, tomorrowAt } from "../src/time.js";
import { createToolDriver } from "../src/tools.js";
import type { Candidate } from "../src/types.js";
import { bot, rig, TZ, user } from "./rig.js";


describe("地方時", () => {
  it("地方時と瞬間を行き来し、曜日はコードで付ける", () => {
    const d = parseLocal("2026-12-22T09:00", TZ)!;
    expect(d.toISOString()).toBe("2026-12-22T00:00:00.000Z");
    expect(formatLocal(d, TZ)).toBe("2026-12-22（火）09:00");
    expect(parseLocal("2026-02-30T09:00", TZ)).toBeUndefined();
    expect(parseLocal("明日", TZ)).toBeUndefined();
    // 21 日 23:30 JST の翌朝は 22 日 9:00 JST
    expect(tomorrowAt(new Date("2026-12-21T14:30:00Z"), TZ, "09:00").toISOString()).toBe("2026-12-22T00:00:00.000Z");
    // 22 日 0:30 JST の翌朝は 23 日
    expect(tomorrowAt(new Date("2026-12-21T15:30:00Z"), TZ, "09:00").toISOString()).toBe("2026-12-23T00:00:00.000Z");
  });

  it("日をまたぐ静かな時間", () => {
    const at = (hhmm: string) => parseLocal(`2026-12-21T${hhmm}`, TZ)!;
    expect(inQuietHours(at("23:30"), TZ, "23:00", "07:00")).toBe(true);
    expect(inQuietHours(at("06:59"), TZ, "23:00", "07:00")).toBe(true);
    expect(inQuietHours(at("07:00"), TZ, "23:00", "07:00")).toBe(false);
    expect(inQuietHours(at("13:00"), TZ, "12:00", "14:00")).toBe(true);
    expect(inQuietHours(at("13:00"), TZ, "00:00", "00:00")).toBe(false);
  });
});

describe("振り返りの答えを確かめる", () => {
  const now = new Date("2026-12-21T03:00:00Z"); // 12:00 JST
  const fresh = [
    user("m1", "見積もりは明日には届くはずなんだよね", "2026-12-21T02:00:00Z"),
    bot("m2", "届いたら比べましょう。明日の朝に確認しますね", "2026-12-21T02:00:05Z"),
  ];
  const read = (items: unknown[], open: string[] = []) => readReview(`下書き:\n- …\n結果: ${JSON.stringify(items)}`, { fresh, now, tz: TZ, open });

  it("ユーザーの発言の引用だけを受け取り、時刻は地方時として読む", () => {
    const r = read([
      { type: "check_later", text: "見積もりが届いたか確かめる", topic: "見積もり", quote: "見積もりは明日には届くはず", when: "2026-12-22T10:00" },
      { type: "promise", text: "見積もりを比べる", topic: "見積もり", quote: "明日の朝に確認しますね", when: null },
    ]);
    expect(r.rejected).toEqual([]);
    expect(r.items[0]).toMatchObject({ type: "check_later", dueAt: "2026-12-22T01:00:00.000Z", basis: { messageId: "m1" } });
    // when がなければ翌朝 9 時
    expect(r.items[1]).toMatchObject({ type: "promise", dueAt: "2026-12-22T00:00:00.000Z", basis: { messageId: "m2" } });
  });

  it("会話にない引用・Bot の発言を根拠にした check_later・過去・14 日より先・同じ付箋は捨てる", () => {
    const r = read(
      [
        { type: "check_later", text: "a", quote: "そんなことは言っていない" },
        { type: "check_later", text: "b", quote: "明日の朝に確認しますね" },
        { type: "remind", text: "c", quote: "見積もりは明日には届く", when: "2026-12-20T09:00" },
        { type: "remind", text: "d", quote: "見積もりは明日には届く", when: "2027-02-01T09:00" },
        { type: "check_later", text: "既にある付箋", quote: "見積もりは明日には届く" },
        { type: "unknown", text: "e", quote: "見積もり" },
      ],
      ["既にある付箋"],
    );
    expect(r.items).toEqual([]);
    expect(r.rejected.map((x) => x.reason)).toEqual(["ユーザーの発言に引用がない", "ユーザーの発言に引用がない", "when が過ぎている", "14 日より先", "同じ付箋がある", "種類が違う"]);
  });

  it("下書きの中の JSON は読まない", () => {
    const r = readReview('下書き: [{"type":"check_later","text":"x","quote":"見積もりは明日には届くはず"}]\n結果: []', { fresh, now, tz: TZ, open: [] });
    expect(r.items).toEqual([]);
  });
});

describe("判断の答えを確かめる", () => {
  const cand = (id: string): Candidate => ({ id, botId: "b", source: "review", kind: "reminder", urgency: "today", topic: "t", dedupeKey: id, summary: id, expiresAt: "2099-01-01T00:00:00Z", status: "pending", attempts: 0, createdAt: "2026-12-21T00:00:00Z" });
  const recent = [user("m1", "見積もりもう届いたよ", "2026-12-21T02:00:00Z")];

  it("届けるのは 1 件だけで、「もう出ている」は引用を確かめる", () => {
    const j = readJudgement(
      `結果: ${JSON.stringify([
        { id: "c1", verdict: "deliver", reason: "r1" },
        { id: "c2", verdict: "deliver", reason: "r2" },
        { id: "c3", verdict: "drop", reason: "既に知っている", known_quote: "見積もりもう届いた" },
        { id: "c4", verdict: "drop", reason: "既に知っている", known_quote: "言っていないこと" },
        { id: "zz", verdict: "deliver", reason: "知らない ID" },
      ])}`,
      { candidates: ["c1", "c2", "c3", "c4"].map(cand), recent },
    );
    expect(j.map((x) => [x.id, x.verdict])).toEqual([
      ["c1", "deliver"],
      ["c2", "later"],
      ["c3", "drop"],
      ["c4", "later"],
    ]);
  });
});

describe("振り返り → 付箋 → 候補 → 関門 → 判断", () => {
  it("初めて見る会話は振り返らず、新しい発言から静かになったら振り返る", async () => {
    const r = rig();
    r.messages.push(user("old", "昔の話。見積もりは明日届くはず", "2026-12-20T00:00:00Z"));
    await r.engine.tick();
    expect(r.calls).toHaveLength(0);
    expect(r.store.bot("alice").lastReviewedId).toBe("old");

    r.messages.push(user("m1", "見積もりは明日には届くはずなんだよね", r.at().toISOString()), bot("m2", "届いたら比べましょう", r.at().toISOString()));
    r.advance(5);
    await r.engine.tick();
    expect(r.calls).toHaveLength(0); // まだ静かになっていない

    r.setAnswer(() => `結果: ${JSON.stringify([{ type: "check_later", text: "見積もりが届いたか確かめる", topic: "見積もり", quote: "見積もりは明日には届くはず", when: "2026-12-22T10:00" }])}`);
    r.advance(20);
    await r.engine.tick();
    expect(r.calls).toHaveLength(1);
    expect(r.calls[0]!.text).toContain("振り返る部分");
    // 前回までの分は参考として見せるだけで、振り返る部分には入らない
    expect(r.calls[0]!.text.split("振り返る部分")[1]).not.toContain("昔の話");
    expect(r.store.openFollowUps("alice")).toEqual([expect.objectContaining({ text: "見積もりが届いたか確かめる", requested: false, dueAt: "2026-12-22T01:00:00.000Z" })]);
    expect(r.store.bot("alice").lastReviewedId).toBe("m2");

    // 新しい発言がなければ、もう振り返らない
    r.advance(60);
    await r.engine.tick();
    expect(r.calls).toHaveLength(1);
  });

  it("期日の来た付箋は候補になり、影の運用では届けずに記録だけする", async () => {
    const r = rig();
    r.store.putFollowUp({ id: "fu1", botId: "alice", text: "見積もりが届いたか確かめる", basis: { quote: "見積もりは明日には届くはず" }, dueAt: "2026-12-21T02:00:00Z", requested: false, createdBy: "review", status: "open", createdAt: "2026-12-20T00:00:00Z" });
    r.store.saveBot("alice", { lastReviewedId: "none" });
    r.setAnswer((i) => {
      const id = /- (c\d+)：/.exec(i.text)?.[1];
      return `下書き: 届ける\n結果: [{"id": "${id}", "verdict": "deliver", "reason": "明日来ると言っていた"}]`;
    });
    await r.engine.tick();
    expect(r.store.followUp("fu1")?.status).toBe("done");
    const [c] = r.store.candidates({ botId: "alice" });
    expect(c).toMatchObject({ status: "shadow", source: "followup" });
    expect(r.delivered).toHaveLength(0);
  });

  it("影の運用を切ると届け、静かな時間と 1 日の上限では保留する", async () => {
    const r = rig();
    r.store.saveConfig({ ...r.store.config(), shadow: false, dailyLimit: 1 });
    r.store.saveBot("alice", { lastReviewedId: "none" });
    const add = (id: string) =>
      r.store.putCandidate({ id, botId: "alice", source: "review", kind: "offer", urgency: "today", topic: id, dedupeKey: id, summary: `${id} を調べておく`, basis: { quote: "何も決めてない", at: "2026-12-21T02:00:00Z" }, expiresAt: "2026-12-22T03:00:00Z", status: "pending", attempts: 0, createdAt: r.at().toISOString() });
    r.setAnswer((i) => `結果: [{"id": "${/- (c\w+)：/.exec(i.text)![1]}", "verdict": "deliver", "reason": "よさそう"}]`);

    add("ckyoto");
    await r.engine.tick();
    expect(r.delivered).toHaveLength(1);
    expect(r.delivered[0]).toMatchObject({ botId: "alice", sourceName: "ぜんまい", dedupeKey: "zenmai:ckyoto" });
    expect(r.delivered[0]!.instruction).toContain("聞いて");
    expect(r.delivered[0]!.payload).toContain("「何も決めてない」");
    expect(r.store.candidates({ botId: "alice" })[0]).toMatchObject({ status: "delivered", inboxId: "inb1" });

    // 今日の上限に達したので、次の候補はモデルを呼ばずに保留
    add("cnext");
    const before = r.calls.length;
    await r.engine.tick();
    expect(r.calls.length).toBe(before);
    expect(r.store.candidates({ botId: "alice", status: ["held"] })[0]).toMatchObject({ id: "cnext", decision: { reason: "今日はもう 1 件届けた" } });

    // 翌日の深夜は静かな時間
    r.advance(12 * 60); // 0:00 JST
    await r.engine.tick();
    expect(r.calls.length).toBe(before);
    expect(r.store.candidates({ botId: "alice", status: ["held"] })[0]!.decision?.reason).toBe("静かな時間");
  });

  it("返信中は判断しない。同じ鍵を 7 日以内に届けていれば重ねない", async () => {
    const r = rig();
    r.store.saveConfig({ ...r.store.config(), shadow: false });
    r.store.saveBot("alice", { lastReviewedId: "none" });
    const base = { botId: "alice", source: "review" as const, kind: "reminder" as const, urgency: "today" as const, topic: "t", summary: "s", expiresAt: "2026-12-30T00:00:00Z", attempts: 0 };
    r.store.putCandidate({ ...base, id: "cold", dedupeKey: "same", status: "delivered", deliveredAt: "2026-12-20T00:00:00Z", createdAt: "2026-12-20T00:00:00Z" });
    r.store.putCandidate({ ...base, id: "cnew", dedupeKey: "same", status: "pending", createdAt: r.at().toISOString() });
    r.engine.onEvent({ agentId: "alice", sessionId: "s", event: { type: "run.started", runId: "r", sessionId: "s", userMessage: {} as never } });
    await r.engine.tick();
    expect(r.store.candidates({ status: ["merged"] })[0]?.id).toBe("cnew");
    expect(r.calls).toHaveLength(0);
  });

  it("頼まれた付箋は、影の運用でも関門を通さず届ける。返信中は待つ", async () => {
    const r = rig();
    const f = r.engine.addRequested("bob", "荷物が届いたか確かめる", new Date(r.at().getTime() + 30 * 60_000));
    r.engine.onEvent({ agentId: "bob", sessionId: "s", event: { type: "run.started", runId: "r", sessionId: "s", userMessage: {} as never } });
    r.advance(31);
    await r.engine.tick();
    expect(r.delivered).toHaveLength(0);
    r.engine.onEvent({ agentId: "bob", sessionId: "s", event: { type: "run.completed", runId: "r", usage: {} as never } });
    await r.engine.tick();
    expect(r.delivered).toEqual([expect.objectContaining({ botId: "bob", dedupeKey: `zenmai:${f.id}`, instruction: expect.stringContaining("頼まれて") })]);
    expect(r.store.followUp(f.id)?.status).toBe("done");
  });

  it("読めない判断が続いたら諦める", async () => {
    const r = rig();
    r.store.saveBot("alice", { lastReviewedId: "none" });
    r.store.putCandidate({ id: "cx", botId: "alice", source: "review", kind: "reminder", urgency: "today", topic: "t", dedupeKey: "k", summary: "s", expiresAt: "2026-12-30T00:00:00Z", status: "pending", attempts: 0, createdAt: r.at().toISOString() });
    r.setAnswer(() => "わかりません");
    for (let i = 0; i < 3; i++) await r.engine.tick();
    expect(r.store.candidates()[0]).toMatchObject({ status: "dropped", attempts: 3 });
  });
});

describe("道具 follow_up", () => {
  const ctx = (origin?: string) => ({ runId: "r", sessionId: "s", callId: "c", agentId: "alice", settings: {}, agentSecret: async () => undefined, ...(origin ? { origin } : {}) }) as never;

  it("ユーザーが始めた実行でだけ作れる", async () => {
    const r = rig();
    const driver = createToolDriver(() => r.engine);
    const run = (origin: string | undefined, args: unknown) => driver.execute({} as never, "follow_up", args, ctx(origin));

    const denied = await run("schedule", { text: "x", after_minutes: 10 });
    expect(denied.isError).toBe(true);
    expect(await run(undefined, { text: "x", after_minutes: 10 })).toMatchObject({ isError: true });

    const ok = await run("user", { text: "見積もりを確かめる", at: "2026-12-22T09:00" });
    expect(ok.isError).toBeFalsy();
    expect(ok.content[0]).toMatchObject({ text: expect.stringContaining("2026-12-22（火）09:00") });
    expect(r.store.openFollowUps("alice")[0]).toMatchObject({ requested: true, createdBy: "tool", dueAt: "2026-12-22T00:00:00.000Z" });

    expect(await run("user", { text: "x", at: "2026-12-22T09:00", after_minutes: 5 })).toMatchObject({ isError: true });
    expect(await run("user", { text: "x", at: "2027-03-01T09:00" })).toMatchObject({ isError: true });
  });
});
