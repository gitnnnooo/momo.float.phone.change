"use client";

import { useState } from "react";
import { loadChatContacts, loadChatSessions, resolveChatCharacterAvatar } from "@/lib/chat-storage";
import type { ChatSession } from "@/lib/chat-storage";
import { loadCharacters } from "@/lib/character-storage";
import { loadCharacterWorldGroups } from "@/lib/character-world-storage";
import { characterMatchesChatScope, resolveChatScopeUserIdentity } from "@/lib/chat-scope-storage";
import { Character } from "@/lib/character-types";
import { Input } from "@/components/ui/form";
import { ChatFallbackAvatar } from "./chat-fallback-avatar";

type GroupCreateModalProps = {
    onClose: () => void;
    onCreate: (groupName: string, participantIds: string[], isSpectator: boolean) => void;
    /** 点击已有同成员群聊：直接进入该群 */
    onOpenExistingGroup?: (session: ChatSession) => void;
};

export function GroupCreateModal({ onClose, onCreate, onOpenExistingGroup }: GroupCreateModalProps) {
    const [step, setStep] = useState<"pick" | "name">("pick");
    const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
    const [groupName, setGroupName] = useState("");
    const [isSpectator, setIsSpectator] = useState(false);

    const contacts = loadChatContacts();
    const chars = loadCharacters();

    // 待选角色按世界分组排列：同一个世界的角色排在一起，世界之间按世界列表顺序
    const worldGroups = loadCharacterWorldGroups();
    const worldOrder = new Map<string, number>();
    const characterWorld = new Map<string, string>();
    worldGroups.forEach((group, index) => {
        worldOrder.set(group.id, index);
        group.memberIds.forEach(id => characterWorld.set(id, group.id));
    });

    const enriched = contacts
        .map(c => ({ ...c, char: chars.find(ch => ch.id === c.characterId) }))
        .filter(c => c.char && characterMatchesChatScope(c.characterId)) as (typeof contacts[number] & { char: Character })[];
    enriched.sort((a, b) => {
        const aOrder = worldOrder.get(characterWorld.get(a.characterId) ?? "") ?? Number.MAX_SAFE_INTEGER;
        const bOrder = worldOrder.get(characterWorld.get(b.characterId) ?? "") ?? Number.MAX_SAFE_INTEGER;
        return aOrder - bOrder;
    });

    const toggle = (id: string) => {
        setSelectedIds(prev => {
            const next = new Set(prev);
            if (next.has(id)) next.delete(id); else next.add(id);
            return next;
        });
    };

    const selectedChars = [...selectedIds]
        .map(id => chars.find(c => c.id === id))
        .filter(Boolean) as Character[];

    const userName = resolveChatScopeUserIdentity(undefined, "group_chat")?.name || "我";
    const defaultName = isSpectator
        ? selectedChars.map(c => c.name).join("、")
        : [...selectedChars.map(c => c.name), userName].join("、");

    // 已存在的群聊里，成员与当前所选完全一致（含用户是否在群内，即围观模式）的群
    const duplicateGroups = selectedChars.length > 0
        ? loadChatSessions().filter(session => {
            if (!session.isGroup) return false;
            // user 也算成员：围观群里用户不在群内，普通群用户在群内
            if ((session.isSpectator === true) !== isSpectator) return false;
            const members = session.participantIds ?? [];
            return members.length === selectedChars.length
                && selectedChars.every(char => members.includes(char.id));
        })
        : [];

    return (
        <div className="modal-overlay" onClick={onClose}>
            <div className="modal-dialog" onClick={e => e.stopPropagation()}>
                {step === "pick" ? (
                    <>
                        <span className="modal-header-title">选择群成员</span>
                        {enriched.length === 0 ? (
                            <span className="menu-desc">暂无联系人，请先添加好友</span>
                        ) : (
                            <div className="chat-contact-list">
                                {enriched.map(c => {
                                    const isSelected = selectedIds.has(c.characterId);
                                    return (
                                        <div
                                            key={c.characterId}
                                            className="chat-contact-item"
                                            onClick={() => toggle(c.characterId)}
                                        >
                                            <div className="chat-contact-avatar" style={isSelected ? { outline: "3px solid var(--c-success)", outlineOffset: "2px" } : undefined}>
                                                {resolveChatCharacterAvatar(c.char) ? (
                                                    <img src={resolveChatCharacterAvatar(c.char)} alt="" />
                                                ) : (
                                                    <ChatFallbackAvatar />
                                                )}
                                            </div>
                                            <span className="chat-contact-name">{c.char.name}</span>
                                        </div>
                                    );
                                })}
                            </div>
                        )}
                        {selectedIds.size >= 2 && (
                            <button
                                onClick={() => setStep("name")}
                                className="ui-btn ui-btn-success w-full"
                            >
                                下一步 ({selectedIds.size} 人)
                            </button>
                        )}
                        {selectedIds.size === 1 && (
                            <p className="ts-12 text-[var(--c-icon)] text-center m-0">至少选择 2 位成员</p>
                        )}
                    </>
                ) : (
                    <>
                        <span className="modal-header-title">群聊名称</span>
                        <div className="w-full">
                            <Input
                                autoFocus
                                value={groupName}
                                onChange={e => setGroupName(e.target.value)}
                                placeholder={defaultName || "请输入群名"}
                                className="ui-input w-full"
                            />
                        </div>
                        {duplicateGroups.length > 0 && (
                            <div className="w-full rounded-lg bg-[var(--c-input)] px-3 py-2">
                                <div className="ts-12 text-[var(--c-icon)] mb-1">
                                    已有包含这些成员的群聊，避免重复建群：
                                </div>
                                {duplicateGroups.map(group => (
                                    <button
                                        key={group.id}
                                        type="button"
                                        className="flex items-center justify-between gap-2 w-full py-1 text-left bg-transparent border-0 p-0"
                                        onClick={() => onOpenExistingGroup?.(group)}
                                        disabled={!onOpenExistingGroup}
                                    >
                                        <span className="ts-13 text-[var(--c-text)] truncate">{group.groupName || "未命名群聊"}</span>
                                        <span className="ts-11 text-[var(--c-icon)] shrink-0">{group.participantIds?.length ?? 0} 人</span>
                                    </button>
                                ))}
                            </div>
                        )}
                        <div className="chat-contact-list">
                            {selectedChars.map(c => (
                                <div key={c.id} className="chat-contact-item">
                                    <div className="chat-contact-avatar">
                                        {resolveChatCharacterAvatar(c) ? (
                                            <img src={resolveChatCharacterAvatar(c)} alt="" />
                                        ) : (
                                            <ChatFallbackAvatar />
                                        )}
                                    </div>
                                    <span className="chat-contact-name">{c.name}</span>
                                </div>
                            ))}
                        </div>
                        <label
                            className="flex items-start gap-2 w-full cursor-pointer select-none"
                            onClick={() => setIsSpectator(prev => !prev)}
                        >
                            <input
                                type="checkbox"
                                checked={isSpectator}
                                onChange={() => {}}
                                className="mt-[3px] shrink-0"
                            />
                            <span className="ts-13 text-[var(--c-text)]">
                                围观模式：我不加入群聊
                                <span className="block ts-12 text-[var(--c-icon)]">只围观他们自己聊天，你不能发言，群主是第一位成员</span>
                            </span>
                        </label>
                        <div className="flex gap-2 w-full">
                            <button
                                onClick={() => setStep("pick")}
                                className="ui-btn ui-btn-ghost flex-1"
                            >
                                返回
                            </button>
                            <button
                                onClick={() => onCreate(groupName.trim() || defaultName, [...selectedIds], isSpectator)}
                                className="ui-btn ui-btn-success flex-1"
                            >
                                创建
                            </button>
                        </div>
                    </>
                )}
            </div>
        </div>
    );
}
