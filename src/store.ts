// 保存：設定・付箋・候補・Bot ごとの状態。プラグインのデータフォルダの zenmai.db（SQLite）に置く
import { DatabaseSync } from "node:sqlite";
import type { EvalResult } from "./evaluate.js";
import { type BotState, type Candidate, type CandidateStatus, type Config, DEFAULT_CONFIG, type FollowUp, type Suggestion } from "./types.js";

const SCHEMA = `
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS followups (id TEXT PRIMARY KEY, bot_id TEXT NOT NULL, status TEXT NOT NULL, due_at TEXT NOT NULL, doc TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS followups_open ON followups(status, due_at);
CREATE TABLE IF NOT EXISTS candidates (id TEXT PRIMARY KEY, bot_id TEXT NOT NULL, status TEXT NOT NULL, created_at TEXT NOT NULL, doc TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS candidates_bot ON candidates(bot_id, created_at);
CREATE TABLE IF NOT EXISTS bots (bot_id TEXT PRIMARY KEY, doc TEXT NOT NULL);
`;

/** Bot ごとに残す候補の数 */
const KEEP_CANDIDATES = 200;

export class Store {
  private readonly db: DatabaseSync;

  constructor(path: string) {
    this.db = new DatabaseSync(path);
    this.db.exec("PRAGMA journal_mode = WAL");
    this.db.exec(SCHEMA);
  }

  close(): void {
    this.db.close();
  }

  private meta<T>(key: string): T | undefined {
    const row = this.db.prepare("SELECT value FROM meta WHERE key = ?").get(key) as { value: string } | undefined;
    return row ? (JSON.parse(row.value) as T) : undefined;
  }

  private setMeta(key: string, value: unknown): void {
    this.db.prepare("INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(key, JSON.stringify(value));
  }

  // ── 設定 ──
  config(): Config {
    return { ...DEFAULT_CONFIG, ...(this.meta<Partial<Config>>("config") ?? {}) };
  }

  saveConfig(c: Config): void {
    this.setMeta("config", c);
  }

  // ── 好みの提案 ──
  suggestions(): Suggestion[] {
    return this.meta<Suggestion[]>("suggestions") ?? [];
  }

  saveSuggestions(list: Suggestion[]): void {
    // 決めたものは新しい 50 件だけ残す
    const pending = list.filter((s) => s.status === "pending");
    const decided = list.filter((s) => s.status !== "pending").slice(-50);
    this.setMeta("suggestions", [...decided, ...pending]);
  }

  /** 最後に解いた問題集の結果 */
  lastEval(): EvalResult | undefined {
    return this.meta<EvalResult>("lastEval");
  }

  saveEval(r: EvalResult): void {
    this.setMeta("lastEval", r);
  }

  /** 最後に好みを提案した日（地方時） */
  lastSuggestDay(): string | undefined {
    return this.meta<string>("lastSuggestDay");
  }

  setLastSuggestDay(day: string): void {
    this.setMeta("lastSuggestDay", day);
  }

  // ── Bot ごとの状態 ──
  bot(botId: string): BotState {
    const row = this.db.prepare("SELECT doc FROM bots WHERE bot_id = ?").get(botId) as { doc: string } | undefined;
    return row ? (JSON.parse(row.doc) as BotState) : {};
  }

  saveBot(botId: string, s: BotState): void {
    this.db.prepare("INSERT INTO bots (bot_id, doc) VALUES (?, ?) ON CONFLICT(bot_id) DO UPDATE SET doc = excluded.doc").run(botId, JSON.stringify(s));
  }

  // ── 付箋 ──
  putFollowUp(f: FollowUp): void {
    this.db
      .prepare("INSERT INTO followups (id, bot_id, status, due_at, doc) VALUES (?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET status = excluded.status, due_at = excluded.due_at, doc = excluded.doc")
      .run(f.id, f.botId, f.status, f.dueAt, JSON.stringify(f));
  }

  followUp(id: string): FollowUp | undefined {
    const row = this.db.prepare("SELECT doc FROM followups WHERE id = ?").get(id) as { doc: string } | undefined;
    return row ? (JSON.parse(row.doc) as FollowUp) : undefined;
  }

  openFollowUps(botId?: string): FollowUp[] {
    const rows = (botId
      ? this.db.prepare("SELECT doc FROM followups WHERE status = 'open' AND bot_id = ? ORDER BY due_at").all(botId)
      : this.db.prepare("SELECT doc FROM followups WHERE status = 'open' ORDER BY due_at").all()) as { doc: string }[];
    return rows.map((r) => JSON.parse(r.doc) as FollowUp);
  }

  // ── 候補 ──
  putCandidate(c: Candidate): void {
    this.db
      .prepare("INSERT INTO candidates (id, bot_id, status, created_at, doc) VALUES (?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET status = excluded.status, doc = excluded.doc")
      .run(c.id, c.botId, c.status, c.createdAt, JSON.stringify(c));
    this.db
      .prepare("DELETE FROM candidates WHERE bot_id = ? AND id NOT IN (SELECT id FROM candidates WHERE bot_id = ? ORDER BY created_at DESC LIMIT ?)")
      .run(c.botId, c.botId, KEEP_CANDIDATES);
  }

  candidate(id: string): Candidate | undefined {
    const row = this.db.prepare("SELECT doc FROM candidates WHERE id = ?").get(id) as { doc: string } | undefined;
    return row ? (JSON.parse(row.doc) as Candidate) : undefined;
  }

  candidates(q: { botId?: string; status?: CandidateStatus[]; limit?: number } = {}): Candidate[] {
    const where: string[] = [];
    const args: string[] = [];
    if (q.botId) {
      where.push("bot_id = ?");
      args.push(q.botId);
    }
    if (q.status?.length) {
      where.push(`status IN (${q.status.map(() => "?").join(", ")})`);
      args.push(...q.status);
    }
    const sql = `SELECT doc FROM candidates ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY created_at DESC LIMIT ${Math.max(1, q.limit ?? 500)}`;
    return (this.db.prepare(sql).all(...args) as { doc: string }[]).map((r) => JSON.parse(r.doc) as Candidate);
  }
}
