import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import Sidebar from './components/Sidebar'
import StatsBar from './components/StatsBar'
import QuickAdd from './components/QuickAdd'
import FilterBar from './components/FilterBar'
import MemoList from './components/MemoList'
import MemoDrawer from './components/MemoDrawer'
import NotesView from './components/NotesView'
import ConfirmDialog from './components/ConfirmDialog'
import RepeatDialog from './components/RepeatDialog'
import Icon from './components/Icon'
import { localDateKey } from './lib/repeat'
import { api } from './lib/api'
import { useMemos } from './hooks/useMemos'
import {
  DONE_WITHIN_DEFAULT,
  DONE_WITHIN_OPTIONS,
  VIEWS,
  collectTags,
  computeStats,
  countView,
  filterMemos,
  groupMemos,
  isSettledView,
  sortGroups,
  sortMemos
} from './lib/filters'

function emptyFor(view, tag, q, doneWithin) {
  if (q) return { title: '没有匹配的事项', sub: '换个关键词，或者清除筛选条件再试' }
  if (tag) return { title: `#${tag} 下暂无事项`, sub: '在事项详情里添加这个标签即可归入' }
  switch (view) {
    case 'today':
      return { title: '今天没有到期事项', sub: '可以往前推进几条待办，或者安排点新任务' }
    case 'week':
      return { title: '本周暂无安排', sub: '给重要事项设个截止时间，会出现在这里' }
    case 'overdue':
      return { title: '没有逾期事项', sub: '节奏保持得不错' }
    case 'nodue':
      return { title: '所有事项都设了截止时间', sub: '空档也可以用来处理临时插入的任务' }
    case 'done':
      // 时间范围把结果清空时，必须说清是"没有"还是"被筛掉了"，否则用户会以为数据丢了
      return doneWithin > 0
        ? { title: `近 ${doneWithin} 天没有已完成的事项`, sub: '把「完成时间」改成「全部」即可看到更早的记录' }
        : { title: '还没有已完成的事项', sub: '完成一条就会出现在这里' }
    case 'archive':
      return doneWithin > 0
        ? { title: `近 ${doneWithin} 天没有归档的事项`, sub: '把「完成时间」改成「全部」即可看到更早的记录' }
        : { title: '还没有归档的事项', sub: '做完不想留在列表里的事项，归档后仍可查' }
    case 'trash':
      return { title: '回收站是空的', sub: '删除的事项会先放到这里，随时可以恢复' }
    default:
      return { title: '还没有任何事项', sub: '在上方输入框敲一条，回车即存' }
  }
}

export default function App() {
  const [view, setView] = useState('all')
  const [tag, setTag] = useState(null)
  const [q, setQ] = useState('')
  const [types, setTypes] = useState([])
  const [priorities, setPriorities] = useState([])
  const [showDone, setShowDone] = useState(false)
  const [sort, setSort] = useState('priority')
  /**
   * 已完成 / 归档的时间范围筛选（单位：天，0 = 全部），默认近 7 天。
   *
   * 只在 done / archive 视图生效（见下面 filterMemos 的传参），切走视图不影响其它视图 ——
   * 与用户决策 4 的「切换视图到 done/archive 时默认近 7 天，切走时不影响其他视图」对齐。
   * 用户在同一会话里改过的值会保留：反复进出视图时把选择重置回 7 天，比"记住我的选择"更烦人。
   */
  const [doneWithin, setDoneWithin] = useState(DONE_WITHIN_DEFAULT)
  const [selectedId, setSelectedId] = useState(null)
  const [toast, setToast] = useState(null)
  const [confirmState, setConfirmState] = useState(null)
  const [desktopAlive, setDesktopAlive] = useState(false)
  const [noteCount, setNoteCount] = useState(0)
  const [requireReason, setRequireReason] = useState(false)
  const [rules, setRules] = useState([])
  const [ruleDialog, setRuleDialog] = useState(null)
  const [healthInfo, setHealthInfo] = useState(null)
  const [refreshing, setRefreshing] = useState(false)
  const [theme, setTheme] = useState(() => {
    const saved = localStorage.getItem('memo-theme')
    if (saved === 'light' || saved === 'dark') return saved
    return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
  })

  const searchRef = useRef(null)
  const quickRef = useRef(null)
  const fileRef = useRef(null)
  const toastTimer = useRef(null)
  const deepLinkDone = useRef(false)
  const dayRef = useRef(localDateKey(new Date()))
  const drawerOpenRef = useRef(false)
  const pendingDayReload = useRef(false)

  const notify = useCallback((msg, tone = 'info') => {
    setToast({ msg, tone })
    clearTimeout(toastTimer.current)
    toastTimer.current = setTimeout(() => setToast(null), 2400)
  }, [])

  const askConfirm = useCallback((options) => {
    return new Promise((resolve) => {
      setConfirmState({
        ...options,
        onCancel: () => {
          setConfirmState(null)
          resolve(false)
        },
        onConfirm: () => {
          setConfirmState(null)
          resolve(true)
        }
      })
    })
  }, [])

  const {
    memos,
    ready,
    create,
    update,
    archive,
    remove,
    restore,
    purge,
    emptyTrash,
    importJson,
    reload
  } = useMemos((message) => notify(message, 'danger'))

  // 提前声明：下方的跨天 effect 依赖数组会用到它（否则触发 TDZ）
  const selectedMemo = selectedId ? memos.find((m) => m.id === selectedId) || null : null

  useEffect(() => {
    document.documentElement.dataset.theme = theme
    localStorage.setItem('memo-theme', theme)
    // 桌面端：把主题同步给 Electron 外壳，让原生菜单栏一起变暗。
    // 网页模式下 window.memoDesktop 不存在，静默跳过即可。
    window.memoDesktop?.setTheme?.(theme).catch?.(() => {})
  }, [theme])

  useEffect(() => {
    let alive = true
    const check = () => {
      api
        .health()
        .then((h) => {
          if (!alive) return
          setDesktopAlive(Boolean(h.desktop))
          setNoteCount(h.notes || 0)
          setRequireReason(Boolean(h.requireReason))
          setHealthInfo(h)
        })
        .catch(() => {})
    }
    check()
    const timer = setInterval(check, 30000)
    return () => {
      alive = false
      clearInterval(timer)
    }
  }, [])

  useEffect(() => {
    function onKey(event) {
      const el = event.target
      const tagName = (el.tagName || '').toLowerCase()
      if (tagName === 'input' || tagName === 'textarea' || tagName === 'select' || el.isContentEditable) return
      if (event.metaKey || event.ctrlKey || event.altKey) return
      if (event.key === '/') {
        event.preventDefault()
        searchRef.current?.focus()
      } else if (event.key.toLowerCase() === 'n') {
        event.preventDefault()
        quickRef.current?.focus()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  useEffect(() => {
    if (!ready || deepLinkDone.current) return
    deepLinkDone.current = true
    const params = new URLSearchParams(location.search)
    const memoId = params.get('memo')
    if (memoId && memos.some((m) => m.id === memoId)) setSelectedId(memoId)
    if (params.get('quick') === '1') setTimeout(() => quickRef.current?.focus(), 200)
  }, [ready, memos])

  useEffect(() => {
    if (!ready) return
    api
      .listRepeats()
      .then(setRules)
      .catch(() => {})
  }, [ready])

  // 跨天检测：失败不打断用户；抽屉打开时只记一笔，等关闭后再补刷一次。
  useEffect(() => {
    drawerOpenRef.current = Boolean(selectedMemo)
    if (!selectedMemo && pendingDayReload.current) {
      pendingDayReload.current = false
      dayRef.current = localDateKey(new Date())
      reload()
      api
        .listRepeats()
        .then(setRules)
        .catch(() => {})
      notify('已切换到新的一天，固定事项已更新')
    }
  }, [selectedMemo, reload, notify])

  useEffect(() => {
    const timer = setInterval(() => {
      const key = localDateKey(new Date())
      if (key === dayRef.current) return
      if (drawerOpenRef.current) {
        pendingDayReload.current = true
        return
      }
      dayRef.current = key
      reload()
      api
        .listRepeats()
        .then(setRules)
        .catch(() => {})
      notify('已切换到新的一天，固定事项已更新')
    }, 60000)
    return () => clearInterval(timer)
  }, [reload, notify])

  // 主窗口静默轮询：焦点窗等外部入口对服务端的改动不会通知主窗口，这里每 30 秒补拉一次。
  // 抽屉打开时**也照常拉**：跳过会让抽屉持有无限期陈旧的快照（12-07 事故：抽屉开着 → 永不刷新
  // → 关抽屉时把整份陈旧表单写回，把别处刚做的完成覆盖成未完成）。
  // 表单不会被冲掉，因为 MemoDrawer 的重置依赖已不含 memo.status，且保存只提交 diff。
  // 失败不提示、成功不弹 toast，全程不打扰用户。
  useEffect(() => {
    const timer = setInterval(() => {
      reload().catch(() => {})
    }, 30000)
    return () => clearInterval(timer)
  }, [reload])

  // 桌面端：从托盘唤回主窗时立刻刷新，避免看到离开那一刻的旧快照。
  // 订阅函数返回取消订阅，卸载时务必调用，否则反复显示窗口会累积监听器。
  useEffect(() => {
    const off = window.memoDesktop?.onRefresh?.(() => {
      reload().catch(() => {})
    })
    return () => {
      off?.()
    }
  }, [reload])

  const settledView = isSettledView(view)
  // filtered 的语义保持不变（仍排序后），它被 topbar 计数与"当前显示 N 条"复用。
  const filtered = useMemo(
    () =>
      sortMemos(
        filterMemos(memos, {
          view,
          tag,
          q,
          types,
          priorities,
          showDone,
          // 时间范围只在本视图需要时下传：其它视图即使带着 doneWithin 也一律按 0 处理
          doneWithin: isSettledView(view) ? doneWithin : 0
        }),
        sort
      ),
    [memos, view, tag, q, types, priorities, showDone, sort, doneWithin]
  )
  /**
   * 分组后再逐组排序：未完成组跟随用户选的 sort（含置顶优先），
   * 已完成 / 归档组固定按完成时间倒序并忽略置顶 —— 排序键跟随「分组语义」而不是全局共用，
   * 这样同一条已完成事项在 done 视图与「全部 / 今天」里位置始终一致。
   */
  const groups = useMemo(() => sortGroups(groupMemos(filtered, view), view, sort), [filtered, view, sort])
  const stats = useMemo(() => computeStats(memos), [memos])
  const tags = useMemo(() => collectTags(memos), [memos])
  const counts = useMemo(() => {
    /**
     * 侧栏计数必须和列表看到的一致：结算类视图把当前时间窗口传下去，
     * 其它视图一律传 0（否则切到「全部 / 今天」时侧栏的已完成数字会被悄悄改小）。
     */
    const scope = { doneWithin: settledView ? doneWithin : 0 }
    return {
      all: countView(memos, 'all', scope),
      today: countView(memos, 'today', scope),
      week: countView(memos, 'week', scope),
      overdue: countView(memos, 'overdue', scope),
      nodue: countView(memos, 'nodue', scope),
      done: countView(memos, 'done', scope),
      archive: countView(memos, 'archive', scope),
      trash: countView(memos, 'trash')
    }
  }, [memos, settledView, doneWithin])

  /**
   * 统计卡片用的数字。
   *
   * 结算类视图下「已完成 / 归档」与完成率的分子分母一起切到时间窗口口径 ——
   * 否则同一屏上会同时出现「侧栏已完成 15 / 统计卡已完成 20 / 完成率 20/24」，
   * 用户仍然会问「那 5 条去哪了」。其它视图 settledView 为 false，逐位保持改动前结果。
   */
  const viewStats = useMemo(() => {
    if (!settledView) return stats
    const done = counts.done
    const doneAndOpen = stats.open + done
    return {
      ...stats,
      done,
      archived: counts.archive,
      rate: doneAndOpen ? Math.round((done / doneAndOpen) * 100) : 0
    }
  }, [stats, counts, settledView])

  /**
   * 时间窗口的文案限定词（「近 7 天」「近 30 天」…）。
   *
   * 结算类视图下「已完成 / 归档 / 完成率」全部按窗口统计，同一指标在不同视图会给出
   * 不同数值（近 7 天 15 条 / 全部 20 条）。若展示处不标明口径，用户会以为是同一个
   * 数字在乱跳。`全部`（doneWithin = 0）不设窗口，返回空串，不加任何限定。
   */
  const scopeLabel = useMemo(() => {
    if (!settledView || doneWithin <= 0) return ''
    return DONE_WITHIN_OPTIONS.find((option) => option.value === doneWithin)?.label || ''
  }, [settledView, doneWithin])

  const currentView =
    view === 'notes' ? { key: 'notes', label: '便签' } : VIEWS.find((v) => v.key === view) || VIEWS[0]
  const activeFilters =
    types.length +
    priorities.length +
    (showDone ? 1 : 0) +
    (tag ? 1 : 0) +
    (q.trim() ? 1 : 0) +
    // 时间范围只有偏离默认值（近 7 天）且当前视图真的用它时才计入，否则"清除筛选"会莫名其妙亮起
    (settledView && doneWithin !== DONE_WITHIN_DEFAULT ? 1 : 0)

  const handleCreate = useCallback(
    async (title, expand) => {
      try {
        const memo = await create({ title })
        notify('已添加')
        if (expand) setSelectedId(memo.id)
      } catch (err) {
        notify(err.message, 'danger')
      }
    },
    [create, notify]
  )

  const handleView = useCallback((key) => {
    setView(key)
    setTag(null)
    if (key === 'trash' || key === 'done' || key === 'archive' || key === 'notes') setSelectedId(null)
  }, [])

  const handleFocus = useCallback(() => {
    if (window.memoDesktop?.openFocus) {
      window.memoDesktop.openFocus()
    } else {
      notify('桌面端未运行：请在项目目录执行 npm run desktop', 'danger')
    }
  }, [notify])

  const handleTag = useCallback((name) => {
    setTag(name)
    if (name) setView('all')
  }, [])

  const handleToggle = useCallback(
    async (memo) => {
      const nextStatus = memo.status === 'open' ? 'done' : 'open'
      try {
        await update(memo.id, { status: nextStatus })
      } catch {
        /* 已回滚并提示 */
      }
    },
    [update]
  )

  /**
   * 卡片一键置顶。只翻转 pinned，其它字段一律不传 —— 走 useMemos.update 的乐观更新 +
   * 失败回滚通道，不新增 API、不改数据结构。
   */
  const handlePin = useCallback(
    async (memo) => {
      try {
        await update(memo.id, { pinned: !memo.pinned })
      } catch {
        /* 已回滚并提示 */
      }
    },
    [update]
  )

  const handleArchive = useCallback(
    async (memo, archived = true) => {
      try {
        if (!archived) {
          await archive(memo.id, false)
          notify('已取消归档')
          return
        }
        if (memo.status === 'done') {
          const ok = await askConfirm({
            title: '归档这条已完成事项？',
            body: `「${memo.title}」会从已完成列表移到归档。`,
            detail: '归档后不再提醒、不计入逾期，可随时恢复到未完成。',
            confirmText: '归档'
          })
          if (!ok) return
        }
        await archive(memo.id, true)
        notify('已归档')
      } catch (err) {
        notify(err.message, 'danger')
      }
    },
    [archive, askConfirm, notify]
  )

  const handleDelete = useCallback(
    async (memo) => {
      const ok = await askConfirm({
        title: '移入回收站？',
        body: `「${memo.title}」将从列表中移除。`,
        detail: '可在回收站恢复到未完成，或彻底删除。',
        confirmText: '移入回收站'
      })
      if (!ok) return false
      try {
        await remove(memo.id)
        if (selectedId === memo.id) setSelectedId(null)
        notify('已移入回收站')
        return true
      } catch {
        /* 已回滚并提示 */
        return false
      }
    },
    [remove, selectedId, askConfirm, notify]
  )

  const handleRestore = useCallback(
    async (memo) => {
      try {
        await restore(memo.id)
        notify('已恢复到未完成')
      } catch {
        /* 已回滚并提示 */
      }
    },
    [restore, notify]
  )

  const handlePurge = useCallback(
    async (memo) => {
      const hasAttachments = (memo.attachments || []).length > 0
      const ok = await askConfirm({
        title: '彻底删除这条事项？',
        body: `「${memo.title}」将被永久删除。`,
        detail: hasAttachments
          ? `此操作不可恢复，${memo.attachments.length} 张截图附件会一并删除。`
          : '此操作不可恢复。',
        confirmText: '永久删除',
        tone: 'danger'
      })
      if (!ok) return false
      try {
        await purge(memo.id)
        if (selectedId === memo.id) setSelectedId(null)
        notify('已彻底删除')
        return true
      } catch {
        /* 已回滚并提示 */
        return false
      }
    },
    [purge, selectedId, askConfirm, notify]
  )

  const handleEmptyTrash = useCallback(async () => {
    const count = memos.filter((m) => m.deletedAt).length
    if (!count) {
      notify('回收站已经是空的')
      return
    }
    const ok = await askConfirm({
      title: `清空回收站？`,
      body: `回收站内 ${count} 条事项将被永久删除。`,
      detail: '包含这些事项的截图附件，此操作不可恢复。',
      confirmText: '全部永久删除',
      tone: 'danger'
    })
    if (!ok) return
    try {
      await emptyTrash()
      notify('回收站已清空')
    } catch {
      /* 已回滚并提示 */
    }
  }, [emptyTrash, memos, askConfirm, notify])

  const handleSave = useCallback(
    async (id, patch) => {
      await update(id, patch)
    },
    [update]
  )

  const openRepeatDialog = useCallback((mode, rule) => {
    setRuleDialog({ mode, rule: rule || null })
  }, [])

  const handleRepeatSave = useCallback(
    async (payload) => {
      const dialog = ruleDialog
      if (!dialog) return
      if (dialog.mode !== 'create' && !dialog.rule) {
        notify('规则尚未加载，请稍后再试', 'danger')
        return
      }
      if (dialog.mode === 'create') await api.createRepeat(payload)
      else if (dialog.mode === 'edit') await api.updateRepeat(dialog.rule.id, payload)
      else await api.applyRepeat(dialog.rule.id, payload)

      setRuleDialog(null)
      // 改系列会改写今天这条的标题等字段，抽屉里的旧表单必须重开才能反映新值。
      if (dialog.mode === 'apply') setSelectedId(null)
      await reload()
      api
        .listRepeats()
        .then(setRules)
        .catch(() => {})
      notify(
        dialog.mode === 'create'
          ? '重复规则已创建，今天这条已出现'
          : dialog.mode === 'apply'
            ? '已改整个系列，今天这条已同步'
            : '规则已更新'
      )
    },
    [ruleDialog, reload, notify]
  )

  const handleSkip = useCallback(
    async (memo, skip = true) => {
      try {
        if (skip) await api.skipRepeat(memo.id)
        else await api.archive(memo.id, false)
        await reload()
        notify(skip ? '已跳过今天，明天照常出现' : '已取消跳过')
        return true
      } catch (err) {
        notify(err.message || '操作失败', 'danger')
        return false
      }
    },
    [reload, notify]
  )

  // 手动刷新是用户"等不及"时的出口：抽屉打开时同样立即刷新，但给出轻提示说明
  // 抽屉里尚未落盘的草稿可能因为服务端状态变化而被重置，避免用户困惑。
  const handleManualRefresh = useCallback(() => {
    if (refreshing) return
    setRefreshing(true)
    const drawerOpen = drawerOpenRef.current
    reload()
      .then(() => {
        notify(drawerOpen ? '已刷新数据（抽屉中未保存的修改可能已重置）' : '已刷新数据')
      })
      .catch(() => notify('刷新失败，请稍后重试', 'danger'))
      .finally(() => setRefreshing(false))
  }, [reload, notify, refreshing])

  const handleExport = useCallback(() => {
    const link = document.createElement('a')
    link.href = '/api/export'
    link.download = `memos-${new Date().toISOString().slice(0, 10)}.json`
    document.body.appendChild(link)
    link.click()
    link.remove()
    notify('已导出 JSON 备份')
  }, [notify])

  const handleImportFile = useCallback(
    async (event) => {
      const file = event.target.files && event.target.files[0]
      event.target.value = ''
      if (!file) return
      try {
        const text = await file.text()
        const parsed = JSON.parse(text)
        const list = Array.isArray(parsed) ? parsed : parsed.memos
        if (!Array.isArray(list)) throw new Error('文件里没有 memos 数组')
        const result = await importJson({ memos: list, mode: 'merge' })
        notify(`已导入 ${result.count} 条，当前共 ${result.total} 条`)
      } catch (err) {
        notify(`导入失败：${err.message}`, 'danger')
      }
    },
    [importJson, notify]
  )

  const resetFilters = useCallback(() => {
    setTypes([])
    setPriorities([])
    setShowDone(false)
    setDoneWithin(DONE_WITHIN_DEFAULT)
    setTag(null)
    setQ('')
  }, [])

  const toggleType = useCallback((type) => {
    setTypes((prev) => (prev.includes(type) ? prev.filter((t) => t !== type) : [...prev, type]))
  }, [])

  const togglePriority = useCallback((priority) => {
    setPriorities((prev) =>
      prev.includes(priority) ? prev.filter((p) => p !== priority) : [...prev, priority]
    )
  }, [])

  return (
    <div className={`app ${selectedMemo ? 'has-drawer' : ''}`}>
      <Sidebar
        counts={counts}
        view={view}
        tag={tag}
        tags={tags}
        noteCount={noteCount}
        desktopAlive={desktopAlive}
        onView={handleView}
        onTag={handleTag}
        onFocus={handleFocus}
        onExport={handleExport}
        onImport={() => fileRef.current?.click()}
        theme={theme}
        onToggleTheme={() => setTheme(theme === 'dark' ? 'light' : 'dark')}
      />

      <main className="main">
        <header className="topbar">
          <div>
            <h1>{tag ? `#${tag}` : currentView.label}</h1>
            <p className="topbar-sub">
              {view === 'notes'
                ? `${noteCount} 条便签 · 随手记，不进待办列表`
                : `${filtered.length} 条结果 · 未完成 ${stats.open} 条 · 已完成 ${counts.done} 条${
                    counts.archive ? ` · 归档 ${counts.archive} 条` : ''
                  }${scopeLabel ? `（${scopeLabel}）` : ''}`}
            </p>
          </div>
          <div className="topbar-tools">
            <select
              className="sort-select mobile-only"
              value={tag ? 'all' : view}
              onChange={(e) => handleView(e.target.value)}
              aria-label="切换视图"
            >
              {VIEWS.map((v) => (
                <option key={v.key} value={v.key}>
                  {v.label}
                </option>
              ))}
              <option value="notes">便签</option>
            </select>
            <div className="search">
              <Icon name="search" size={14} />
              <input
                ref={searchRef}
                value={q}
                onChange={(e) => setQ(e.target.value)}
                placeholder="搜索标题、备注、标签"
                aria-label="搜索事项"
              />
              {q && (
                <button type="button" className="search-clear" onClick={() => setQ('')} aria-label="清除搜索">
                  <Icon name="close" size={13} />
                </button>
              )}
            </div>
            <select className="sort-select" value={sort} onChange={(e) => setSort(e.target.value)} aria-label="排序方式">
              <option value="priority">按优先级</option>
              <option value="due">按截止时间</option>
              <option value="created">按创建时间</option>
              <option value="updated">按更新时间</option>
            </select>
            <button
              type="button"
              className={`refresh-btn ${refreshing ? 'is-spinning' : ''}`}
              onClick={handleManualRefresh}
              title="刷新数据"
              aria-label="刷新数据"
              aria-busy={refreshing}
            >
              <Icon name="refresh" size={15} />
            </button>
          </div>
        </header>

        {view === 'notes' ? (
          <NotesView notify={notify} onCount={setNoteCount} />
        ) : (
          <>
            <StatsBar stats={viewStats} scopeLabel={scopeLabel} />

            {view !== 'trash' && (
              <div className="quick-wrap">
                <QuickAdd ref={quickRef} onCreate={handleCreate} />
                <button
                  type="button"
                  className="repeat-add-btn"
                  title="新建每日 / 每周固定事项"
                  onClick={() => openRepeatDialog('create', null)}
                >
                  <Icon name="repeat" size={14} />
                  <span>+ 重复</span>
                </button>
              </div>
            )}

            <FilterBar
              types={types}
              priorities={priorities}
              showDone={showDone}
              doneWithin={doneWithin}
              showDoneWithin={settledView}
              onToggleType={toggleType}
              onTogglePriority={togglePriority}
              onToggleShowDone={() => setShowDone((v) => !v)}
              onChangeDoneWithin={setDoneWithin}
              onReset={resetFilters}
              activeCount={activeFilters}
            />

            <MemoList
              groups={groups}
              view={view}
              total={filtered.length}
              ready={ready}
              counts={stats}
              emptyText={emptyFor(view, tag, q, settledView ? doneWithin : 0)}
              selectedId={selectedId}
              onSelect={(memo) => setSelectedId(memo.id)}
              onToggle={handleToggle}
              onDelete={handleDelete}
              onRestore={handleRestore}
              onPurge={handlePurge}
              onArchive={handleArchive}
              onEmptyTrash={handleEmptyTrash}
              rules={rules}
              onSkip={handleSkip}
              onPin={handlePin}
            />
          </>
        )}
      </main>

      {selectedMemo && (
        <MemoDrawer
          key={selectedMemo.id}
          memo={selectedMemo}
          onClose={() => setSelectedId(null)}
          onSave={handleSave}
          onDelete={handleDelete}
          onRestore={handleRestore}
          onPurge={handlePurge}
          onArchive={handleArchive}
          notify={notify}
          desktopAlive={desktopAlive}
          askConfirm={askConfirm}
          requireReason={requireReason}
          onRefresh={reload}
          rules={rules}
          onSkip={handleSkip}
          onEditSeries={(_memo, rule) => openRepeatDialog('apply', rule)}
        />
      )}

      <RepeatDialog
        open={Boolean(ruleDialog)}
        mode={ruleDialog?.mode || 'create'}
        rule={ruleDialog?.rule || null}
        weekdays={healthInfo?.weekdayLabels}
        onCancel={() => setRuleDialog(null)}
        onSave={handleRepeatSave}
        notify={notify}
      />

      <ConfirmDialog
        open={Boolean(confirmState)}
        title={confirmState?.title}
        body={confirmState?.body}
        detail={confirmState?.detail}
        confirmText={confirmState?.confirmText}
        cancelText={confirmState?.cancelText}
        tone={confirmState?.tone}
        onCancel={confirmState?.onCancel || (() => setConfirmState(null))}
        onConfirm={confirmState?.onConfirm || (() => setConfirmState(null))}
      />

      {toast && <div className={`toast ${toast.tone}`}>{toast.msg}</div>}

      <input
        ref={fileRef}
        type="file"
        accept="application/json,.json"
        onChange={handleImportFile}
        style={{ display: 'none' }}
      />
    </div>
  )
}
