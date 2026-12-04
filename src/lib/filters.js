import { isToday, isOverdue, startOfDay } from './format'

export const VIEWS = [
  { key: 'all', label: '全部事项' },
  { key: 'today', label: '今天' },
  { key: 'week', label: '本周' },
  { key: 'overdue', label: '逾期' },
  { key: 'nodue', label: '无截止' },
  { key: 'done', label: '已完成' },
  { key: 'archive', label: '归档' },
  { key: 'trash', label: '回收站' }
]

const PRIORITY_RANK = { P0: 0, P1: 1, P2: 2, P3: 3 }
const ACTIVE_VIEWS = ['all', 'today', 'week', 'overdue', 'nodue']

/**
 * 结算类视图：已完成 / 归档。
 *
 * 这两个视图里条目都是「历史」，排序与时间范围筛选都改用完成时间；
 * 其余视图以未完成事项为主，沿用用户选的排序键。
 */
export function isSettledView(view) {
  return view === 'done' || view === 'archive'
}

/**
 * 结算类条目（已完成 / 归档）的时间基准。
 *
 * 兜底链必须在「排序」与「时间范围筛选」里共用同一份实现，否则会出现
 * 「看得见但排不对」或「排得对却看不见」的割裂：
 *   已完成 → completedAt
 *   跳过 / 归档的 → 只有 archivedAt
 *   极端情况（历史脏数据两个都没有）→ updatedAt
 *
 * @param {object} memo
 * @returns {number|null} 毫秒时间戳；无法解析时返回 null（由调用方决定落位）
 */
export function settledTime(memo) {
  const raw = memo.completedAt || memo.archivedAt || memo.updatedAt || null
  if (!raw) return null
  const time = new Date(raw).getTime()
  return Number.isNaN(time) ? null : time
}

/** 已完成 / 归档视图的时间范围选项。0 = 全部（不做时间过滤）。 */
export const DONE_WITHIN_OPTIONS = [
  { value: 7, label: '近 7 天' },
  { value: 30, label: '近 30 天' },
  { value: 90, label: '近 90 天' },
  { value: 0, label: '全部' }
]

/** 默认时间范围：近 7 天（用户决策）。 */
export const DONE_WITHIN_DEFAULT = 7

/**
 * 时间窗口起点（毫秒）。`doneWithin <= 0` = 全部，返回 null 表示不设窗口。
 */
function windowStartOf(doneWithin) {
  return doneWithin > 0 ? Date.now() - doneWithin * 86400000 : null
}

/**
 * 条目是否落在时间窗口内。
 *
 * 「列表筛选 / 视图计数 / 排序」三处必须共用这一份判定，否则迟早漂移成
 * 「侧栏显示 20、列表只有 15」这种对不上的情况。
 *
 * 规则：
 *   · 未完成条目永远为 true —— 窗口描述的是「已经结束的事」的时间轴
 *   · 已完成 / 归档取 settledTime（completedAt → archivedAt → updatedAt）
 *   · 时间缺失视为落在窗口外：宁可少算，也不虚报
 */
function withinWindow(memo, withinStart) {
  if (withinStart === null) return true
  if (memo.status !== 'done' && memo.status !== 'archived') return true
  const time = settledTime(memo)
  return time !== null && time >= withinStart
}

export function matchView(memo, view) {
  switch (view) {
    case 'today':
      return Boolean(memo.dueAt) && isToday(memo.dueAt)
    case 'week': {
      if (!memo.dueAt) return false
      const due = new Date(memo.dueAt).getTime()
      const from = startOfDay(new Date()).getTime()
      return due >= from && due < from + 7 * 86400000
    }
    case 'overdue':
      return isOverdue(memo)
    case 'nodue':
      return !memo.dueAt
    case 'done':
      return memo.status === 'done'
    case 'archive':
      return memo.status === 'archived'
    case 'trash':
      return Boolean(memo.deletedAt)
    default:
      return true
  }
}

/**
 * 侧边栏 / 视图计数。
 *
 * @param {object[]} memos 全量事项
 * @param {string} view 视图键
 * @param {{doneWithin?: number}} [options] 时间窗口（单位：天，0 = 全部）。
 *   只在结算类视图（done / archive）下有意义，由调用方决定是否传入；
 *   默认 0 = 不带窗口，保持既有调用点的行为不变。
 * @returns {number}
 */
export function countView(memos, view, options = {}) {
  // 回收站里的条目恰恰带 deletedAt，不能套用其余视图的 `!m.deletedAt` 过滤，
  // 否则列表能看到条目、侧边栏却永远显示 0。与 filterMemos 的 trash 分支保持同一语义。
  // 回收站的时间轴是「删除时间」，与完成时间窗口无关，因此这里不参与窗口过滤。
  if (view === 'trash') {
    return memos.filter((m) => Boolean(m.deletedAt)).length
  }
  const withinStart = windowStartOf(options.doneWithin ?? 0)
  // 先套用同一份窗口判定，再按视图计数 —— 与 filterMemos 的链路一致
  const scoped = withinStart === null ? memos : memos.filter((m) => withinWindow(m, withinStart))
  if (ACTIVE_VIEWS.includes(view)) {
    return scoped.filter((m) => !m.deletedAt && m.status === 'open' && matchView(m, view)).length
  }
  return scoped.filter((m) => !m.deletedAt && matchView(m, view)).length
}

export function filterMemos(memos, state) {
  const {
    view = 'all',
    tag = null,
    q = '',
    types = [],
    priorities = [],
    showDone = false,
    doneWithin = 0
  } = state
  const keyword = q.trim().toLowerCase()
  // doneWithin 用「滚动窗口」而不是自然日：用户刚完成的事项在任何窗口下都必须在内，
  // 自然日窗口在午夜前后会出现「刚完成却被近 7 天过滤掉」的诡异情况。
  const withinStart = windowStartOf(doneWithin)

  return memos.filter((memo) => {
    if (view === 'trash') {
      if (!memo.deletedAt) return false
    } else if (memo.deletedAt) {
      return false
    }

    if (!matchView(memo, view)) return false
    if (tag && !(memo.tags || []).includes(tag)) return false
    if (types.length && !types.includes(memo.type)) return false
    if (priorities.length && !priorities.includes(memo.priority)) return false
    if (ACTIVE_VIEWS.includes(view) && !showDone && memo.status !== 'open') return false

    // 时间范围只作用于已完成 / 归档条目，未完成事项永远不受影响
    // （否则「近 7 天」会把还没做的事项一起吞掉，用户会以为数据丢了）。
    // 判定走 withinWindow()，与 countView 共用同一份实现。
    if (!withinWindow(memo, withinStart)) return false

    if (keyword) {
      const hay = `${memo.title} ${memo.note || ''} ${(memo.tags || []).join(' ')} ${memo.type}`.toLowerCase()
      if (!hay.includes(keyword)) return false
    }
    return true
  })
}

export function sortMemos(list, sort = 'priority') {
  const dueValue = (memo) => (memo.dueAt ? new Date(memo.dueAt).getTime() : Number.MAX_SAFE_INTEGER)
  const items = [...list]
  items.sort((a, b) => {
    // 「按完成时间」是结算类条目的专用键，它描述一条历史时间线。
    // 置顶表达的是「接下来先做什么」的意图，混进时间线会让顺序出现断点，
    // 因此该键下完全不看 pinned（已完成 / 归档组忽略置顶 —— 用户决策 5）。
    if (sort === 'completed') {
      const av = settledTime(a)
      const bv = settledTime(b)
      // 时间缺失一律沉底，且不参与相减，避免 null 变成 0 或 NaN 把顺序搅乱
      if (av === null && bv === null) return new Date(b.createdAt) - new Date(a.createdAt)
      if (av === null) return 1
      if (bv === null) return -1
      if (av !== bv) return bv - av
      return new Date(b.createdAt) - new Date(a.createdAt)
    }
    if (a.pinned !== b.pinned) return a.pinned ? -1 : 1
    if (sort === 'created') return new Date(b.createdAt) - new Date(a.createdAt)
    if (sort === 'updated') return new Date(b.updatedAt) - new Date(a.updatedAt)
    if (sort === 'due') {
      const diff = dueValue(a) - dueValue(b)
      if (diff !== 0) return diff
      return PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority]
    }
    const rank = PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority]
    if (rank !== 0) return rank
    const diff = dueValue(a) - dueValue(b)
    if (diff !== 0) return diff
    return new Date(b.createdAt) - new Date(a.createdAt)
  })
  return items
}

export function groupMemos(list, view) {
  if (view === 'done' || view === 'archive' || view === 'trash') {
    return [{ key: 'flat', label: '', items: list }]
  }
  const groups = [
    { key: 'open', label: '未完成', items: [] },
    { key: 'done', label: '已完成', items: [] },
    { key: 'archived', label: '归档', items: [] }
  ]
  for (const memo of list) {
    const group = groups.find((g) => g.key === memo.status) || groups[0]
    group.items.push(memo)
  }
  return groups.filter((g) => g.items.length > 0)
}

/**
 * 分组后逐组重新排序：排序键跟随「分组语义」，而不是全局共用同一个 sort。
 *
 * 这样「已完成按完成时间排」在 done 视图、归档视图、以及「全部 / 今天 / 本周 + 含已完成」
 * 里表现完全一致 —— 同一条已完成事项不会在不同视图里换位置。
 *
 * @param {{key:string,label:string,items:object[]}[]} groups groupMemos 的输出
 * @param {string} view 当前视图（决定 flat 组的语义）
 * @param {string} sort 用户选的排序键（只作用于未完成组）
 */
export function sortGroups(groups, view, sort = 'priority') {
  return groups.map((group) => {
    if (group.key === 'open') return { ...group, items: sortMemos(group.items, sort) }
    if (group.key === 'done' || group.key === 'archived') {
      return { ...group, items: sortMemos(group.items, 'completed') }
    }
    // flat：done / archive 视图就是一条完成时间线；回收站保持原有顺序（删除时间与完成时间无关）
    if (view === 'done' || view === 'archive') {
      return { ...group, items: sortMemos(group.items, 'completed') }
    }
    return group
  })
}

export function collectTags(memos) {
  const map = new Map()
  for (const memo of memos) {
    if (memo.deletedAt) continue
    for (const tag of memo.tags || []) {
      map.set(tag, (map.get(tag) || 0) + 1)
    }
  }
  return Array.from(map.entries())
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name))
}

export function computeStats(memos) {
  const active = memos.filter((m) => !m.deletedAt)
  const open = active.filter((m) => m.status === 'open')
  const done = active.filter((m) => m.status === 'done')
  const archived = active.filter((m) => m.status === 'archived')
  const settled = open.length + done.length
  return {
    open: open.length,
    doing: open.filter((m) => m.isDoing).length,
    todayDue: open.filter((m) => m.dueAt && isToday(m.dueAt)).length,
    overdue: active.filter((m) => isOverdue(m)).length,
    done: done.length,
    archived: archived.length,
    // 跳过不计入完成率分母（rate 仍是 open + done），单独统计便于归档卡片展示
    skipped: active.filter((m) => m.skippedAt).length,
    total: active.length,
    rate: settled ? Math.round((done.length / settled) * 100) : 0
  }
}
