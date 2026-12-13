# 生活圈地图设计稿

状态：设计阶段，未开始实现。
关联模块：`lib/world-state-*.ts`、`components/world-state/*`、`lib/memory-*.ts`。

## 1. 背景

现有「世界动态」是「城市 → 10 个分类 → 批量生成条目」的结构。角色只在提示词里充当筛选条件，数据本身没有距离、归属、方位，因此会出现两个问题：

1. 生成内容宽泛，和角色日常脱节；
2. 无法约束距离，聊天里会出现「下课吃饭跑到很远的地方」。

本设计把世界信息改为以角色生活圈为中心的实体模型，并把它可视化为一**张街区网格示意图**。地图由系统维护，同时允许用户手动增补与修正。

## 2. 目标与非目标

目标：

- 地点有明确归属（哪个锚点、哪条街、多远），距离可被引用和约束；
- 地图是数据的可视化，不是独立数据源；
- 系统增量维护，不做整图重排；
- 用户可新增、修正、删除地点，且不会被系统覆盖。

非目标：

- 不做真实地理坐标，不接地图 POI；
- 不做街道级真实还原，明确是「示意图」；
- 不做多角色独立地图（同一世界组共用一张图）。

## 3. 概念模型

| 概念 | 说明 |
| --- | --- |
| 锚点 Anchor | 家、学校/公司、常驻场所。地图的参照系，硬事实，模型不可编造 |
| 街区 Grid | 以锚点为中心展开的 9×9 路网，每格约 3 分钟步行 |
| 街道 Street | 横向或纵向的道路，分主干道与支巷，有名称与等级 |
| 地点 Place | 挂在街道上的实体（食堂、便利店、医院、商圈入口等） |
| 圈层 Ring | 由步行时间推导：日常圈 ≤15 分钟、常去圈 15–30 分钟、城市圈 >30 分钟 |
| 据点 Destination | 游乐园、旅游区、景区等事件性场所，默认不进日常简报 |

距离一律由路网最短路径推导，不手填、不由模型输出。

## 4. 数据模型

建议新增 `lib/world-map-types.ts`，与 `world-state-*` 保持同样的存储方式（`kvGet/kvSet`，按世界组隔离）。

```ts
/** 世界组级地图容器。 */
export type WorldMapState = {
    worldGroupId: string;
    schemaVersion: 1;
    /** 地图锚点，至少一个（通常是家）。 */
    anchors: WorldMapAnchor[];
    /** 街道网。 */
    streets: WorldStreet[];
    /** 已落位地点。 */
    places: WorldPlace[];
    /** 记忆里出现但还没落位的地点。 */
    pendingPlaces: WorldPendingPlace[];
    /** 用户删除过的地点，防止重新生成时复活。 */
    tombstones: WorldPlaceTombstone[];
    updatedAt: string;
};

export type WorldMapAnchor = {
    id: string;
    /** 角色 id；家属于角色本人。 */
    characterId?: string;
    kind: "home" | "school" | "work" | "other";
    name: string;
    /** 在网格上的坐标，单位为格。 */
    grid: { x: number; y: number };
    /** 用户固定的锚点不允许被系统挪动。 */
    locked?: boolean;
};

export type WorldStreet = {
    id: string;
    name: string;
    orientation: "horizontal" | "vertical" | "diagonal";
    level: "main" | "branch";
    /** 起点格点与终点格点，长度即格数。 */
    from: { x: number; y: number };
    to: { x: number; y: number };
    /** 用户改过名字后置位，系统不再覆盖。 */
    nameLocked?: boolean;
};

export type WorldPlace = {
    id: string;
    name: string;
    category: WorldDirectoryCategoryId;
    /** 所属街道。 */
    streetId: string;
    /** 沿街位置，0 为起点、1 为终点。 */
    offset: number;
    /** 道路哪一侧，用于渲染错位避免重叠。 */
    side: 0 | 1;
    /** 归属锚点；多个锚点可达时取最近的一个。 */
    anchorId: string;
    /** 步行分钟数，由路网计算后写入，仅作展示与检索。 */
    walkMinutes: number;
    ring: "nearby" | "usual" | "city";
    /** 来源，决定徽章展示与覆盖优先级。 */
    source: "system" | "memory" | "user";
    /** 用户覆盖过的字段，系统一律跳过。 */
    overrides?: WorldPlaceOverrides;
    /** 别名，用于去重与检索。 */
    aliases?: string[];
    /** 熟悉度：被提到或到访的次数。 */
    familiarity: number;
    firstSeenAt: string;
    lastSeenAt?: string;
    /** 用户锁定后，系统既不移动也不删除。 */
    locked?: boolean;
};

export type WorldPlaceOverrides = {
    name?: string;
    category?: WorldDirectoryCategoryId;
    /** 用户拖动后的落点。 */
    streetId?: string;
    offset?: number;
    side?: 0 | 1;
    note?: string;
};

export type WorldPendingPlace = {
    id: string;
    name: string;
    /** 记忆里出现的原句，用于人工判断。 */
    evidence: string;
    sourceCharacterId: string;
    mentionedAt: string;
};

export type WorldPlaceTombstone = {
    id: string;
    /** 归一化后的名称，用于阻断同名再生成。 */
    normalizedName: string;
    deletedAt: string;
};
```

### 4.1 字段职责

| 字段 | 系统 | 用户 |
| --- | --- | --- |
| 名称 | 可写（未 overrides 时） | 可写，写入 overrides.name |
| 类别 | 可写 | 可写，写入 overrides.category |
| 街道 / 位置 | 可写（仅落位时） | 拖动后写入 overrides |
| 步行分钟 / 圈层 | 独占 | 只读 |
| 熟悉度 | 独占 | 只读（可标记常去，走 familiarity 而不是覆盖） |
| 删除 | 否 | 是，生成 tombstone |

原则：**所有权下沉到字段**，避免「整条记录归谁」导致的覆盖或无法修正。

## 5. 坐标系与距离

- 网格范围 9×9，锚点置于中部；
- 1 格 = 3 分钟步行，横竖相邻 2 格 = 6 分钟；
- 路网节点 = 街道交点，边权 = 格数；
- 地点接入路网的方式：取街道两端节点，按 `offset` 加权；
- 距离使用 BFS/Dijkstra 最短路径，不用直线距离；
- `ring` 由距离推导：≤5 格 nearby、6–10 格 usual、>10 格 city。

这样「地图上近」和「实际要走多久」永远一致，简报引用的步分钟数也来自同一函数。

## 6. 落位算法

系统只负责「找空位」，位置语义由模型给。

```
输入：地点名、类别、锚点、期望距离区间（可空）
1. 若已有同别名地点 → 直接返回该实体，补别名，结束
2. 若命中 tombstone → 丢弃，不生成
3. 从锚点节点出发，按期望距离做 BFS，得到候选街段列表
4. 过滤：该街段同类别数量未超上限（主干道 4 / 支巷 2）
5. 在同类别密度最低的街段上取 offset，尽量与已有点错开 ≥0.15
6. 写入 places，计算 walkMinutes 与 ring
7. 没有合适街段 → 挂到最近主干道支巷；仍失败则进 pendingPlaces
```

约束：

- **已落位地点不重排**。系统刷新只追加，不重算旧点位置，避免地图「跳」；
- 同一街段同类地点超限时优先顺延，不叠放；
- 锚点自身锁定，不允许被落位算法挪动。

## 7. 维护流程

系统维护分两类触发：

1. **世界刷新时**（现有 `world-state-weekly` 刷新链路）：检查缺失类别，按锚点由近到远补点，单次上限建议 6–10 个；
2. **记忆总结后**：从新记忆里抽取地点实体，进 `pendingPlaces`，再由落位流程消化。

两条硬规则：

- 只补缺，不重刷。生成前把已有点位与别名作为「禁止重复」清单一起给模型；
- 生成结果随机种子固定为 `worldGroupId + anchorId`，同样的输入产出同样的布局，便于复现和排查。

## 8. 用户编辑

| 操作 | 行为 |
| --- | --- |
| 长按地图空白 | 进入「新增地点」：先选类别，再点落点，最后填名字与别名 |
| 拖动地点 | 写入 `overrides.streetId/offset/side`，标记 `locked` |
| 改名 / 改类别 | 写入 `overrides`，系统不再覆盖该字段 |
| 标记常去 | `familiarity += 3` 并直接升 ring，不改位置 |
| 删除 | 移除地点，生成 tombstone（归一化名称） |
| 合并 | 保留一个主实体，把另一个的名字并入 aliases，删除被合并项 |

新增地点默认 `source: "user"`，默认**不**进入简报推荐，达到 familiarity ≥ 3 后才升为常去。避免用户随手加的一家店立刻霸占所有推荐。

## 9. 状态机

```
记忆抽取 ──> pendingPlaces ──落位成功──> places(active)
                                      │
                                      ├── 用户编辑 ──> overrides(active, locked)
                                      └── 用户删除 ──> tombstones
```

地点没有「已归档」状态：不需要就删除并留墓碑；不用的老地点保留在原位，靠 familiarity 自然降低简报权重。

## 10. 与既有功能的接口

- **简报**（`world-state-brief`）：按场景 + 时间 + 天气筛选圈层，默认只用 nearby / usual，且硬过滤 `walkMinutes > 15` 的地点；
- **记忆**（`memory-summarizer`）：总结完成后抽取地名 → `pendingPlaces`，只做「发现」，不改地图几何；
- **日程**（`calendar`）：日程里的地点可反查地图实体，没有就进待落位；
- **角色位置**：取最近一条记忆或当前日程的地点，在地图上高亮；
- **自定义 App**：通过 `world.state.read` 暴露地图数据，允许查询「附近有什么」。

## 11. 渲染分层

SVG，`viewBox` 与格点一一对应，从下到上：

1. 底色（圈层明暗，可关）；
2. 街道：主干道粗、支巷细，路口圆角；
3. 地点：按类别图标，大小映射 familiarity，最近访问描边高亮；
4. 用户标记：`手动` 徽章，与记忆页的 `AUTO / MANUAL` 保持同一套视觉；
5. 角色当前位置：高亮小点；
6. 交互层：拖拽、长按、点击详情卡。

小屏限制：单屏最多显示附近 3 圈内的地点，更远的按「聚合点」折叠为「还有 5 处」，点开再展开。

## 12. 边界与风险

| 风险 | 处理 |
| --- | --- |
| 真实城市拿不到 POI | 距离一律按网格估算，界面标注「示意」 |
| 同一家店被生成多次 | 归一名 + 别名匹配 + tombstone 三重拦截 |
| 模型输出位置不合理 | 位置只由算法给，模型只给「哪条街、多远」 |
| 地图越刷越乱 | 刷新只追加、不重排；单次补点有上限 |
| 用户误删 | 删除前二次确认；墓碑可查看与恢复 |
| 架空世界缺地理常识 | 锚点 + 网格先立骨架，地名由模型按世界观命名 |

## 13. 分阶段落地

**P1 骨架**

- 数据模型 + 存储（按世界组）；
- 一个锚点 + 5 条街 + 10 个地点的最小地图；
- 距离计算与 ring 推导；
- 地图只读渲染。

验收：能从角色卡读出锚点，生成固定布局，点开地点能显示步行分钟数。

**P2 简报联动**

- 简报按圈层取点，硬过滤步行超时项；
- 地图新增/刷新入口接到现有世界刷新链路。

验收：聊天里「晚上去哪吃」推荐的地点都在 15 分钟内，且与地图一致。

**P3 用户编辑**

- 新增、改名、拖动、删除、合并、墓碑；
- 未落位队列。

验收：用户改过的字段在多次刷新后保持不变；删掉的地点不再出现。

**P4 记忆驱动增长**

- 从记忆抽取地名进待落位；
- familiarity 更新与 ring 晋升；
- 据点层（商圈 / 旅游区 / 游乐园）按场景解锁。

验收：连续使用一周后，地图能出现记忆里真实提到过的地点，且没有重复实体。
