"use client";

// components/world-state/world-map-view.tsx
// 生活圈地图：街区网格示意图 + 地点清单。
// 只读取 world-map 数据，不在这里做生成。

import { useMemo, useState, type MouseEvent } from "react";
import { Plus, X, Building2 } from "lucide-react";
import {
    WORLD_DIRECTORY_CATEGORIES,
    WORLD_DIRECTORY_RING_LABELS,
    getWorldDirectoryCategoryMeta,
} from "@/lib/world-directory-meta";
import {
    nearestStreetPoint,
    streetPoint,
    walkMinutesFromAnchor,
} from "@/lib/world-map-graph";
import type { AddPlaceAtInput } from "@/lib/world-map-editor";
import type { GeneratedPlaceDraft, PlaceDetailCompletion } from "@/lib/world-map-generator";
import {
    worldPlaceCategory,
    worldPlaceName,
    type WorldMapPlace,
    type WorldMapState,
} from "@/lib/world-map-types";
import type { WorldPresence } from "@/lib/world-presence";
import type { WorldDirectoryRing, WorldDirectoryCategoryId } from "@/lib/world-state-types";

const SCALE = 11;
const ORIGIN = 6;
const MAX_GRID = 8;

const EMPTY_PIN_DETAIL = { area: "", address: "", hours: "", price: "", note: "" };

const CATEGORY_COLORS: Record<string, string> = {
    shops: "#c98a3c",
    dining: "#c2574a",
    malls: "#a9743c",
    transit: "#3f8f83",
    services: "#5f7fa8",
    venues: "#9a5f86",
    housing: "#8a7a5f",
    campus: "#4f7fb5",
    districts: "#8a74ad",
    rules: "#9a9a9a",
};

const RING_ORDER: WorldDirectoryRing[] = ["nearby", "usual", "city"];

function toSvg(value: number): number {
    return ORIGIN + value * SCALE;
}

function placeColor(place: WorldMapPlace): string {
    return CATEGORY_COLORS[worldPlaceCategory(place)] ?? "#8a7a5f";
}

function sourceLabel(place: WorldMapPlace): string {
    return place.source === "user" ? "手动" : "系统";
}

export function WorldMapView(props: {
    map: WorldMapState | null;
    /** 只看某个城市圈子里的地点 */
    districtId?: string;
    /** 在地图上点击的位置新增地点 */
    onAddPlaceAt?: (districtId: string, input: AddPlaceAtInput) => string | undefined;
    /** 让 AI 补全地点资料 */
    onCompletePlace?: (input: {
        name: string;
        category?: WorldDirectoryCategoryId;
        hint?: string;
    }) => Promise<PlaceDetailCompletion>;
    /** 按需求让 AI 生成一批地点 */
    onGeneratePlaces?: (request: string) => Promise<{ places?: GeneratedPlaceDraft[]; error?: string }>;
    /** 把 AI 生成的地点批量落到地图上 */
    onAddGeneratedPlaces?: (
        districtId: string,
        places: GeneratedPlaceDraft[],
    ) => { error?: string; added?: number };
    onUpdatePlace?: (placeId: string, patch: { name?: string; category?: WorldDirectoryCategoryId }) => string | undefined;
    onDeletePlace?: (placeId: string) => void;
    /** 该圈子是否已经配置过基础设施 */
    basicConfigured?: boolean;
    basicBusy?: boolean;
    /** 一键配置最低配基础设施 */
    onConfigureBasics?: () => void;
    /** 角色此刻的活动，用于在地图上标出位置 */
    presences?: WorldPresence[];
    /** 从城市指南收进来的地点：点回指南看详情 */
    onOpenGuide?: (place: WorldMapPlace) => void;
}) {
    const {
        map, districtId,
        onAddPlaceAt, onCompletePlace, onGeneratePlaces, onAddGeneratedPlaces,
        onUpdatePlace, onDeletePlace,
        basicConfigured, basicBusy, onConfigureBasics,
        presences, onOpenGuide,
    } = props;
    const [selectedId, setSelectedId] = useState<string | null>(null);
    const [editingId, setEditingId] = useState<string | null>(null);
    const [draftName, setDraftName] = useState("");
    const [draftCategory, setDraftCategory] = useState<WorldDirectoryCategoryId>("dining");
    const [formError, setFormError] = useState("");
    const [pin, setPin] = useState<{ x: number; y: number; streetName: string; minutes: number } | null>(null);
    const [pinName, setPinName] = useState("");
    const [pinCategory, setPinCategory] = useState<WorldDirectoryCategoryId>("dining");
    const [pinHint, setPinHint] = useState("");
    const [pinDetail, setPinDetail] = useState(EMPTY_PIN_DETAIL);
    const [pinBusy, setPinBusy] = useState(false);
    const [pinError, setPinError] = useState("");
    const [addOpen, setAddOpen] = useState(false);
    const [addRequest, setAddRequest] = useState("");
    const [addGenerating, setAddGenerating] = useState(false);
    const [addDrafts, setAddDrafts] = useState<GeneratedPlaceDraft[]>([]);
    const [addError, setAddError] = useState("");

    const district = districtId
        ? map?.districts.find(item => item.id === districtId) ?? null
        : null;
    const customProfile = districtId
        ? map?.customDistricts?.find(item => item.id === districtId)?.profile
        : undefined;
    const streets = district?.streets.length ? district.streets : map?.streets ?? [];
    const anchors = district?.anchors.length ? district.anchors : map?.anchors ?? [];
    const places = (map?.places ?? []).filter(
        place => !districtId || (place.districtId ?? "campus") === districtId,
    );
    const selected = places.find(place => place.id === selectedId) ?? null;

    const groups = useMemo(() => RING_ORDER
        .map(ring => ({
            ring,
            items: places
                .filter(place => place.ring === ring)
                .slice()
                .sort((a, b) => a.walkMinutes - b.walkMinutes),
        }))
        .filter(group => group.items.length > 0), [places]);

    const startEdit = (place: WorldMapPlace) => {
        setEditingId(place.id);
        setDraftName(worldPlaceName(place));
        setDraftCategory(worldPlaceCategory(place));
        setFormError("");
    };

    const submitEdit = () => {
        if (!selected || !onUpdatePlace) return;
        const error = onUpdatePlace(selected.id, { name: draftName, category: draftCategory });
        if (error) {
            setFormError(error);
            return;
        }
        setEditingId(null);
        setFormError("");
    };

    const categoryOptions = WORLD_DIRECTORY_CATEGORIES.filter(meta => meta.id !== "rules");

    /** 点地图：把点击位置投到最近的街道上，弹出处境化的新增表单。 */
    const handleMapClick = (event: MouseEvent<SVGSVGElement>) => {
        if (!onAddPlaceAt || !districtId || !district || district.streets.length === 0) return;
        const ctm = event.currentTarget.getScreenCTM();
        if (!ctm) return;
        const pointer = event.currentTarget.createSVGPoint();
        pointer.x = event.clientX;
        pointer.y = event.clientY;
        const local = pointer.matrixTransform(ctm.inverse());
        const grid = {
            x: Math.min(MAX_GRID, Math.max(0, (local.x - ORIGIN) / SCALE)),
            y: Math.min(MAX_GRID, Math.max(0, (local.y - ORIGIN) / SCALE)),
        };
        const hit = nearestStreetPoint(district.streets, grid);
        if (!hit) return;
        const minutes = walkMinutesFromAnchor(district.anchors, district.streets, hit.point);
        setPin({ x: hit.point.x, y: hit.point.y, streetName: hit.street.name, minutes });
        setPinName("");
        setPinCategory("dining");
        setPinHint("");
        setPinDetail(EMPTY_PIN_DETAIL);
        setPinError("");
        setSelectedId(null);
        setEditingId(null);
    };

    const closePin = () => {
        setPin(null);
        setPinError("");
    };

    const completePin = async () => {
        if (!onCompletePlace || !pin) return;
        if (!pinName.trim()) {
            setPinError("先填写地点名");
            return;
        }
        setPinBusy(true);
        setPinError("");
        try {
            const result = await onCompletePlace({
                name: pinName,
                category: pinCategory,
                hint: pinHint,
            });
            if (result.error) {
                setPinError(result.error);
                return;
            }
            if (result.category) setPinCategory(result.category);
            if (result.detail) {
                setPinDetail(prev => ({
                    area: result.detail?.area ?? prev.area,
                    address: result.detail?.address ?? prev.address,
                    hours: result.detail?.hours ?? prev.hours,
                    price: result.detail?.price ?? prev.price,
                    note: result.detail?.note ?? prev.note,
                }));
            }
        } finally {
            setPinBusy(false);
        }
    };

    const submitPin = () => {
        if (!districtId || !onAddPlaceAt || !pin) return;
        const trimOrUndefined = (value: string) => value.trim() || undefined;
        const error = onAddPlaceAt(districtId, {
            name: pinName,
            category: pinCategory,
            grid: { x: pin.x, y: pin.y },
            detail: {
                area: trimOrUndefined(pinDetail.area),
                address: trimOrUndefined(pinDetail.address),
                hours: trimOrUndefined(pinDetail.hours),
                price: trimOrUndefined(pinDetail.price),
                note: trimOrUndefined(pinDetail.note),
            },
        });
        if (error) {
            setPinError(error);
            return;
        }
        setPin(null);
        setPinError("");
    };

    const openAddModal = () => {
        setAddOpen(true);
        setAddRequest("");
        setAddDrafts([]);
        setAddError("");
        setPin(null);
    };

    const closeAddModal = () => {
        setAddOpen(false);
        setAddError("");
    };

    const generateDrafts = async () => {
        if (!onGeneratePlaces) return;
        if (!addRequest.trim()) {
            setAddError("先写一句需求，例如「生成 3 个小吃摊」");
            return;
        }
        setAddGenerating(true);
        setAddError("");
        try {
            const result = await onGeneratePlaces(addRequest);
            if (result.error) {
                setAddError(result.error);
                return;
            }
            const drafts = result.places ?? [];
            if (drafts.length === 0) {
                setAddError("没有生成可用的地点，换个说法试试");
                return;
            }
            setAddDrafts(drafts);
        } finally {
            setAddGenerating(false);
        }
    };

    const commitDrafts = () => {
        if (!districtId || !onAddGeneratedPlaces || addDrafts.length === 0) return;
        const result = onAddGeneratedPlaces(districtId, addDrafts);
        if (result.error) {
            setAddError(result.error);
            return;
        }
        setAddOpen(false);
        setAddDrafts([]);
        setAddRequest("");
        setAddError("");
    };

    const presenceList = (presences ?? []).filter(presence =>
        districtId ? presence.districtId === districtId : true);

    const anchorLabel = (presence: WorldPresence) => {
        if (presence.placeName) return presence.placeName;
        if (presence.anchorKind === "school") return "学校";
        if (presence.anchorKind === "home") return "住处";
        return "外面";
    };

    const renderDetail = (place: WorldMapPlace) => (
        <div className="ws-map-detail">
            {editingId === place.id ? (
                <>
                    <div className="ws-card-head">
                        <span className="ws-card-title">编辑地点</span>
                    </div>
                    <input
                        className="ws-map-input"
                        value={draftName}
                        onChange={event => setDraftName(event.target.value)}
                        maxLength={20}
                    />
                    <select
                        className="ws-map-select"
                        value={draftCategory}
                        onChange={event => setDraftCategory(event.target.value as WorldDirectoryCategoryId)}
                    >
                        {categoryOptions.map(meta => (
                            <option key={meta.id} value={meta.id}>{meta.name}</option>
                        ))}
                    </select>
                    {formError && <p className="ws-hint ws-map-error">{formError}</p>}
                    <div className="ws-map-form-actions">
                        <button type="button" className="ws-map-btn is-primary" onClick={submitEdit}>保存</button>
                        <button
                            type="button"
                            className="ws-map-btn"
                            onClick={() => {
                                setEditingId(null);
                                setFormError("");
                            }}
                        >
                            取消
                        </button>
                    </div>
                </>
            ) : (
                <>
                    <p className="ws-hint">
                        {getWorldDirectoryCategoryMeta(worldPlaceCategory(place)).name}
                        {" · "}步行约 {place.walkMinutes} 分钟
                        {" · "}{sourceLabel(place)}
                        {" · "}{WORLD_DIRECTORY_RING_LABELS[place.ring]}
                    </p>
                    {place.detail?.area && <p className="ws-hint">位置：{place.detail.area}</p>}
                    {place.detail?.address && <p className="ws-hint">地址：{place.detail.address}</p>}
                    {place.detail?.hours && <p className="ws-hint">营业：{place.detail.hours}</p>}
                    {place.detail?.price && <p className="ws-hint">价格：{place.detail.price}</p>}
                    {place.detail?.note && <p className="ws-hint">{place.detail.note}</p>}
                    <div className="ws-map-form-actions">
                        {place.guideRef && onOpenGuide && (
                            <button
                                type="button"
                                className="ws-map-btn is-primary"
                                onClick={() => onOpenGuide(place)}
                            >
                                看指南详情
                            </button>
                        )}
                        <button type="button" className="ws-map-btn" onClick={() => startEdit(place)}>
                            编辑
                        </button>
                        <button
                            type="button"
                            className="ws-map-btn is-danger"
                            onClick={() => {
                                onDeletePlace?.(place.id);
                                setSelectedId(null);
                            }}
                        >
                            删除
                        </button>
                    </div>
                </>
            )}
        </div>
    );

    return (
        <>
            <div className="ws-card">
                <div className="ws-card-head">
                    <span className="ws-card-title">生活圈地图</span>
                    <span className="ws-map-head-actions">
                        {districtId && onGeneratePlaces && (
                            <button
                                type="button"
                                className="ws-refresh-btn"
                                onClick={openAddModal}
                            >
                                <Plus size={13} /> 新增
                            </button>
                        )}
                        {districtId && onConfigureBasics && (
                            <button
                                type="button"
                                className="ws-refresh-btn"
                                onClick={onConfigureBasics}
                                disabled={basicBusy || basicConfigured}
                            >
                                <Building2 size={13} />
                                {basicBusy ? "配置中…" : basicConfigured ? "已配置" : "基础设施"}
                            </button>
                        )}
                    </span>
                </div>
                <p className="ws-hint">
                    {districtId
                        ? `该圈子内的地点 · 从大学城出发约 ${district?.travelMinutes ?? 0} 分钟 · 仅示意`
                        : "以「家」和「学校」为圆心 · 每格约 3 分钟步行 · 地点由你手动添加，仅示意"}
                    {districtId && onAddPlaceAt ? " · 点地图空白处新增地点" : ""}
                </p>
                {district?.custom && (district.summary || customProfile) && (
                    <div className="ws-district-profile">
                        {district.summary && <p className="ws-hint">{district.summary}</p>}
                        {customProfile && <p className="ws-hint">{customProfile}</p>}
                    </div>
                )}
                {presenceList.length > 0 && (
                    <p className="ws-hint">
                        此刻：{presenceList.map(presence => `${presence.characterName}在${anchorLabel(presence)}`).join("；")}
                    </p>
                )}

                <div className="ws-map">
                    <svg
                        viewBox="0 0 100 100"
                        role="img"
                        aria-label="生活圈示意图"
                        onClick={handleMapClick}
                        style={districtId && onAddPlaceAt ? { cursor: "crosshair" } : undefined}
                    >
                        <rect x="0" y="0" width="100" height="100" rx="6" className="ws-map-bg" />
                        {streets.map(street => (
                            <line
                                key={street.id}
                                x1={toSvg(street.from.x)}
                                y1={toSvg(street.from.y)}
                                x2={toSvg(street.to.x)}
                                y2={toSvg(street.to.y)}
                                className={street.level === "main" ? "ws-map-street is-main" : "ws-map-street"}
                            />
                        ))}
                        {streetNames(places, streets).map(street => {
                            const middle = streetPoint(street, 0.5);
                            const vertical = street.orientation === "vertical";
                            return (
                                <text
                                    key={`name-${street.id}`}
                                    x={toSvg(middle.x)}
                                    y={toSvg(middle.y) - 1.4}
                                    className="ws-map-street-label"
                                    textAnchor="middle"
                                    transform={vertical
                                        ? `rotate(-90 ${toSvg(middle.x)} ${toSvg(middle.y) - 1.4})`
                                        : undefined}
                                >
                                    {street.name}
                                </text>
                            );
                        })}
                        {places.map(place => {
                            const street = streets.find(item => item.id === place.streetId);
                            if (!street) return null;
                            const point = streetPoint(street, place.offset);
                            const cx = toSvg(point.x);
                            const cy = toSvg(point.y);
                            const active = place.id === selectedId;
                            return (
                                <g
                                    key={place.id}
                                    className="ws-map-place"
                                    onClick={(event) => {
                                        event.stopPropagation();
                                        setSelectedId(active ? null : place.id);
                                        setEditingId(null);
                                    }}
                                >
                                    <circle
                                        cx={cx}
                                        cy={cy}
                                        r={active ? 2.8 : 2}
                                        fill={placeColor(place)}
                                        className={active ? "ws-map-dot is-active" : "ws-map-dot"}
                                    />
                                    {/* 从城市指南收进来的收藏地点：加一圈金边，和系统生成的地点区分开 */}
                                    {place.favorite && (
                                        <circle
                                            cx={cx}
                                            cy={cy}
                                            r={3.8}
                                            fill="none"
                                            stroke="var(--ws-warn)"
                                            strokeWidth={0.55}
                                        />
                                    )}
                                    {(place.ring === "nearby" || Boolean(districtId)) && (
                                        <text x={cx} y={cy + 5} className="ws-map-place-label" textAnchor="middle">
                                            {worldPlaceName(place)}
                                        </text>
                                    )}
                                </g>
                            );
                        })}
                        {presenceList.map(presence => {
                            let point: { x: number; y: number } | null = null;
                            if (presence.placeId) {
                                const place = places.find(item => item.id === presence.placeId);
                                const street = place ? streets.find(item => item.id === place.streetId) : undefined;
                                if (place && street) point = streetPoint(street, place.offset);
                            }
                            if (!point) {
                                const anchor = anchors.find(item => item.kind === (presence.anchorKind ?? "other"))
                                    ?? anchors.find(item => item.kind === "school")
                                    ?? anchors[0];
                                if (anchor) point = anchor.grid;
                            }
                            if (!point) return null;
                            const cx = toSvg(point.x);
                            const cy = toSvg(point.y);
                            return (
                                <g
                                    key={`presence-${presence.characterId}`}
                                    className="ws-map-presence"
                                    onClick={event => event.stopPropagation()}
                                >
                                    <circle cx={cx} cy={cy} r={4.6} />
                                    <circle cx={cx} cy={cy} r={1.5} className="ws-map-presence-core" />
                                    <text x={cx} y={cy - 6} textAnchor="middle" className="ws-map-presence-label">
                                        {presence.characterName}
                                    </text>
                                </g>
                            );
                        })}
                        {anchors.map(anchor => {
                            const cx = toSvg(anchor.grid.x);
                            const cy = toSvg(anchor.grid.y);
                            return (
                                <g
                                    key={anchor.id}
                                    className="ws-map-anchor"
                                    onClick={event => event.stopPropagation()}
                                >
                                    <circle cx={cx} cy={cy} r={3.4} />
                                    <text x={cx} y={cy + 1.1} textAnchor="middle" className="ws-map-anchor-glyph">
                                        {anchor.kind === "home" ? "家" : anchor.kind === "school" ? "校" : "点"}
                                    </text>
                                    <text x={cx} y={cy + 7.4} textAnchor="middle" className="ws-map-anchor-label">
                                        {anchor.name}
                                    </text>
                                </g>
                            );
                        })}
                    </svg>
                </div>

                {places.length === 0 && (
                    <p className="ws-hint">
                        {districtId
                            ? "这个圈子还没有地点，点地图空白处新增。"
                            : "还没有地点，进入圈子后点地图空白处新增。"}
                    </p>
                )}

                <div className="ws-map-legend">
                    {RING_ORDER.map(ring => (
                        <span key={ring} className="ws-map-legend-item">
                            <i className={`ws-map-legend-dot is-${ring}`} />
                            {WORLD_DIRECTORY_RING_LABELS[ring]}
                        </span>
                    ))}
                </div>
            </div>

            {pin && districtId && (
                <div className="ws-card ws-pin-form">
                    <div className="ws-card-head">
                        <span className="ws-card-title">新增地点</span>
                        <span className="ws-refresh-time">
                            步行约 {pin.minutes} 分钟 · {pin.streetName}
                        </span>
                    </div>
                    <input
                        className="ws-map-input"
                        value={pinName}
                        onChange={event => setPinName(event.target.value)}
                        placeholder="地点名，例如 南门面馆"
                        maxLength={20}
                    />
                    <select
                        className="ws-map-select"
                        value={pinCategory}
                        onChange={event => setPinCategory(event.target.value as WorldDirectoryCategoryId)}
                    >
                        {categoryOptions.map(meta => (
                            <option key={meta.id} value={meta.id}>{meta.name}</option>
                        ))}
                    </select>
                    <input
                        className="ws-map-input"
                        value={pinHint}
                        onChange={event => setPinHint(event.target.value)}
                        placeholder="补充说明，给 AI 的线索，可留空"
                        maxLength={40}
                    />
                    <div className="ws-map-form-actions">
                        <button
                            type="button"
                            className="ws-map-btn"
                            onClick={completePin}
                            disabled={pinBusy}
                        >
                            {pinBusy ? "AI 补全中…" : "AI 补全资料"}
                        </button>
                    </div>
                    <input
                        className="ws-map-input"
                        value={pinDetail.area}
                        onChange={event => setPinDetail(prev => ({ ...prev, area: event.target.value }))}
                        placeholder="位置 / 片区"
                    />
                    <input
                        className="ws-map-input"
                        value={pinDetail.address}
                        onChange={event => setPinDetail(prev => ({ ...prev, address: event.target.value }))}
                        placeholder="地址"
                    />
                    <div className="ws-pin-row">
                        <input
                            className="ws-map-input"
                            value={pinDetail.hours}
                            onChange={event => setPinDetail(prev => ({ ...prev, hours: event.target.value }))}
                            placeholder="营业时间"
                        />
                        <input
                            className="ws-map-input"
                            value={pinDetail.price}
                            onChange={event => setPinDetail(prev => ({ ...prev, price: event.target.value }))}
                            placeholder="人均"
                        />
                    </div>
                    <input
                        className="ws-map-input"
                        value={pinDetail.note}
                        onChange={event => setPinDetail(prev => ({ ...prev, note: event.target.value }))}
                        placeholder="特色 / 备注"
                    />
                    {pinError && <p className="ws-hint ws-map-error">{pinError}</p>}
                    <div className="ws-map-form-actions">
                        <button type="button" className="ws-map-btn is-primary" onClick={submitPin}>保存</button>
                        <button type="button" className="ws-map-btn" onClick={closePin}>取消</button>
                    </div>
                </div>
            )}

            {addOpen && districtId && (
                <div className="ws-add-modal" onClick={closeAddModal}>
                    <div className="ws-add-modal-card" onClick={event => event.stopPropagation()}>
                        <div className="ws-card-head">
                            <span className="ws-card-title">AI 生成地点</span>
                            <button type="button" className="ws-icon-btn" onClick={closeAddModal} aria-label="关闭">
                                <X size={16} />
                            </button>
                        </div>
                        <p className="ws-hint">写清想要什么，例如「生成 3 个小吃摊」「加一家安静的咖啡馆」。</p>
                        <textarea
                            className="ws-map-input ws-map-textarea"
                            value={addRequest}
                            onChange={event => setAddRequest(event.target.value)}
                            placeholder="需求描述"
                            maxLength={60}
                        />
                        {addError && <p className="ws-hint ws-map-error">{addError}</p>}
                        <div className="ws-map-form-actions">
                            <button
                                type="button"
                                className="ws-map-btn is-primary"
                                onClick={generateDrafts}
                                disabled={addGenerating}
                            >
                                {addGenerating ? "生成中…" : addDrafts.length > 0 ? "重新生成" : "AI 生成"}
                            </button>
                            <button type="button" className="ws-map-btn" onClick={closeAddModal}>取消</button>
                        </div>
                        {addDrafts.length > 0 && (
                            <div className="ws-add-draft-list">
                                {addDrafts.map(draft => (
                                    <div key={draft.name} className="ws-add-draft">
                                        <span className="ws-add-draft-name">{draft.name}</span>
                                        <span className="ws-add-draft-meta">
                                            {getWorldDirectoryCategoryMeta(draft.category).name}
                                            {draft.detail?.price ? ` · ${draft.detail.price}` : ""}
                                        </span>
                                        {draft.detail?.note && (
                                            <span className="ws-add-draft-note">{draft.detail.note}</span>
                                        )}
                                    </div>
                                ))}
                            </div>
                        )}
                        {addDrafts.length > 0 && (
                            <div className="ws-map-form-actions">
                                <button type="button" className="ws-map-btn is-primary" onClick={commitDrafts}>
                                    添加到地图（{addDrafts.length}）
                                </button>
                            </div>
                        )}
                    </div>
                </div>
            )}

            {groups.map(group => (
                <div className="ws-card" key={group.ring}>
                    <div className="ws-card-head">
                        <span className="ws-card-title">{WORLD_DIRECTORY_RING_LABELS[group.ring]}</span>
                        <span className="ws-refresh-time">{group.items.length} 处</span>
                    </div>
                    <div className="ws-map-list">
                        {group.items.map(place => (
                            <div key={place.id} className="ws-map-row-item">
                                <button
                                    type="button"
                                    className={`ws-map-row${place.id === selectedId ? " is-active" : ""}`}
                                    onClick={() => {
                                        setSelectedId(place.id === selectedId ? null : place.id);
                                        setEditingId(null);
                                        setFormError("");
                                    }}
                                >
                                    <i className="ws-map-row-dot" style={{ background: placeColor(place) }} />
                                    <span className="ws-map-row-name">{worldPlaceName(place)}</span>
                                    <span className="ws-map-row-meta">
                                        {place.visitStatus === "regular" ? "常去 · " : place.visitStatus === "visited" ? "去过 · " : ""}
                                        {getWorldDirectoryCategoryMeta(worldPlaceCategory(place)).name}
                                        {" · "}{place.walkMinutes} 分
                                    </span>
                                </button>
                                {place.id === selectedId && renderDetail(place)}
                            </div>
                        ))}
                    </div>
                </div>
            ))}
        </>
    );
}

/** 只给有地点的主干道标注街名，避免整图文字过多。 */
function streetNames(places: WorldMapPlace[], streets: WorldMapState["streets"]): WorldMapState["streets"] {
    const used = new Set(places.map(place => place.streetId));
    return streets.filter(street => street.level === "main" && used.has(street.id));
}
