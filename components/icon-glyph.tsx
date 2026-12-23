import type { IconId } from "@/lib/desktop-config";
import {
  mdiCompass,
  mdiMapOutline,
  mdiCubeOutline,
  mdiDice5,
  mdiFlower,
  mdiGhost,
  mdiHeartPulse,
  mdiHeart,
  mdiLeaf,
  mdiLightningBolt,
  mdiPuzzle,
  mdiRocketLaunch,
  mdiStar,
  mdiTeddyBear,
  mdiCogOutline,
  mdiMessageProcessing,
  mdiBookOpenPageVariant,
  mdiMusic,
  mdiHeadphones,
  mdiBookOpenVariant,
  mdiFeather,
  mdiMovie,
  mdiGamepadVariant,
  mdiPackageVariant,
  mdiCellphone,
  mdiShopping,
  mdiCalendarMonth,
  mdiCalendarStar,
  mdiMicrophone,
  mdiScriptTextOutline,
  mdiMapMarker,
  mdiEarth,
  mdiPlayCircle,
  mdiBookmark,
  mdiCamera,
  mdiAccountGroup,
  mdiPalette,
  mdiDatabase,
  mdiAccount,
  mdiHome,
  mdiCommentMultipleOutline,
  mdiBridge,
  mdiHammerWrench,
  mdiGlassCocktail,
  mdiStorefrontOutline,
} from "@mdi/js";

type IconGlyphProps = {
  id: IconId;
  className?: string;
};

const MDI_PATHS: Record<IconId, string> = {
  settings: mdiCogOutline,
  chat: mdiMessageProcessing,
  favorites: mdiBookmark,
  diary: mdiBookOpenPageVariant,
  music: mdiMusic,
  asmr: mdiHeadphones,
  reading: mdiBookOpenVariant,
  cocreate: mdiFeather,
  story: mdiMovie,
  game: mdiGamepadVariant,
  appmarket: mdiPackageVariant,
  xiaohongshu: mdiPackageVariant,
  checkphone: mdiCellphone,
  shopping: mdiShopping,
  anonymous_forum: mdiCommentMultipleOutline,
  city_guide: mdiCompass,
  world_state: mdiMapOutline,
  emotion: mdiHeartPulse,
  calendar: mdiCalendarMonth,
  interview_magazine: mdiMicrophone,
  vnmode: mdiScriptTextOutline,
  facing: mdiAccountGroup,
  mapmode: mdiMapMarker,
  worldbuilder: mdiEarth,
  qa: mdiHammerWrench,
  mixology: mdiGlassCocktail,
  vnplay: mdiPlayCircle,
  vnchapters: mdiBookmark,
  moments: mdiCamera,
  group_chat: mdiAccountGroup,
  theme: mdiPalette,
  resources: mdiDatabase,
  resource_hub: mdiStorefrontOutline,
  characters: mdiAccount,
  dwelling: mdiHome,
  realitybridge: mdiBridge,
};

export function IconGlyph({ id, className }: IconGlyphProps) {
  return (
    <svg
      viewBox="0 0 24 24"
      className={className}
      aria-hidden
    >
      <path
        d={MDI_PATHS[id] || "M12,2A10,10 0 0,0 2,12A10,10 0 0,0 12,22A10,10 0 0,0 22,12A10,10 0 0,0 12,2Z"}
        fill="var(--c-desktop-icon, #ffffff)"
        filter="drop-shadow(0 2px 4px rgba(0,0,0,0.1))"
      />
    </svg>
  );
}

// ===== 无图标自定义 APP 的兜底字形 =====
// 与内置图标同一套 mdi 风格,按名字哈希稳定选取,只有图形不同、配色跟随桌面主题。
const CUSTOM_APP_FALLBACK_PATHS = [
  mdiPuzzle,
  mdiHeart,
  mdiFlower,
  mdiRocketLaunch,
  mdiDice5,
  mdiCompass,
  mdiLightningBolt,
  mdiLeaf,
  mdiGhost,
  mdiStar,
  mdiCubeOutline,
  mdiTeddyBear,
];

// 指定字形的应用：避免按名字哈希抽到不搭的图形（键统一小写）
const CUSTOM_APP_GLYPH_OVERRIDES: Record<string, string> = {
  "假日日程": mdiCalendarStar,
  "holiday.calendar": mdiCalendarStar,
};

export function customAppGlyphPath(seed: string): string {
  const override = CUSTOM_APP_GLYPH_OVERRIDES[seed.trim().toLowerCase()];
  if (override) return override;
  let hash = 0;
  for (let i = 0; i < seed.length; i++) hash = (hash * 31 + seed.charCodeAt(i)) >>> 0;
  return CUSTOM_APP_FALLBACK_PATHS[hash % CUSTOM_APP_FALLBACK_PATHS.length];
}

export function CustomAppGlyph({ seed, className }: { seed: string; className?: string }) {
  return (
    <svg viewBox="0 0 24 24" className={className} aria-hidden>
      <path
        d={customAppGlyphPath(seed)}
        fill="var(--c-desktop-icon, #ffffff)"
        filter="drop-shadow(0 2px 4px rgba(0,0,0,0.1))"
      />
    </svg>
  );
}
