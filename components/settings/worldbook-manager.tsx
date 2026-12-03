"use client";

import { useState, useEffect, useRef, useContext, useCallback } from "react";
import { Plus, BookOpen, Trash2, Upload, Download, ChevronLeft, ChevronDown, AlertCircle, Folder, FolderPlus, Pencil, Maximize2, Replace } from "lucide-react";
import {
    loadWorldBooks,
    saveWorldBooks,
    loadWorldBookFolders,
    saveWorldBookFolders,
    createWorldBook,
    parseWorldBookFromJson,
    parseTavernWorldBookFromJson,
    loadBindingConfig,
    UNSUPPORTED_IMPORT_FORMAT,
} from "@/lib/settings-storage";
import { loadCharacters } from "@/lib/character-storage";
import type { WorldBookConfig, WorldBookEntry, WorldBookFolder } from "@/lib/settings-types";
import { SettingsContext } from "../phone-settings-app";
import { BottomSheet, ConfirmDialog, TextExpandModal } from "@/components/ui/modal";
import { Alert } from "@/components/ui/feedback";
import { SwipeActionRow, useSwipeActions } from "@/components/ui/swipe-actions";
import { notifyMascotPageContext } from "@/lib/mascot-events";

export function WorldBookManager({ isActive = true }: { isActive?: boolean } = {}) {
    const [books, setBooks] = useState<WorldBookConfig[]>([]);
    const [folders, setFolders] = useState<WorldBookFolder[]>([]);
    const [collapsedFolderIds, setCollapsedFolderIds] = useState<Set<string>>(new Set());
    const [activeBookId, setActiveBookId] = useState<string>("");
    const [viewMode, setViewMode] = useState<"list" | "detail">("list");
    const [editingUid, setEditingUid] = useState<string | null>(null);
    const [confirmDeleteTarget, setConfirmDeleteTarget] = useState<{ type: 'book' | 'entry', id: string } | null>(null);
    const [isLoaded, setIsLoaded] = useState(false);
    const [expandUid, setExpandUid] = useState<string | null>(null);
    const [importError, setImportError] = useState<string | null>(null);
    // ── 全部世界书导入 / 导出 ──
    const [ioNotice, setIoNotice] = useState<{ success: boolean; message: string } | null>(null);
    const [pendingImport, setPendingImport] = useState<{ books: WorldBookConfig[]; folders: WorldBookFolder[] } | null>(null);
    const [importChecked, setImportChecked] = useState<boolean[]>([]);
    const bulkImportInputRef = useRef<HTMLInputElement>(null);
    /** 导入来源选择：标准格式 / 酒馆世界书（按钮下方悬浮框） */
    const [importSheetOpen, setImportSheetOpen] = useState(false);
    const [importMenuPos, setImportMenuPos] = useState<{ top: number; right: number } | null>(null);
    const tavernInputRef = useRef<HTMLInputElement>(null);

    useEffect(() => {
        if (!ioNotice) return;
        const timer = window.setTimeout(() => setIoNotice(null), 3500);
        return () => window.clearTimeout(timer);
    }, [ioNotice]);

    const fileInputRef = useRef<HTMLInputElement>(null);

    const { setSubpageTitle, setOverrideBack, setSubpageRightAction } = useContext(SettingsContext);

    // Initial load
    useEffect(() => {
        const loaded = loadWorldBooks();
        const loadedFolders = loadWorldBookFolders();
        setFolders(loadedFolders);
        // 分组默认折叠
        setCollapsedFolderIds(new Set(loadedFolders.map((folder) => folder.id)));
        if (loaded.length > 0) {
            setBooks(loaded);
            setActiveBookId(loaded[0]?.id || "");
        }
        setIsLoaded(true);
    }, []);

    const persist = useCallback((newBooks: WorldBookConfig[]) => {
        setBooks(newBooks);
        saveWorldBooks(newBooks);
    }, []);

    const persistFolders = useCallback((next: WorldBookFolder[]) => {
        const normalized = next.map((folder, index) => ({ ...folder, order: index }));
        setFolders(normalized);
        saveWorldBookFolders(normalized);
    }, []);

    const wbContainerRef = useRef<HTMLDivElement>(null);
    useEffect(() => {
        if (viewMode === "detail" && activeBookId) {
            setOverrideBack(() => () => setViewMode("list"));
            const target = books.find(b => b.id === activeBookId);
            setSubpageTitle(target?.name || "世界书详情");
        } else {
            setOverrideBack(null);
            setSubpageTitle(null);
        }
    }, [viewMode, activeBookId, books, setOverrideBack, setSubpageTitle]);

    useEffect(() => {
        const scrollParent = wbContainerRef.current?.closest(".page-body");
        if (scrollParent) scrollParent.scrollTop = 0;
    }, [viewMode, activeBookId]);

    // Refresh trigger — incremented when returning from binding page
    const [ctxRefreshKey, setCtxRefreshKey] = useState(0);
    useEffect(() => {
        const onRefresh = () => setCtxRefreshKey(k => k + 1);
        window.addEventListener("worldbook-refresh-context", onRefresh);
        return () => window.removeEventListener("worldbook-refresh-context", onRefresh);
    }, []);

    // Send mascot context when editing a worldbook (only when this tab is active)
    useEffect(() => {
        if (!isActive) return;
        if (viewMode === "detail" && activeBookId) {
            const book = books.find(b => b.id === activeBookId);
            if (!book) return;
            // Reverse-lookup: which characters have this worldbook bound?
            const bindingConfig = loadBindingConfig();
            const characters = loadCharacters();
            const boundNames: string[] = [];
            const boundCharProfiles: string[] = [];
            // Check global defaults
            if (bindingConfig.globalDefaults.worldBookIds?.includes(activeBookId)) {
                boundNames.push("全局默认");
            }
            // Check character bindings
            for (const cb of bindingConfig.characterBindings) {
                const hasIt = cb.defaults.worldBookIds?.includes(activeBookId)
                    || Object.values(cb.appOverrides).some(slot => slot?.worldBookIds?.includes(activeBookId));
                if (hasIt) {
                    const char = characters.find(c => c.id === cb.characterId);
                    if (char) {
                        boundNames.push(char.name);
                        const parts = [`【${char.name}】`];
                        if (char.persona) parts.push(char.persona);
                        if (char.personality) parts.push(`性格: ${char.personality}`);
                        boundCharProfiles.push(parts.join("\n"));
                    }
                }
            }
            // Build entry summaries and full content for context
            const fields: Record<string, string> = {
                worldbookName: book.name,
                worldbookDescription: book.description || "",
                boundCharacters: boundNames.length > 0 ? boundNames.join("、") : "未绑定",
            };
            if (boundCharProfiles.length > 0) {
                fields.characterProfiles = boundCharProfiles.join("\n\n");
            }
            for (const entry of book.entries) {
                const prefix = `entry_${entry.uid}`;
                fields[`${prefix}_comment`] = entry.comment || "";
                fields[`${prefix}_key`] = entry.key;
                fields[`${prefix}_content`] = entry.content;
                fields[`${prefix}_constant`] = entry.constant ? "true" : "false";
                fields[`${prefix}_position`] = String(entry.position);
                fields[`${prefix}_disable`] = entry.disable ? "true" : "false";
            }
            notifyMascotPageContext({
                page: "worldbook",
                mode: "editing",
                label: `世界书 · ${book.name}`,
                fields,
            });
        } else if (viewMode === "list") {
            notifyMascotPageContext({
                page: "worldbook",
                mode: "viewing",
                label: "世界书列表",
                fields: {},
            });
        }
    }, [viewMode, activeBookId, books, ctxRefreshKey, isActive]);

    // Reset mascot context on unmount
    useEffect(() => {
        return () => {
            notifyMascotPageContext({ page: "desktop", mode: "idle", label: "桌面", fields: {} });
        };
    }, []);

    // Debounced save for mascot batch actions — avoids flooding IndexedDB
    const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const pendingSaveRef = useRef<WorldBookConfig[] | null>(null);
    const debouncedSave = (next: WorldBookConfig[]) => {
        pendingSaveRef.current = next;
        if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
        saveTimerRef.current = setTimeout(() => {
            if (pendingSaveRef.current) saveWorldBooks(pendingSaveRef.current);
            pendingSaveRef.current = null;
            saveTimerRef.current = null;
        }, 300);
    };

    // Listen for mascot fill events — uses functional state update to handle rapid batched actions
    const activeBookIdRef = useRef(activeBookId);
    activeBookIdRef.current = activeBookId;

    useEffect(() => {
        const onFill = (e: Event) => {
            const { field, value, _batchId } = (e as CustomEvent).detail;
            const batchId = _batchId || "0";
            const bookId = activeBookIdRef.current;
            if (!bookId) return;

            setBooks(prev => {
                const bookIndex = prev.findIndex(b => b.id === bookId);
                if (bookIndex < 0) return prev;
                const book = prev[bookIndex];
                let updatedBook: WorldBookConfig | null = null;

                if (field === "worldbookName") {
                    updatedBook = { ...book, name: value, updatedAt: Date.now() };
                } else if (field === "worldbookDescription") {
                    updatedBook = { ...book, description: value, updatedAt: Date.now() };
                } else if (field.startsWith("entry_new_")) {
                    const match = field.match(/^entry_new_(\d+)_(\w+)$/);
                    if (match) {
                        const idx = parseInt(match[1], 10);
                        const subfield = match[2];
                        // Use a stable uid per batch+index — different batches never collide
                        const stableUid = `mascot_batch_${batchId}_${idx}`;
                        const entries = [...book.entries];
                        let entryIdx = entries.findIndex(e => e.uid === stableUid);
                        if (entryIdx < 0) {
                            entries.push({
                                uid: stableUid,
                                key: "", content: "", comment: "",
                                use_regex: false, disable: false, constant: false,
                                position: 0, insertion_order: 100, role: 0,
                            });
                            entryIdx = entries.length - 1;
                        }
                        const entry = { ...entries[entryIdx] };
                        if (subfield === "key") entry.key = value;
                        else if (subfield === "content") entry.content = value;
                        else if (subfield === "comment") entry.comment = value;
                        else if (subfield === "constant") entry.constant = value === "true";
                        else if (subfield === "position") entry.position = parseInt(value, 10) || 0;
                        entries[entryIdx] = entry;
                        updatedBook = { ...book, entries, updatedAt: Date.now() };
                    }
                } else if (field.startsWith("entry_") && field.includes("_")) {
                    // Modify existing entry: entry_{uid}_{subfield}
                    // Only changes the specified subfield, all other fields stay intact
                    const lastUnderscore = field.lastIndexOf("_");
                    const subfield = field.slice(lastUnderscore + 1);
                    const uid = field.slice("entry_".length, lastUnderscore);
                    const entryIdx = book.entries.findIndex(e => e.uid === uid);
                    if (entryIdx >= 0) {
                        const entries = [...book.entries];
                        const entry = { ...entries[entryIdx] };
                        if (subfield === "content") entry.content = value;
                        else if (subfield === "key") entry.key = value;
                        else if (subfield === "comment") entry.comment = value;
                        else if (subfield === "constant") entry.constant = value === "true";
                        else if (subfield === "position") entry.position = parseInt(value, 10) || 0;
                        else if (subfield === "disable") entry.disable = value === "true";
                        entries[entryIdx] = entry;
                        updatedBook = { ...book, entries, updatedAt: Date.now() };
                    }
                }

                if (!updatedBook) return prev;
                const next = [...prev];
                next[bookIndex] = updatedBook;
                debouncedSave(next);
                return next;
            });
        };
        window.addEventListener("mascot-fill-field", onFill);
        return () => window.removeEventListener("mascot-fill-field", onFill);
    }, []);

    // --- Book Level Operations ---
    const addBook = useCallback(() => {
        const newBook = createWorldBook("新世界书");
        persist([newBook, ...books]);
        setActiveBookId(newBook.id);
        setViewMode("detail");
    }, [books, persist]);

    useEffect(() => {
        if (viewMode !== "list") {
            setSubpageRightAction("worldbook", null);
            return;
        }
        setSubpageRightAction("worldbook",
            <div className="flex items-center gap-2">
                <button
                    type="button"
                    onClick={(event) => {
                        const button = event.currentTarget;
                        const rect = button.getBoundingClientRect();
                        // 手机壳在部分环境下带 transform，fixed 定位的参照物会变成 .phone-shell-wrap
                        const wrap = button.closest<HTMLElement>(".phone-shell-wrap");
                        const wrapActive = !!wrap && getComputedStyle(wrap).transform !== "none";
                        const wrapRect = wrapActive ? wrap!.getBoundingClientRect() : null;
                        setImportMenuPos({
                            top: rect.bottom - (wrapRect?.top ?? 0) + 8,
                            right: Math.max(12, (wrapRect?.right ?? window.innerWidth) - rect.right),
                        });
                        setImportSheetOpen(true);
                    }}
                    className="inline-flex h-10 items-center justify-center gap-1.5 whitespace-nowrap rounded-[20px] border border-black/10 bg-white px-4 text-xs font-bold text-gray-800 shadow-sm transition-all hover:bg-gray-50 hover:shadow-md active:scale-95 focus:outline-none"
                >
                    <Upload size={15} strokeWidth={1.8} />
                    <span>导入世界书</span>
                </button>
                <button
                    type="button"
                    onClick={addBook}
                    className="inline-flex h-10 items-center justify-center gap-1.5 whitespace-nowrap rounded-[20px] bg-black px-4 text-xs font-bold text-white shadow-sm transition-all hover:bg-gray-800 hover:shadow-md active:scale-95 focus:outline-none"
                >
                    <Plus size={15} strokeWidth={1.8} />
                    <span>新建世界书</span>
                </button>
            </div>
        );
        return () => setSubpageRightAction("worldbook", null);
    }, [addBook, setSubpageRightAction, viewMode]);

    const updateBook = (id: string, updates: Partial<WorldBookConfig>) => {
        persist(books.map(b => b.id === id ? { ...b, ...updates, updatedAt: Date.now() } : b));
    };

    /** 长按菜单里新建分组：建好后直接把当前世界书移进去，并展开该分组 */
    const createFolderAndAssign = (bookId: string) => {
        const name = window.prompt("新建世界书分组名称", `世界分组 ${folders.length + 1}`)?.trim();
        if (!name) return;
        const now = Date.now();
        const id = `worldbook-folder-${now}-${Math.random().toString(36).slice(2, 6)}`;
        persistFolders([...folders, { id, name, order: folders.length, createdAt: now, updatedAt: now }]);
        updateBook(bookId, { folderId: id });
        setCollapsedFolderIds((previous) => {
            const next = new Set(previous);
            next.delete(id);
            return next;
        });
        setFolderPickerBookId(null);
    };

    const renameFolder = (folder: WorldBookFolder) => {
        const name = window.prompt("修改世界书分组名称", folder.name)?.trim();
        if (!name || name === folder.name) return;
        persistFolders(folders.map((item) => item.id === folder.id ? { ...item, name, updatedAt: Date.now() } : item));
    };

    const removeFolder = (folder: WorldBookFolder) => {
        if (!window.confirm(`删除分组“${folder.name}”？分组内的世界书会移到“未分组”，不会删除世界书。`)) return;
        persist(books.map((book) => book.folderId === folder.id ? { ...book, folderId: undefined, updatedAt: Date.now() } : book));
        persistFolders(folders.filter((item) => item.id !== folder.id));
    };

    const toggleFolder = (id: string) => {
        setCollapsedFolderIds((previous) => {
            const next = new Set(previous);
            if (next.has(id)) next.delete(id);
            else next.add(id);
            return next;
        });
    };

    const removeBook = (id: string) => {
        const remaining = books.filter(b => b.id !== id);
        persist(remaining);
        setViewMode("list");
        if (remaining.length > 0) {
            setActiveBookId(remaining[0].id);
        } else {
            setActiveBookId("");
        }
    };

    const handleImport = (e: React.ChangeEvent<HTMLInputElement>) => {
        const file = e.target.files?.[0];
        if (!file) return;

        const reader = new FileReader();
        reader.onload = (event) => {
            try {
                const text = event.target?.result as string;
                const parsed = parseWorldBookFromJson(text);
                if (parsed) {
                    persist([parsed, ...books]);
                    setActiveBookId(parsed.id);
                } else {
                    setImportError("无法解析世界书文件，格式不正确。");
                }
            } catch (e) {
                if (e instanceof Error && e.message === UNSUPPORTED_IMPORT_FORMAT) {
                    setImportError("不支持该世界书格式");
                } else {
                    setImportError("无法解析世界书文件，格式不正确。");
                }
            }
        };
        reader.readAsText(file);
        if (fileInputRef.current) fileInputRef.current.value = "";
    };

    const handleTavernImport = (e: React.ChangeEvent<HTMLInputElement>) => {
        const file = e.target.files?.[0];
        if (!file) return;

        const reader = new FileReader();
        reader.onload = (event) => {
            try {
                const text = event.target?.result as string;
                const parsed = parseTavernWorldBookFromJson(text);
                if (parsed) {
                    persist([parsed, ...books]);
                    setActiveBookId(parsed.id);
                } else {
                    setImportError("无法解析酒馆世界书，格式不正确。");
                }
            } catch {
                setImportError("无法解析酒馆世界书，格式不正确。");
            }
        };
        reader.readAsText(file);
        if (tavernInputRef.current) tavernInputRef.current.value = "";
    };

    const handleExport = async (book: WorldBookConfig) => {
        const { downloadFile } = await import("@/lib/download-utils");
        const blob = new Blob([JSON.stringify(book, null, 2)], { type: "application/json" });
        await downloadFile(blob, `${book.name || "worldbook"}.json`);
    };

    // --- Entry Level Operations ---
    const activeBook = books.find(b => b.id === activeBookId);

    const visibleEntries = activeBook?.entries || [];

    // ── 条目左滑操作（微信式：左滑露出「新增/删除」） ──
    const swipe = useSwipeActions();

    const makeNewEntry = (): WorldBookEntry => ({
        uid: `wb-entry-${Date.now()}`,
        key: "",
        content: "",
        comment: "",
        use_regex: false,
        disable: false,
        constant: false,
        position: 4,
        depth: 4,
        probability: 100,
        useProbability: false,
        role: 0,
        insertion_order: 50,
    });

    const addEntry = () => {
        if (!activeBook) return;
        const newEntry = makeNewEntry();
        updateBook(activeBook.id, { entries: [newEntry, ...(activeBook.entries || [])] });
        setEditingUid(newEntry.uid);
    };

    const insertEntryAfter = (afterUid: string) => {
        if (!activeBook) return;
        const newEntry = makeNewEntry();
        const entries = [...(activeBook.entries || [])];
        const idx = entries.findIndex(e => e.uid === afterUid);
        if (idx >= 0) entries.splice(idx + 1, 0, newEntry);
        else entries.push(newEntry);
        updateBook(activeBook.id, { entries });
        swipe.close();
        setEditingUid(newEntry.uid);
        window.setTimeout(() => {
            wbContainerRef.current
                ?.querySelector(`[data-swipe-id="${CSS.escape(newEntry.uid)}"]`)
                ?.scrollIntoView({ behavior: "smooth", block: "center" });
        }, 80);
    };

    // ── 条目级导入/导出（左滑「替换/导出」+ 底部「添加条目」菜单） ──
    const [addEntryMenuOpen, setAddEntryMenuOpen] = useState(false);
    const entryFileInputRef = useRef<HTMLInputElement>(null);
    const entryImportModeRef = useRef<{ mode: "append" } | { mode: "replace"; uid: string } | null>(null);

    const sanitizeEntryImport = (raw: unknown, fallbackUid: string): WorldBookEntry | null => {
        if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
        const obj = raw as Record<string, unknown>;
        if (typeof obj.content !== "string" && typeof obj.comment !== "string" && typeof obj.key !== "string" && !Array.isArray(obj.key)) return null;
        // 兼容酒馆世界书条目：key 可能是字符串数组
        const key = Array.isArray(obj.key)
            ? obj.key.filter((k): k is string => typeof k === "string").join(", ")
            : (typeof obj.key === "string" ? obj.key : "");
        return {
            uid: fallbackUid,
            key,
            content: typeof obj.content === "string" ? obj.content : "",
            comment: typeof obj.comment === "string" ? obj.comment : "",
            use_regex: !!obj.use_regex,
            disable: !!obj.disable,
            constant: !!obj.constant,
            position: typeof obj.position === "number" || typeof obj.position === "string"
                ? obj.position as WorldBookEntry["position"]
                : 4,
            depth: typeof obj.depth === "number" ? obj.depth : 4,
            probability: typeof obj.probability === "number" ? obj.probability : 100,
            useProbability: !!obj.useProbability,
            role: typeof obj.role === "number" ? obj.role : 0,
            insertion_order: typeof obj.insertion_order === "number" ? obj.insertion_order : 50,
        };
    };

    const appendImportedEntries = (book: WorldBookConfig, raws: unknown[]) => {
        const base = Date.now();
        const appended = raws
            .map((raw, i) => sanitizeEntryImport(raw, `wb-entry-${base + i}`))
            .filter((entry): entry is WorldBookEntry => !!entry);
        if (appended.length === 0) {
            setImportError("JSON 里没有可识别的条目内容。");
            return;
        }
        updateBook(book.id, { entries: [...(book.entries || []), ...appended] });
        if (appended.length === 1) setEditingUid(appended[0].uid);
        window.setTimeout(() => {
            wbContainerRef.current
                ?.querySelector(`[data-swipe-id="${CSS.escape(appended[0].uid)}"]`)
                ?.scrollIntoView({ behavior: "smooth", block: "center" });
        }, 80);
    };

    const replaceImportedEntry = (book: WorldBookConfig, targetUid: string, raw: unknown) => {
        const sanitized = sanitizeEntryImport(raw, targetUid);
        if (!sanitized) {
            setImportError("JSON 里没有可识别的条目内容。");
            return;
        }
        // 保留原 uid，只替换内容
        const finalEntry = { ...sanitized, uid: targetUid };
        updateBook(book.id, { entries: (book.entries || []).map(e => e.uid === targetUid ? finalEntry : e) });
    };

    const exportEntry = async (entry: WorldBookEntry) => {
        const { downloadFile } = await import("@/lib/download-utils");
        const blob = new Blob([JSON.stringify(entry, null, 2)], { type: "application/json" });
        await downloadFile(blob, `${entry.comment || entry.key || "worldbook-entry"}.json`);
    };

    const handleEntryImportFile = (e: React.ChangeEvent<HTMLInputElement>) => {
        const file = e.target.files?.[0];
        const mode = entryImportModeRef.current;
        entryImportModeRef.current = null;
        if (entryFileInputRef.current) entryFileInputRef.current.value = "";
        if (!file || !mode) return;
        const reader = new FileReader();
        reader.onload = (event) => {
            const book = books.find(b => b.id === activeBookId);
            if (!book) return;
            try {
                const parsed = JSON.parse(event.target?.result as string);
                const items = Array.isArray(parsed) ? parsed : [parsed];
                if (mode.mode === "replace") replaceImportedEntry(book, mode.uid, items[0]);
                else appendImportedEntries(book, items);
            } catch {
                setImportError("无法解析条目文件，格式不正确。");
            }
        };
        reader.readAsText(file);
    };

    // ── 全部世界书导入 / 导出 ──
    const handleExportAll = async () => {
        if (books.length === 0) {
            setIoNotice({ success: false, message: "没有可导出的世界书" });
            return;
        }
        try {
            const { downloadFile } = await import("@/lib/download-utils");
            const payload = {
                type: "momo-worldbooks",
                version: 1,
                exportedAt: new Date().toISOString(),
                folders: folders.map((folder) => ({ id: folder.id, name: folder.name })),
                books,
            };
            const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
            await downloadFile(blob, `worldbooks-${new Date().toISOString().slice(0, 10)}.json`);
            setIoNotice({ success: true, message: `已导出 ${books.length} 本世界书` });
        } catch (error) {
            setIoNotice({ success: false, message: error instanceof Error ? error.message : "导出失败，请重试" });
        }
    };

    const buildImportedBooks = (rawList: unknown[]): WorldBookConfig[] =>
        rawList
            .map((raw) => {
                if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
                const obj = raw as Record<string, unknown>;
                const name = typeof obj.name === "string" && obj.name.trim() ? obj.name.trim() : "导入的世界书";
                const book = createWorldBook(name);
                if (typeof obj.description === "string") book.description = obj.description;
                const rawEntries = Array.isArray(obj.entries)
                    ? obj.entries
                    : obj.entries && typeof obj.entries === "object"
                        ? Object.values(obj.entries as Record<string, unknown>)
                        : [];
                book.entries = rawEntries
                    .map((entry, index) => sanitizeEntryImport(entry, `${book.id}-import-${index}`))
                    .filter((entry): entry is WorldBookEntry => !!entry);
                if (typeof obj.folderId === "string") book.folderId = obj.folderId;
                return book;
            })
            .filter((book): book is WorldBookConfig => !!book);

    const handleBulkImportFile = (e: React.ChangeEvent<HTMLInputElement>) => {
        const file = e.target.files?.[0];
        if (bulkImportInputRef.current) bulkImportInputRef.current.value = "";
        if (!file) return;
        const reader = new FileReader();
        reader.onload = (event) => {
            try {
                const parsed = JSON.parse(event.target?.result as string);
                const rawBooks = Array.isArray(parsed) ? parsed : parsed?.books;
                if (!Array.isArray(rawBooks)) throw new Error("文件里没有世界书列表");
                const importedBooks = buildImportedBooks(rawBooks);
                if (importedBooks.length === 0) throw new Error("未找到可导入的世界书");
                const rawFolders: unknown[] = Array.isArray(parsed?.folders) ? parsed.folders : [];
                const importedFolders: WorldBookFolder[] = rawFolders
                    .filter((folder: unknown): folder is Record<string, unknown> => !!folder && typeof folder === "object")
                    .map((folder) => {
                        const now = Date.now();
                        return {
                            id: String(folder.id ?? ""),
                            name: String(folder.name ?? "未命名分组"),
                            order: 0,
                            createdAt: now,
                            updatedAt: now,
                        };
                    })
                    .filter((folder) => folder.id !== "" && folder.name.trim() !== "");
                setPendingImport({ books: importedBooks, folders: importedFolders });
                setImportChecked(importedBooks.map(() => true));
            } catch (error) {
                setImportError(error instanceof Error ? error.message : "无法解析世界书文件，格式不正确。");
            }
        };
        reader.readAsText(file);
    };

    const confirmBulkImport = () => {
        if (!pendingImport) return;
        const selected = pendingImport.books.filter((_, index) => importChecked[index]);
        if (selected.length === 0) return;
        // 分组按名称复用，找不到就新建；再把旧 folderId 映射到新 id
        const folderMap = new Map<string, string>();
        const nextFolders = [...folders];
        pendingImport.folders.forEach((folder) => {
            const existing = nextFolders.find((item) => item.name === folder.name);
            if (existing) {
                folderMap.set(folder.id, existing.id);
                return;
            }
            const now = Date.now();
            const id = `worldbook-folder-${now}-${Math.random().toString(36).slice(2, 6)}`;
            nextFolders.push({ id, name: folder.name, order: nextFolders.length, createdAt: now, updatedAt: now });
            folderMap.set(folder.id, id);
        });
        const imported = selected.map((book) => ({
            ...book,
            folderId: book.folderId ? folderMap.get(book.folderId) : undefined,
        }));
        persistFolders(nextFolders);
        persist([...imported, ...books]);
        setIoNotice({ success: true, message: `已导入 ${imported.length} 本世界书` });
        setPendingImport(null);
        setImportChecked([]);
    };

    const updateEntry = (uid: string, updates: Partial<WorldBookEntry>) => {
        if (!activeBook) return;
        const newEntries = activeBook.entries.map(e => e.uid === uid ? { ...e, ...updates } : e);
        updateBook(activeBook.id, { entries: newEntries });
    };

    const removeEntry = (uid: string) => {
        if (!activeBook) return;
        updateBook(activeBook.id, { entries: activeBook.entries.filter(e => e.uid !== uid) });
        if (editingUid === uid) setEditingUid(null);
    };

    // ── 长按世界书卡片：选择分组 ──
    const [folderPickerBookId, setFolderPickerBookId] = useState<string | null>(null);
    const bookPressTimerRef = useRef<number | null>(null);
    const bookPressOriginRef = useRef<{ x: number; y: number } | null>(null);
    const suppressBookClickRef = useRef(false);

    const clearBookLongPress = () => {
        if (bookPressTimerRef.current !== null) {
            window.clearTimeout(bookPressTimerRef.current);
            bookPressTimerRef.current = null;
        }
        bookPressOriginRef.current = null;
    };

    useEffect(() => () => clearBookLongPress(), []);

    const startBookLongPress = (event: React.PointerEvent<HTMLDivElement>, bookId: string) => {
        if (event.pointerType === "mouse" && event.button !== 0) return;
        clearBookLongPress();
        suppressBookClickRef.current = false;
        bookPressOriginRef.current = { x: event.clientX, y: event.clientY };
        bookPressTimerRef.current = window.setTimeout(() => {
            bookPressTimerRef.current = null;
            suppressBookClickRef.current = true;
            setFolderPickerBookId(bookId);
            if (typeof navigator !== "undefined" && "vibrate" in navigator) navigator.vibrate?.(10);
        }, 500);
    };

    const handleBookPressMove = (event: React.PointerEvent<HTMLDivElement>) => {
        const origin = bookPressOriginRef.current;
        if (!origin) return;
        const dx = event.clientX - origin.x;
        const dy = event.clientY - origin.y;
        if (dx * dx + dy * dy > 64) clearBookLongPress();
    };

    const renderBookCard = (book: WorldBookConfig) => {
        return (
            <div
                key={book.id}
                className="ui-config-card min-w-0 cursor-pointer"
                style={{ padding: "10px 12px" }}
                role="button"
                tabIndex={0}
                aria-label={`编辑 ${book.name || "世界书"}`}
                onPointerDown={(event) => startBookLongPress(event, book.id)}
                onPointerMove={handleBookPressMove}
                onPointerUp={clearBookLongPress}
                onPointerCancel={clearBookLongPress}
                onClick={() => {
                    if (suppressBookClickRef.current) {
                        suppressBookClickRef.current = false;
                        return;
                    }
                    setActiveBookId(book.id);
                    setViewMode("detail");
                }}
                onKeyDown={(event) => {
                    if (event.target !== event.currentTarget) return;
                    if (event.key === "Enter" || event.key === " ") {
                        event.preventDefault();
                        setActiveBookId(book.id);
                        setViewMode("detail");
                    }
                }}
            >
            <div className="min-w-0 flex flex-col gap-1.5">
                <div className="min-w-0 flex items-center gap-[6px]">
                    <span className="truncate text-[calc(14.4px*var(--app-text-scale,1))] leading-tight text-[var(--c-text-title)]">{book.name}</span>
                </div>
                <span className="menu-desc truncate">{book.description || `${book.entries?.length || 0} 个条目`}</span>
            </div>
        </div>
        );
    };

    if (!isLoaded) return null;

    return (
        <div ref={wbContainerRef} className="flex flex-col gap-5 h-full">
            <input type="file" accept=".json" className="hidden" ref={fileInputRef} onChange={handleImport} />
            <input type="file" accept=".json" className="hidden" ref={tavernInputRef} onChange={handleTavernImport} />
            <input type="file" accept=".json" className="hidden" ref={entryFileInputRef} onChange={handleEntryImportFile} />
            <input type="file" accept=".json" className="hidden" ref={bulkImportInputRef} onChange={handleBulkImportFile} />
            {ioNotice && (
                <Alert variant={ioNotice.success ? "success" : "danger"}>
                    <AlertCircle size={16} />
                    <span>{ioNotice.message}</span>
                </Alert>
            )}
            {viewMode === "list" ? (
                <>
                    <div className="flex items-center">
                        <h2 className="m-0 mx-2 ts-28 font-bold italic leading-none text-black">Worldbooks</h2>
                        <div className="flex items-center gap-2 ml-auto">
                            <button type="button" className="worldbook-add-folder" style={{ marginLeft: 0 }} onClick={handleExportAll}><Download size={15} />导出全部</button>
                            <button type="button" className="worldbook-add-folder" style={{ marginLeft: 0 }} onClick={() => bulkImportInputRef.current?.click()}><Upload size={15} />导入全部</button>
                        </div>
                    </div>

                    {books.length === 0 ? (
                        <div className="ui-empty mt-2">
                            <div className="ui-icon-circle">
                                <BookOpen size={24} />
                            </div>
                            <span className="menu-label font-semibold">没有世界书</span>
                            <span className="menu-desc text-center max-w-[240px] !mt-0">
                                世界书用于为 AI 提供长期记忆和背景知识，当触发特定词汇时自动插入设定。
                            </span>
                            <button onClick={addBook} className="ui-btn ui-btn-primary mt-2">
                                <Plus size={16} /> 新建世界书
                            </button>
                        </div>
                    ) : (
                        <div className="worldbook-folder-list">
                            {folders.map((folder) => {
                                const folderBooks = books.filter((book) => book.folderId === folder.id).sort((a, b) => a.name.localeCompare(b.name, "zh-CN"));
                                const collapsed = collapsedFolderIds.has(folder.id);
                                return (
                                    <section className="worldbook-folder-section" key={folder.id}>
                                        <header>
                                            <button type="button" className="worldbook-folder-toggle" onClick={() => toggleFolder(folder.id)}>
                                                {collapsed ? <ChevronLeft size={15} /> : <ChevronDown size={15} />}<Folder size={16} /><strong>{folder.name}</strong><span>{folderBooks.length}</span>
                                            </button>
                                            <button type="button" onClick={() => renameFolder(folder)} aria-label={`重命名${folder.name}`}><Pencil size={13} /></button>
                                            <button type="button" onClick={() => removeFolder(folder)} aria-label={`删除${folder.name}`}><Trash2 size={13} /></button>
                                        </header>
                                        {!collapsed && (folderBooks.length ? <div className="grid grid-cols-2 gap-3">{folderBooks.map(renderBookCard)}</div> : <p>这个分组还是空的，长按世界书卡片可移入。</p>)}
                                    </section>
                                );
                            })}
                            {(() => {
                                const knownIds = new Set(folders.map((folder) => folder.id));
                                const ungrouped = books.filter((book) => !book.folderId || !knownIds.has(book.folderId)).sort((a, b) => a.name.localeCompare(b.name, "zh-CN"));
                                if (ungrouped.length === 0) return null;
                                return <div className="grid grid-cols-2 gap-3">{ungrouped.map(renderBookCard)}</div>;
                            })()}
                        </div>
                    )}
                </>
            ) : (
                <>
                    {/* Detail View — matches preset-manager layout */}
                    {activeBook && (
                        <div className="flex flex-col gap-4 pb-6">
                            <div className="flex justify-center gap-2">
                                <button
                                    type="button"
                                    onClick={() => handleExport(activeBook)}
                                    className="inline-flex h-10 items-center justify-center gap-1.5 rounded-[20px] bg-black px-4 text-xs font-bold text-white shadow-sm transition-all hover:bg-gray-800 hover:shadow-md active:scale-95"
                                >
                                    <Download size={15} strokeWidth={1.8} />
                                    <span>导出世界书</span>
                                </button>
                                <button
                                    type="button"
                                    onClick={() => setConfirmDeleteTarget({ type: 'book', id: activeBook.id })}
                                    className="inline-flex h-10 items-center justify-center gap-1.5 rounded-[20px] border border-black/10 bg-white px-4 text-xs font-bold text-[var(--c-danger)] shadow-sm transition-all hover:bg-gray-50 hover:shadow-md active:scale-95"
                                >
                                    <Trash2 size={15} strokeWidth={1.8} />
                                    <span>删除世界书</span>
                                </button>
                            </div>

                            <h2 className="mx-2 mb-0 mt-2 ts-20 font-bold leading-none text-black">Worldbook Info</h2>
                            <div className="ui-entry-card" style={{ cursor: "default" }}>
                                <div className="flex flex-col gap-2">
                                    <label className="menu-label ts-13 font-semibold ml-1">世界书名称</label>
                                    <input
                                        type="text"
                                        value={activeBook.name}
                                        onChange={(e) => updateBook(activeBook.id, { name: e.target.value })}
                                        placeholder="世界书名称..."
                                        className="ui-input font-medium"
                                    />
                                </div>

                                <div className="flex flex-col gap-2">
                                    <label className="menu-label ts-13 font-semibold ml-1">简介描述</label>
                                    <textarea
                                        value={activeBook.description || ""}
                                        onChange={(e) => updateBook(activeBook.id, { description: e.target.value })}
                                        placeholder="简介描述..."
                                        rows={2}
                                        className="ui-textarea resize-none"
                                    />
                                </div>
                            </div>

                            {/* Entries Section */}
                            <div className="flex flex-col gap-4 mt-2">
                            <h2 className="mx-2 mb-0 mt-2 ts-20 font-bold leading-none text-black">Worldbook Entries ({activeBook.entries?.length || 0})</h2>

                            {/* Entry Cards */}
                            <div className="flex flex-col gap-2">
                                {visibleEntries.length === 0 ? (
                                    <div className="menu-desc text-center mt-10 ts-14">
                                        没找到相关的世界书条目
                                    </div>
                                ) : (
                                    visibleEntries.map(entry => {
                                        const isEditing = editingUid === entry.uid;

                                        return (
                                            <SwipeActionRow
                                                key={entry.uid}
                                                controller={swipe}
                                                id={entry.uid}
                                                disabled={isEditing}
                                                actions={
                                                    <>
                                                        <button
                                                            type="button"
                                                            className="ui-swipe-action"
                                                            data-variant="insert"
                                                            onClick={() => insertEntryAfter(entry.uid)}
                                                        >
                                                            <Plus size={18} strokeWidth={2} />
                                                            <span>新增</span>
                                                        </button>
                                                        <button
                                                            type="button"
                                                            className="ui-swipe-action"
                                                            data-variant="replace"
                                                            onClick={() => {
                                                                entryImportModeRef.current = { mode: "replace", uid: entry.uid };
                                                                entryFileInputRef.current?.click();
                                                                swipe.close();
                                                            }}
                                                        >
                                                            <Replace size={18} strokeWidth={2} />
                                                            <span>替换</span>
                                                        </button>
                                                        <button
                                                            type="button"
                                                            className="ui-swipe-action"
                                                            data-variant="export"
                                                            onClick={() => {
                                                                exportEntry(entry);
                                                                swipe.close();
                                                            }}
                                                        >
                                                            <Download size={18} strokeWidth={2} />
                                                            <span>导出</span>
                                                        </button>
                                                        <button
                                                            type="button"
                                                            className="ui-swipe-action"
                                                            data-variant="delete"
                                                            onClick={() => {
                                                                setConfirmDeleteTarget({ type: 'entry', id: entry.uid });
                                                                swipe.close();
                                                            }}
                                                        >
                                                            <Trash2 size={18} strokeWidth={2} />
                                                            <span>删除</span>
                                                        </button>
                                                    </>
                                                }
                                            >
                                            <div
                                                className="ui-entry-card"
                                                data-active={isEditing ? "true" : undefined}
                                                data-disabled={entry.disable && !isEditing ? "true" : undefined}
                                                style={{ gap: isEditing ? 12 : 0 }}
                                            >
                                                {/* Summary Row */}
                                                <div className="flex justify-between items-start">
                                                    <button
                                                        onClick={() => {
                                                            if (swipe.consumeClickSuppression()) return;
                                                            if (swipe.openId || swipe.swipingId) {
                                                                swipe.close();
                                                                return;
                                                            }
                                                            setEditingUid(isEditing ? null : entry.uid);
                                                        }}
                                                        className="flex gap-3 flex-1 bg-none border-none text-left cursor-pointer p-0"
                                                    >
                                                        <div className="mt-0.5 ui-entry-icon">
                                                            <BookOpen size={20} />
                                                        </div>
                                                        <div className="flex flex-col gap-1 flex-1">
                                                            <span className="menu-label font-semibold break-all ts-15">
                                                                {entry.comment || "(未设置名称)"}
                                                            </span>
                                                            <div className="flex items-center gap-1.5 flex-wrap">
                                                                <span className="ui-tag" data-variant="muted">
                                                                    {entry.key || "(无触发词)"}
                                                                </span>
                                                                {entry.constant && <span className="ui-status-tag" data-variant="warning">常驻激活</span>}
                                                                {entry.use_regex && !entry.constant && <span className="ui-status-tag" data-variant="action">正则触发</span>}
                                                                {!entry.constant && !entry.use_regex && <span className="ui-status-tag" data-variant="success">关键词触发</span>}
                                                                {entry.disable && <span className="ui-status-tag">已禁用</span>}
                                                            </div>
                                                        </div>
                                                    </button>

                                                    <div className="flex gap-3 ml-3 shrink-0 items-center">
                                                        <label
                                                            className="ui-mini-toggle"
                                                            onClick={(e) => e.stopPropagation()}
                                                            title={entry.disable ? "已禁用 (点击启用)" : "已启用 (点击禁用)"}
                                                        >
                                                            <input
                                                                type="checkbox"
                                                                checked={!entry.disable}
                                                                onChange={(e) => updateEntry(entry.uid, { disable: !e.target.checked })}
                                                                className="ui-mini-toggle-track"
                                                            />
                                                            <div className="ui-mini-toggle-thumb" />
                                                        </label>
                                                    </div>
                                                </div>

                                                {/* Expanded Edit */}
                                                {isEditing && (
                                                    <div className="ui-entry-separator flex flex-col gap-3">

                                                        <div className="flex flex-col gap-1">
                                                            <div className="flex justify-between items-end">
                                                                <label className="menu-desc">触发关键字 (Key)</label>
                                                                <div className="flex items-center gap-3">
                                                                    <label className="ui-checkbox-label">
                                                                        <input type="checkbox" checked={entry.constant} onChange={(e) => updateEntry(entry.uid, { constant: e.target.checked })} />
                                                                        常驻激活
                                                                    </label>
                                                                    <label className="ui-checkbox-label" style={{ opacity: entry.constant ? 0.5 : 1 }}>
                                                                        <input type="checkbox" checked={entry.use_regex} onChange={(e) => updateEntry(entry.uid, { use_regex: e.target.checked })} disabled={entry.constant} />
                                                                        使用正则
                                                                    </label>
                                                                </div>
                                                            </div>
                                                            <input
                                                                type="text"
                                                                value={entry.key}
                                                                onChange={(e) => updateEntry(entry.uid, { key: e.target.value })}
                                                                placeholder={entry.constant ? "已全局常驻，此字段无效" : (entry.use_regex ? "/正则表达式/i" : "例如: 魔法, 设定, 人物")}
                                                                disabled={entry.constant}
                                                                className="ui-input ts-14"
                                                                style={{ fontFamily: entry.use_regex && !entry.constant ? "monospace" : "inherit", opacity: entry.constant ? 0.5 : 1 }}
                                                            />
                                                        </div>

                                                        <div className="grid grid-cols-2 gap-3">
                                                            <div className="flex flex-col gap-1">
                                                                <label className="menu-desc">注入位置 (Position)</label>
                                                                <select
                                                                    value={String(
                                                                        typeof entry.position === "string"
                                                                            ? ({ before_char: 0, after_char: 1, before_an: 2, after_an: 3, before_em: 5, after_em: 6 }[entry.position] ?? 0)
                                                                            : (entry.position ?? 0)
                                                                    )}
                                                                    onChange={(e) => {
                                                                        const num = parseInt(e.target.value);
                                                                        updateEntry(entry.uid, { position: isNaN(num) ? 0 : num });
                                                                    }}
                                                                    className="ui-select ts-13"
                                                                >
                                                                    <option value="0">角色设定前</option>
                                                                    <option value="1">角色设定后</option>
                                                                    <option value="4">按深度插入</option>
                                                                </select>
                                                            </div>
                                                            <div className="flex flex-col gap-1">
                                                                <label className="menu-desc">注入深度 (Depth)</label>
                                                                <input
                                                                    type="number"
                                                                    value={entry.depth ?? 0}
                                                                    onChange={(e) => updateEntry(entry.uid, { depth: parseInt(e.target.value) || 0 })}
                                                                    min="0"
                                                                    disabled={entry.position !== 4}
                                                                    className="ui-input ts-13"
                                                                    style={{ opacity: entry.position !== 4 ? 0.5 : 1 }}
                                                                />
                                                            </div>

                                                            <div className="flex flex-col gap-1">
                                                                <label className="menu-desc">权重优先级 (Order)</label>
                                                                <input
                                                                    type="number"
                                                                    value={entry.insertion_order ?? 50}
                                                                    onChange={(e) => updateEntry(entry.uid, { insertion_order: parseInt(e.target.value) || 0 })}
                                                                    className="ui-input ts-13"
                                                                />
                                                            </div>
                                                            <div className="flex flex-col gap-1">
                                                                <label className="menu-desc">消息角色 (Role)</label>
                                                                <select
                                                                    value={entry.role ?? 0}
                                                                    onChange={(e) => updateEntry(entry.uid, { role: parseInt(e.target.value) || 0 })}
                                                                    className="ui-select ts-13"
                                                                >
                                                                    <option value={0}>System</option>
                                                                    <option value={1}>User</option>
                                                                    <option value={2}>Assistant</option>
                                                                </select>
                                                            </div>
                                                            <div className="col-span-full flex items-center gap-3">
                                                                <span className="menu-desc !mt-0 shrink-0">触发概率 (Probability)</span>
                                                                <label className="ui-checkbox-label whitespace-nowrap">
                                                                    <input type="checkbox" checked={!!entry.useProbability} onChange={e => updateEntry(entry.uid, { useProbability: e.target.checked })} />
                                                                    启用
                                                                </label>
                                                                <input
                                                                    type="number"
                                                                    value={entry.probability ?? 100}
                                                                    onChange={(e) => updateEntry(entry.uid, { probability: parseInt(e.target.value) || 0 })}
                                                                    min="0" max="100"
                                                                    disabled={!entry.useProbability}
                                                                    className="ui-input ts-13 ml-auto w-[88px]"
                                                                    style={{ opacity: !entry.useProbability ? 0.5 : 1 }}
                                                                />
                                                            </div>
                                                        </div>

                                                        <div className="flex flex-col gap-1">
                                                            <label className="menu-desc">备注 (Comment)</label>
                                                            <input
                                                                type="text"
                                                                value={entry.comment}
                                                                onChange={(e) => updateEntry(entry.uid, { comment: e.target.value })}
                                                                placeholder="描述设定的作用..."
                                                                className="ui-input ts-13"
                                                            />
                                                        </div>

                                                        <div className="flex flex-col gap-1">
                                                            <label className="menu-desc">设定内容 (Content)</label>
                                                            <div className="relative">
                                                                <textarea
                                                                    value={entry.content}
                                                                    onChange={(e) => updateEntry(entry.uid, { content: e.target.value })}
                                                                    placeholder="当触发关键字时，会被作为背景信息输入给AI的内容..."
                                                                    rows={6}
                                                                    className="ui-textarea ts-13"
                                                                />
                                                                <button onClick={() => setExpandUid(entry.uid)} className="absolute top-2 right-2 bg-none border-none cursor-pointer p-0" style={{ color: "var(--c-icon)" }}><Maximize2 size={14} /></button>
                                                            </div>
                                                        </div>

                                                    </div>
                                                )}
                                            </div>
                                            </SwipeActionRow>
                                        )
                                    })
                                )}
                            </div>

                            <button
                                type="button"
                                onClick={() => setAddEntryMenuOpen(true)}
                                className="inline-flex h-10 w-full items-center justify-center gap-1.5 rounded-[20px] bg-black px-4 text-xs font-bold text-white shadow-sm transition-all hover:bg-gray-800 hover:shadow-md active:scale-95 focus:outline-none"
                            >
                                <Plus size={15} strokeWidth={1.8} />
                                添加条目
                            </button>
                            </div>
                        </div>
                    )}
                </>
            )}

            {/* Delete Confirmation Dialog */}
            {confirmDeleteTarget && (
                <ConfirmDialog
                    title="确认删除？"
                    message={confirmDeleteTarget.type === 'book' ? "删除世界书后无法恢复。是否继续？" : "删除条目后无法恢复。是否继续？"}
                    icon={AlertCircle}
                    variant="danger"
                    confirmLabel="确认删除"
                    cancelLabel="取消"
                    onConfirm={() => {
                        if (confirmDeleteTarget.type === 'book') {
                            removeBook(confirmDeleteTarget.id);
                        } else {
                            removeEntry(confirmDeleteTarget.id);
                        }
                        setConfirmDeleteTarget(null);
                    }}
                    onCancel={() => setConfirmDeleteTarget(null)}
                />
            )}

            {importError && (
                <ConfirmDialog
                    title="导入失败"
                    message={importError}
                    icon={AlertCircle}
                    variant="danger"
                    confirmLabel="知道了"
                    cancelLabel=""
                    onConfirm={() => setImportError(null)}
                    onCancel={() => setImportError(null)}
                />
            )}

            {addEntryMenuOpen && activeBook && (
                <BottomSheet title="添加条目" onClose={() => setAddEntryMenuOpen(false)}>
                    <div className="flex flex-col gap-2">
                        <button
                            type="button"
                            className="ui-btn ui-btn-primary w-full"
                            onClick={() => {
                                setAddEntryMenuOpen(false);
                                addEntry();
                            }}
                        >
                            <Plus size={16} /> 直接创建
                        </button>
                        <button
                            type="button"
                            className="ui-btn ui-btn-outline w-full"
                            onClick={() => {
                                setAddEntryMenuOpen(false);
                                entryImportModeRef.current = { mode: "append" };
                                entryFileInputRef.current?.click();
                            }}
                        >
                            <Upload size={16} /> 从 JSON 文件导入
                        </button>
                    </div>
                </BottomSheet>
            )}

            {importSheetOpen && importMenuPos && (
                <div
                    className="fixed inset-0"
                    style={{ zIndex: 9000 }}
                    onClick={() => setImportSheetOpen(false)}
                >
                    <div
                        onClick={(event) => event.stopPropagation()}
                        style={{
                            position: "absolute",
                            top: importMenuPos.top,
                            right: importMenuPos.right,
                            width: "fit-content",
                            padding: 8,
                            display: "flex",
                            flexDirection: "column",
                            gap: 6,
                            borderRadius: 12,
                            background: "var(--c-panel, #fff)",
                            boxShadow: "0 12px 32px rgba(0, 0, 0, 0.22)",
                            animation: "modalFadeIn 0.15s ease-out",
                        }}
                    >
                        <button
                            type="button"
                            className="ui-btn ui-btn-outline w-full"
                            style={{ fontSize: 9.5, fontWeight: 400, padding: "7px 10px", minHeight: 0 }}
                            onClick={() => {
                                setImportSheetOpen(false);
                                fileInputRef.current?.click();
                            }}
                        >
                            <Upload size={12} /> 标准世界书
                        </button>
                        <button
                            type="button"
                            className="ui-btn ui-btn-outline w-full"
                            style={{ fontSize: 9.5, fontWeight: 400, padding: "7px 10px", minHeight: 0 }}
                            onClick={() => {
                                setImportSheetOpen(false);
                                tavernInputRef.current?.click();
                            }}
                        >
                            <Upload size={12} /> 酒馆世界书
                        </button>
                    </div>
                </div>
            )}

            {pendingImport && (
                <div className="modal-overlay" data-ui="modal" onClick={() => setPendingImport(null)}>
                    <div className="modal-dialog" data-ui="modal-dialog" style={{ maxWidth: 340 }} onClick={(event) => event.stopPropagation()}>
                        <div className="modal-header" data-ui="modal-header">
                            <h3 className="modal-title">选择要导入的世界书</h3>
                        </div>
                        <div className="modal-body" data-ui="modal-body" style={{ display: "flex", flexDirection: "column", gap: 8, maxHeight: "50vh", overflowY: "auto", textAlign: "left" }}>
                            <div className="flex items-center justify-between">
                                <span className="menu-desc !mt-0">已选 {importChecked.filter(Boolean).length}/{pendingImport.books.length}</span>
                                <button
                                    type="button"
                                    className="ui-link-btn"
                                    onClick={() => {
                                        const allSelected = importChecked.every(Boolean);
                                        setImportChecked(pendingImport.books.map(() => !allSelected));
                                    }}
                                >
                                    {importChecked.length > 0 && importChecked.every(Boolean) ? "取消全选" : "全选"}
                                </button>
                            </div>
                            {pendingImport.books.map((book, index) => (
                                <label key={index} className="flex items-center gap-2 cursor-pointer ts-13">
                                    <input
                                        type="checkbox"
                                        checked={importChecked[index] ?? false}
                                        onChange={(event) => setImportChecked((prev) => prev.map((value, i) => (i === index ? event.target.checked : value)))}
                                    />
                                    <span className="truncate flex-1">{book.name}</span>
                                    <span className="menu-desc shrink-0 !mt-0">{book.entries.length} 条</span>
                                </label>
                            ))}
                        </div>
                        <div className="modal-footer" data-ui="modal-footer">
                            <button className="ui-btn ui-btn-outline" onClick={() => setPendingImport(null)}>取消</button>
                            <button className="ui-btn ui-btn-primary" onClick={confirmBulkImport}>导入</button>
                        </div>
                    </div>
                </div>
            )}

            {folderPickerBookId && (() => {
                const book = books.find((b) => b.id === folderPickerBookId);
                if (!book) return null;
                return (
                    <div className="modal-overlay" data-ui="modal" onClick={() => setFolderPickerBookId(null)}>
                        <div className="modal-dialog" data-ui="modal-dialog" style={{ width: "fit-content", minWidth: 168, maxWidth: "75%", padding: "16px 18px" }} onClick={(event) => event.stopPropagation()}>
                            <div className="modal-header" data-ui="modal-header">
                                <h3 className="modal-title">移动到分组</h3>
                            </div>
                            <div className="modal-body" data-ui="modal-body" style={{ display: "flex", flexDirection: "column", gap: 8, maxHeight: "50vh", overflowY: "auto" }}>
                                <button
                                    type="button"
                                    className="ui-btn ui-btn-outline w-full"
                                    onClick={() => {
                                        updateBook(book.id, { folderId: undefined });
                                        setFolderPickerBookId(null);
                                    }}
                                >
                                    未分组
                                </button>
                                {folders.map((folder) => (
                                    <button
                                        key={folder.id}
                                        type="button"
                                        className="ui-btn ui-btn-outline w-full"
                                        onClick={() => {
                                            updateBook(book.id, { folderId: folder.id });
                                            setFolderPickerBookId(null);
                                        }}
                                    >
                                        {folder.name}
                                    </button>
                                ))}
                                <button
                                    type="button"
                                    className="ui-btn ui-btn-primary w-full"
                                    onClick={() => createFolderAndAssign(book.id)}
                                >
                                    <FolderPlus size={16} /> 新建分组
                                </button>
                            </div>
                            <div className="modal-footer" data-ui="modal-footer">
                                <button className="ui-btn ui-btn-outline" onClick={() => setFolderPickerBookId(null)}>取消</button>
                            </div>
                        </div>
                    </div>
                );
            })()}

            {expandUid && (() => {
                const entry = activeBook?.entries?.find(e => e.uid === expandUid);
                if (!entry) return null;
                return (
                    <TextExpandModal
                        title={entry.comment || "编辑设定内容"}
                        value={entry.content}
                        onChange={(v) => updateEntry(entry.uid, { content: v })}
                        placeholder="当触发关键字时，会被作为背景信息输入给AI的内容..."
                        className="ts-13"
                        onClose={() => setExpandUid(null)}
                    />
                );
            })()}
        </div>
    );
}
