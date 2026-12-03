// lib/meeting-appointment-storage.ts
// 邀请见面卡片同意后的线下预约：到点再由聊天室触发线下回复 / 剧情开场。
import { kvGet, kvSet, registerKvMigration } from "./kv-db";

export const MEETING_APPOINTMENTS_KEY = "ai_phone_meeting_appointments_v1";
registerKvMigration(MEETING_APPOINTMENTS_KEY);

export type MeetingAppointment = {
    id: string;
    sessionId: string;
    inviteMessageId: string;
    characterId: string;
    characterName: string;
    fireAt: number;
    mode: "story" | "chat";
    createdAt: number;
    description?: string;
    acceptResponse?: string;
};

export function makeMeetingAppointmentId(sessionId: string): string {
    return `meeting_${sessionId}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

export function loadMeetingAppointments(): MeetingAppointment[] {
    if (typeof window === "undefined") return [];
    try {
        const raw = kvGet(MEETING_APPOINTMENTS_KEY);
        const parsed = raw ? JSON.parse(raw) : [];
        if (!Array.isArray(parsed)) return [];
        return parsed.filter(isMeetingAppointment);
    } catch {
        return [];
    }
}

function saveAll(items: MeetingAppointment[]): void {
    if (typeof window === "undefined") return;
    kvSet(MEETING_APPOINTMENTS_KEY, JSON.stringify(items));
}

/** 同一会话只保留一个预约：新预约会覆盖旧预约。 */
export function saveMeetingAppointment(appointment: MeetingAppointment): void {
    const next = loadMeetingAppointments().filter(item => item.sessionId !== appointment.sessionId);
    next.push(appointment);
    saveAll(next);
}

export function removeMeetingAppointment(id: string): void {
    saveAll(loadMeetingAppointments().filter(item => item.id !== id));
}

export function clearMeetingAppointments(sessionId: string): void {
    saveAll(loadMeetingAppointments().filter(item => item.sessionId !== sessionId));
}

function isMeetingAppointment(value: unknown): value is MeetingAppointment {
    if (!value || typeof value !== "object") return false;
    const item = value as Partial<MeetingAppointment>;
    return typeof item.id === "string"
        && typeof item.sessionId === "string"
        && typeof item.inviteMessageId === "string"
        && typeof item.characterId === "string"
        && typeof item.characterName === "string"
        && typeof item.fireAt === "number"
        && (item.mode === "story" || item.mode === "chat")
        && typeof item.createdAt === "number";
}
