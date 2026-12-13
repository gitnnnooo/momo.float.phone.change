// lib/holiday-calendar.ts
// 「假日日程」内置 APP 的节令数据：法定假期、调休补班、公历/农历节日、自定义节日。
// 表格与应用内（public/builtin-apps/holiday-calendar）保持一致，
// 世界动态据此给本周日历打标，并约束每周活动的生成。

import { readCustomAppCollection } from "./custom-app-storage";

export const HOLIDAY_CALENDAR_APP_ID = "holiday.calendar";
const CUSTOM_HOLIDAY_COLLECTION = "custom_holidays";

export type HolidayKind = "rest" | "work" | "fest";

export type HolidayDay = {
    date: string;
    isWeekend: boolean;
    /** 法定放假 */
    isRest: boolean;
    /** 调休补班 */
    isMakeupWork: boolean;
    /** 假期名称，如「国庆假期」 */
    restName: string;
    /** 补班名称，如「春节调休补班」 */
    workName: string;
    /** 当天节日名称（公历、农历、自定义） */
    festivals: string[];
};

export type CustomHoliday = {
    name: string;
    /** YYYY-MM-DD */
    date: string;
    type: HolidayKind;
    /** 每年重复（按 MM-DD 匹配） */
    repeat: boolean;
};

type ExactHoliday = { date: string; name: string; type: HolidayKind; fest?: boolean };

/** 法定假期与调休补班（与应用内 BUILTIN_EXACT 一致） */
const BUILTIN_EXACT: ExactHoliday[] = [
    { date: "2026-01-01", name: "元旦", type: "rest" },
    { date: "2026-01-02", name: "元旦假期", type: "rest" },
    { date: "2026-01-03", name: "元旦假期", type: "rest" },
    { date: "2026-01-04", name: "元旦调休补班", type: "work" },
    { date: "2026-02-14", name: "春节调休补班", type: "work" },
    { date: "2026-02-15", name: "春节假期", type: "rest" },
    { date: "2026-02-16", name: "除夕", type: "rest", fest: true },
    { date: "2026-02-17", name: "春节", type: "rest", fest: true },
    { date: "2026-02-18", name: "春节假期", type: "rest" },
    { date: "2026-02-19", name: "春节假期", type: "rest" },
    { date: "2026-02-20", name: "春节假期", type: "rest" },
    { date: "2026-02-21", name: "春节假期", type: "rest" },
    { date: "2026-02-22", name: "春节假期", type: "rest" },
    { date: "2026-02-23", name: "春节假期", type: "rest" },
    { date: "2026-02-28", name: "春节调休补班", type: "work" },
    { date: "2026-03-03", name: "上元/元宵节", type: "fest" },
    { date: "2026-04-04", name: "清明假期", type: "rest" },
    { date: "2026-04-05", name: "清明节", type: "rest" },
    { date: "2026-04-06", name: "清明假期", type: "rest" },
    { date: "2026-05-01", name: "劳动节", type: "rest" },
    { date: "2026-05-02", name: "劳动节假期", type: "rest" },
    { date: "2026-05-03", name: "劳动节假期", type: "rest" },
    { date: "2026-05-04", name: "劳动节假期", type: "rest" },
    { date: "2026-05-05", name: "劳动节假期", type: "rest" },
    { date: "2026-05-09", name: "劳动节调休补班", type: "work" },
    { date: "2026-06-19", name: "端午节", type: "rest" },
    { date: "2026-06-20", name: "端午假期", type: "rest" },
    { date: "2026-06-21", name: "端午假期", type: "rest" },
    { date: "2026-08-19", name: "七夕节", type: "fest" },
    { date: "2026-09-20", name: "中秋调休补班", type: "work" },
    { date: "2026-09-25", name: "中秋节", type: "rest", fest: true },
    { date: "2026-09-26", name: "中秋假期", type: "rest" },
    { date: "2026-09-27", name: "中秋假期", type: "rest" },
    { date: "2026-10-01", name: "国庆节", type: "rest" },
    { date: "2026-10-02", name: "国庆假期", type: "rest" },
    { date: "2026-10-03", name: "国庆假期", type: "rest" },
    { date: "2026-10-04", name: "国庆假期", type: "rest" },
    { date: "2026-10-05", name: "国庆假期", type: "rest" },
    { date: "2026-10-06", name: "国庆假期", type: "rest" },
    { date: "2026-10-07", name: "国庆假期", type: "rest" },
    { date: "2026-10-10", name: "国庆调休补班", type: "work" },
    { date: "2026-12-22", name: "冬至", type: "fest" },

    { date: "2027-01-01", name: "元旦", type: "rest" },
    { date: "2027-01-02", name: "元旦假期", type: "rest" },
    { date: "2027-01-03", name: "元旦假期", type: "rest" },
    { date: "2027-01-31", name: "春节调休补班", type: "work" },
    { date: "2027-02-05", name: "除夕", type: "rest", fest: true },
    { date: "2027-02-06", name: "春节", type: "rest", fest: true },
    { date: "2027-02-07", name: "春节假期", type: "rest" },
    { date: "2027-02-08", name: "春节假期", type: "rest" },
    { date: "2027-02-09", name: "春节假期", type: "rest" },
    { date: "2027-02-10", name: "春节假期", type: "rest" },
    { date: "2027-02-11", name: "春节假期", type: "rest" },
    { date: "2027-02-12", name: "春节假期", type: "rest" },
    { date: "2027-02-14", name: "春节调休补班", type: "work" },
    { date: "2027-02-20", name: "上元/元宵节", type: "fest" },
    { date: "2027-04-03", name: "清明假期", type: "rest" },
    { date: "2027-04-04", name: "清明假期", type: "rest" },
    { date: "2027-04-05", name: "清明节", type: "rest" },
    { date: "2027-05-01", name: "劳动节", type: "rest" },
    { date: "2027-05-02", name: "劳动节假期", type: "rest" },
    { date: "2027-05-03", name: "劳动节假期", type: "rest" },
    { date: "2027-05-04", name: "劳动节假期", type: "rest" },
    { date: "2027-05-05", name: "劳动节假期", type: "rest" },
    { date: "2027-05-08", name: "劳动节调休补班", type: "work" },
    { date: "2027-06-09", name: "端午节", type: "rest" },
    { date: "2027-06-10", name: "端午假期", type: "rest" },
    { date: "2027-06-11", name: "端午假期", type: "rest" },
    { date: "2027-06-12", name: "端午调休补班", type: "work" },
    { date: "2027-08-08", name: "七夕节", type: "fest" },
    { date: "2027-09-15", name: "中秋节", type: "rest", fest: true },
    { date: "2027-09-16", name: "中秋假期", type: "rest" },
    { date: "2027-09-17", name: "中秋假期", type: "rest" },
    { date: "2027-09-18", name: "中秋调休补班", type: "work" },
    { date: "2027-09-26", name: "国庆调休补班", type: "work" },
    { date: "2027-10-01", name: "国庆节", type: "rest" },
    { date: "2027-10-02", name: "国庆假期", type: "rest" },
    { date: "2027-10-03", name: "国庆假期", type: "rest" },
    { date: "2027-10-04", name: "国庆假期", type: "rest" },
    { date: "2027-10-05", name: "国庆假期", type: "rest" },
    { date: "2027-10-06", name: "国庆假期", type: "rest" },
    { date: "2027-10-07", name: "国庆假期", type: "rest" },
    { date: "2027-10-09", name: "国庆调休补班", type: "work" },
    { date: "2027-12-22", name: "冬至", type: "fest" },
];

/** 固定公历节日 */
const BUILTIN_ANNUAL: Array<{ mmdd: string; name: string }> = [
    { mmdd: "02-14", name: "情人节" },
    { mmdd: "03-08", name: "妇女节" },
    { mmdd: "03-12", name: "植树节" },
    { mmdd: "03-14", name: "白色情人节" },
    { mmdd: "04-01", name: "愚人节" },
    { mmdd: "05-04", name: "青年节" },
    { mmdd: "05-20", name: "520表白日" },
    { mmdd: "06-01", name: "儿童节" },
    { mmdd: "07-01", name: "建党节" },
    { mmdd: "08-01", name: "建军节" },
    { mmdd: "09-10", name: "教师节" },
    { mmdd: "10-31", name: "万圣夜" },
    { mmdd: "11-01", name: "万圣节" },
    { mmdd: "11-11", name: "双十一" },
    { mmdd: "12-24", name: "平安夜" },
    { mmdd: "12-25", name: "圣诞节" },
    { mmdd: "12-31", name: "跨年夜" },
];

/** 农历节日 */
const BUILTIN_LUNAR: Array<{ month: number; day: number; name: string }> = [
    { month: 1, day: 15, name: "上元/元宵节" },
    { month: 2, day: 2, name: "龙抬头" },
    { month: 2, day: 12, name: "花朝节" },
    { month: 3, day: 3, name: "上巳节" },
    { month: 7, day: 15, name: "中元节" },
    { month: 9, day: 9, name: "重阳节" },
    { month: 10, day: 1, name: "寒衣节" },
    { month: 10, day: 15, name: "下元节" },
    { month: 12, day: 8, name: "腊八节" },
    { month: 12, day: 23, name: "小年" },
];

const LUNAR_MONTH_LABELS = ["", "正月", "二月", "三月", "四月", "五月", "六月", "七月", "八月", "九月", "十月", "冬月", "腊月"];

const LUNAR_DAYS = [    "", "初一", "初二", "初三", "初四", "初五", "初六", "初七", "初八", "初九", "初十",
    "十一", "十二", "十三", "十四", "十五", "十六", "十七", "十八", "十九", "二十",
    "廿一", "廿二", "廿三", "廿四", "廿五", "廿六", "廿七", "廿八", "廿九", "三十",
];

let lunarFmt: Intl.DateTimeFormat | null = null;
let lunarFmtReady = false;

function getLunarFormatter(): Intl.DateTimeFormat | null {
    if (lunarFmtReady) return lunarFmt;
    lunarFmtReady = true;
    try {
        lunarFmt = new Intl.DateTimeFormat("zh-CN-u-ca-chinese", { month: "numeric", day: "numeric" });
    } catch {
        lunarFmt = null;
    }
    return lunarFmt;
}

function parseDateKey(dateStr: string): Date {
    const [year, month, day] = dateStr.split("-").map(Number);
    return new Date(year, (month || 1) - 1, day || 1);
}

function toDateKey(date: Date): string {
    const pad = (value: number) => (value < 10 ? `0${value}` : `${value}`);
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function getLunarMonthDay(date: Date): { month: number; day: number; isLeap: boolean } | null {
    const formatter = getLunarFormatter();
    if (!formatter) return null;
    try {
        const parts = formatter.formatToParts(date);
        const monthPart = parts.find(part => part.type === "month");
        const dayPart = parts.find(part => part.type === "day");
        if (!monthPart || !dayPart) return null;
        const monthText = String(monthPart.value ?? "").trim();
        const dayText = String(dayPart.value ?? "").trim();
        let month = parseInt(monthText.replace(/[^\d]/g, ""), 10);
        let day = parseInt(dayText, 10);
        if (!Number.isFinite(day)) {
            const index = LUNAR_DAYS.indexOf(dayText);
            if (index > 0) day = index;
        }
        if (!Number.isFinite(month) || !Number.isFinite(day)) return null;
        return { month, day, isLeap: /闰|bis/i.test(monthText) };
    } catch {
        return null;
    }
}

/** 浮动节日：母亲节（五月第二个周日）、父亲节（六月第三个周日） */
function getFloatingFestivals(date: Date): string[] {
    const month = date.getMonth() + 1;
    const day = date.getDate();
    const weekday = date.getDay();
    const names: string[] = [];
    if (month === 5 && weekday === 0 && day >= 8 && day <= 14) names.push("母亲节");
    if (month === 6 && weekday === 0 && day >= 15 && day <= 21) names.push("父亲节");
    return names;
}

function normalizeKind(value: unknown): HolidayKind {
    const text = String(value ?? "").trim().toLowerCase();
    if (text === "work") return "work";
    if (text === "rest") return "rest";
    return "fest";
}

/** 读取「假日日程」里用户自己添加的节日/假期 */
export function loadCustomHolidays(): CustomHoliday[] {
    const rows = readCustomAppCollection(HOLIDAY_CALENDAR_APP_ID, CUSTOM_HOLIDAY_COLLECTION);
    const result: CustomHoliday[] = [];
    for (const row of rows) {
        const name = String(row.name ?? "").trim();
        const date = String(row.date ?? "").trim();
        if (!name || !/^\d{4}-\d{2}-\d{2}$/.test(date)) continue;
        result.push({ name: name.slice(0, 40), date, type: normalizeKind(row.type), repeat: row.repeat === true });
    }
    return result;
}

/** 判定某一天的节令：法定假期、调休补班、节日。 */
export function getHolidayDay(dateStr: string, customHolidays: CustomHoliday[] = loadCustomHolidays()): HolidayDay {
    const date = parseDateKey(dateStr);
    const weekday = date.getDay();
    const mmdd = dateStr.slice(5);
    const day: HolidayDay = {
        date: dateStr,
        isWeekend: weekday === 0 || weekday === 6,
        isRest: false,
        isMakeupWork: false,
        restName: "",
        workName: "",
        festivals: [],
    };
    const pushFestival = (name: string) => {
        if (name && !day.festivals.includes(name)) day.festivals.push(name);
    };

    for (const item of BUILTIN_EXACT) {
        if (item.date !== dateStr) continue;
        if (item.type === "rest") {
            day.isRest = true;
            day.restName = item.name;
            if (item.fest) pushFestival(item.name);
        } else if (item.type === "work") {
            day.isMakeupWork = true;
            day.workName = item.name;
        } else {
            pushFestival(item.name);
        }
    }

    for (const item of BUILTIN_ANNUAL) {
        if (item.mmdd === mmdd) pushFestival(item.name);
    }

    const lunar = getLunarMonthDay(date);
    if (lunar && !lunar.isLeap) {
        for (const item of BUILTIN_LUNAR) {
            if (item.month === lunar.month && item.day === lunar.day) pushFestival(item.name);
        }
    }

    for (const name of getFloatingFestivals(date)) pushFestival(name);

    for (const item of customHolidays) {
        const matched = item.repeat ? item.date.slice(5) === mmdd : item.date === dateStr;
        if (!matched) continue;
        if (item.type === "rest") {
            day.isRest = true;
            day.restName = item.name;
        } else if (item.type === "work") {
            day.isMakeupWork = true;
            day.workName = item.name;
        } else {
            pushFestival(item.name);
        }
    }

    return day;
}

/** 农历日标签：初一显示月份（正月/冬月/腊月），其余显示初几。 */
export function getLunarDayLabel(dateStr: string): string {
    const lunar = getLunarMonthDay(parseDateKey(dateStr));
    if (!lunar) return "";
    if (lunar.day === 1) {
        const name = LUNAR_MONTH_LABELS[lunar.month] ?? "";
        return lunar.isLeap ? `闰${name}` : name;
    }
    return LUNAR_DAYS[lunar.day] ?? "";
}

/** 从周一开始的 7 天节令。 */
export function getWeekHolidays(weekStart: string): HolidayDay[] {
    const custom = loadCustomHolidays();
    const start = parseDateKey(weekStart);
    return Array.from({ length: 7 }, (_, index) => {
        const date = new Date(start.getFullYear(), start.getMonth(), start.getDate() + index);
        return getHolidayDay(toDateKey(date), custom);
    });
}

/** 一天的短标签：优先假期/补班名，其次节日名。 */
export function summarizeHolidayDay(day: HolidayDay): string {
    if (day.restName) return day.restName;
    if (day.workName) return day.workName;
    return day.festivals[0] ?? "";
}

/**
 * 给每周活动生成的节令上下文。
 * 只列出本周有节令的日子，方便模型据此安排活动。
 */
export function buildWeekHolidayPrompt(weekStart: string): string {
    const days = getWeekHolidays(weekStart);
    const parts: string[] = [];
    for (const day of days) {
        const labels: string[] = [];
        if (day.isRest && day.restName) labels.push(`${day.restName}（放假）`);
        if (day.isMakeupWork && day.workName) labels.push(`${day.workName}（上班）`);
        for (const name of day.festivals) {
            if (name !== day.restName) labels.push(`${name}（节日）`);
        }
        if (labels.length === 0) continue;
        parts.push(`${day.date.slice(5)} ${labels.join("、")}`);
    }
    return parts.join("；");
}
