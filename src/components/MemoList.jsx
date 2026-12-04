import { useState } from 'react'
import Icon from './Icon'
import RepeatBadge from './RepeatBadge'
import { DOING_LABEL, formatDayTime, formatDue, formatDate, isOverdue, STATUS_LABEL } from '../lib/format'
import { repeatLabel } from '../lib/repeat'

function MemoRow({
  memo,
  view,
  active,
  rule = null,
  onSelect,
  onToggle,
  onDelete,
  onRestore,
  onPurge,
  onArchive,
  onSkip,
  onPin
}) {
  const overdue = isOverdue(memo)
  const isTrash = view === 'trash'
  const done = memo.status === 'done'
  const archived = memo.status === 'archived'
  const attachCount = (memo.attachments || []).length
  /**
   * 置顶入口只给未完成事项。
   * 决策 5 规定置顶只在未完成组生效，给已完成卡片留一个按了没反应的图钉只会造成困惑。
   */
  const canPin = !isTrash && memo.status === 'open'
  /**
   * 「完成于」只认 completedAt：
   * 已完成事项由服务端必定写入 completedAt；归档项若是「跳过」产生的就没有完成时间，
   * 此时不显示 —— 用 updatedAt 顶替会把「改过一次备注」显示成完成时间，属于谎报。
   */
  const completedLabel = (done || archived) && memo.completedAt ? formatDayTime(memo.completedAt) : null

  return (
    <div
      className={`memo ${done ? 'is-done' : ''} ${archived ? 'is-archived' : ''} ${active ? 'is-active' : ''} ${
        isTrash ? 'is-trash' : ''
      } ${memo.skippedAt ? 'is-skipped' : ''}`}
      onClick={() => onSelect(memo)}
      role="button"
      tabIndex={0}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault()
          onSelect(memo)
        }
      }}
    >
      {!isTrash && !archived && (
        <button
          type="button"
          className={`check ${done ? 'is-checked' : ''} ${!done && memo.isDoing ? 'is-doing' : ''}`}
          aria-label={done ? '标记为未完成' : memo.isDoing ? '进行中，点击标记为已完成' : '标记为已完成'}
          onClick={(e) => {
            e.stopPropagation()
            onToggle(memo)
          }}
        >
          {done ? <Icon name="check" size={12} /> : memo.isDoing ? <span className="check-dot" /> : null}
        </button>
      )}

      <div className="memo-main">
        <div className="memo-title">
          {memo.repeatId && <RepeatBadge rule={rule} compact />}
          <span>{memo.title}</span>
        </div>
        <div className="memo-meta">
          <span className={`prio p-${(memo.priority || 'P2').toLowerCase()}`}>{memo.priority}</span>
          <span className="meta-type">{memo.type}</span>
          {memo.repeatId && <span className="meta-repeat">{repeatLabel(rule)}</span>}
          {memo.skippedAt && <span className="meta-skipped">已跳过</span>}
          {memo.isDoing && <span className="meta-state is-doing">{DOING_LABEL}</span>}
          {archived && (
            <span className="meta-state is-archived" title={memo.archivedAt ? `归档于 ${formatDate(memo.archivedAt)}` : '已归档'}>
              {STATUS_LABEL.archived}
            </span>
          )}
          {completedLabel && <span className="meta-done">完成于 {completedLabel}</span>}
          {(memo.tags || []).map((tag) => (
            <span className="meta-tag" key={tag}>
              #{tag}
            </span>
          ))}
          {memo.dueAt && (
            <span className={`meta-due ${overdue ? 'is-overdue' : ''}`}>
              {overdue ? '逾期 · ' : ''}
              {formatDue(memo.dueAt)}
            </span>
          )}
          {memo.reminderAt && memo.status === 'open' && (
            <span className="meta-alarm" title={`提醒时间 ${formatDate(memo.reminderAt)}`}>
              <Icon name="bell" size={11} />
              {formatDue(memo.reminderAt)}
            </span>
          )}
          {attachCount > 0 && (
            <span className="meta-note" title={`${attachCount} 张截图`}>
              <Icon name="image" size={12} />
              {attachCount}
            </span>
          )}
          {memo.note && (
            <span className="meta-note" title={memo.note}>
              <Icon name="note" size={12} />
              备注
            </span>
          )}
          {isTrash && memo.deletedAt && <span className="meta-due">删除于 {formatDate(memo.deletedAt)}</span>}
        </div>
      </div>

      {canPin && (
        <button
          type="button"
          className={`pin-btn ${memo.pinned ? 'is-on' : ''}`}
          aria-label={memo.pinned ? '取消置顶' : '置顶'}
          aria-pressed={Boolean(memo.pinned)}
          title={memo.pinned ? '已置顶，点击取消' : '置顶'}
          onClick={(e) => {
            // 卡片本身是 role="button"（打开详情），置顶不能连带触发它
            e.stopPropagation()
            onPin?.(memo)
          }}
        >
          <Icon name="pin" size={14} />
        </button>
      )}

      <div className="memo-actions">
        {isTrash ? (
          <>
            <button
              type="button"
              className="mini-btn"
              onClick={(e) => {
                e.stopPropagation()
                onRestore(memo)
              }}
            >
              恢复
            </button>
            <button
              type="button"
              className="mini-btn danger"
              onClick={(e) => {
                e.stopPropagation()
                onPurge(memo)
              }}
            >
              彻底删除
            </button>
          </>
        ) : (
          <>
            {memo.repeatId && (
              <button
                type="button"
                className="mini-btn"
                title={memo.skippedAt ? '取消跳过，回到未完成' : '只跳过今天，明天照常出现'}
                onClick={(e) => {
                  e.stopPropagation()
                  onSkip?.(memo, !memo.skippedAt)
                }}
              >
                {memo.skippedAt ? '取消跳过' : '跳过'}
              </button>
            )}
            {archived ? (
              <button
                type="button"
                className="mini-btn"
                onClick={(e) => {
                  e.stopPropagation()
                  onArchive(memo, false)
                }}
              >
                取消归档
              </button>
            ) : (
              <button
                type="button"
                className="icon-btn"
                aria-label="归档"
                title="归档"
                onClick={(e) => {
                  e.stopPropagation()
                  onArchive(memo, true)
                }}
              >
                <Icon name="archive" size={15} />
              </button>
            )}
            <button
              type="button"
              className="icon-btn"
              aria-label="删除"
              title="移入回收站"
              onClick={(e) => {
                e.stopPropagation()
                onDelete(memo)
              }}
            >
              <Icon name="trash" size={15} />
            </button>
          </>
        )}
      </div>
    </div>
  )
}

export default function MemoList({
  groups,
  view,
  counts,
  total,
  ready,
  emptyText,
  selectedId,
  onSelect,
  onToggle,
  onDelete,
  onRestore,
  onPurge,
  onArchive,
  onEmptyTrash,
  rules = [],
  onSkip,
  onPin
}) {
  const ruleById = new Map(rules.map((rule) => [rule.id, rule]))
  /**
   * 分组折叠状态。默认收起「已完成 / 归档」两组：它们在「全部 / 今天 / 本周」里是背景信息，
   * 展开着会把真正要看的未完成事项挤到屏幕外。
   * 只做组件内 state，不持久化（用户没要求，跨会话记忆反而会让"东西去哪了"更难排查）。
   */
  const [collapsed, setCollapsed] = useState(() => new Set(['done', 'archived']))

  const toggleGroup = (key) => {
    setCollapsed((prev) => {
      const next = new Set(prev)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }

  if (!ready) {
    return (
      <div className="list-area">
        <div className="skeleton" />
        <div className="skeleton" />
        <div className="skeleton short" />
      </div>
    )
  }

  if (total === 0) {
    return (
      <div className="list-area empty">
        <div className="empty-mark">
          <Icon name="note" size={22} />
        </div>
        <p className="empty-title">{emptyText.title}</p>
        <p className="empty-sub">{emptyText.sub}</p>
      </div>
    )
  }

  return (
    <div className="list-area">
      {view === 'trash' && total > 0 && (
        <div className="list-head">
          <span>回收站共 {total} 条</span>
          <button type="button" className="text-btn danger" onClick={onEmptyTrash}>
            清空回收站
          </button>
        </div>
      )}

      {groups.map((group) => {
        // 只有带标题的组（未完成 / 已完成 / 归档）可折叠；
        // done / archive / trash 视图是单组平铺（label 为空），没有组头也就没有折叠。
        const collapsible = Boolean(group.label)
        const isCollapsed = collapsible && collapsed.has(group.key)
        return (
          <section className="group" key={group.key}>
            {collapsible && (
              <button
                type="button"
                className={`group-head ${isCollapsed ? 'is-collapsed' : ''}`}
                aria-expanded={!isCollapsed}
                onClick={() => toggleGroup(group.key)}
              >
                <Icon name="chevron" size={12} className="group-caret" />
                <span>{group.label}</span>
                <span className="group-count">{group.items.length}</span>
              </button>
            )}
            {!isCollapsed && (
              <div className="group-body">
                {group.items.map((memo) => (
                  <MemoRow
                    key={memo.id}
                    memo={memo}
                    view={view}
                    active={selectedId === memo.id}
                    rule={memo.repeatId ? ruleById.get(memo.repeatId) || null : null}
                    onSelect={onSelect}
                    onToggle={onToggle}
                    onDelete={onDelete}
                    onRestore={onRestore}
                    onPurge={onPurge}
                    onArchive={onArchive}
                    onSkip={onSkip}
                    onPin={onPin}
                  />
                ))}
              </div>
            )}
          </section>
        )
      })}
      <p className="list-foot">
        当前显示 {total} 条
        {counts ? ` · 共 ${counts.total} 条` : ''}
      </p>
    </div>
  )
}
