"use client";

import { useEffect, useState } from "react";
import { normalizeBilingualTextInput, splitBilingualText } from "@/lib/bilingual-text";

/**
 * 日记簿 / 信箱里的逐段双语文本：
 * 每个段落独立判断是否「原文|译文」，带单独的「中文 / 收起中文」折叠按钮。
 */
export function JournalBilingualText({
  text,
  enabled,
  defaultExpanded = false,
  className,
}: {
  text: string;
  /** 设置里的「双语翻译」开关；关闭时只显示原文，不露出竖线与译文 */
  enabled: boolean;
  /** 折叠中文译文关闭时为 true，默认直接展开 */
  defaultExpanded?: boolean;
  className?: string;
}) {
  const normalized = normalizeBilingualTextInput(text);
  const bilingual = splitBilingualText(normalized);
  const [expanded, setExpanded] = useState(defaultExpanded);

  useEffect(() => {
    setExpanded(defaultExpanded);
  }, [normalized, defaultExpanded]);

  if (!enabled || !bilingual) {
    return <span className={className}>{bilingual?.original ?? normalized}</span>;
  }

  return (
    <span className={`jb-bilingual ${className ?? ""}`.trim()}>
      <span className="jb-bilingual-original">{bilingual.original}</span>
      <button
        type="button"
        className="jb-bilingual-toggle"
        aria-expanded={expanded}
        onClick={event => {
          event.stopPropagation();
          setExpanded(value => !value);
        }}
      >
        {expanded ? "收起中文" : "中文"}
      </button>
      {expanded ? (
        <span className="jb-bilingual-translation">{bilingual.translated}</span>
      ) : null}
    </span>
  );
}
