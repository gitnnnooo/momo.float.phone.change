"use client";

import { useState } from "react";
import { BookOpenText, ChevronLeft, Eye, NotebookPen, Settings2, StickyNote } from "lucide-react";
import { resolveUserIdentity } from "@/lib/settings-storage";

import { DiaryEntriesApp } from "./diary-entries-app";
import { NoteWallApp } from "./note-wall-app";
import { PersonalNoteReactionHistory } from "./personal-note-actions";
import { PersonalNoteTimerPanel } from "./personal-note-timer-panel";
import { PersonalNotesPage } from "./personal-notes-page";

type DiaryAppProps = {
  onClose: () => void;
  onNotice?: (message: string) => void;
};

type DiaryView = "home" | "notewall" | "diary" | "memo" | "reactions";
type DiaryTab = "essay" | "mood" | "settings";

const NOTE_WALL_UI_ENABLED = false;

export function DiaryApp({ onClose, onNotice }: DiaryAppProps) {
  const [view, setView] = useState<DiaryView>("home");
  const [tab, setTab] = useState<DiaryTab>("essay");
  const [readingDiary, setReadingDiary] = useState(false);

  if (NOTE_WALL_UI_ENABLED && view === "notewall") {
    return <NoteWallApp onBack={() => setView("home")} onNotice={onNotice} />;
  }

  if (view === "reactions") {
    return <PersonalNoteReactionHistory identityId={resolveUserIdentity()?.id ?? null} onBack={() => setView("home")} />;
  }

  if (view === "diary" || view === "memo") {
    const identityId = resolveUserIdentity()?.id ?? null;
    return <PersonalNotesPage key={`${view}:${identityId ?? ""}`} kind={view} identityId={identityId} onBack={() => setView("home")} onNotice={onNotice} />;
  }

  return (
    <section className="diary-app">
      {tab !== "essay" && (
        <header className="diary-app-header">
          <button type="button" className="diary-icon-btn" onClick={onClose} aria-label="返回桌面">
            <ChevronLeft size={20} />
          </button>
          <div>
            <h1>手记</h1>
          </div>
          <span className="diary-header-spacer" />
        </header>
      )}

      {tab === "essay" ? (
        <div className="diary-tab-view">
          <DiaryEntriesApp onBack={onClose} onNotice={onNotice} onReadingChange={setReadingDiary} />
        </div>
      ) : tab === "settings" ? (
        <div className="diary-tab-view personal-note-timer-embedded">
          <PersonalNoteTimerPanel embedded />
        </div>
      ) : (
        <main className="diary-home">
        {tab === "mood" && (
          <div className="diary-menu-list">
            <button type="button" onClick={() => setView("diary")}><NotebookPen size={21} strokeWidth={1.55} />我的日记</button>
            <button type="button" onClick={() => setView("memo")}><StickyNote size={21} strokeWidth={1.55} />备忘录</button>
            <button type="button" onClick={() => setView("reactions")}><Eye size={19} strokeWidth={1.65} />他的偷看观后感</button>
          </div>
        )}
        </main>
      )}

      {readingDiary ? null : (
        <nav className="diary-tab-bar" aria-label="手记导航">
          <button
            type="button"
            data-active={tab === "essay" ? "" : undefined}
            aria-current={tab === "essay" ? "page" : undefined}
            onClick={() => setTab("essay")}
          >
            <BookOpenText size={20} strokeWidth={1.6} />
            <span>随笔</span>
          </button>
          <button
            type="button"
            data-active={tab === "mood" ? "" : undefined}
            aria-current={tab === "mood" ? "page" : undefined}
            onClick={() => setTab("mood")}
          >
            <NotebookPen size={20} strokeWidth={1.6} />
            <span>心情</span>
          </button>
          <button
            type="button"
            data-active={tab === "settings" ? "" : undefined}
            aria-current={tab === "settings" ? "page" : undefined}
            onClick={() => setTab("settings")}
          >
            <Settings2 size={20} strokeWidth={1.6} />
            <span>设置</span>
          </button>
        </nav>
      )}
    </section>
  );
}
