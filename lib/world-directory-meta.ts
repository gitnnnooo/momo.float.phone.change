// lib/world-directory-meta.ts
// 世界分类目录的展示信息与生成侧重（8 类）。

import type { WorldDirectoryCategoryId, WorldDirectoryRing } from "./world-state-types";

export const WORLD_DIRECTORY_RING_LABELS: Record<WorldDirectoryRing, string> = {
    nearby: "日常圈",
    usual: "常去",
    city: "城市级",
};

export type WorldDirectoryCategoryMeta = {
    id: WorldDirectoryCategoryId;
    name: string;
    /** 首页卡片上的一句说明 */
    hint: string;
    /** 生成时希望关注的要点 */
    focus: string;
    /** 期望条目数量 */
    entryRange: string;
    /** 圈层分配建议：围绕角色日常活动中心由近到远 */
    ringPlan: string;
    /** 空状态提示 */
    emptyHint: string;
};

export const WORLD_DIRECTORY_CATEGORIES: WorldDirectoryCategoryMeta[] = [
    {
        id: "shops",
        name: "商店",
        hint: "便利店、早餐铺、药店",
        focus: "便利店、早餐铺、药店、五金店、24 小时店等日常能买到东西的地方；写清营业时间、价格带和本周状态",
        entryRange: "4-7",
        ringPlan: "至少 4 条 nearby（宿舍楼下、校门口、社区门口），1 条 usual；不要 city",
        emptyHint: "还没有商店信息，刷新后会按世界观生成附近的日常店铺。",
    },
    {
        id: "dining",
        name: "餐饮",
        hint: "馆子、小吃、咖啡、外卖",
        focus: "家常馆子、小吃摊、咖啡馆、外卖档口；写清招牌、人均、营业时间、是否排队",
        entryRange: "4-7",
        ringPlan: "至少 4 条 nearby（食堂、宿舍楼下、校门口小吃），1-2 条 usual；city 最多 1 条",
        emptyHint: "还没有餐饮信息，刷新后会生成这一带常吃的店。",
    },
    {
        id: "campus",
        name: "校园",
        hint: "大学、食堂、图书馆、社团",
        focus: "大学或校区、教学楼、食堂、图书馆、宿舍区、社团与校园活动；写清位置、开放时间和学生日常细节",
        entryRange: "4-7",
        ringPlan: "全部 nearby（都在角色每天步行的校园范围内）",
        emptyHint: "还没有校园信息，刷新后会按世界观生成学校与学生日常场所。",
    },
    {
        id: "districts",
        name: "街区",
        hint: "大学城、小吃街、老城区",
        focus: "城市里的片区与商业街：大学城、小吃街、老城区、商圈、夜市；写清氛围、主要店铺类型、人流时段和适合做什么",
        entryRange: "3-5",
        ringPlan: "至少 1 条 nearby（学校所在大学城/校门口小吃街），其余 usual，可含 1 条 city",
        emptyHint: "还没有街区信息，刷新后会生成城市里的片区与特色街道。",
    },
    {
        id: "malls",
        name: "商场",
        hint: "商圈、楼层、主力店",
        focus: "商场与商圈、楼层与主力店、停车、人流、本周活动或促销",
        entryRange: "2-4",
        ringPlan: "1 条 nearby 或 usual，其余 usual；city 最多 1 条",
        emptyHint: "还没有商场信息，刷新后会生成附近的商圈与商场。",
    },
    {
        id: "transit",
        name: "交通",
        hint: "地铁、公交、首末班、拥堵",
        focus: "地铁与公交线路、常用站点、首末班时间、打车情况、拥堵路段、通勤时长",
        entryRange: "3-6",
        ringPlan: "全部 nearby（常用站、校车、共享单车、校门口打车点）",
        emptyHint: "还没有交通信息，刷新后会生成这一带的通勤方式。",
    },
    {
        id: "services",
        name: "公共服务",
        hint: "医院、药店、银行、邮局",
        focus: "医院、药店、银行、邮局、图书馆、派出所等办事地点；写清地址、营业时间和注意事项",
        entryRange: "3-6",
        ringPlan: "至少 2 条 nearby，其余 usual",
        emptyHint: "还没有公共服务信息，刷新后会生成办事与应急地点。",
    },
    {
        id: "venues",
        name: "场所",
        hint: "公园、影院、展馆、酒吧",
        focus: "公园、影院、展馆、健身房、酒吧、市集等可去的地方；写清开放时间、票价/消费和本周活动",
        entryRange: "3-6",
        ringPlan: "至少 1 条 nearby（散步/夜跑/聚会常去），其余 usual；city 最多 1 条",
        emptyHint: "还没有场所信息，刷新后会生成适合约会与聚会的去处。",
    },
    {
        id: "housing",
        name: "居住",
        hint: "小区、房租、快递点、邻里",
        focus: "小区/住处、房租与水电、快递点、邻居构成、噪音与治安等生活侧信息",
        entryRange: "2-4",
        ringPlan: "全部 nearby",
        emptyHint: "还没有居住信息，刷新后会生成住处周边的生活细节。",
    },
    {
        id: "rules",
        name: "城市规则",
        hint: "方言、物价、习惯、禁忌",
        focus: "当地说法与方言、物价习惯、排队与让座、禁忌、节庆习俗等看不见但能被感知的规则",
        entryRange: "3-6",
        ringPlan: "不涉及地点，ring 可留空",
        emptyHint: "还没有城市规则，刷新后会生成本地人的习惯与说法。",
    },
];

export function getWorldDirectoryCategoryMeta(id: WorldDirectoryCategoryId): WorldDirectoryCategoryMeta {
    return WORLD_DIRECTORY_CATEGORIES.find(item => item.id === id) ?? WORLD_DIRECTORY_CATEGORIES[0];
}
