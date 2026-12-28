"use client";

// 日记簿 · 图片管理：查看日记/随笔配图，按来源筛选，支持下载、单张删除与按时间清理。

import { useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { ChevronLeft, Download, Images, Trash2, X } from "lucide-react";

import {
  DEFAULT_PAPER_BG_URL,
  loadJournalEntries,
  upsertJournalEntry,
  type JournalEntry,
  type JournalSettings,
} from "@/lib/journal-storage";
import { CachedImage, useCachedImageUrl } from "@/lib/use-cached-image";
import { getBilingualOriginal } from "@/lib/bilingual-text";

type ImageSource = "ai" | "upload";

type ManagedImage = {
  entryId: string;
  url: string;
  source: ImageSource;
  title: string;
  authorType: "diary" | "essay";
  authorName: string;
  createdAt: string;
};

type ConfirmState = {
  title: string;
  message: string;
  confirmLabel?: string;
  onConfirm?: () => void;
};

type ImageFilter = "all" | ImageSource;

const FILTERS: { key: ImageFilter; label: string }[] = [
  { key: "all", label: "全部" },
  { key: "ai", label: "生图" },
  { key: "upload", label: "上传" },
];

const SOURCE_LABELS: Record<ImageSource, string> = { ai: "生图", upload: "上传" };

const CLEANUP_DAYS = [1, 7, 15, 30];

function resolveImageSource(entry: JournalEntry): ImageSource {
  if (entry.imageSource === "ai" || entry.imageSource === "upload") return entry.imageSource;
  return entry.author === "character" || entry.imagePrompt ? "ai" : "upload";
}

function formatDate(value?: string): string {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

function triggerDownload(href: string, filename: string): void {
  const link = document.createElement("a");
  link.href = href;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
}

export function JournalImageManager({ entries, settings, onBack, onRefresh }: {
  entries: JournalEntry[];
  settings: JournalSettings;
  onBack: () => void;
  onRefresh: () => void;
}) {
  const [filter, setFilter] = useState<ImageFilter>("all");
  const paperBgSrc = useCachedImageUrl(settings.paperBgUrl?.trim() || DEFAULT_PAPER_BG_URL);
  const [previewId, setPreviewId] = useState<string | null>(null);
  const [cleanupMenuOpen, setCleanupMenuOpen] = useState(false);
  const [confirm, setConfirm] = useState<ConfirmState | null>(null);
  const [toast, setToast] = useState("");
  const toastTimerRef = useRef<number | null>(null);
  const cleanupRef = useRef<HTMLSpanElement>(null);

  const showToast = (message: string) => {
    setToast(message);
    if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setToast(""), 2200);
  };

  useEffect(() => () => {
    if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current);
  }, []);

  useEffect(() => {
    if (!cleanupMenuOpen) return;
    const onPointerDown = (event: PointerEvent) => {
      if (!cleanupRef.current?.contains(event.target as Node)) setCleanupMenuOpen(false);
    };
    document.addEventListener("pointerdown", onPointerDown);
    return () => document.removeEventListener("pointerdown", onPointerDown);
  }, [cleanupMenuOpen]);

  const images = useMemo<ManagedImage[]>(() => {
    const list: ManagedImage[] = [];
    for (const entry of entries) {
      const url = entry.image?.trim();
      if (!url) continue;
      list.push({
        entryId: entry.id,
        url,
        source: resolveImageSource(entry),
        title: getBilingualOriginal(entry.title ?? "").trim() || "无题",
        authorType: entry.author === "character" ? "diary" : "essay",
        authorName: entry.characterName?.trim() || (entry.author === "self" ? "我" : ""),
        createdAt: entry.createdAt,
      });
    }
    return list.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }, [entries]);

  const filtered = useMemo(
    () => (filter === "all" ? images : images.filter(item => item.source === filter)),
    [images, filter],
  );

  const preview = previewId ? images.find(item => item.entryId === previewId) ?? null : null;

  const removeImages = (targets: ManagedImage[]) => {
    if (targets.length === 0) return;
    const targetMap = new Map(targets.map(item => [item.entryId, item]));
    let deleted = 0;
    for (const entry of loadJournalEntries()) {
      const target = targetMap.get(entry.id);
      if (!target || !entry.image || entry.image !== target.url) continue;
      // 仅移除配图，随笔/日记的文字内容保留
      upsertJournalEntry({ ...entry, image: undefined, imageSource: undefined });
      deleted += 1;
    }
    onRefresh();
    showToast(deleted > 0 ? `已删除 ${deleted} 张图片` : "图片已经不存在了");
  };

  const askDelete = (item: ManagedImage) => {
    setConfirm({
      title: "删除这张图片？",
      message: "仅删除这篇随笔/日记里的配图，文字内容会保留。删除后无法恢复。",
      confirmLabel: "删除",
      onConfirm: () => {
        setPreviewId(null);
        removeImages([item]);
      },
    });
  };

  const askCleanup = (days: number) => {
    const cutoff = Date.now() - days * 24 * 60 * 60 * 1000;
    const expired = images.filter(item => {
      const time = Date.parse(item.createdAt);
      return Number.isFinite(time) && time < cutoff;
    });
    setConfirm({
      title: `保留最近 ${days} 天的图片？`,
      message: expired.length > 0
        ? `更早的 ${expired.length} 张图片将被删除，删除后无法恢复。`
        : "没有更早的图片需要删除。",
      confirmLabel: "确认清理",
      onConfirm: expired.length > 0 ? () => removeImages(expired) : undefined,
    });
  };

  const handleDownload = async () => {
    if (!preview) return;
    const src = preview.url;
    const baseName = `journal-image-${preview.entryId}`;
    if (/^(data|blob):/i.test(src)) {
      const dataExt = /^data:image\/([\w+.-]+)/i.exec(src);
      const ext = dataExt ? dataExt[1].toLowerCase().replace("jpeg", "jpg") : "jpg";
      triggerDownload(src, `${baseName}.${ext}`);
      showToast("已开始下载");
      return;
    }
    try {
      const res = await fetch(src, { mode: "cors" });
      if (!res.ok) throw new Error("download failed");
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const ext = (blob.type.split("/")[1] || "jpg").toLowerCase().replace("jpeg", "jpg");
      triggerDownload(url, `${baseName}.${ext}`);
      window.setTimeout(() => URL.revokeObjectURL(url), 4000);
      showToast("已开始下载");
    } catch {
      const link = document.createElement("a");
      link.href = src;
      link.target = "_blank";
      link.rel = "noopener";
      link.download = `${baseName}.jpg`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      showToast("已在新窗口打开图片");
    }
  };

  const previewSub = preview
    ? [
        preview.authorType === "diary"
          ? `日记配图${preview.authorName ? ` · ${preview.authorName}` : ""}`
          : "随笔配图",
        formatDate(preview.createdAt),
      ].filter(Boolean).join(" · ")
    : "";

  return (
    <section
      className="jb-app jb-imgmgr-app"
      data-paper-bg={settings.usePaperBg ? "" : undefined}
      style={paperBgSrc ? { "--jb-paper-bg-url": `url("${encodeURI(paperBgSrc)}")` } as CSSProperties : undefined}
    >
      <header className="jb-header jb-read-header">
        <button type="button" className="jb-icon-btn" onClick={onBack} aria-label="返回">
          <ChevronLeft size={20} />
        </button>
        <span className="jb-header-title">图片管理</span>
        <span className="jb-imgmgr-cleanup" ref={cleanupRef}>
          <button
            type="button"
            className="jb-icon-btn jb-imgmgr-trash"
            aria-label="清理图片"
            aria-haspopup="menu"
            aria-expanded={cleanupMenuOpen}
            onClick={() => setCleanupMenuOpen(open => !open)}
          >
            <Trash2 size={18} strokeWidth={1.8} />
          </button>
          {cleanupMenuOpen ? (
            <div className="jb-imgmgr-menu" role="menu">
              <div className="jb-imgmgr-menu-title">清理图片</div>
              {CLEANUP_DAYS.map(days => (
                <button
                  key={days}
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setCleanupMenuOpen(false);
                    askCleanup(days);
                  }}
                >
                  保留最近 {days} 天
                </button>
              ))}
            </div>
          ) : null}
        </span>
      </header>

      <div className="jb-imgmgr-filters" role="group" aria-label="按来源筛选">
        {FILTERS.map(item => {
          const count = item.key === "all"
            ? images.length
            : images.filter(image => image.source === item.key).length;
          return (
            <button
              key={item.key}
              type="button"
              className="jb-imgmgr-filter"
              data-active={filter === item.key ? "" : undefined}
              aria-pressed={filter === item.key}
              onClick={() => setFilter(item.key)}
            >
              {item.label} {count}
            </button>
          );
        })}
      </div>

      <div className="jb-scroll jb-imgmgr-scroll">
        {filtered.length === 0 ? (
          <div className="jb-imgmgr-empty">
            <Images size={26} strokeWidth={1.5} aria-hidden="true" />
            <p>{images.length > 0 ? "该分类下暂无图片" : "还没有日记配图"}</p>
          </div>
        ) : (
          <div className="jb-imgmgr-grid">
            {filtered.map(item => (
              <button
                key={item.entryId}
                type="button"
                className="jb-imgmgr-cell"
                aria-label={`查看${SOURCE_LABELS[item.source]}图片`}
                onClick={() => setPreviewId(item.entryId)}
              >
                <CachedImage src={item.url} alt="" loading="lazy" />
                <span className="jb-imgmgr-cell-src">{SOURCE_LABELS[item.source]}</span>
              </button>
            ))}
          </div>
        )}
      </div>

      {preview ? (
        <div
          className="jb-imgmgr-preview"
          role="dialog"
          aria-modal="true"
          aria-label="查看图片"
          onClick={() => setPreviewId(null)}
        >
          <div className="jb-imgmgr-preview-card" onClick={event => event.stopPropagation()}>
            <CachedImage src={preview.url} alt="" />
            <div className="jb-imgmgr-preview-top">
              <div className="jb-imgmgr-preview-meta">
                <div className="jb-imgmgr-preview-title">
                  {SOURCE_LABELS[preview.source]}{preview.title ? ` · ${preview.title}` : ""}
                </div>
                <div className="jb-imgmgr-preview-sub">{previewSub}</div>
              </div>
              <button
                type="button"
                className="jb-imgmgr-preview-close"
                aria-label="关闭"
                onClick={() => setPreviewId(null)}
              >
                <X size={18} strokeWidth={1.9} />
              </button>
            </div>
            <div className="jb-imgmgr-preview-acts">
              <button type="button" className="jb-imgmgr-preview-btn" onClick={() => { void handleDownload(); }}>
                <Download size={13} strokeWidth={1.8} aria-hidden="true" />
                下载
              </button>
              <button
                type="button"
                className="jb-imgmgr-preview-btn jb-imgmgr-preview-btn--danger"
                onClick={() => askDelete(preview)}
              >
                <Trash2 size={13} strokeWidth={1.8} aria-hidden="true" />
                删除
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {confirm ? (
        <div
          className="jb-modal-backdrop jb-imgmgr-confirm"
          role="dialog"
          aria-modal="true"
          aria-label={confirm.title}
          onClick={() => setConfirm(null)}
        >
          <div className="jb-modal" onClick={event => event.stopPropagation()}>
            <h2>{confirm.title}</h2>
            <p>{confirm.message}</p>
            <div className="jb-modal-actions">
              {confirm.onConfirm ? (
                <button type="button" onClick={() => setConfirm(null)}>取消</button>
              ) : null}
              <button
                type="button"
                className={confirm.onConfirm ? "jb-danger" : undefined}
                onClick={() => {
                  const action = confirm.onConfirm;
                  setConfirm(null);
                  action?.();
                }}
              >
                {confirm.onConfirm ? confirm.confirmLabel || "确定" : "知道了"}
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {toast ? <div className="jb-imgmgr-toast" role="status">{toast}</div> : null}
    </section>
  );
}
