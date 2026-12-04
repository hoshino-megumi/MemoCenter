/**
 * 统计卡片。
 *
 * @param {object} props
 * @param {object} props.stats 统计数据（结算类视图下已完成/归档/完成率已切到时间窗口口径）
 * @param {string} [props.scopeLabel] 时间窗口限定词（如「近 7 天」）。
 *   结算类视图下这些数字随窗口变化，完成率与其它视图口径不同，必须标出以免误解；
 *   「全部」不设窗口时传空串，标签保持为「完成率」。
 */
export default function StatsBar({ stats, scopeLabel = '' }) {
  const settled = stats.open + stats.done
  const rateLabel = scopeLabel ? `${scopeLabel}完成率` : '完成率'
  const items = [
    {
      key: 'open',
      label: '未完成',
      value: stats.open,
      sub: `今日到期 ${stats.todayDue}`
    },
    { key: 'done', label: '已完成', value: stats.done },
    {
      key: 'archived',
      label: '归档',
      value: stats.archived,
      sub: stats.skipped > 0 ? `含跳过 ${stats.skipped}` : undefined
    },
    { key: 'overdue', label: '已逾期', value: stats.overdue, tone: stats.overdue > 0 ? 'danger' : '' },
    { key: 'rate', label: rateLabel, value: `${stats.rate}%`, sub: `${stats.done}/${settled}` }
  ]

  return (
    <div className="stats">
      {items.map((item) => (
        <div className={`stat ${item.tone || ''}`} key={item.key}>
          <div className="stat-head">
            <span>{item.label}</span>
            {item.sub && <span className="stat-sub">{item.sub}</span>}
          </div>
          <div className="stat-value">{item.value}</div>
        </div>
      ))}
    </div>
  )
}
