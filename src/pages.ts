// 部品で作る画面：サイドバーの「ぜんまい」と、設定のタブ
import type { PluginPageHandler, UiActionRequest, UiBlock, UiField, UiPage } from "@karakuri/plugin-sdk";
import type { Engine } from "./engine.js";
import { evalCases, runEval } from "./evaluate.js";
import { dayKey, formatLocal, isTimezone, parseHhmm } from "./time.js";
import { activeMutes, unmute } from "./topics.js";
import type { Candidate, Config } from "./types.js";

const STATUS: Record<Candidate["status"], string> = {
  pending: "待ち",
  held: "保留",
  delivered: "届けた",
  shadow: "届けたはず（影）",
  dropped: "黙った",
  expired: "期限切れ",
  merged: "重複",
};
const KIND: Record<Candidate["kind"], string> = { reminder: "思い出させる", offer: "申し出", change: "待っていたこと" };
const REACTION: Record<NonNullable<Candidate["reaction"]>, string> = { replied: "返事あり", tapped: "進めた", ignored: "反応なし", rejected: "要らない" };
const LABEL: Record<NonNullable<Candidate["label"]>, string> = { want: "届けてほしかった", skip: "黙っていてよい" };
const VERDICT: Record<string, string> = { deliver: "届ける", drop: "黙る", later: "今ではない" };

type Button = { label: string; action: string; style?: "primary" | "secondary" | "danger"; confirm?: string };

const short = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}…` : s);
const muted = (text: string): UiBlock => ({ type: "text", text, style: "muted" });

async function botNames(e: Engine): Promise<Map<string, string>> {
  try {
    return new Map((await e.attached?.bots())?.map((b) => [b.id, b.name]) ?? []);
  } catch {
    return new Map();
  }
}

function setupProblems(c: Config): string[] {
  const out: string[] = [];
  if (!c.modelId) out.push("振り返りと判断に使うモデルを、設定の「ぜんまい」で選んでください");
  if (!c.botIds.length) out.push("見守る Bot を、設定の「ぜんまい」で選んでください");
  return out;
}

/** 候補 1 件のカード。状態に合わせて、反応・印のボタンを付ける */
function candidateCard(x: Candidate, tz: string, botName: string): UiBlock {
  const tags = [STATUS[x.status], KIND[x.kind], botName, x.reaction && REACTION[x.reaction], x.label && `印：${LABEL[x.label]}`].filter(Boolean).join(" ・ ");
  const buttons: Button[] = [];
  if (x.status === "delivered") {
    if (x.kind === "offer" && x.reaction !== "tapped") buttons.push({ label: "進めて", action: `tap:${x.id}`, style: "primary" });
    if (x.reaction !== "rejected") buttons.push({ label: "要らない", action: `reject:${x.id}`, style: "danger", confirm: `「${x.topic}」の話は 30 日黙ります` });
  } else if (x.status === "shadow" || x.status === "dropped" || x.status === "expired") {
    if (x.label !== "want") buttons.push({ label: "届けてほしかった", action: `label:want:${x.id}`, style: "secondary" });
    if (x.label !== "skip") buttons.push({ label: "黙っていてよい", action: `label:skip:${x.id}`, style: "secondary" });
    if (x.label) buttons.push({ label: "印を外す", action: `label:none:${x.id}`, style: "secondary" });
  }
  return {
    type: "card",
    blocks: [
      { type: "text", text: x.summary, style: "body" },
      muted(`${formatLocal(x.decision?.at ?? x.createdAt, tz)} ・ ${tags}`),
      ...(x.decision ? [muted(`理由：${short(x.decision.reason, 160)}`)] : []),
      ...(x.basis ? [muted(`きっかけ：「${short(x.basis.quote, 60)}」`)] : []),
      ...(buttons.length ? [{ type: "buttons" as const, buttons }] : []),
    ],
  };
}

export function mainPage(engine: () => Engine | undefined): PluginPageHandler {
  const render = async (): Promise<UiPage> => {
    const e = engine();
    if (!e) return { title: "ぜんまい", blocks: [muted("まだ動いていません")] };
    const c = e.config();
    const tz = e.tz(c);
    const now = e.current();
    const names = await botNames(e);
    const name = (id: string) => names.get(id) ?? id;
    const today = dayKey(now, tz);
    const recent = e.store.candidates({ limit: 40 });
    const sentToday = recent.filter((x) => (x.status === "delivered" || x.status === "shadow") && x.deliveredAt && dayKey(new Date(x.deliveredAt), tz) === today).length;
    const open = e.store.openFollowUps();
    const suggestions = e.store.suggestions().filter((s) => s.status === "pending");
    const mutes = activeMutes(c, now);
    const blocks: UiBlock[] = [];

    for (const p of setupProblems(c)) blocks.push({ type: "text", text: `⚠ ${p}`, style: "body" });
    for (const [id, p] of e.problems) blocks.push({ type: "text", text: `⚠ ${name(id)}：${p}`, style: "body" });
    if (!e.attached) blocks.push(muted("karakuri とつながる前です"));

    blocks.push(
      {
        type: "stats",
        items: [
          { label: c.shadow ? "今日届けたはず（影）" : "今日届けた", value: `${sentToday} / ${c.dailyLimit}` },
          { label: "開いている付箋", value: String(open.length) },
          { label: "保留中の候補", value: String(recent.filter((x) => x.status === "pending" || x.status === "held").length) },
        ],
      },
      { type: "toggle", label: "影の運用（判断を記録するだけで、頼まれていない知らせは届けない）", value: c.shadow, action: "shadow" },
      {
        type: "buttons",
        buttons: [
          { label: "今すぐ振り返る", action: "review" },
          { label: "今すぐ見回る", action: "sweep", style: "secondary" },
          { label: "今すぐ判断する", action: "gate", style: "secondary" },
        ],
      },
    );

    if (suggestions.length) {
      blocks.push({
        type: "card",
        title: "好みの提案（承認したものだけが効きます）",
        blocks: suggestions.map(
          (s): UiBlock => ({
            type: "card",
            blocks: [
              { type: "text", text: s.text, style: "body" },
              ...(s.reason ? [muted(s.reason)] : []),
              {
                type: "buttons",
                buttons: [
                  { label: "承認", action: `approve:${s.id}`, style: "primary" },
                  { label: "却下", action: `dismiss:${s.id}`, style: "secondary" },
                ],
              },
            ],
          }),
        ),
      });
    }

    const fu: UiBlock[] = open.length
      ? open.map(
          (f): UiBlock => ({
            type: "card",
            blocks: [
              { type: "text", text: f.text, style: "body" },
              muted(`${formatLocal(f.dueAt, tz)} ・ ${name(f.botId)} ・ ${f.requested ? "頼まれた" : "会話から"}${f.basis ? ` ・ 「${short(f.basis.quote, 40)}」` : ""}`),
              { type: "buttons", buttons: [{ label: "消す", action: `cancel:${f.id}`, style: "danger", confirm: "この付箋を消しますか？" }] },
            ],
          }),
        )
      : [muted("ありません")];
    blocks.push({ type: "card", title: "付箋（後で確かめること）", blocks: fu });

    blocks.push({
      type: "card",
      title: "最近の候補と判断",
      blocks: recent.length
        ? [muted("影の運用や黙ったものに印を付けると、判断の問題集になります。届けたものへの返事・無視は自動で記録します。"), ...recent.slice(0, 15).map((x) => candidateCard(x, tz, name(x.botId)))]
        : [muted("まだありません")],
    });

    if (mutes.length || c.preferences.length) {
      blocks.push({
        type: "card",
        title: "止めている話題と、好み",
        blocks: [
          ...mutes.map(
            (m): UiBlock => ({
              type: "card",
              blocks: [
                { type: "text", text: m.topic, style: "body" },
                muted(`${m.reason} ・ ${m.until ? `${formatLocal(m.until, tz)} まで` : "解除するまで"}`),
                { type: "buttons", buttons: [{ label: "解除", action: `unmute:${m.topic}`, style: "secondary" }] },
              ],
            }),
          ),
          ...(c.preferences.length ? [{ type: "markdown" as const, text: ["**好み**（設定のタブで書き換えられます）", ...c.preferences.map((p) => `- ${p}`)].join("\n") }] : []),
        ],
      });
    }

    const lastEval = e.store.lastEval();
    const cases = evalCases(e.store.candidates({ limit: 200 }));
    const wrong = lastEval?.cases.filter((x) => !x.ok) ?? [];
    const evalButton: Button = { label: "解き直す", action: "eval", style: "secondary", ...(cases.length > 10 ? { confirm: `モデルを ${cases.length} 回呼びます` } : {}) };
    blocks.push({
      type: "card",
      title: "問題集",
      blocks: [
        muted(`答えの分かっている判断（印・返事・無視）が ${cases.length} 件あります。今のモデルと決まりで解き直して、合っているかを数えます。モデルを替えたときに使ってください。`),
        ...(lastEval ? [{ type: "stats" as const, items: [{ label: `正解（${formatLocal(lastEval.at, tz)}）`, value: `${lastEval.correct} / ${lastEval.total}` }] }] : []),
        ...(wrong.length
          ? [
              {
                type: "table" as const,
                columns: ["内容", "答え", "モデル"],
                rows: wrong.map((x) => [short(x.summary, 50), LABEL[x.expected], x.error ? `エラー：${short(x.error, 40)}` : VERDICT[x.got ?? ""] ?? ""]),
              },
            ]
          : []),
        { type: "buttons", buttons: [evalButton] },
      ],
    });

    const reviews: UiBlock[] = [];
    for (const id of c.botIds) {
      const st = e.store.bot(id);
      const lines: string[] = [`**${name(id)}**`];
      if (st.lastReview) {
        lines.push(`振り返り（${formatLocal(st.lastReview.at, tz)}）`);
        lines.push(...(st.lastReview.picked.length ? st.lastReview.picked.map((t) => `- 拾った：${t}`) : ["- 拾ったものなし"]), ...st.lastReview.rejected.map((t) => `- 捨てた：${t}`));
      }
      if (st.lastSweep) lines.push(`見回り（${st.lastSweep.slot}）：${st.lastSweep.note}`);
      if (lines.length > 1) reviews.push({ type: "markdown", text: lines.join("\n") });
    }
    if (reviews.length) blocks.push({ type: "card", title: "最後の振り返りと見回り", blocks: reviews });
    return { title: "ぜんまい", blocks, refreshSeconds: 30 };
  };

  const done = async (text: string, kind: "success" | "error" | "info" = "success") => ({ ...(await render()), toast: { text, kind } });

  return {
    render,
    async action(req: UiActionRequest) {
      const e = engine();
      if (!e) return;
      const c = e.config();
      const [verb, ...rest] = req.action.split(":");
      const arg = rest.join(":");
      switch (verb) {
        case "shadow":
          e.store.saveConfig({ ...c, shadow: req.value === true });
          return;
        case "review": {
          let picked = 0;
          for (const id of c.botIds) picked += (await e.review(id, c, true))?.picked ?? 0;
          return done(`振り返りました（拾ったもの ${picked} 件）`);
        }
        case "sweep":
          for (const id of c.botIds) await e.sweep(id, c, true);
          return done("見回りました");
        case "gate":
          for (const id of c.botIds) await e.gate(id, c, true);
          return done("判断しました");
        case "cancel":
          e.cancelFollowUp(arg);
          return;
        case "tap":
          return (await e.tap(arg)) ? done("Bot に進めてもらいます") : done("進められませんでした", "error");
        case "reject":
          e.reject(arg);
          return done("その話題は 30 日黙ります");
        case "label": {
          const kind = rest[0];
          e.label(rest.slice(1).join(":"), kind === "want" || kind === "skip" ? kind : undefined);
          return;
        }
        case "unmute":
          e.store.saveConfig(unmute(c, arg));
          return done(`「${arg}」をまた拾います`);
        case "approve":
        case "dismiss":
          e.decideSuggestion(arg, verb === "approve");
          return;
        case "eval": {
          const host = e.attached;
          if (!host || !c.modelId) return done("モデルを選んでください", "error");
          const cases = evalCases(e.store.candidates({ limit: 200 }));
          if (!cases.length) return done("答えの分かっている判断がまだありません", "info");
          const r = await runEval(host, c.modelId, cases, e.current());
          e.store.saveEval(r);
          return done(`${r.total} 問中 ${r.correct} 問正解`);
        }
      }
    },
  };
}

// 欄の名前に使えるのは英数字と . _ - だけなので、Bot の ID は16進にして入れる
const WATCH = "watch.";
const watchField = (botId: string) => WATCH + Buffer.from(botId, "utf8").toString("hex");

export function settingsPage(engine: () => Engine | undefined): PluginPageHandler {
  const render = async (): Promise<UiPage> => {
    const e = engine();
    const host = e?.attached;
    if (!e || !host) return { title: "ぜんまい", blocks: [muted("karakuri とつながってから設定できます")] };
    const c = e.config();
    const [models, bots] = await Promise.all([host.models().catch(() => []), host.bots().catch(() => [])]);
    const fields: UiField[] = [
      {
        name: "modelId",
        label: "振り返りと判断に使うモデル",
        type: "select",
        options: [{ value: "", label: "（使わない）" }, ...models.map((m) => ({ value: m.id, label: m.name }))],
        hint: "手元のモデルなら外に出ませんが、Bot の返信と取り合います。クラウドのモデルは料金がかかります",
      },
      ...bots.map((b): UiField => ({ name: watchField(b.id), label: `見守る：${b.name}`, type: "boolean" })),
      {
        name: "deliverTo",
        label: "知らせを届ける Bot",
        type: "select",
        options: [{ value: "", label: "（元の会話の Bot）" }, ...bots.map((b) => ({ value: b.id, label: b.name }))],
        hint: "1 体にまとめると、どの会話から拾った知らせも、その Bot から届きます。1 日の上限は全部で数えます。頼まれた付箋は、頼まれた Bot が届けます",
      },
      { name: "shadow", label: "影の運用（判断を記録するだけで、頼まれていない知らせは届けない）", type: "boolean" },
      { name: "dailyLimit", label: "頼まれていない知らせの 1 日の上限", type: "number" },
      { name: "quietStart", label: "静かな時間の始まり（hh:mm）", type: "text" },
      { name: "quietEnd", label: "静かな時間の終わり（hh:mm）", type: "text" },
      { name: "idleMinutes", label: "振り返るまでの静かな時間（分）", type: "number" },
      { name: "sweepTimes", label: "見回りの時刻（hh:mm）", type: "list", hint: "届いた知らせから、待っていたことが起きたかを見ます。急がない申し出もこの時刻にまとめて判断します" },
      { name: "timezone", label: "タイムゾーン", type: "text", hint: "空ならサーバーのもの（例：Asia/Tokyo）" },
      { name: "sensitive", label: "感情・健康・人間関係・お金の話も拾う", type: "boolean" },
      { name: "preferences", label: "好み", type: "list", hint: "振り返りと判断に添えます（例：仕事の話は平日の昼だけ）。承認した提案もここに入ります" },
    ];
    const values: Record<string, unknown> = {
      modelId: c.modelId ?? "",
      shadow: c.shadow,
      dailyLimit: c.dailyLimit,
      quietStart: c.quietStart,
      quietEnd: c.quietEnd,
      idleMinutes: c.idleMinutes,
      sweepTimes: c.sweepTimes,
      timezone: c.timezone ?? "",
      deliverTo: c.deliverTo ?? "",
      sensitive: c.sensitive,
      preferences: c.preferences,
      ...Object.fromEntries(bots.map((b) => [watchField(b.id), c.botIds.includes(b.id)])),
    };
    return {
      title: "ぜんまい",
      blocks: [
        muted("見守る Bot と知らせを届ける Bot は、karakuri の設定の「プラグイン」で、ぜんまいの「使ってよい Bot」にも選んでください（会話を読むため）。"),
        { type: "form", id: "config", fields, values, submit: { label: "保存", action: "save" } },
      ],
    };
  };

  return {
    render,
    async action(req: UiActionRequest) {
      const e = engine();
      if (!e || req.action !== "save") return;
      const v = req.values ?? {};
      const num = (k: string, min: number, max: number, fallback: number) => {
        const n = Number(v[k]);
        return Number.isInteger(n) && n >= min && n <= max ? n : fallback;
      };
      const text = (k: string) => (typeof v[k] === "string" ? (v[k] as string).trim() : "");
      const list = (k: string) =>
        (Array.isArray(v[k]) ? (v[k] as unknown[]) : typeof v[k] === "string" ? (v[k] as string).split("\n") : []).map((x) => String(x).trim()).filter(Boolean);
      const cur = e.config();
      const quietStart = text("quietStart") || cur.quietStart;
      const quietEnd = text("quietEnd") || cur.quietEnd;
      const timezone = text("timezone");
      const sweepTimes = list("sweepTimes");
      const bad = [
        parseHhmm(quietStart) === undefined && "静かな時間の始まり",
        parseHhmm(quietEnd) === undefined && "静かな時間の終わり",
        sweepTimes.some((t) => parseHhmm(t) === undefined) && "見回りの時刻",
        timezone && !isTimezone(timezone) && "タイムゾーン",
      ].filter(Boolean);
      if (bad.length) return { ...(await render()), toast: { text: `${bad.join("・")}が読めません`, kind: "error" } };
      const modelId = text("modelId");
      const next: Config = {
        ...cur,
        botIds: Object.entries(v)
          .filter(([k, on]) => k.startsWith(WATCH) && on === true)
          .map(([k]) => Buffer.from(k.slice(WATCH.length), "hex").toString("utf8")),
        shadow: v.shadow === true,
        dailyLimit: num("dailyLimit", 0, 50, cur.dailyLimit),
        quietStart,
        quietEnd,
        idleMinutes: num("idleMinutes", 1, 24 * 60, cur.idleMinutes),
        sweepTimes: [...new Set(sweepTimes)].slice(0, 8),
        sensitive: v.sensitive === true,
        preferences: list("preferences")
          .map((p) => p.slice(0, 200))
          .slice(0, 20),
      };
      if (modelId) next.modelId = modelId;
      else delete next.modelId;
      if (timezone) next.timezone = timezone;
      else delete next.timezone;
      const deliverTo = text("deliverTo");
      if (deliverTo) next.deliverTo = deliverTo;
      else delete next.deliverTo;
      e.store.saveConfig(next);
      return { ...(await render()), toast: { text: "保存しました", kind: "success" } };
    },
  };
}
