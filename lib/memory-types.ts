// lib/memory-types.ts

import type { ContentAppId } from "./settings-types";

/** 记忆类别：固定六类，不扩展。 */
export type MemoryCategory =
    | "relationship"   // 关系：身份、里程碑、当前关系阶段
    | "emotion"        // 情绪：带 valence / arousal 的情绪节点
    | "todo"           // 待办：答应过的事、未完成约定
    | "fact"           // 事实：用户偏好、生日、习惯等稳定信息
    | "event"          // 事件：发生过的事情，正常衰减，归档不删除
    | "thread";        // 线索：未收尾的话题/悬念

/** 记忆状态：取代 / 已解决 / 归档均保留数据，只是不再默认注入。 */
export type MemoryStatus = "active" | "superseded" | "resolved" | "archived";

export type MemoryEntry = {
    id: string;
    characterId: string;
    sourceApp: ContentAppId;
    type: "long_term" | "core";
    content: string;
    embedding?: number[];
    importance: number;         // 0-1
    createdAt: string;
    updatedAt: string;
    sourceMessageIds?: string[];
    metadata?: Record<string, unknown>;

    // ── 结构化记忆扩展（阶段 1 起可选，旧数据读取时补默认值） ──
    category?: MemoryCategory;
    /** 事件发生时间（ISO UTC）。由程序从来源事件映射，模型不输出日期。 */
    eventStartAt?: string;
    eventEndAt?: string;
    /** 记忆写入时间（ISO UTC）。 */
    recordedAt?: string;
    confidence?: number;        // 0-1
    status?: MemoryStatus;
    valence?: number;           // -1 ~ 1，负向到正向
    arousal?: number;           // 0 ~ 1，情绪强度
    descriptors?: string[];     // 情绪/事件描述词
    sourceSessionIds?: string[];
    /** 本条记忆取代的旧记忆 id。 */
    supersedesId?: string;
};

/**
 * 手写锚点：始终注入、不衰减、AI 不能覆盖，每个角色最多 20 条。
 * 独立于 MemoryEntry 存储，避免被总结/合并流程改写。
 */
export type AnchorEntry = {
    id: string;
    characterId: string;
    content: string;
    category?: MemoryCategory;
    valence?: number;
    arousal?: number;
    createdAt: string;
    updatedAt: string;
    /** 展示与注入顺序，越小越靠前。 */
    order?: number;
    /** 来源：手写或由重要长期记忆自动提升；旧数据视为手写。 */
    source?: "manual" | "auto";
    /** 自动锚点对应的长期记忆 id，用于去重与同步。 */
    sourceMemoryId?: string;
    /** 锚点对应事件的发生时间；手写锚点没有该字段，展示时回退创建时间。 */
    eventAt?: string;
};

/** 类别中文名，注入与提示词共用。 */
export const MEMORY_CATEGORY_LABELS: Record<MemoryCategory, string> = {
    relationship: "关系",
    emotion: "情绪",
    todo: "待办",
    fact: "事实",
    event: "事件",
    thread: "线索",
};

/** 判断记忆类别，旧数据按类型回退：long_term → event，core → relationship。 */
export function resolveMemoryCategory(entry: Pick<MemoryEntry, "type" | "category">): MemoryCategory {
    if (entry.category) return entry.category;
    return entry.type === "core" ? "relationship" : "event";
}

/** 判断记忆状态，旧数据默认 active。 */
export function resolveMemoryStatus(entry: Pick<MemoryEntry, "status">): MemoryStatus {
    return entry.status ?? "active";
}

export type MemoryConfig = {
    autoSummarizeEnabled: boolean;          // whether auto-summarization runs after N events
    autoBuildCoreEnabled: boolean;          // whether core memories rebuild after long-term summarization
    vectorRecallEnabled: boolean;           // whether vector embedding recall is used for memory retrieval
    maxLongTermEntries: number;
    summarizationIntervalDays: number;      // trigger summarization every N days
    summarizationDayCutoffHour: number;     // local hour when a new memory day starts (e.g. 5 = events before 5am count as previous day)
    coreSummarizationInterval: number;      // trigger core-memory rebuild every N new long-term memories
    /** 线下记忆注入形式：summary=每轮摘要，raw=最近 N 轮使用原文。 */
    offlineMemoryMode?: "summary" | "raw";
    /** 原文模式下最多使用原文的线下轮数，更早的仍用摘要。 */
    offlineMemoryRawTurns?: number;
    shortTermTokenBudget: number;           // token limit for short-term event log
    coreMemoryTokenBudget: number;          // token limit for injected core memories
    longTermTokenBudget: number;            // token limit for injected long-term memories
    summarizationPrompt: string;            // user-editable prompt template for memory summarization
    coreMemoryPrompt: string;               // user-editable prompt template for core-memory extraction
    vnSummaryPrompt: string;                // user-editable prompt for VN chapter summarization
    shortTermAllowedSources?: {
        chat?: boolean;
        group_chat?: boolean;
        moments?: boolean;
        checkphone?: boolean;
        diary?: boolean;
        xiaohongshu?: boolean;
        interview_magazine?: boolean;
        cocreate?: boolean;
        game?: boolean;
        story?: boolean;
        vn?: boolean;
        adventure?: boolean;
        custom_app?: boolean;
        facing?: boolean;
    };
};

export type MemorySearchResult = {
    entry: MemoryEntry;
    score: number;
};

/** 上一版默认 prompt（只要求不写日期），仅用于识别并静默升级。 */
export const LEGACY_DEFAULT_SUMMARIZATION_PROMPT_V8 = `你是一个记忆整理助手。请根据以下事件记录，把值得长期记住的信息整理成若干条结构化记忆。

角色：{{char}}
用户称呼：{{userName}}
时间跨度：{{earliest}} 至 {{latest}}

事件记录（每条前面的 [数字] 是事件序号）：
{{events}}

已有记忆（含当前未完成的待办和线索；若本批事件让其中某条完成，把它填进 supersedes；若新记忆取代其中一条，也填写它的 id；没有就填 null）：
{{existing}}

要求：
- 只输出 JSON 数组，不要输出解释、标题或代码块标记
- 没有值得记住的内容输出 []
- 逐条罗列，不要概括：六个类别分别检查，每类有几条值得记的就写几条，不要只挑最重要的一条，也不要把多件事合并成一条
- 一条记忆只写一件具体的事：事实有 3 条就输出 3 条 fact，待办有 2 条就输出 2 条 todo，事件有几件就输出几条 event
- 内容要具体：写清谁做了什么、结果如何、承诺或约定的具体内容、对方的偏好细节，不要写空泛评价
- 最多 40 条
- 统一用「{{char}}」指代角色、「{{userName}}」指代用户；事件里出现的其他角色用他们自己的名字
- relationship 记忆既可以写角色与用户的关系，也可以写角色与其他角色的关系，必须写清是谁和谁；不要总结与角色无关的人际关系
- 检查「已有记忆」里的待办和线索：本批事件表明已经完成或收尾的，输出一条对应的 todo / thread，标 resolved: true，并用 supersedes 填它的 id；没有变化的待办不要重复输出
- 关系里程碑（初吻、第一次亲密、表白、在一起、交往纪念日、见家长、同居、订婚、结婚等）的 relationship 记忆，内容要写清具体事件，并把 anchor 设为 true；其他类别不要设 anchor
- 每条字段：
  category: relationship | emotion | todo | fact | event | thread
  content: 第三人称中文，20-80字，只写一件具体的事，不要写日期时间
  importance: 0~1 的数字
  confidence: 0~1 的数字
  descriptors: 2-5 个关键词组成的数组
  eventIndexes: 支持这条记忆的事件序号数组，例如 [3,4]
  supersedes: 被取代或被完成的已有记忆 id（必须是上面列出的 id），没有则 null
  resolved: todo / thread 已经完成或收尾时为 true，否则省略
  anchor: 仅 relationship 的关系里程碑为 true，其余省略
  valence: 仅 emotion 类必填，-1~1，负向到正向
  arousal: 仅 emotion 类必填，0~1，情绪强度
- 不要输出日期或时间，时间由程序处理
- 类别说明（每类都要逐条列全，不要互相合并）：
  relationship 关系身份、关系里程碑、阶段变化（在一起、分手、复合、见家长、同居等），每次变化单独一条；包括角色与用户、角色与其他角色，必须写清是谁和谁
  emotion 每段有明显情绪变化的经历单独一条，写清因为什么产生什么感受，必须带 valence / arousal；不要只写整体心情
  todo 答应过、约定要做的每件事分别列一条，不要合并；已经完成的标 resolved: true 并指向原待办
  fact 用户或角色的每条稳定事实分别列一条（生日、偏好、习惯、身份信息、口头禅、雷点等）
  event 每件发生过的重要事件分别列一条
  thread 每个未收尾的话题、悬念、约定后续分别列一条；收尾时标 resolved: true 并指向原线索
- 普通寒暄、无信息量的日常不要输出
- 同一件事不要重复输出

输出：`;

/** 上一版默认 prompt（要求正文写绝对日期，容易和卡片时间重复），仅用于识别并静默升级。 */
export const LEGACY_DEFAULT_SUMMARIZATION_PROMPT_V9 = `你是一个记忆整理助手。请根据以下事件记录，把值得长期记住的信息整理成若干条结构化记忆。

角色：{{char}}
用户称呼：{{userName}}
时间跨度：{{earliest}} 至 {{latest}}

事件记录（每条前面的 [数字] 是事件序号）：
{{events}}

已有记忆（含当前未完成的待办和线索；若本批事件让其中某条完成，把它填进 supersedes；若新记忆取代其中一条，也填写它的 id；没有就填 null）：
{{existing}}

要求：
- 只输出 JSON 数组，不要输出解释、标题或代码块标记
- 没有值得记住的内容输出 []
- 逐条罗列，不要概括：六个类别分别检查，每类有几条值得记的就写几条，不要只挑最重要的一条，也不要把多件事合并成一条
- 一条记忆只写一件具体的事：事实有 3 条就输出 3 条 fact，待办有 2 条就输出 2 条 todo，事件有几件就输出几条 event
- 内容要具体：写清谁做了什么、结果如何、承诺或约定的具体内容、对方的偏好细节，不要写空泛评价
- 最多 40 条
- 统一用「{{char}}」指代角色、「{{userName}}」指代用户；事件里出现的其他角色用他们自己的名字
- relationship 记忆既可以写角色与用户的关系，也可以写角色与其他角色的关系，必须写清是谁和谁；不要总结与角色无关的人际关系
- 检查「已有记忆」里的待办和线索：本批事件表明已经完成或收尾的，输出一条对应的 todo / thread，标 resolved: true，并用 supersedes 填它的 id；没有变化的待办不要重复输出
- 关系里程碑（初吻、第一次亲密、表白、在一起、交往纪念日、见家长、同居、订婚、结婚等）的 relationship 记忆，内容要写清具体事件，并把 anchor 设为 true；其他类别不要设 anchor
- 每条字段：
  category: relationship | emotion | todo | fact | event | thread
  content: 第三人称中文，20-80字，只写一件具体的事，不要写事件时间戳；正文提到某一天的星期、日期或相对时间（周二、昨天、下周等）时必须写成绝对日期，例如「2026-11-25（周二）」；固定周期安排可以保留「每周二」的说法
  importance: 0~1 的数字
  confidence: 0~1 的数字
  descriptors: 2-5 个关键词组成的数组
  eventIndexes: 支持这条记忆的事件序号数组，例如 [3,4]
  supersedes: 被取代或被完成的已有记忆 id（必须是上面列出的 id），没有则 null
  resolved: todo / thread 已经完成或收尾时为 true，否则省略
  anchor: 仅 relationship 的关系里程碑为 true，其余省略
  valence: 仅 emotion 类必填，-1~1，负向到正向
  arousal: 仅 emotion 类必填，0~1，情绪强度
- 不要在 content 开头复述事件时间（程序会单独标注）；但正文提到某一天的星期、日期或相对时间必须换算成绝对日期，不能只写「周二」「昨天」「今天」「下周」这类离开上下文就失效的说法；固定周期安排（每周二、每月 1 号）除外
- 类别说明（每类都要逐条列全，不要互相合并）：
  relationship 关系身份、关系里程碑、阶段变化（在一起、分手、复合、见家长、同居等），每次变化单独一条；包括角色与用户、角色与其他角色，必须写清是谁和谁
  emotion 每段有明显情绪变化的经历单独一条，写清因为什么产生什么感受，必须带 valence / arousal；不要只写整体心情
  todo 答应过、约定要做的每件事分别列一条，不要合并；已经完成的标 resolved: true 并指向原待办
  fact 用户或角色的每条稳定事实分别列一条（生日、偏好、习惯、身份信息、口头禅、雷点等）
  event 每件发生过的重要事件分别列一条
  thread 每个未收尾的话题、悬念、约定后续分别列一条；收尾时标 resolved: true 并指向原线索
- 普通寒暄、无信息量的日常不要输出
- 同一件事不要重复输出

输出：`;

/**
 * Default summarization prompt template.
 * Placeholders: {{char}}, {{userName}}, {{earliest}}, {{latest}}, {{events}}, {{existing}}
 * 输出为结构化 JSON 数组；事件时间由程序单独展示，正文只在提到其他日期时写绝对日期。
 * 关系类只记「关系变化事件」，情绪只在强情绪或关系转折时单独成卡。
 */
export const DEFAULT_SUMMARIZATION_PROMPT = `你是一个记忆整理助手。请根据以下事件记录，把值得长期记住的信息整理成若干条结构化记忆。

角色：{{char}}
用户称呼：{{userName}}
时间跨度：{{earliest}} 至 {{latest}}

事件记录（每条前面的 [数字] 是事件序号）：
{{events}}

已有记忆（含当前未完成的待办和线索；若本批事件让其中某条完成，把它填进 supersedes；若新记忆取代其中一条，也填写它的 id；没有就填 null）：
{{existing}}

要求：
- 只输出 JSON 数组，不要输出解释、标题或代码块标记
- 没有值得记住的内容输出 []
- 逐条罗列，不要概括：每类有几条值得记的就写几条，不要只挑最重要的一条，也不要把多件事合并成一条
- 一条记忆只写一件具体的事：事实有 3 条就输出 3 条 fact，待办有 2 条就输出 2 条 todo，事件有几件就输出几条 event
- 内容要具体：写清谁做了什么、结果如何、承诺或约定的具体内容、对方的偏好细节，不要写空泛评价
- 最多 40 条
- 统一用「{{char}}」指代角色、「{{userName}}」指代用户；事件里出现的其他角色用他们自己的名字
- relationship 只写「关系变化事件」：身份或关系真正改变的那一件事（在一起、分手、复合、见家长、同居、订婚、结婚等），写清是谁和谁、变成了什么关系；不要写「目前处于××阶段」这类现状描述，关系现状由角色档案里的关系更新维护
- 检查「已有记忆」里的待办和线索：本批事件表明已经完成或收尾的，输出一条对应的 todo / thread，标 resolved: true，并用 supersedes 填它的 id；没有变化的待办不要重复输出
- 关系里程碑（初吻、第一次亲密、表白、在一起、交往纪念日、见家长、同居、订婚、结婚等）的 relationship 记忆，内容要写清具体事件，并把 anchor 设为 true；其他类别不要设 anchor
- 情绪只在两种情况下单独出卡：情绪强烈（arousal ≥ 0.7，或情绪值走到极端）；这段情绪让关系发生转折。其余情绪不要单独成卡，写进对应 event 卡的 valence / arousal / descriptors
- 每条字段：
  category: relationship | emotion | todo | fact | event | thread
  content: 第三人称中文，20-80字，只写一件具体的事；不要复述本条事件的时间（卡片会单独显示），也不要用「今天」「昨天」开头；正文提到其他日期或星期（约定、纪念日、几天后的安排等）时必须写成绝对日期，例如「2026-11-25（周二）」，不要只写「周二」「上周」；「当天」「前一天」「两天后」这类以本条事件时间为基准的说法可以用；固定周期安排（每周二）可保留
  importance: 0~1 的数字
  confidence: 0~1 的数字
  descriptors: 2-5 个关键词组成的数组
  eventIndexes: 支持这条记忆的事件序号数组，例如 [3,4]
  supersedes: 被取代或被完成的已有记忆 id（必须是上面列出的 id），没有则 null
  resolved: todo / thread 已经完成或收尾时为 true，否则省略
  anchor: 仅 relationship 的关系里程碑为 true，其余省略
  valence: emotion 与 event 可填，-1~1，负向到正向
  arousal: emotion 与 event 可填，0~1，情绪强度
- 本条事件时间由程序单独标注，不要在 content 里重复或写成开头日期；但正文提到另一天、另一周或相对时间时必须写成绝对日期，不能只写「周二」「昨天」「今天」「下周」；「当天」「前一天」「两天后」这类以本条事件时间为基准的相对说法可以用；固定周期安排（每周二、每月 1 号）除外
- 类别说明（每类都要逐条列全，不要互相合并）：
  relationship 只写关系发生变化的那件事，每次变化单独一条；包括角色与用户、角色与其他角色，必须写清是谁和谁、变成了什么关系
  emotion 仅限强情绪或关系转折，写清因为什么产生什么感受，必须带 valence / arousal；普通情绪写进对应 event 卡，不要单独成卡
  todo 答应过、约定要做的每件事分别列一条，不要合并；已经完成的标 resolved: true 并指向原待办
  fact 用户或角色的每条稳定事实分别列一条（生日、偏好、习惯、身份信息、口头禅、雷点等）
  event 每件发生过的重要事件分别列一条；当时的情绪用 valence / arousal / descriptors 附在这条事件上
  thread 每个未收尾的话题、悬念、约定后续分别列一条；收尾时标 resolved: true 并指向原线索
- 普通寒暄、无信息量的日常不要输出
- 同一件事不要重复输出

输出：`;

/** 上一版（关系写当前阶段、情绪每次单独成卡）默认 prompt，仅用于识别并静默升级。 */
export const LEGACY_DEFAULT_SUMMARIZATION_PROMPT_V10 = `你是一个记忆整理助手。请根据以下事件记录，把值得长期记住的信息整理成若干条结构化记忆。

角色：{{char}}
用户称呼：{{userName}}
时间跨度：{{earliest}} 至 {{latest}}

事件记录（每条前面的 [数字] 是事件序号）：
{{events}}

已有记忆（含当前未完成的待办和线索；若本批事件让其中某条完成，把它填进 supersedes；若新记忆取代其中一条，也填写它的 id；没有就填 null）：
{{existing}}

要求：
- 只输出 JSON 数组，不要输出解释、标题或代码块标记
- 没有值得记住的内容输出 []
- 逐条罗列，不要概括：六个类别分别检查，每类有几条值得记的就写几条，不要只挑最重要的一条，也不要把多件事合并成一条
- 一条记忆只写一件具体的事：事实有 3 条就输出 3 条 fact，待办有 2 条就输出 2 条 todo，事件有几件就输出几条 event
- 内容要具体：写清谁做了什么、结果如何、承诺或约定的具体内容、对方的偏好细节，不要写空泛评价
- 最多 40 条
- 统一用「{{char}}」指代角色、「{{userName}}」指代用户；事件里出现的其他角色用他们自己的名字
- relationship 记忆既可以写角色与用户的关系，也可以写角色与其他角色的关系，必须写清是谁和谁；不要总结与角色无关的人际关系
- 检查「已有记忆」里的待办和线索：本批事件表明已经完成或收尾的，输出一条对应的 todo / thread，标 resolved: true，并用 supersedes 填它的 id；没有变化的待办不要重复输出
- 关系里程碑（初吻、第一次亲密、表白、在一起、交往纪念日、见家长、同居、订婚、结婚等）的 relationship 记忆，内容要写清具体事件，并把 anchor 设为 true；其他类别不要设 anchor
- 每条字段：
  category: relationship | emotion | todo | fact | event | thread
  content: 第三人称中文，20-80字，只写一件具体的事；不要复述本条事件的时间（卡片会单独显示），也不要用「今天」「昨天」开头；正文提到其他日期或星期（约定、纪念日、几天后的安排等）时必须写成绝对日期，例如「2026-11-25（周二）」，不要只写「周二」「上周」；「当天」「前一天」「两天后」这类以本条事件时间为基准的说法可以用；固定周期安排（每周二）可保留
  importance: 0~1 的数字
  confidence: 0~1 的数字
  descriptors: 2-5 个关键词组成的数组
  eventIndexes: 支持这条记忆的事件序号数组，例如 [3,4]
  supersedes: 被取代或被完成的已有记忆 id（必须是上面列出的 id），没有则 null
  resolved: todo / thread 已经完成或收尾时为 true，否则省略
  anchor: 仅 relationship 的关系里程碑为 true，其余省略
  valence: 仅 emotion 类必填，-1~1，负向到正向
  arousal: 仅 emotion 类必填，0~1，情绪强度
- 本条事件时间由程序单独标注，不要在 content 里重复或写成开头日期；但正文提到另一天、另一周或相对时间时必须写成绝对日期，不能只写「周二」「昨天」「今天」「下周」；「当天」「前一天」「两天后」这类以本条事件时间为基准的相对说法可以用；固定周期安排（每周二、每月 1 号）除外
- 类别说明（每类都要逐条列全，不要互相合并）：
  relationship 关系身份、关系里程碑、阶段变化（在一起、分手、复合、见家长、同居等），每次变化单独一条；包括角色与用户、角色与其他角色，必须写清是谁和谁
  emotion 每段有明显情绪变化的经历单独一条，写清因为什么产生什么感受，必须带 valence / arousal；不要只写整体心情
  todo 答应过、约定要做的每件事分别列一条，不要合并；已经完成的标 resolved: true 并指向原待办
  fact 用户或角色的每条稳定事实分别列一条（生日、偏好、习惯、身份信息、口头禅、雷点等）
  event 每件发生过的重要事件分别列一条
  thread 每个未收尾的话题、悬念、约定后续分别列一条；收尾时标 resolved: true 并指向原线索
- 普通寒暄、无信息量的日常不要输出
- 同一件事不要重复输出

输出：`;

/** 上一版（锚点允许 fact 稳定事实）默认 prompt，仅用于识别并静默升级。 */
export const LEGACY_DEFAULT_SUMMARIZATION_PROMPT_V7 = `你是一个记忆整理助手。请根据以下事件记录，把值得长期记住的信息整理成若干条结构化记忆。

角色：{{char}}
用户称呼：{{userName}}
时间跨度：{{earliest}} 至 {{latest}}

事件记录（每条前面的 [数字] 是事件序号）：
{{events}}

已有记忆（含当前未完成的待办和线索；若本批事件让其中某条完成，把它填进 supersedes；若新记忆取代其中一条，也填写它的 id；没有就填 null）：
{{existing}}

要求：
- 只输出 JSON 数组，不要输出解释、标题或代码块标记
- 没有值得记住的内容输出 []
- 逐条罗列，不要概括：六个类别分别检查，每类有几条值得记的就写几条，不要只挑最重要的一条，也不要把多件事合并成一条
- 一条记忆只写一件具体的事：事实有 3 条就输出 3 条 fact，待办有 2 条就输出 2 条 todo，事件有几件就输出几条 event
- 内容要具体：写清谁做了什么、结果如何、承诺或约定的具体内容、对方的偏好细节，不要写空泛评价
- 最多 40 条
- 统一用「{{char}}」指代角色、「{{userName}}」指代用户；事件里出现的其他角色用他们自己的名字
- relationship 记忆既可以写角色与用户的关系，也可以写角色与其他角色的关系，必须写清是谁和谁；不要总结与角色无关的人际关系
- 检查「已有记忆」里的待办和线索：本批事件表明已经完成或收尾的，输出一条对应的 todo / thread，标 resolved: true，并用 supersedes 填它的 id；没有变化的待办不要重复输出
- 关系里程碑（初吻、第一次亲密、表白、在一起、交往纪念日、见家长、同居、订婚、结婚等）或必须永远记住的稳定事实，内容要写清具体事件，并把 anchor 设为 true
- 每条字段：
  category: relationship | emotion | todo | fact | event | thread
  content: 第三人称中文，20-80字，只写一件具体的事，不要写日期时间
  importance: 0~1 的数字
  confidence: 0~1 的数字
  descriptors: 2-5 个关键词组成的数组
  eventIndexes: 支持这条记忆的事件序号数组，例如 [3,4]
  supersedes: 被取代或被完成的已有记忆 id（必须是上面列出的 id），没有则 null
  resolved: todo / thread 已经完成或收尾时为 true，否则省略
  anchor: 仅关系里程碑或必须永远记住的稳定事实为 true，其余省略
  valence: 仅 emotion 类必填，-1~1，负向到正向
  arousal: 仅 emotion 类必填，0~1，情绪强度
- 不要输出日期或时间，时间由程序处理
- 类别说明（每类都要逐条列全，不要互相合并）：
  relationship 关系身份、关系里程碑、阶段变化（在一起、分手、复合、见家长、同居等），每次变化单独一条；包括角色与用户、角色与其他角色，必须写清是谁和谁
  emotion 每段有明显情绪变化的经历单独一条，写清因为什么产生什么感受，必须带 valence / arousal；不要只写整体心情
  todo 答应过、约定要做的每件事分别列一条，不要合并；已经完成的标 resolved: true 并指向原待办
  fact 用户或角色的每条稳定事实分别列一条（生日、偏好、习惯、身份信息、口头禅、雷点等）
  event 每件发生过的重要事件分别列一条
  thread 每个未收尾的话题、悬念、约定后续分别列一条；收尾时标 resolved: true 并指向原线索
- 普通寒暄、无信息量的日常不要输出
- 同一件事不要重复输出

输出：`;

/** 上一版（逐条罗列 + 待办闭环，但没有锚点标记）默认 prompt，仅用于识别并静默升级。 */
export const LEGACY_DEFAULT_SUMMARIZATION_PROMPT_V6 = `你是一个记忆整理助手。请根据以下事件记录，把值得长期记住的信息整理成若干条结构化记忆。

角色：{{char}}
用户称呼：{{userName}}
时间跨度：{{earliest}} 至 {{latest}}

事件记录（每条前面的 [数字] 是事件序号）：
{{events}}

已有记忆（含当前未完成的待办和线索；若本批事件让其中某条完成，把它填进 supersedes；若新记忆取代其中一条，也填写它的 id；没有就填 null）：
{{existing}}

要求：
- 只输出 JSON 数组，不要输出解释、标题或代码块标记
- 没有值得记住的内容输出 []
- 逐条罗列，不要概括：六个类别分别检查，每类有几条值得记的就写几条，不要只挑最重要的一条，也不要把多件事合并成一条
- 一条记忆只写一件具体的事：事实有 3 条就输出 3 条 fact，待办有 2 条就输出 2 条 todo，事件有几件就输出几条 event
- 内容要具体：写清谁做了什么、结果如何、承诺或约定的具体内容、对方的偏好细节，不要写空泛评价
- 最多 40 条
- 统一用「{{char}}」指代角色、「{{userName}}」指代用户；事件里出现的其他角色用他们自己的名字
- relationship 记忆既可以写角色与用户的关系，也可以写角色与其他角色的关系，必须写清是谁和谁；不要总结与角色无关的人际关系
- 检查「已有记忆」里的待办和线索：本批事件表明已经完成或收尾的，输出一条对应的 todo / thread，标 resolved: true，并用 supersedes 填它的 id；没有变化的待办不要重复输出
- 每条字段：
  category: relationship | emotion | todo | fact | event | thread
  content: 第三人称中文，20-80字，只写一件具体的事，不要写日期时间
  importance: 0~1 的数字
  confidence: 0~1 的数字
  descriptors: 2-5 个关键词组成的数组
  eventIndexes: 支持这条记忆的事件序号数组，例如 [3,4]
  supersedes: 被取代或被完成的已有记忆 id（必须是上面列出的 id），没有则 null
  resolved: todo / thread 已经完成或收尾时为 true，否则省略
  valence: 仅 emotion 类必填，-1~1，负向到正向
  arousal: 仅 emotion 类必填，0~1，情绪强度
- 不要输出日期或时间，时间由程序处理
- 类别说明（每类都要逐条列全，不要互相合并）：
  relationship 关系身份、关系里程碑、阶段变化（在一起、分手、复合、见家长、同居等），每次变化单独一条；包括角色与用户、角色与其他角色，必须写清是谁和谁
  emotion 每段有明显情绪变化的经历单独一条，写清因为什么产生什么感受，必须带 valence / arousal；不要只写整体心情
  todo 答应过、约定要做的每件事分别列一条，不要合并；已经完成的标 resolved: true 并指向原待办
  fact 用户或角色的每条稳定事实分别列一条（生日、偏好、习惯、身份信息、口头禅、雷点等）
  event 每件发生过的重要事件分别列一条
  thread 每个未收尾的话题、悬念、约定后续分别列一条；收尾时标 resolved: true 并指向原线索
- 普通寒暄、无信息量的日常不要输出
- 同一件事不要重复输出

输出：`;

/** 上一版（逐条罗列、最多 40 条，但没有待办闭环要求）默认 prompt，仅用于识别并静默升级。 */
export const LEGACY_DEFAULT_SUMMARIZATION_PROMPT_V5 = `你是一个记忆整理助手。请根据以下事件记录，把值得长期记住的信息整理成若干条结构化记忆。

角色：{{char}}
用户称呼：{{userName}}
时间跨度：{{earliest}} 至 {{latest}}

事件记录（每条前面的 [数字] 是事件序号）：
{{events}}

已有记忆（若新记忆取代其中一条，填写它的 id；没有就填 null）：
{{existing}}

要求：
- 只输出 JSON 数组，不要输出解释、标题或代码块标记
- 没有值得记住的内容输出 []
- 逐条罗列，不要概括：六个类别分别检查，每类有几条值得记的就写几条，不要只挑最重要的一条，也不要把多件事合并成一条
- 一条记忆只写一件具体的事：事实有 3 条就输出 3 条 fact，待办有 2 条就输出 2 条 todo，事件有几件就输出几条 event
- 内容要具体：写清谁做了什么、结果如何、承诺或约定的具体内容、对方的偏好细节，不要写空泛评价
- 最多 40 条
- 统一用「{{char}}」指代角色、「{{userName}}」指代用户；事件里出现的其他角色用他们自己的名字
- relationship 记忆既可以写角色与用户的关系，也可以写角色与其他角色的关系，必须写清是谁和谁；不要总结与角色无关的人际关系
- 每条字段：
  category: relationship | emotion | todo | fact | event | thread
  content: 第三人称中文，20-80字，只写一件具体的事，不要写日期时间
  importance: 0~1 的数字
  confidence: 0~1 的数字
  descriptors: 2-5 个关键词组成的数组
  eventIndexes: 支持这条记忆的事件序号数组，例如 [3,4]
  supersedes: 被取代的已有记忆 id（必须是上面列出的 id），没有则 null
  resolved: todo / thread 已经完成或收尾时为 true，否则省略
  valence: 仅 emotion 类必填，-1~1，负向到正向
  arousal: 仅 emotion 类必填，0~1，情绪强度
- 不要输出日期或时间，时间由程序处理
- 类别说明（每类都要逐条列全，不要互相合并）：
  relationship 关系身份、关系里程碑、阶段变化（在一起、分手、复合、见家长、同居等），每次变化单独一条；包括角色与用户、角色与其他角色，必须写清是谁和谁
  emotion 每段有明显情绪变化的经历单独一条，写清因为什么产生什么感受，必须带 valence / arousal；不要只写整体心情
  todo 答应过、约定要做的每件事分别列一条，不要合并；已经完成的标 resolved: true
  fact 用户或角色的每条稳定事实分别列一条（生日、偏好、习惯、身份信息、口头禅、雷点等）
  event 每件发生过的重要事件分别列一条
  thread 每个未收尾的话题、悬念、约定后续分别列一条
- 普通寒暄、无信息量的日常不要输出
- 同一件事不要重复输出

输出：`;

/** 上一版（最多 8 条、要求精简）结构化默认 prompt，仅用于识别并静默升级。 */
export const LEGACY_DEFAULT_SUMMARIZATION_PROMPT_V4 = `你是一个记忆整理助手。请根据以下事件记录，把值得长期记住的信息整理成若干条结构化记忆。

角色：{{char}}
用户称呼：{{userName}}
时间跨度：{{earliest}} 至 {{latest}}

事件记录（每条前面的 [数字] 是事件序号）：
{{events}}

已有记忆（若新记忆取代其中一条，填写它的 id；没有就填 null）：
{{existing}}

要求：
- 只输出 JSON 数组，不要输出解释、标题或代码块标记
- 最多 8 条；没有值得记住的内容输出 []
- 统一用「{{char}}」指代角色、「{{userName}}」指代用户；事件里出现的其他角色用他们自己的名字
- relationship 记忆既可以写角色与用户的关系，也可以写角色与其他角色的关系，必须写清是谁和谁；不要总结与角色无关的人际关系
- 每条字段：
  category: relationship | emotion | todo | fact | event | thread
  content: 第三人称中文，20-80字，只写事实，不要写日期时间
  importance: 0~1 的数字
  confidence: 0~1 的数字
  descriptors: 2-5 个关键词组成的数组
  eventIndexes: 支持这条记忆的事件序号数组，例如 [3,4]
  supersedes: 被取代的已有记忆 id（必须是上面列出的 id），没有则 null
  resolved: todo / thread 已经完成或收尾时为 true，否则省略
  valence: 仅 emotion 类必填，-1~1，负向到正向
  arousal: 仅 emotion 类必填，0~1，情绪强度
- 不要输出日期或时间，时间由程序处理
- 类别说明：
  relationship 关系身份、关系里程碑、阶段变化（在一起、分手、复合、见家长、同居等）；包括角色与用户、角色与其他角色，必须写清是谁和谁
  emotion 有明显情绪波动或需要记住的感受，必须带 valence / arousal
  todo 答应过、约定要做、尚未完成的事
  fact 用户或角色的稳定事实（生日、偏好、习惯、身份信息）
  event 发生过的重要事件
  thread 未收尾的话题、悬念、约定后续
- 普通寒暄、无信息量的日常不要输出
- 同一件事不要重复输出

输出：`;


/** 上一版（限制只总结角色与用户）结构化默认 prompt，仅用于识别并静默升级。 */
export const LEGACY_DEFAULT_SUMMARIZATION_PROMPT_V3 = `你是一个记忆整理助手。请根据以下事件记录，把值得长期记住的信息整理成若干条结构化记忆。

角色：{{char}}
用户称呼：{{userName}}
时间跨度：{{earliest}} 至 {{latest}}

事件记录（每条前面的 [数字] 是事件序号）：
{{events}}

已有记忆（若新记忆取代其中一条，填写它的 id；没有就填 null）：
{{existing}}

要求：
- 只输出 JSON 数组，不要输出解释、标题或代码块标记
- 最多 8 条；没有值得记住的内容输出 []
- 统一用「{{char}}」指代角色、「{{userName}}」指代用户；事件里出现的其他称呼或名字不要拿来改写主角
- 事件里出现的其他人物（群成员、NPC）只在必要时作为背景，关系主体不能写成他们
- 每条字段：
  category: relationship | emotion | todo | fact | event | thread
  content: 第三人称中文，20-80字，只写事实，不要写日期时间
  importance: 0~1 的数字
  confidence: 0~1 的数字
  descriptors: 2-5 个关键词组成的数组
  eventIndexes: 支持这条记忆的事件序号数组，例如 [3,4]
  supersedes: 被取代的已有记忆 id（必须是上面列出的 id），没有则 null
  resolved: todo / thread 已经完成或收尾时为 true，否则省略
  valence: 仅 emotion 类必填，-1~1，负向到正向
  arousal: 仅 emotion 类必填，0~1，情绪强度
- 不要输出日期或时间，时间由程序处理
- 类别说明：
  relationship 关系身份、关系里程碑、阶段变化（在一起、分手、复合、见家长、同居等）
  emotion 有明显情绪波动或需要记住的感受，必须带 valence / arousal
  todo 答应过、约定要做、尚未完成的事
  fact 用户或角色的稳定事实（生日、偏好、习惯、身份信息）
  event 发生过的重要事件
  thread 未收尾的话题、悬念、约定后续
- 普通寒暄、无信息量的日常不要输出
- 同一件事不要重复输出

输出：`;

/** 上一版（无用户称呼）结构化默认 prompt，仅用于识别并静默升级。 */
export const LEGACY_DEFAULT_SUMMARIZATION_PROMPT_V2 = `你是一个记忆整理助手。请根据以下事件记录，把值得长期记住的信息整理成若干条结构化记忆。

角色：{{char}}
时间跨度：{{earliest}} 至 {{latest}}

事件记录（每条前面的 [数字] 是事件序号）：
{{events}}

已有记忆（若新记忆取代其中一条，填写它的 id；没有就填 null）：
{{existing}}

要求：
- 只输出 JSON 数组，不要输出解释、标题或代码块标记
- 最多 8 条；没有值得记住的内容输出 []
- 每条字段：
  category: relationship | emotion | todo | fact | event | thread
  content: 第三人称中文，20-80字，只写事实，不要写日期时间
  importance: 0~1 的数字
  confidence: 0~1 的数字
  descriptors: 2-5 个关键词组成的数组
  eventIndexes: 支持这条记忆的事件序号数组，例如 [3,4]
  supersedes: 被取代的已有记忆 id（必须是上面列出的 id），没有则 null
  resolved: todo / thread 已经完成或收尾时为 true，否则省略
  valence: 仅 emotion 类必填，-1~1，负向到正向
  arousal: 仅 emotion 类必填，0~1，情绪强度
- 不要输出日期或时间，时间由程序处理
- 类别说明：
  relationship 关系身份、关系里程碑、阶段变化（在一起、分手、复合、见家长、同居等）
  emotion 有明显情绪波动或需要记住的感受，必须带 valence / arousal
  todo 答应过、约定要做、尚未完成的事
  fact 用户或角色的稳定事实（生日、偏好、习惯、身份信息）
  event 发生过的重要事件
  thread 未收尾的话题、悬念、约定后续
- 普通寒暄、无信息量的日常不要输出
- 同一件事不要重复输出

输出：`;

/**
 * 旧版自由文本默认 prompt。
 * 仅用于识别「用户曾恢复过旧默认值」的配置，加载时静默升级到新结构化默认值。
 */
export const LEGACY_DEFAULT_SUMMARIZATION_PROMPT = `你是一个记忆整理助手。根据以下事件记录，创建一段简洁的事实性总结。

角色：{{char}}
时间跨度：{{earliest}} 至 {{latest}}

事件记录：
{{events}}

要求：
- 用第三人称描述{{char}}和用户之间的互动
- 保留关键事实：提到的名字、做出的承诺、情感变化、关系里程碑
- 保留用户分享的具体信息（生日、偏好、习惯）
- 保留朋友圈等非聊天事件中的关键信息
- 100-200字
- 不要包含格式标记

总结：`;

/** 上一版默认核心档案 prompt（禁止写日期），仅用于识别并静默升级。 */
export const LEGACY_DEFAULT_CORE_MEMORY_PROMPT_V6 = `你是一个核心记忆整理助手。请把「当前核心档案」和「新增记忆」合并成一份更新后的完整核心档案。

角色：{{char}}
用户称呼：{{userName}}
时间跨度：{{earliest}} 至 {{latest}}

角色人设（用于判断角色如何看自己、如何看待用户）：
{{charProfile}}

当前核心档案：
{{currentCore}}

新增记忆（每条带 [类别] 标签；状态为已解决的待办/线索表示已经完成）：
{{events}}

要求：
- 输出一份完整的最新核心档案，而不是增量摘要
- 固定按五节组织，每节一行，不要编号、不要列表符号：
当前关系：...
角色自我认知：...
角色眼中的用户：...
用户稳定事实：...
长期约定与线索：...
- 当前关系只写关系阶段（在一起 / 分手 / 复合 / 订婚 / 结婚 / 离婚）和总体状态；初吻、第一次、纪念日等具体里程碑由锚点单独记录，不要在这里重复
- 角色自我认知写角色如何看待自己：身份、价值感、在关系中的定位、在意的或自卑的点；以人设和记忆中的表现为依据，不要空泛
- 角色眼中的用户写角色对用户的真实看法：印象、信任或警惕、依赖或克制、习惯用的称呼；避免空泛夸赞
- 用户稳定事实保留生日、称呼、重要偏好、习惯、雷点等长期有效信息
- 长期约定与线索只保留仍未完成、未收尾的事项
- 新增记忆里状态为已解决的待办/线索视为已完成：从「长期约定与线索」中移除，不要继续保留
- 合并时保留具体事实细节：谁做了什么、约定的具体内容、用户的偏好与雷点，不要用空泛概括替代
- 新旧信息冲突时，以新增记忆为准
- 忽略普通寒暄、一次性事件、暂时性情绪和不确定推测
- 用第三人称事实性描述，不要输出日期，不要使用 JSON 或格式标记
- 总长 180-320 字

核心档案：`;

/**
 * Default core-memory prompt template: rolling archive.
 * Placeholders: {{char}}, {{userName}}, {{charProfile}}, {{earliest}}, {{latest}}, {{currentCore}}, {{events}}
 * 每次把「旧核心档案 + 新长期记忆」合并成一份更新后的完整档案。
 */
export const DEFAULT_CORE_MEMORY_PROMPT = `你是一个核心记忆整理助手。请把「当前核心档案」和「新增记忆」合并成一份更新后的完整核心档案。

角色：{{char}}
用户称呼：{{userName}}
时间跨度：{{earliest}} 至 {{latest}}

角色人设（用于判断角色如何看自己、如何看待用户）：
{{charProfile}}

当前核心档案：
{{currentCore}}

新增记忆（每条带 [类别] 标签；状态为已解决的待办/线索表示已经完成）：
{{events}}

要求：
- 输出一份完整的最新核心档案，而不是增量摘要
- 固定按五节组织，每节一行，不要编号、不要列表符号：
当前关系：...
角色自我认知：...
角色眼中的用户：...
用户稳定事实：...
长期约定与线索：...
- 当前关系只写一句相处基调（亲近还是克制、最近的缓和或紧张、称呼上的变化）；若角色人设区带有【关系更新】，关系阶段与里程碑一律以它为准，这里不要复述阶段、里程碑和纪念日
- 角色自我认知写角色如何看待自己：身份、价值感、在关系中的定位、在意的或自卑的点；以人设和记忆中的表现为依据，不要空泛
- 角色眼中的用户写角色对用户的真实看法：印象、信任或警惕、依赖或克制、习惯用的称呼；避免空泛夸赞
- 用户稳定事实保留生日、称呼、重要偏好、习惯、雷点等长期有效信息
- 长期约定与线索只保留仍未完成、未收尾的事项
- 新增记忆里状态为已解决的待办/线索视为已完成：从「长期约定与线索」中移除，不要继续保留
- 合并时保留具体事实细节：谁做了什么、约定的具体内容、用户的偏好与雷点，不要用空泛概括替代
- 新旧信息冲突时，以新增记忆为准
- 忽略普通寒暄、一次性事件、暂时性情绪和不确定推测
- 用第三人称事实性描述，不要输出时间戳前缀；涉及某一天的星期、日期或相对时间时必须写成绝对日期（如 2026-11-25），不要只写「周二」「昨天」「今天」；固定周期安排（每周二）可保留星期说法
- 总长 180-320 字

核心档案：`;

/** 上一版（当前关系复述关系阶段与里程碑）核心默认 prompt，仅用于识别并静默升级。 */
export const LEGACY_DEFAULT_CORE_MEMORY_PROMPT_V7 = `你是一个核心记忆整理助手。请把「当前核心档案」和「新增记忆」合并成一份更新后的完整核心档案。

角色：{{char}}
用户称呼：{{userName}}
时间跨度：{{earliest}} 至 {{latest}}

角色人设（用于判断角色如何看自己、如何看待用户）：
{{charProfile}}

当前核心档案：
{{currentCore}}

新增记忆（每条带 [类别] 标签；状态为已解决的待办/线索表示已经完成）：
{{events}}

要求：
- 输出一份完整的最新核心档案，而不是增量摘要
- 固定按五节组织，每节一行，不要编号、不要列表符号：
当前关系：...
角色自我认知：...
角色眼中的用户：...
用户稳定事实：...
长期约定与线索：...
- 当前关系只写关系阶段（在一起 / 分手 / 复合 / 订婚 / 结婚 / 离婚）和总体状态；初吻、第一次、纪念日等具体里程碑由锚点单独记录，不要在这里重复
- 角色自我认知写角色如何看待自己：身份、价值感、在关系中的定位、在意的或自卑的点；以人设和记忆中的表现为依据，不要空泛
- 角色眼中的用户写角色对用户的真实看法：印象、信任或警惕、依赖或克制、习惯用的称呼；避免空泛夸赞
- 用户稳定事实保留生日、称呼、重要偏好、习惯、雷点等长期有效信息
- 长期约定与线索只保留仍未完成、未收尾的事项
- 新增记忆里状态为已解决的待办/线索视为已完成：从「长期约定与线索」中移除，不要继续保留
- 合并时保留具体事实细节：谁做了什么、约定的具体内容、用户的偏好与雷点，不要用空泛概括替代
- 新旧信息冲突时，以新增记忆为准
- 忽略普通寒暄、一次性事件、暂时性情绪和不确定推测
- 用第三人称事实性描述，不要输出时间戳前缀；涉及某一天的星期、日期或相对时间时必须写成绝对日期（如 2026-11-25），不要只写「周二」「昨天」「今天」；固定周期安排（每周二）可保留星期说法
- 总长 180-320 字

核心档案：`;

/** 上一版（当前关系包含重要里程碑，容易与锚点重复）核心默认 prompt，仅用于识别并静默升级。 */
export const LEGACY_DEFAULT_CORE_MEMORY_PROMPT_V5 = `你是一个核心记忆整理助手。请把「当前核心档案」和「新增记忆」合并成一份更新后的完整核心档案。

角色：{{char}}
用户称呼：{{userName}}
时间跨度：{{earliest}} 至 {{latest}}

角色人设（用于判断角色如何看自己、如何看待用户）：
{{charProfile}}

当前核心档案：
{{currentCore}}

新增记忆（每条带 [类别] 标签；状态为已解决的待办/线索表示已经完成）：
{{events}}

要求：
- 输出一份完整的最新核心档案，而不是增量摘要
- 固定按五节组织，每节一行，不要编号、不要列表符号：
当前关系：...
角色自我认知：...
角色眼中的用户：...
用户稳定事实：...
长期约定与线索：...
- 当前关系写清关系阶段（在一起 / 分手 / 复合 / 订婚 / 结婚 / 离婚）、重要里程碑
- 角色自我认知写角色如何看待自己：身份、价值感、在关系中的定位、在意的或自卑的点；以人设和记忆中的表现为依据，不要空泛
- 角色眼中的用户写角色对用户的真实看法：印象、信任或警惕、依赖或克制、习惯用的称呼；避免空泛夸赞
- 用户稳定事实保留生日、称呼、重要偏好、习惯、雷点等长期有效信息
- 长期约定与线索只保留仍未完成、未收尾的事项
- 新增记忆里状态为已解决的待办/线索视为已完成：从「长期约定与线索」中移除，不要继续保留
- 合并时保留具体事实细节：谁做了什么、约定的具体内容、用户的偏好与雷点，不要用空泛概括替代
- 新旧信息冲突时，以新增记忆为准
- 忽略普通寒暄、一次性事件、暂时性情绪和不确定推测
- 用第三人称事实性描述，不要输出日期，不要使用 JSON 或格式标记
- 总长 180-320 字

核心档案：`;

/** 上一版（五节滚动档案，但未说明已解决待办如何处理）核心默认 prompt，仅用于识别并静默升级。 */
export const LEGACY_DEFAULT_CORE_MEMORY_PROMPT_V4 = `你是一个核心记忆整理助手。请把「当前核心档案」和「新增记忆」合并成一份更新后的完整核心档案。

角色：{{char}}
用户称呼：{{userName}}
时间跨度：{{earliest}} 至 {{latest}}

角色人设（用于判断角色如何看自己、如何看待用户）：
{{charProfile}}

当前核心档案：
{{currentCore}}

新增记忆（每条带 [类别] 标签）：
{{events}}

要求：
- 输出一份完整的最新核心档案，而不是增量摘要
- 固定按五节组织，每节一行，不要编号、不要列表符号：
当前关系：...
角色自我认知：...
角色眼中的用户：...
用户稳定事实：...
长期约定与线索：...
- 当前关系写清关系阶段（在一起 / 分手 / 复合 / 订婚 / 结婚 / 离婚）、重要里程碑
- 角色自我认知写角色如何看待自己：身份、价值感、在关系中的定位、在意的或自卑的点；以人设和记忆中的表现为依据，不要空泛
- 角色眼中的用户写角色对用户的真实看法：印象、信任或警惕、依赖或克制、习惯用的称呼；避免空泛夸赞
- 用户稳定事实保留生日、称呼、重要偏好、习惯、雷点等长期有效信息
- 长期约定与线索保留尚未完成的承诺、约定和未收尾的话题
- 新旧信息冲突时，以新增记忆为准
- 忽略普通寒暄、一次性事件、暂时性情绪和不确定推测
- 用第三人称事实性描述，不要输出日期，不要使用 JSON 或格式标记
- 总长 180-320 字

核心档案：`;

/** 上一版（三节滚动档案）核心默认 prompt，仅用于识别并静默升级已保存的旧默认值。 */
export const LEGACY_DEFAULT_CORE_MEMORY_PROMPT_V3 = `你是一个核心记忆整理助手。请把「当前核心档案」和「新增长期记忆」合并成一份更新后的完整核心档案。

角色：{{char}}
时间跨度：{{earliest}} 至 {{latest}}

当前核心档案：
{{currentCore}}

新增长期记忆（每条带 [类别] 标签）：
{{events}}

要求：
- 输出一份完整的最新核心档案，而不是增量摘要
- 固定按三节组织，每节一行，不要编号、不要列表符号：
当前关系：...
用户稳定事实：...
长期约定与线索：...
- 当前关系写清关系阶段（在一起 / 分手 / 复合 / 订婚 / 结婚 / 离婚）、重要里程碑
- 用户稳定事实保留生日、称呼、重要偏好、习惯、雷点等长期有效信息
- 长期约定与线索保留尚未完成的承诺、约定和未收尾的话题
- 新旧信息冲突时，以新增长期记忆为准
- 忽略普通寒暄、一次性事件、暂时性情绪和不确定推测
- 用第三人称事实性描述，不要输出日期，不要使用 JSON 或格式标记
- 总长 120-260 字

核心档案：`;

/** 上一版（增量摘要）核心记忆默认 prompt，仅用于识别并静默升级。 */
export const LEGACY_DEFAULT_CORE_MEMORY_PROMPT_V2 = `你是一个核心记忆整理助手。请根据以下长期记忆记录，为{{char}}整理一段“核心记忆”档案。

角色：{{char}}
时间跨度：{{earliest}} 至 {{latest}}

长期记忆记录（每条带 [类别] 标签）：
{{events}}

要求：
- 只保留最稳定、最影响关系判断的信息
- 优先写清当前关系阶段：在一起 / 分手 / 复合 / 订婚 / 结婚 / 离婚等
- 保留明确的长期关系身份（恋人、前任、配偶）与关系里程碑（同居、见家长、共同养宠物等）
- 保留长期有效的承诺、约定和重要纪念日信息
- 保留用户的关键稳定事实（生日、重要偏好、习惯、身份信息）
- 忽略普通寒暄、一次性事件、暂时性情绪和不确定推测
- 用第三人称事实性描述，不要输出日期，不要使用 JSON、列表符号、标题或格式标记
- 80-180字

核心记忆：`;

/** 旧版核心记忆默认 prompt，仅用于识别并静默升级已保存的旧默认值。 */
export const LEGACY_DEFAULT_CORE_MEMORY_PROMPT = `你是一个核心记忆整理助手。请根据以下长期记忆记录，为{{char}}整理一段“核心记忆”总结。

角色：{{char}}
时间跨度：{{earliest}} 至 {{latest}}

长期记忆记录：
{{events}}

要求：
- 突出最关键、最稳定、最影响关系判断的事实
- 确认在一起 / 确认分手 / 复合
- 订婚 / 结婚 / 离婚
- 恋爱周年、结婚纪念日、在一起多久
- 明确的长期关系身份（如恋人、前任、配偶）
- 共同生活的重要里程碑（如同居、见家长、共同养宠物）
- 普通日常聊天
- 一般情绪波动
- 暂时性的矛盾或暧昧
- 普通偏好信息
- 任何不确定、推测性的内容
- 用第三人称，事实性描述
- 80-180字
- 不要使用 JSON、列表符号、标题或格式标记

核心记忆总结：`;

export const DEFAULT_MEMORY_CONFIG: MemoryConfig = {
    autoSummarizeEnabled: true,
    autoBuildCoreEnabled: true,
    vectorRecallEnabled: true,
    maxLongTermEntries: 500,
    summarizationIntervalDays: 1,
    summarizationDayCutoffHour: 5,
    coreSummarizationInterval: 5,
    offlineMemoryMode: "summary",
    offlineMemoryRawTurns: 5,
    shortTermTokenBudget: 100000,
    coreMemoryTokenBudget: 100000,
    longTermTokenBudget: 100000,
    summarizationPrompt: DEFAULT_SUMMARIZATION_PROMPT,
    coreMemoryPrompt: DEFAULT_CORE_MEMORY_PROMPT,
    vnSummaryPrompt: "",
    shortTermAllowedSources: {
        chat: true,
        group_chat: true,
        moments: true,
        checkphone: true,
        diary: true,
        xiaohongshu: true,
        interview_magazine: true,
        cocreate: true,
        game: true,
        story: true,
        vn: true,
        adventure: true,
        custom_app: true,
        facing: true,
    },
};
