"use client";

import type { CSSProperties, ReactNode } from "react";
import { ChevronRight, type LucideIcon } from "lucide-react";
import { GlassIcon } from "./glass-icon";

/* ── Card item definition ── */
export type CardItem = {
  id: string;
  icon: LucideIcon;
  label: string;
  desc?: string;
  iconColor: string;
  /** 传了就用 <GlassIcon name={glassIcon}> 那张玻璃图标，替代上面的线性 icon */
  glassIcon?: string;
  onClick: () => void;
};

const cardIconStyle = (color: string): CSSProperties => ({
  "--icon-color": color,
} as CSSProperties);

/* ── 单列扁平卡片列表 ── */
export function CardGrid({
  items,
  label,
  labelClassName,
  columns = 1,
}: {
  items: CardItem[];
  label?: string;
  labelClassName?: string;
  /** 2 时在同一行并排显示两张卡片 */
  columns?: 1 | 2;
}) {
  return (
    <div>
      {label && <h3 className={labelClassName ?? "card-section-label"}>{label}</h3>}
      <div
        className={columns === 2 ? "card-grid-row" : "flex flex-col gap-3"}
        style={label ? { marginTop: 10 } : undefined}
      >
        {items.map((item) => {
          const Icon = item.icon;
          return (
            <button
              key={item.id}
              className="app-card card-featured"
              type="button"
              onClick={item.onClick}
            >
              <span
                className={`card-icon${item.glassIcon ? " card-icon-glass" : ""}`}
                style={item.glassIcon ? undefined : cardIconStyle(item.iconColor)}
              >
                {item.glassIcon ? <GlassIcon name={item.glassIcon} /> : <Icon size={22} strokeWidth={1.75} />}
              </span>
              <div className="card-featured-body">
                <div className="card-featured-label">{item.label}</div>
                {item.desc && <div className="card-featured-desc">{item.desc}</div>}
              </div>
              <ChevronRight size={18} className="card-featured-chevron" aria-hidden="true" />
            </button>
          );
        })}
      </div>
    </div>
  );
}

/* ── Full-width featured card ── */
export type FeaturedCardItem = CardItem & { desc: string };

export function FeaturedCard({ item }: { item: FeaturedCardItem }) {
  const Icon = item.icon;
  return (
    <button
      className="app-card card-featured"
      type="button"
      onClick={item.onClick}
    >
      <span
        className={`card-icon${item.glassIcon ? " card-icon-glass" : ""}`}
        style={item.glassIcon ? undefined : cardIconStyle(item.iconColor)}
      >
        {item.glassIcon ? <GlassIcon name={item.glassIcon} /> : <Icon size={22} strokeWidth={1.75} />}
      </span>
      <div className="card-featured-body">
        <div className="card-featured-label">{item.label}</div>
        <div className="card-featured-desc">{item.desc}</div>
      </div>
      <ChevronRight size={18} className="card-featured-chevron" />
    </button>
  );
}

/* ── Hero card (large visual card) ── */
export type HeroCardItem = {
  id: string;
  icon: LucideIcon;
  label: string;
  description: string;
  color: string;
  glow: string;
  actionText?: string;
  onClick: () => void;
};

export function HeroCard({ item }: { item: HeroCardItem }) {
  return (
    <button
      className="app-card card-hero"
      type="button"
      onClick={item.onClick}
    >
      <span
        className="card-icon"
        style={{
          background: `linear-gradient(135deg, ${item.color}, color-mix(in srgb, ${item.color} 80%, transparent))`,
          "--icon-glow": item.glow,
        } as React.CSSProperties}
      >
        <item.icon size={32} strokeWidth={1.5} />
      </span>
      <span className="card-hero-title">{item.label}</span>
      <span className="card-hero-desc">{item.description}</span>
      {item.actionText && <span className="card-hero-action">{item.actionText}</span>}
    </button>
  );
}

/* ── Section label (standalone) ── */
export function SectionLabel({ children }: { children: ReactNode }) {
  return <h3 className="card-section-label">{children}</h3>;
}
