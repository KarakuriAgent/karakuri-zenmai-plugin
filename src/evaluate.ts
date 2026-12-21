// 問題集：ユーザーが印を付けた判断を、今のモデルと決まりでもう一度解かせて、合っているかを数える
import type { Host } from "./engine.js";
import { readJudgement } from "./judge.js";
import type { Candidate } from "./types.js";

export interface EvalCase {
  id: string;
  summary: string;
  /** want：届けてほしかった／skip：黙っていてよい */
  expected: "want" | "skip";
  got?: "deliver" | "drop" | "later";
  ok: boolean;
  error?: string;
}

export interface EvalResult {
  at: string;
  modelId: string;
  total: number;
  correct: number;
  cases: EvalCase[];
}

/** 印のあるもの、または反応で答えの分かるもの（返事・進めて＝want、無視・要らない＝skip） */
export function expectedOf(c: Candidate): "want" | "skip" | undefined {
  if (c.label) return c.label;
  if (c.reaction === "replied" || c.reaction === "tapped") return "want";
  if (c.reaction === "ignored" || c.reaction === "rejected") return "skip";
  return undefined;
}

export function evalCases(all: Candidate[], max = 30): Candidate[] {
  return all.filter((c) => c.judgedWith && expectedOf(c)).slice(0, max);
}

export async function runEval(host: Host, modelId: string, cases: Candidate[], now: Date): Promise<EvalResult> {
  const out: EvalCase[] = [];
  for (const c of cases) {
    const expected = expectedOf(c)!;
    const base = { id: c.id, summary: c.summary, expected };
    try {
      const answer = (await host.generate({ modelId, system: c.judgedWith!.system, text: c.judgedWith!.text, maxTokens: 1500 })).text;
      // 判断のときの最近の会話は持っていないので、「もう出ている」の引用は確かめずに読む
      const v = readJudgement(answer, { candidates: [c], recent: [] }).find((x) => x.id === c.id);
      const got = v?.verdict ?? "later";
      out.push({ ...base, got, ok: expected === "want" ? got === "deliver" : got !== "deliver" });
    } catch (e) {
      out.push({ ...base, ok: false, error: String(e) });
    }
  }
  return { at: now.toISOString(), modelId, total: out.length, correct: out.filter((x) => x.ok).length, cases: out };
}
