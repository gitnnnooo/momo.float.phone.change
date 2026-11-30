# 聊天窗口角色当前日程轮播

## Context

现有日历已经保存角色周计划，但聊天窗口无法直接看到角色当前安排。此次在单聊聊天室标题栏下方增加日程播报条，只展示当前时点正在进行的日程，点击后展开当前事项详情，让用户无需离开聊天即可查看。

## 实现方案

1. **新增独立日程轮播组件**
   - 新建 `components/chat/character-schedule-carousel.tsx`，接收当前 `characterId`。
   - 复用 `lib/calendar-storage.ts` 的 `loadCalendarWeekPlan`，以及 `lib/calendar-utils.ts` 的 `formatIsoDate`、`getWeekStartIso`、`timeToMinutes`，读取角色本周计划，仅保留日期为今天且满足 `开始时间 <= 当前时间 < 结束时间` 的日程，不另建存储或数据模型。
   - 仅单聊且角色存在时显示；当前没有正在进行的日程时不渲染，也不占用头部空间，不展示已结束或尚未开始的事项。

2. **轮播与状态**
   - 当前有多条并行日程时每 5 秒循环切换，单条保持静态。
   - 播报条单行展示时间、emoji、标题和“进行中”状态，长标题省略；展开、页面隐藏及系统开启“减少动态效果”时暂停自动切换。
   - 监听现有 `calendar-updated` 事件刷新，并定时更新当前时间，在事项开始、结束、日程变更及跨日时及时更新显示；卸载时清理定时器与监听器。

3. **点击展开详情小卡片**
   - 点击播报条切换详情卡，再次点击或按 Escape 收起。
   - 卡片显示完整标题、日期/星期、开始与结束时间、地点及来源；当前轮播项变化时同步详情内容。
   - 详情卡悬浮在播报条下方，不推动消息列表；提供正确的展开状态与无障碍标签。

4. **接入聊天室并处理布局**
   - 修改 `components/chat/chat-room.tsx`，在现有 `page-header` 后、`ChatPluginSlot name="chat.header"` 前挂载组件，直接复用 ChatRoom 已加载的 `character`，不改外部插件运行时。
   - 修改 `styles/chat.css`：日程条绝对定位于标题栏下方；参照 `chat-plugin-slot.tsx` 的高度测量方式设置独立 CSS 高度变量，让消息区顶部留白同时包含日程条和已有插件高度，现有插件顺延到日程条下方。
   - 复用聊天颜色 token 和日历事项色，补充窄屏、深色聊天外观及减少动态效果样式。

## 关键文件

- 新增：`components/chat/character-schedule-carousel.tsx`
- 修改：`components/chat/chat-room.tsx`
- 修改：`styles/chat.css`
- 复用但不修改：`lib/calendar-storage.ts`、`lib/calendar-utils.ts`

## 验证

- 运行 `npx tsc --noEmit`，并执行项目现有 lint/build 检查。
- 为角色建立当前正在进行的多条并行日程，进入其单聊验证轮播、详情展开/收起；确认已结束、尚未开始、其他日期和其他角色的数据均不显示。
- 验证当前无日程、单条、群聊、日程增删改，以及事项到点开始和到点结束后的显示状态。
- 验证详情卡不挤压消息、首条消息不被遮挡，并检查小窗、窄屏、深色外观、键盘操作及减少动态效果。
