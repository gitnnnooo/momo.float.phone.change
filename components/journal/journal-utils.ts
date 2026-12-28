// 日记簿 · 日期与文本格式化（纯函数，供各页面复用）

import { getBilingualOriginal } from "@/lib/bilingual-text";

const WEEKDAYS = ["星期日", "星期一", "星期二", "星期三", "星期四", "星期五", "星期六"];
const MONTHS_EN = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
];

export function seasonLabel(date: Date = new Date()): string {
  const month = date.getMonth() + 1;
  if (month === 12 || month <= 2) return "冬日";
  if (month <= 5) return "春日";
  if (month <= 8) return "夏日";
  return "秋日";
}

/** 参考稿的胶囊写法：12月·暖冬 */
export function seasonCapsuleLabel(date: Date = new Date()): string {
  const month = date.getMonth() + 1;
  const word = month === 12 || month <= 2 ? "暖冬" : month <= 5 ? "春日" : month <= 8 ? "盛夏" : "深秋";
  return `${month}月·${word}`;
}

export function monthEnglish(date: Date = new Date()): string {
  return MONTHS_EN[date.getMonth()] ?? "";
}

/** 时间轴左侧：12.01 */
export function dayStampLabel(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "--.--";
  return `${String(date.getMonth() + 1).padStart(2, "0")}.${String(date.getDate()).padStart(2, "0")}`;
}

/** 时间轴左侧第二行：08:12 */
export function clockLabel(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
}

/** 正文页顶部：12月25日 星期四 */
export function dateLineLabel(value: string | Date): string {
  const date = typeof value === "string" ? new Date(value) : value;
  if (Number.isNaN(date.getTime())) return "";
  return `${date.getMonth() + 1}月${date.getDate()}日 ${WEEKDAYS[date.getDay()]}`;
}

/** 分组标题：2026年12月 */
export function monthGroupLabel(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "未知时间";
  return `${date.getFullYear()}年${date.getMonth() + 1}月`;
}

/** 卡片摘要：压成长度受控的一段（双语文本只取原文） */
export function previewText(body: string, maxLength = 52): string {
  const normalized = getBilingualOriginal(body).replace(/\s+/g, " ").trim();
  return normalized.length > maxLength ? `${normalized.slice(0, maxLength)}…` : normalized;
}

/** 时段：夜里 / 清晨 / 傍晚… */
export function timeOfDayLabel(value: string | Date): string {
  const date = typeof value === "string" ? new Date(value) : value;
  if (Number.isNaN(date.getTime())) return "";
  const hour = date.getHours();
  if (hour < 5) return "深夜";
  if (hour < 9) return "清晨";
  if (hour < 11) return "上午";
  if (hour < 13) return "中午";
  if (hour < 17) return "下午";
  if (hour < 19) return "傍晚";
  if (hour < 23) return "夜里";
  return "深夜";
}

/** 这是本季度的第几天（冬日从 12/1 起算） */
export function seasonDayIndex(value: string | Date): number {
  const date = typeof value === "string" ? new Date(value) : value;
  if (Number.isNaN(date.getTime())) return 1;
  const month = date.getMonth() + 1;
  const startMonth = month === 12 ? 12 : month <= 2 ? 12 : month <= 5 ? 3 : month <= 8 ? 6 : 9;
  const startYear = month === 12 ? date.getFullYear() : month <= 2 ? date.getFullYear() - 1 : date.getFullYear();
  const start = new Date(startYear, startMonth - 1, 1);
  const diff = Math.floor((date.getTime() - start.getTime()) / 86400000);
  return Math.max(1, diff + 1);
}

/** 连续记录天数（从今天往回数，按日期去重） */
export function streakDays(dates: string[], today: Date = new Date()): number {
  const keys = new Set(dates.map(item => {
    const date = new Date(item);
    if (Number.isNaN(date.getTime())) return "";
    return `${date.getFullYear()}-${date.getMonth() + 1}-${date.getDate()}`;
  }).filter(Boolean));
  let streak = 0;
  const cursor = new Date(today.getFullYear(), today.getMonth(), today.getDate());
  for (;;) {
    const key = `${cursor.getFullYear()}-${cursor.getMonth() + 1}-${cursor.getDate()}`;
    if (!keys.has(key)) break;
    streak += 1;
    cursor.setDate(cursor.getDate() - 1);
  }
  return streak;
}
