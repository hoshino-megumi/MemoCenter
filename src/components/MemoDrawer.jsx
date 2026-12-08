import { useEffect, useRef, useState } from 'react'
import Icon from './Icon'
import AttachmentPanel from './AttachmentPanel'
import HistoryTimeline from './HistoryTimeline'
import RepeatBadge from './RepeatBadge'
import { PRIORITIES, STATUS_LABEL, TYPES, fromLocalInput, formatDate, toLocalInput } from '../lib/format'

const STATUS_OPTIONS = [
  { key: 'open', label: '未完成' },
  { key: 'done', label: '已完成' },
  { key: 'archived', label: '归档' }
]

const REASON_CHIPS = ['需求变更', '范围调整', '阻塞解除', '重复项', '误建', '已上线', '不再跟进']

const toForm = (memo) => ({
  title: memo.title || '',
  type: memo.type || '日常',
  priority: memo.priority || 'P2',
  status: memo.status || 'open',
  isDoing: Boolean(memo.isDoing),
  tags: [...(memo.tags || [])],
  due: toLocalInput(memo.dueAt),
  reminder: toLocalInput(memo.reminderAt),
  note: memo.note || '',
  pinned: Boolean(memo.pinned)
})

const pad = (n) => String(n).padStart(2, '0')
const timeText = (date) => `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`

/** 标签数组比较：比引用没意义，用不可见分隔符拼串后比内容（标签内不可能含 \u0000）。 */
const sameTags = (a, b) => (a || []).join('\u0000') === (b || []).join('\u0000')

/** 表单里的 isDoing 只在未完成时有效，比较前统一归一化，避免状态切换时的假差异。 */
const isDoingOf = (formLike) => (formLike.status === 'open' ? Boolean(formLike.isDoing) : false)

/**
 * 计算表单相对「抽屉打开时快照」的差异，**只返回真正改动过的字段**。
 *
 * 为什么必须 diff：抽屉的 `next` 是打开抽屉那一刻的快照，如果整份写回，
 * 任何一次「改备注 / 点一下空白 / 关掉抽屉」都会把快照里陈旧的状态覆盖到服务端 ——
 * 这正是 12-07 事故（焦点窗已完成 → 主界面关抽屉 → done 被写回 open）的成因。
 *
 * 时间字段（due / reminder）在表单里是本地时间字符串，先转 ISO 再比：
 * 清空（`fromLocalInput('') === null`）必须能与「原来的 ISO 值」判为不同、
 * 与「原来就是 null」判为相同，否则"清空截止时间"会被当成没改。
 *
 * @param {object} next 当前表单
 * @param {object} base 上次已保存（或打开时）的表单快照
 * @returns {object} 仅含变化字段的 patch；无变化时返回 {}
 */
export function buildFormPatch(next, base) {
  const patch = {}
  const title = next.title.trim()
  if (title !== base.title.trim()) patch.title = title
  if (next.type !== base.type) patch.type = next.type
  if (next.priority !== base.priority) patch.priority = next.priority
  if (next.status !== base.status) patch.status = next.status
  const isDoing = isDoingOf(next)
  if (isDoing !== isDoingOf(base)) patch.isDoing = isDoing
  if (!sameTags(next.tags, base.tags)) patch.tags = next.tags
  const dueAt = fromLocalInput(next.due)
  if (dueAt !== fromLocalInput(base.due)) patch.dueAt = dueAt
  const reminderAt = fromLocalInput(next.reminder)
  if (reminderAt !== fromLocalInput(base.reminder)) patch.reminderAt = reminderAt
  if (next.note !== base.note) patch.note = next.note
  if (next.pinned !== base.pinned) patch.pinned = base.pinned
  return patch
}

/** 提交成功后作为新基线：标题已 trim，标签另存一份避免与表单共享引用。 */
const baselineOf = (form) => ({ ...form, title: form.title.trim(), tags: [...(form.tags || [])] })

export default function MemoDrawer({
  memo,
  onClose,
  onSave,
  onDelete,
  onRestore,
  onPurge,
  notify,
  desktopAlive = false,
  requireReason = false,
  onRefresh,
  rules = [],
  onSkip,
  onEditSeries
}) {
  const rule = memo.repeatId ? rules.find((r) => r.id === memo.repeatId) || null : null
  const [form, setForm] = useState(() => toForm(memo))
  const [tagInput, setTagInput] = useState('')
  const [saving, setSaving] = useState(false)
  const [savedAt, setSavedAt] = useState(null)
  const [pending, setPending] = useState(null)
  const [historyVersion, setHistoryVersion] = useState(0)
  const [panel, setPanel] = useState('edit')
  const formRef = useRef(form)
  /**
   * 上次已保存的表单快照。`commit()` 只提交它与当前表单的差异，
   * 因此"外部改过的状态"不会因为用户改个备注就被写回（见 buildFormPatch 注释）。
   */
  const baselineRef = useRef(form)
  const timer = useRef(null)
  const mounted = useRef(true)
  const saveRef = useRef(onSave)
  const idRef = useRef(memo.id)
  const titleRef = useRef(null)
  const reasonRef = useRef(null)

  saveRef.current = onSave
  idRef.current = memo.id

  /**
   * 表单状态与库里状态不一致 = 这条在别处（焦点窗 / 另一个窗口）被改过。
   * 只提示，不重置、不自动同步：重置会冲掉用户正在输入的内容，
   * 自动同步等于替用户做决定；而 buildFormPatch 保证保存时不会把陈旧状态写回去。
   */
  const staleStatus = memo.status !== form.status ? memo.status : null

  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      clearTimeout(timer.current)
    }
  }, [])

  useEffect(() => {
    const next = toForm(memo)
    formRef.current = next
    baselineRef.current = next
    setForm(next)
    setSavedAt(null)
    setTagInput('')
    setPending(null)
    clearTimeout(timer.current)
    // ⚠️ 依赖里**故意不含 memo.status**：主界面轮询会不断刷新 memo，若状态一变就重置整份表单，
    // 用户正在输入的内容会被冲掉。状态被外部改动时改为在头部提示（见 staleStatus），
    // 而不是重置；配合 buildFormPatch 的 diff，陈旧状态也不会被写回。
  }, [memo.id, memo.skippedAt])

  useEffect(() => {
    const el = titleRef.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${Math.min(el.scrollHeight, 104)}px`
  }, [form.title, memo.id])

  useEffect(() => {
    if (pending) setTimeout(() => reasonRef.current?.focus(), 40)
  }, [pending])

  useEffect(() => {
    function onKey(e) {
      if (e.key === 'Escape') {
        e.stopPropagation()
        closeDrawer()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })

  async function commit(next, reason) {
    if (!next.title.trim()) return
    const patch = buildFormPatch(next, baselineRef.current)
    // 没有任何改动就不发请求：`onBlur`（点一下空白）和关闭抽屉都会走到这里，
    // 无差别提交既浪费写盘、又让"最后修改时间"凭空变化，还会把审计流水搅乱。
    if (!Object.keys(patch).length) return
    if (reason) patch.reason = reason
    if (mounted.current) setSaving(true)
    try {
      await saveRef.current(idRef.current, patch)
      // 只有保存成功才推进基线；失败时保持旧基线，下次保存会重新带上这些差异
      baselineRef.current = baselineOf(next)
      if (mounted.current) {
        setSavedAt(new Date())
        setHistoryVersion((v) => v + 1)
      }
    } catch {
      /* 错误由上层提示 */
    } finally {
      if (mounted.current) setSaving(false)
    }
  }

  function update(key, value, immediate = false) {
    const next = { ...formRef.current, [key]: value }
    formRef.current = next
    setForm(next)
    clearTimeout(timer.current)
    if (immediate) {
      commit(next)
      return
    }
    timer.current = setTimeout(() => commit(next), 550)
  }

  function flush() {
    clearTimeout(timer.current)
    if (formRef.current.title.trim()) commit(formRef.current)
  }

  function closeDrawer() {
    if (pending) {
      submitPending(false)
    } else {
      flush()
    }
    onClose()
  }

  function chooseStatus(next) {
    if (next === formRef.current.status) return
    const from = formRef.current.status
    const draft = {
      ...formRef.current,
      status: next,
      isDoing: next === 'open' ? formRef.current.isDoing : false
    }
    formRef.current = draft
    setForm(draft)
    clearTimeout(timer.current)
    setPending({ from, status: next, reason: '' })
  }

  async function submitPending(skip) {
    const current = pending
    if (!current) return
    const reason = skip ? '' : (current.reason || '').trim()
    if (!skip && requireReason && !reason) {
      notify('已开启「变更原因必填」，请填写原因或关闭该设置', 'danger')
      return
    }
    setPending(null)
    await commit(formRef.current, reason)
  }

  function addTag() {
    const value = tagInput.trim().replace(/^#/, '').replace(/[,，]/g, '')
    if (!value) return
    if (!formRef.current.tags.includes(value) && formRef.current.tags.length < 8) {
      update('tags', [...formRef.current.tags, value], true)
    }
    setTagInput('')
  }

  function quickReminder(kind) {
    if (kind === 'clear') return update('reminder', '', true)
    const d = new Date()
    if (kind === 'beforeDue') {
      if (!formRef.current.due) return
      const base = new Date(formRef.current.due)
      base.setMinutes(base.getMinutes() - 30)
      return update('reminder', toLocalInput(base.toISOString()), true)
    }
    if (kind === 'in30') {
      d.setTime(Date.now() + 30 * 60000)
      return update('reminder', toLocalInput(d.toISOString()), true)
    }
    d.setDate(d.getDate() + 1)
    d.setHours(9, 0, 0, 0)
    update('reminder', toLocalInput(d.toISOString()), true)
  }

  function quickDue(kind) {
    if (kind === 'clear') return update('due', '', true)
    const d = new Date()
    if (kind === 'today') {
      d.setHours(18, 0, 0, 0)
      if (d.getTime() < Date.now()) {
        d.setHours(23, 0, 0, 0)
      }
    } else {
      d.setDate(d.getDate() + 1)
      d.setHours(9, 0, 0, 0)
    }
    update('due', toLocalInput(d.toISOString()), true)
  }

  async function handleSkip() {
    const ok = await onSkip?.(memo, true)
    if (ok !== false) onClose()
  }

  async function handleUnskip() {
    await onSkip?.(memo, false)
  }

  if (memo.deletedAt) {
    return (
      <aside className="drawer">
        <header className="drawer-head">
          <div>
            <p className="drawer-kicker">已删除事项</p>
            <p className="drawer-hint">删除于 {formatDate(memo.deletedAt)}</p>
          </div>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="关闭">
            <Icon name="close" size={16} />
          </button>
        </header>
        <div className="drawer-body">
          <p className="drawer-title-static">{memo.title}</p>
          <div className="memo-meta drawer-meta-row">
            <span className={`prio p-${(memo.priority || 'P2').toLowerCase()}`}>{memo.priority}</span>
            <span className="meta-type">{memo.type}</span>
            {(memo.tags || []).map((tag) => (
              <span className="meta-tag" key={tag}>
                #{tag}
              </span>
            ))}
          </div>
          {memo.note && <p className="drawer-note">{memo.note}</p>}
          <div className="field">
            <label className="field-label">变更记录</label>
            <HistoryTimeline memoId={memo.id} refreshKey={historyVersion} />
          </div>
        </div>
        <footer className="drawer-foot">
          <button
            type="button"
            className="danger-btn"
            onClick={async () => {
              if (await onPurge(memo)) onClose()
            }}
          >
            彻底删除
          </button>
          <button
            type="button"
            className="primary-btn"
            onClick={async () => {
              await onRestore(memo)
              onClose()
            }}
          >
            恢复为未完成
          </button>
        </footer>
      </aside>
    )
  }

  return (
    <aside className="drawer">
      <header className="drawer-head">
        <div className="drawer-head-text">
          <p className="drawer-kicker">{panel === 'history' ? '变更记录' : '编辑事项'}</p>
          <p className="drawer-hint">
            {panel === 'history'
              ? memo.title
              : saving
                ? '保存中…'
                : savedAt
                  ? `已保存 ${timeText(savedAt)}`
                  : '修改后自动保存'}
          </p>
          {staleStatus && (
            <p className="drawer-stale">
              这条已在别处被修改为「{STATUS_LABEL[staleStatus] || staleStatus}」，保存时不会覆盖该状态
            </p>
          )}
        </div>
        <div className="drawer-head-tools">
          <button
            type="button"
            className={`icon-btn ${panel === 'history' ? 'is-on' : ''}`}
            onClick={() => setPanel((p) => (p === 'edit' ? 'history' : 'edit'))}
            aria-label="变更记录"
            title="变更记录"
          >
            <Icon name="history" size={16} />
          </button>
          <button type="button" className="icon-btn" onClick={closeDrawer} aria-label="关闭">
            <Icon name="close" size={16} />
          </button>
        </div>
      </header>

      {panel === 'history' ? (
        <div className="drawer-body">
          <div className="drawer-history-bar">
            <span className="drawer-hint">按时间倒序，只追加不改写</span>
            <button type="button" className="text-btn" onClick={() => setPanel('edit')}>
              返回编辑
            </button>
          </div>
          <HistoryTimeline memoId={memo.id} refreshKey={historyVersion} initExpanded />
        </div>
      ) : (
        <>
          <div className="drawer-pin">
        <textarea
          ref={titleRef}
          className="drawer-title"
          value={form.title}
          rows={1}
          placeholder="事项标题"
          onChange={(e) => update('title', e.target.value)}
          onBlur={() => flush()}
        />

        <div className="drawer-pin-row">
          <div className="field">
            <label className="field-label">状态</label>
            <div className="segmented">
              {STATUS_OPTIONS.map((item) => (
                <button
                  key={item.key}
                  type="button"
                  className={form.status === item.key ? 'is-on' : ''}
                  onClick={() => chooseStatus(item.key)}
                >
                  {item.label}
                </button>
              ))}
            </div>
          </div>

          <div className="field">
            <label className="field-label">优先级</label>
            <div className="segmented">
              {PRIORITIES.map((p) => (
                <button
                  key={p.value}
                  type="button"
                  title={p.label}
                  className={form.priority === p.value ? 'is-on' : ''}
                  onClick={() => update('priority', p.value, true)}
                >
                  {p.short}
                </button>
              ))}
            </div>
          </div>
        </div>
      </div>

      {pending && (
        <div className="reason-bar">
          <p className="reason-title">
            状态由 <b>{STATUS_LABEL[pending.from]}</b> 改为 <b>{STATUS_LABEL[pending.status]}</b>
            {pending.status === 'archived' && <span className="reason-note">归档后不再提醒、不计入逾期</span>}
          </p>
          <div className="reason-input-row">
            <input
              ref={reasonRef}
              value={pending.reason}
              placeholder="填写变更原因（可选，例如：需求变更 / 已上线）"
              onChange={(e) => setPending((p) => (p ? { ...p, reason: e.target.value } : p))}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault()
                  submitPending(false)
                }
                if (e.nativeEvent.isComposing) e.stopPropagation()
              }}
            />
            <button type="button" className="primary-btn sm" onClick={() => submitPending(false)}>
              保存
            </button>
            <button
              type="button"
              className="ghost-btn sm"
              onClick={() => submitPending(true)}
              disabled={requireReason}
              title={requireReason ? '已开启原因必填' : '不填原因直接保存'}
            >
              跳过
            </button>
          </div>
          <div className="reason-chips">
            {REASON_CHIPS.map((chip) => (
              <button
                key={chip}
                type="button"
                className={`mini-chip ${pending.reason === chip ? 'is-on' : ''}`}
                onClick={() => setPending((p) => (p ? { ...p, reason: chip } : p))}
              >
                {chip}
              </button>
            ))}
          </div>
        </div>
      )}

      <div className="drawer-body">
        <div className="field">
          <label className="field-label">类型</label>
          <select value={form.type} onChange={(e) => update('type', e.target.value, true)}>
            {TYPES.map((type) => (
              <option key={type} value={type}>
                {type}
              </option>
            ))}
          </select>
        </div>

        <div className="field">
          <label className="field-label">截止时间</label>
          <input
            type="datetime-local"
            value={form.due}
            onChange={(e) => update('due', e.target.value, true)}
          />
          <div className="quick-row">
            <button type="button" className="mini-chip" onClick={() => quickDue('today')}>
              今天 18:00
            </button>
            <button type="button" className="mini-chip" onClick={() => quickDue('tomorrow')}>
              明天 09:00
            </button>
            <button type="button" className="mini-chip" onClick={() => quickDue('clear')}>
              清除
            </button>
          </div>
        </div>

        <div className="field">
          <label className="field-label">提醒时间</label>
          <input
            type="datetime-local"
            value={form.reminder}
            onChange={(e) => update('reminder', e.target.value, true)}
          />
          <div className="quick-row">
            {form.due && (
              <button type="button" className="mini-chip" onClick={() => quickReminder('beforeDue')}>
                截止前 30 分钟
              </button>
            )}
            <button type="button" className="mini-chip" onClick={() => quickReminder('in30')}>
              30 分钟后
            </button>
            <button type="button" className="mini-chip" onClick={() => quickReminder('tomorrow')}>
              明天 09:00
            </button>
            <button type="button" className="mini-chip" onClick={() => quickReminder('clear')}>
              清除
            </button>
          </div>
          {!desktopAlive && <p className="field-hint">桌面端未运行，提醒不会弹出；运行 npm run desktop 后生效</p>}
          {form.status === 'archived' && <p className="field-hint">事项已归档，提醒不会触发</p>}
        </div>

        {memo.repeatId && (
          <div className="field repeat-summary">
            <label className="field-label">重复事项</label>
            <div className="repeat-summary-row">
              <RepeatBadge rule={rule} />
              <span className="repeat-date">本次日期 {memo.repeatDate || '—'}</span>
            </div>
            <p className="repeat-hint">本页所有修改仅影响今天这一条</p>
            {memo.skippedAt && <p className="repeat-skipped">今天已跳过</p>}
            <div className="repeat-summary-actions">
              <button type="button" className="mini-btn" onClick={() => onEditSeries?.(memo, rule)}>
                改整个系列…
              </button>
              {memo.skippedAt ? (
                <button type="button" className="mini-btn" onClick={handleUnskip}>
                  取消跳过
                </button>
              ) : (
                <button type="button" className="mini-btn" onClick={handleSkip}>
                  跳过本次
                </button>
              )}
            </div>
          </div>
        )}

        <div className="field">
          <label className="field-label">标签</label>
          <div className="tag-editor">
            {form.tags.map((tag) => (
              <span className="tag-pill" key={tag}>
                #{tag}
                <button
                  type="button"
                  aria-label={`移除标签 ${tag}`}
                  onClick={() => update('tags', form.tags.filter((t) => t !== tag), true)}
                >
                  ×
                </button>
              </span>
            ))}
            <input
              value={tagInput}
              placeholder="输入后回车"
              onChange={(e) => setTagInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault()
                  addTag()
                }
                if (e.key === 'Backspace' && !tagInput && form.tags.length) {
                  update('tags', form.tags.slice(0, -1), true)
                }
                if (e.nativeEvent.isComposing) e.stopPropagation()
              }}
              onBlur={addTag}
            />
          </div>
        </div>

        <div className="field">
          <label className="field-label">备注</label>
          <textarea
            className="drawer-note-input"
            rows={5}
            value={form.note}
            placeholder="补充背景、结论或后续动作"
            onChange={(e) => update('note', e.target.value)}
            onBlur={() => flush()}
          />
        </div>

        <div className="field">
          <label className="field-label">截图佐证</label>
          <AttachmentPanel
            memoId={memo.id}
            attachments={memo.attachments || []}
            onChange={() => {
              onRefresh?.()
              setHistoryVersion((v) => v + 1)
            }}
            notify={notify}
          />
        </div>

        <div className="switch-row">
          <label className="switch">
            <input type="checkbox" checked={form.pinned} onChange={(e) => update('pinned', e.target.checked, true)} />
            <span>置顶显示</span>
          </label>
          {form.status === 'open' && (
            <label className="switch">
              <input
                type="checkbox"
                checked={form.isDoing}
                onChange={(e) => update('isDoing', e.target.checked, true)}
              />
              <span>标记为进行中</span>
            </label>
          )}
        </div>

        <div className="drawer-meta">
          <span>创建 {formatDate(memo.createdAt)}</span>
          <span>更新 {formatDate(memo.updatedAt)}</span>
          {memo.archivedAt && <span>归档 {formatDate(memo.archivedAt)}</span>}
        </div>
      </div>
        </>
      )}

      <footer className="drawer-foot">
        <button
          type="button"
          className="danger-btn"
          onClick={async () => {
            if (await onDelete(memo)) onClose()
          }}
        >
          删除
        </button>
        <button
          type="button"
          className="primary-btn"
          onClick={() => (panel === 'history' ? setPanel('edit') : closeDrawer())}
        >
          {panel === 'history' ? '返回编辑' : '完成编辑'}
        </button>
      </footer>
    </aside>
  )
}
