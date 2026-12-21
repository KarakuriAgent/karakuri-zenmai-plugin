// 止めた話題
import { normalize } from "./text.js";
import type { Config, MutedTopic } from "./types.js";

export function activeMutes(c: Config, now: Date): MutedTopic[] {
  return c.mutedTopics.filter((m) => !m.until || new Date(m.until).getTime() > now.getTime());
}

/** 話題の名前が、止めた話題を含むか、含まれるか */
export function mutedBy(c: Config, topic: string, now: Date): MutedTopic | undefined {
  const t = normalize(topic);
  if (!t) return undefined;
  return activeMutes(c, now).find((m) => {
    const x = normalize(m.topic);
    return !!x && (t.includes(x) || x.includes(t));
  });
}

/** 止める。同じ話題があれば置き換える。期限の切れたものは消す */
export function mute(c: Config, m: MutedTopic, now: Date): Config {
  const t = normalize(m.topic);
  return { ...c, mutedTopics: [...activeMutes(c, now).filter((x) => normalize(x.topic) !== t), m] };
}

export function unmute(c: Config, topic: string): Config {
  const t = normalize(topic);
  return { ...c, mutedTopics: c.mutedTopics.filter((x) => normalize(x.topic) !== t) };
}
