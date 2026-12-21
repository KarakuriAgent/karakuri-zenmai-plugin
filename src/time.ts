// 地方時の計算。曜日や日付をモデルに計算させないため、すべてここで出す

const WEEKDAYS = ["日", "月", "火", "水", "木", "金", "土"];

export interface LocalParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  weekday: string;
}

export function serverTimezone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
}

export function isTimezone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

export function localParts(d: Date, tz: string): LocalParts {
  const f = new Intl.DateTimeFormat("en-US", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23", weekday: "short" });
  const p = Object.fromEntries(f.formatToParts(d).map((x) => [x.type, x.value]));
  const wd = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(p.weekday ?? "");
  return { year: Number(p.year), month: Number(p.month), day: Number(p.day), hour: Number(p.hour), minute: Number(p.minute), weekday: WEEKDAYS[wd] ?? "?" };
}

const pad = (n: number) => String(n).padStart(2, "0");

/** 2026-12-22（火）09:00 */
export function formatLocal(d: Date | string, tz: string): string {
  const p = localParts(typeof d === "string" ? new Date(d) : d, tz);
  return `${p.year}-${pad(p.month)}-${pad(p.day)}（${p.weekday}）${pad(p.hour)}:${pad(p.minute)}`;
}

/** 地方時の日付。1 日の上限を数える単位 */
export function dayKey(d: Date, tz: string): string {
  const p = localParts(d, tz);
  return `${p.year}-${pad(p.month)}-${pad(p.day)}`;
}

/** その地方時の時刻 YYYY-MM-DDTHH:mm を、その瞬間に直す。読めなければ undefined */
export function parseLocal(text: string, tz: string): Date | undefined {
  const m = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})$/.exec(text.trim());
  if (!m) return undefined;
  const [y, mo, d, h, mi] = m.slice(1).map(Number) as [number, number, number, number, number];
  if (mo < 1 || mo > 12 || d < 1 || d > 31 || h > 23 || mi > 59) return undefined;
  const wanted = Date.UTC(y, mo - 1, d, h, mi);
  // 時差を 2 回合わせる（夏時間の境目でも、近い方に寄る）
  let t = wanted;
  for (let i = 0; i < 2; i++) {
    const p = localParts(new Date(t), tz);
    t += wanted - Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute);
  }
  const back = localParts(new Date(t), tz);
  if (back.year !== y || back.month !== mo || back.day !== d) return undefined; // 2 月 30 日など
  return new Date(t);
}

/** 翌日（地方時）の hh:mm */
export function tomorrowAt(now: Date, tz: string, hhmm: string): Date {
  const p = localParts(new Date(now.getTime() + 24 * 3600_000), tz);
  return parseLocal(`${p.year}-${pad(p.month)}-${pad(p.day)}T${hhmm}`, tz) ?? new Date(now.getTime() + 24 * 3600_000);
}

export function parseHhmm(s: string): number | undefined {
  const m = /^(\d{1,2}):(\d{2})$/.exec(s.trim());
  if (!m) return undefined;
  const h = Number(m[1]);
  const mi = Number(m[2]);
  return h <= 23 && mi <= 59 ? h * 60 + mi : undefined;
}

/** 静かな時間か。start と end が同じなら静かな時間はない */
export function inQuietHours(now: Date, tz: string, start: string, end: string): boolean {
  const s = parseHhmm(start);
  const e = parseHhmm(end);
  if (s === undefined || e === undefined || s === e) return false;
  const p = localParts(now, tz);
  const cur = p.hour * 60 + p.minute;
  return s < e ? cur >= s && cur < e : cur >= s || cur < e;
}
