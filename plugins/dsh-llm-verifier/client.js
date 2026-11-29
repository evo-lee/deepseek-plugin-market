/**
 * Client half of `dsh-llm-verifier`.
 *
 * Two entries in `sidebar.settings`:
 *   - `settings.section.icon` — the nav glyph (the ranked-bars mark).
 *   - `settings.section`      — the page: backend readiness and the runs this
 *                               Host process performed, read from the route
 *                               `index.js` registers.
 *
 * The settings shell owns the dialog, the navigation rail and the panel title,
 * so this file renders the page body only.
 */
window.__ModuleLoader__.load({
  id: 'dsh-llm-verifier',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useCallback, useEffect, useRef, useState } = React

    const NS = 'llmVerifier'
    const SLOT = 'settings.section'
    const ICON_SLOT = 'settings.section.icon'
    const STATE_URL = '/api/llm-verifier/state'
    const POLL_MS = 15_000
    const TIMEOUT_MS = 15_000
    const MAX_RUNS = 20
    /** Shown once the curve or the candidate list is longer than this. */
    const VISIBLE_ROWS = 6

    const copy = {
      zh: {
        nav: 'LLM 验证器',
        title: 'LLM 验证器',
        intro: '用验证模型对 20 级字母评分给出的概率分布打分，再据此排序候选或画出进度曲线。',
        refresh: '刷新',
        loading: '读取中…',
        unavailable: '运行记录不可用',
        empty: '还没有运行记录。让 Agent 调用 verifier_select、verifier_compare 或 verifier_track 后，记录会出现在这里。',
        historyNote: '最多保留 20 条运行；更早的记录会被丢弃，Harness 重启后清空。',
        backend: '验证后端',
        checking: '正在检查验证后端…',
        backendUnknown: '验证后端状态不可用',
        configured: '已配置密钥',
        notConfigured: '未配置密钥',
        setupHint: '在 ~/.dsh/.env 中设置 DEEPSEEK_API_KEY，或在启动 Harness 的环境里导出它。缺密钥时工具会直接报配置错误，不会给出猜测的分数。',
        model: '模型',
        keyRef: '密钥',
        legendSelect: '0 = 最差，1 = 最好。相邻差距小于 0.05 属于噪声。',
        legendCompare: '0 = 最差，1 = 最好。单次对调只比较一对，不抵消位置偏好。',
        legendTrack: '0 = 没有任何有效进展，1 = 已验证完成。平台期通常意味着方向错了。',
        finalWord: '最终进度',
        kindSelect: 'Best-of-N 选择',
        kindCompare: 'A/B 对比',
        kindTrack: '进度跟踪',
        winner: '胜出',
        tie: '平局',
        candidate: '候选',
        step: '步',
        candidatesWord: '个候选',
        comparisonsWord: '次比较',
        callsWord: '次调用',
        inputWord: '输入',
        outputWord: '输出',
        running: '运行中',
        failed: '失败',
        duration: '耗时',
        ties: '次验证调用失败，已按平局计分',
        criteria: '判据',
        moreHidden: '项未显示',
        lastOf: '最近',
        topOf: '前',
        of: '/',
        showingLastGood: '显示上次成功读取的数据',
        updatedAt: '更新于',
        reasonTimeout: '请求超时',
        reasonNetwork: '网络不可用',
        reasonUnauthorized: '未授权',
        reasonForbidden: '无权访问',
        reasonHostMissing: '插件后端未加载',
        reasonServer: '服务端错误',
        reasonUnknown: '读取失败',
        retryHint: '点击刷新重试。',
      },
      en: {
        nav: 'LLM verifier',
        title: 'LLM verifier',
        intro: 'Scores work by the probability the verifier model puts on each grade of a 20-point scale, then ranks candidates or draws a progress curve.',
        refresh: 'Refresh',
        loading: 'Reading…',
        unavailable: 'Run history unavailable',
        empty: 'No runs yet. Once the agent calls verifier_select, verifier_compare or verifier_track, the run appears here.',
        historyNote: 'At most 20 runs are kept. Older runs are dropped and history resets when the Harness restarts.',
        backend: 'Verifier backend',
        checking: 'Checking verifier backend…',
        backendUnknown: 'Verifier backend status unavailable',
        configured: 'Key configured',
        notConfigured: 'No key configured',
        setupHint: 'Set DEEPSEEK_API_KEY in ~/.dsh/.env, or export it in the environment that started the Harness. Without it the tools fail with a configuration error rather than returning a guessed score.',
        model: 'Model',
        keyRef: 'Key',
        legendSelect: '0 = worst, 1 = best. Gaps under 0.05 between neighbours are noise.',
        legendCompare: '0 = worst, 1 = best. One directed call does not cancel position bias.',
        legendTrack: '0 = nothing useful done, 1 = verified complete. A plateau usually means a wrong approach.',
        finalWord: 'Final progress',
        kindSelect: 'Best-of-N selection',
        kindCompare: 'A/B comparison',
        kindTrack: 'Progress tracking',
        winner: 'winner',
        tie: 'tie',
        candidate: 'Candidate',
        step: 'step',
        candidatesWord: 'candidates',
        comparisonsWord: 'comparisons',
        callsWord: 'calls',
        inputWord: 'in',
        outputWord: 'out',
        running: 'Running',
        failed: 'Failed',
        duration: 'took',
        ties: 'verifier call(s) failed and were scored as ties',
        criteria: 'Criteria',
        moreHidden: 'not shown',
        lastOf: 'last',
        topOf: 'top',
        of: 'of',
        showingLastGood: 'Showing the last successful reading',
        updatedAt: 'Updated',
        reasonTimeout: 'Request timed out',
        reasonNetwork: 'Network unavailable',
        reasonUnauthorized: 'Not authorized',
        reasonForbidden: 'Access denied',
        reasonHostMissing: 'Plugin host half is not loaded',
        reasonServer: 'Server error',
        reasonUnknown: 'Read failed',
        retryHint: 'Press Refresh to retry.',
      },
    }

    const isChinese = () => {
      try {
        return String(document.documentElement.lang || '').toLowerCase()
          .startsWith('zh')
      } catch {
        return false
      }
    }

    /**
     * Colours are theme tokens only. Refined tokens the Theme provider does
     * not list stay as fallbacks, so an unavailable name degrades to a
     * confirmed token instead of an unstyled value.
     */
    const styles = {
      section: {
        display: 'flex',
        flexDirection: 'column',
        gap: '14px',
        maxWidth: '760px',
        minWidth: 0,
        color: 'var(--dsw-alias-label-primary)',
      },
      heading: { margin: 0, fontSize: '18px', fontWeight: 600 },
      intro: {
        margin: 0,
        fontSize: '13px',
        lineHeight: '20px',
        color: 'var(--dsw-alias-label-tertiary, var(--dsw-alias-label-secondary))',
      },
      panel: {
        display: 'flex',
        flexDirection: 'column',
        gap: '6px',
        padding: '12px 14px',
        border: '0.5px solid var(--dsw-alias-border-l2)',
        borderRadius: 'var(--dsw-radius-sm, 6px)',
        background: 'var(--dsw-alias-bg-layer-1)',
      },
      warningBox: {
        display: 'flex',
        flexDirection: 'column',
        gap: '4px',
        padding: '10px 12px',
        border: '0.5px solid var(--dsw-alias-state-warn-primary)',
        borderRadius: 'var(--dsw-radius-sm, 6px)',
        background: 'var(--dsw-alias-bg-layer-1)',
      },
      panelHead: {
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: '12px',
      },
      label: { fontSize: '13px', lineHeight: '20px' },
      meta: {
        fontSize: '12px',
        lineHeight: '18px',
        color: 'var(--dsw-alias-label-secondary)',
        minWidth: 0,
      },
      faint: {
        fontSize: '12px',
        lineHeight: '18px',
        color: 'var(--dsw-alias-label-tertiary, var(--dsw-alias-label-secondary))',
        minWidth: 0,
        overflowWrap: 'anywhere',
      },
      warn: {
        fontSize: '12px',
        lineHeight: '18px',
        color: 'var(--dsw-alias-state-warn-primary)',
      },
      error: {
        fontSize: '12px',
        lineHeight: '18px',
        color: 'var(--dsw-alias-state-error-primary)',
      },
      list: {
        listStyle: 'none',
        margin: 0,
        padding: 0,
        display: 'flex',
        flexDirection: 'column',
      },
      row: {
        display: 'flex',
        flexDirection: 'column',
        gap: '6px',
        padding: '14px 0',
        borderBottom: '0.5px solid var(--dsw-alias-border-l2)',
        minWidth: 0,
      },
      rowHead: {
        display: 'flex',
        alignItems: 'baseline',
        justifyContent: 'space-between',
        gap: '16px',
        minWidth: 0,
      },
      runTitle: {
        fontSize: '14px',
        lineHeight: '20px',
        fontWeight: 500,
        overflow: 'hidden',
        textOverflow: 'ellipsis',
        display: '-webkit-box',
        WebkitLineClamp: 2,
        WebkitBoxOrient: 'vertical',
        minWidth: 0,
      },
      bar: {
        height: '6px',
        borderRadius: 'var(--dsw-radius-xs, 3px)',
        background: 'var(--dsw-alias-interactive-bg-hover, var(--dsw-alias-border-l1))',
        overflow: 'hidden',
      },
      barFill: { height: '100%', borderRadius: 'var(--dsw-radius-xs, 3px)' },
      scoreRow: {
        display: 'grid',
        gridTemplateColumns: 'minmax(96px, max-content) 1fr 52px',
        alignItems: 'center',
        gap: '10px',
        fontVariantNumeric: 'tabular-nums',
        minWidth: 0,
      },
      button: {
        padding: '3px 10px',
        border: '0.5px solid var(--dsw-alias-border-l2)',
        borderRadius: 'var(--dsw-radius-sm, 6px)',
        background: 'transparent',
        color: 'var(--dsw-alias-label-secondary)',
        fontFamily: 'inherit',
        fontSize: '12px',
        lineHeight: '18px',
        cursor: 'pointer',
      },
      chip: {
        display: 'inline-block',
        padding: '0 6px',
        borderRadius: 'var(--dsw-radius-sm, 6px)',
        fontSize: '11px',
        lineHeight: '18px',
        color: 'var(--dsw-alias-label-secondary)',
        background: 'var(--dsw-alias-bg-layer-2)',
      },
    }

    const kindLabel = (t, kind) => kind === 'select'
      ? t('kindSelect')
      : kind === 'compare'
        ? t('kindCompare')
        : kind === 'track'
          ? t('kindTrack')
          : String(kind)

    const clock = (at) => {
      const date = new Date(at)
      const time = date.toLocaleTimeString(isChinese() ? 'zh-CN' : 'en-GB',
        { hour: '2-digit', minute: '2-digit', second: '2-digit' })
      if (date.toDateString() === new Date().toDateString()) return time
      return `${date.toLocaleDateString(isChinese() ? 'zh-CN' : 'en-GB',
        { month: '2-digit', day: '2-digit' })} ${time}`
    }

    const digits = (value, places = 3) =>
      (typeof value === 'number' && Number.isFinite(value)
        ? value.toFixed(places)
        : '—')

    /** Token counts: exact below 1000, one decimal above, never "0k". */
    const tokens = (value) => {
      if (typeof value !== 'number' || !Number.isFinite(value)) return '—'
      if (value < 1000) return String(value)
      return `${(value / 1000).toFixed(1)}k`
    }

    const stepLabel = (n) => (isChinese() ? `第 ${n} 步` : `Step ${n}`)

    /** One labelled bar with its numeric value; the bar is decorative. */
    const scoreRow = (key, label, value, accent) => h('div', {
      key, style: styles.scoreRow,
    }, [
      h('span', { key: 'l', style: styles.faint }, label),
      h('span', { key: 'b', style: styles.bar, 'aria-hidden': true }, h('span', {
        style: {
          ...styles.barFill,
          display: 'block',
          width: `${Math.max(0, Math.min(1, Number(value) || 0)) * 100}%`,
          background: accent
            ? 'var(--dsw-alias-brand-primary)'
            : 'var(--dsw-alias-label-secondary)',
        },
      })),
      h('span', {
        key: 'v',
        style: { ...styles.faint, textAlign: 'right' },
      }, digits(value)),
    ])

    const truncationNote = (t, hidden, scope) => h('div', {
      key: `hidden-${scope}`, style: styles.faint,
    }, `${scope === 'select' ? t('topOf') : t('lastOf')} ${VISIBLE_ROWS} `
      + `${t('of')} ${hidden + VISIBLE_ROWS} · ${hidden} ${t('moreHidden')}`)

    /** Per-run scores, one row per scored unit. */
    const scoresOf = (t, run) => {
      const scores = Array.isArray(run.scores) ? run.scores : []

      if (run.kind === 'compare') {
        const [a, b] = scores
        const tie = typeof a === 'number' && a === b
        return [
          scoreRow('a', `${t('candidate')} A${!tie && a > b ? ` · ${t('winner')}` : ''}`, a, !tie && a > b),
          scoreRow('b', `${t('candidate')} B${!tie && b > a ? ` · ${t('winner')}` : ''}`, b, !tie && b > a),
          tie ? h('div', { key: 'tie', style: styles.faint }, t('tie')) : null,
        ].filter(Boolean)
      }

      if (run.kind === 'track') {
        const steps = Array.isArray(run.checkpoints) ? run.checkpoints : []
        const from = Math.max(0, scores.length - VISIBLE_ROWS)
        const rows = scores.slice(from).map((value, i) => {
          const index = from + i
          return scoreRow(
            `s${index}`,
            stepLabel(steps[index] ?? index + 1),
            value,
            index === scores.length - 1,
          )
        })
        if (scores.length > VISIBLE_ROWS) {
          rows.unshift(truncationNote(t, scores.length - VISIBLE_ROWS, 'track'))
        }
        if (typeof run.final === 'number') {
          rows.push(h('div', { key: 'final', style: styles.meta },
            `${t('finalWord')} ${digits(run.final)}`))
        }
        return rows
      }

      const ranking = Array.isArray(run.ranking)
        ? run.ranking
        : scores.map((_, i) => i)
      const rows = ranking.slice(0, VISIBLE_ROWS).map((index) => scoreRow(
        `c${index}`,
        `${t('candidate')} ${index}${index === run.winner ? ` · ${t('winner')}` : ''}`,
        scores[index],
        index === run.winner,
      ))
      if (ranking.length > VISIBLE_ROWS) {
        rows.push(truncationNote(t, ranking.length - VISIBLE_ROWS, 'select'))
      }
      return rows
    }

    /** One run: what it was, what it cost, what it scored. */
    const runRow = (t, run) => {
      const facts = []
      if (run.candidates) {
        facts.push(`${run.candidates} ${t('candidatesWord')}`)
      }
      if (run.steps) facts.push(`${run.steps} ${t('step')}`)
      if (run.comparisons) {
        facts.push(`${run.comparisons} ${t('comparisonsWord')}`)
      }
      if (run.usage?.calls) facts.push(`${run.usage.calls} ${t('callsWord')}`)
      if (run.usage?.inputTokens || run.usage?.outputTokens) {
        facts.push(`${t('inputWord')} ${tokens(run.usage?.inputTokens)} / `
          + `${t('outputWord')} ${tokens(run.usage?.outputTokens)}`)
      }
      if (run.durationMs) {
        facts.push(`${t('duration')} ${(run.durationMs / 1000).toFixed(1)}s`)
      }

      let status
      if (run.status === 'running') {
        const done = run.progress?.done
        const total = run.progress?.total
        status = typeof done === 'number' && typeof total === 'number'
          ? `${t('running')} ${done}/${total}`
          : t('running')
      } else if (run.status === 'error') {
        status = t('failed')
      }

      return h('li', { key: run.id, style: styles.row }, [
        h('div', { key: 'head', style: styles.rowHead }, [
          h('span', {
            key: 'title',
            style: styles.runTitle,
            title: run.problem || undefined,
          }, run.problem || kindLabel(t, run.kind)),
          h('span', {
            key: 'kind',
            style: { ...styles.faint, whiteSpace: 'nowrap' },
          }, status ?? `${kindLabel(t, run.kind)} · ${clock(run.at)}`),
        ]),
        facts.length
          ? h('div', { key: 'facts', style: styles.meta }, facts.join(' · '))
          : null,
        Array.isArray(run.criteria) && run.criteria.length > 0
          ? h('div', { key: 'criteria', style: styles.faint },
            `${t('criteria')}: ${run.criteria.join(', ')}`)
          : null,
        run.error
          ? h('div', { key: 'error', style: styles.error, role: 'alert' },
            run.error)
          : scoresOf(t, run),
        run.status !== 'error' && run.failures > 0
          ? h('div', { key: 'ties', style: styles.warningBox },
            h('span', { style: styles.warn },
              `${run.failures} ${t('ties')}`))
          : null,
      ])
    }

    /**
     * Backend readiness. Only a successful read can say "not configured":
     * a pending or failed read must not claim the key is missing.
     */
    const backendPanel = (t, state) => {
      if (state.status === 'loading') {
        return h('div', { style: styles.panel },
          h('span', { style: styles.faint }, t('checking')))
      }
      if (state.status === 'error') {
        return h('div', { style: styles.panel }, [
          h('span', { key: 'l', style: styles.label }, t('backend')),
          h('span', { key: 's', style: styles.faint }, t('backendUnknown')),
        ])
      }
      const backend = state.data?.backend
      const configured = backend?.configured === true
      return h('div', { style: styles.panel }, [
        h('div', { key: 'head', style: styles.panelHead }, [
          h('span', { key: 'l', style: styles.label }, t('backend')),
          h('span', {
            key: 's',
            style: { ...styles.faint, whiteSpace: 'nowrap' },
          }, configured ? t('configured') : t('notConfigured')),
        ]),
        h('div', { key: 'meta', style: styles.faint },
          `${t('model')} ${backend?.model ?? '—'} · ${t('keyRef')} ${backend?.keyRef ?? '—'}`),
        configured
          ? null
          : h('div', { key: 'hint', style: styles.warningBox },
            h('span', { style: styles.warn }, t('setupHint'))),
      ])
    }

    /** Route failure mapped onto localized copy; the raw code stays out of the UI. */
    const failureText = (t, reason) => {
      const text = String(reason ?? '')
      const status = /^http-(\d{3})$/.exec(text)
      if (text === 'timeout' || /aborted|timed? ?out/i.test(text)) {
        return t('reasonTimeout')
      }
      if (/fetch failed|failed to fetch|network|econnrefused|load failed/i
        .test(text)) {
        return t('reasonNetwork')
      }
      if (status) {
        const code = Number(status[1])
        if (code === 401) return `${t('reasonUnauthorized')} (401)`
        if (code === 403) return `${t('reasonForbidden')} (403)`
        if (code === 404 || code === 405) return t('reasonHostMissing')
        if (code >= 500) return `${t('reasonServer')} (${code})`
        return `HTTP ${code}`
      }
      return t('reasonUnknown')
    }

    const legendOf = (t, run) => run.kind === 'track'
      ? t('legendTrack')
      : run.kind === 'compare'
        ? t('legendCompare')
        : t('legendSelect')

    const Page = ({ t }) => {
      const [state, setState] = useState({ status: 'loading' })
      const [busy, setBusy] = useState(false)
      const alive = useRef(true)
      const inFlight = useRef(undefined)

      const load = useCallback(async () => {
        if (inFlight.current !== undefined) inFlight.current.abort()
        const controller = new AbortController()
        inFlight.current = controller
        const signal = AbortSignal.any
          ? AbortSignal.any([controller.signal, AbortSignal.timeout(TIMEOUT_MS)])
          : controller.signal
        setBusy(true)
        try {
          const response = await fetch(STATE_URL, {
            headers: { accept: 'application/json' },
            credentials: 'same-origin',
            signal,
          })
          if (!response.ok) throw new Error(`http-${response.status}`)
          const data = await response.json()
          if (alive.current) setState({ status: 'ready', data })
        } catch (error) {
          if (!alive.current || controller.signal.aborted) return
          const reason = String(error?.message ?? error)
          setState((previous) => previous.status === 'ready'
            ? { ...previous, stale: true }
            : { status: 'error', reason })
        } finally {
          if (inFlight.current === controller) inFlight.current = undefined
          if (alive.current) setBusy(false)
        }
      }, [])

      useEffect(() => {
        alive.current = true
        load()
        const timer = setInterval(() => {
          if (document.visibilityState !== 'hidden') load()
        }, POLL_MS)
        return () => {
          alive.current = false
          clearInterval(timer)
          if (inFlight.current !== undefined) inFlight.current.abort()
        }
      }, [load])

      const runs = Array.isArray(state.data?.runs) ? state.data.runs : []
      const loaded = state.status === 'ready'

      let body
      if (state.status === 'loading') {
        body = h('div', { key: 'loading', style: styles.meta }, t('loading'))
      } else if (state.status === 'error') {
        body = h('div', {
          key: 'error', style: styles.error, role: 'alert',
        }, `${t('unavailable')} — ${failureText(t, state.reason)} ${t('retryHint')}`)
      } else if (runs.length === 0) {
        body = h('div', { key: 'empty', style: styles.meta }, [
          h('div', { key: 'a' }, t('empty')),
          h('div', { key: 'b', style: { ...styles.faint, marginTop: '4px' } },
            t('historyNote')),
        ])
      } else {
        body = h('ul', { key: 'runs', style: styles.list },
          runs.map((run) => runRow(t, run)))
      }

      const legends = [...new Set(runs.slice(0, 3).map((run) => legendOf(t, run)))]

      return h('div', {
        style: styles.section,
        'aria-busy': busy ? 'true' : 'false',
      }, [
        h('div', { key: 'head', style: styles.panelHead }, [
          h('h2', { key: 'h', style: styles.heading }, t('title')),
          h('button', {
            key: 'refresh',
            type: 'button',
            style: { ...styles.button, opacity: busy ? 0.6 : 1 },
            disabled: busy,
            onClick: () => { load() },
          }, t('refresh')),
        ]),
        h('p', { key: 'intro', style: styles.intro }, t('intro')),
        loaded && state.stale
          ? h('div', { key: 'stale', style: styles.meta },
            `${t('showingLastGood')}${state.data?.fetchedAt
              ? ` · ${t('updatedAt')} ${clock(state.data.fetchedAt)}`
              : ''}`)
          : null,
        backendPanel(t, state),
        legends.length
          ? h('div', { key: 'legend', style: styles.faint }, legends.join(' '))
          : null,
        body,
        loaded && runs.length >= MAX_RUNS
          ? h('div', { key: 'more', style: styles.faint }, t('historyNote'))
          : null,
      ])
    }

    /** The nav glyph: three ranked bars, matching the bundle icon. */
    const NavIcon = ({ size = 16 }) => h('svg', {
      viewBox: '0 0 36 36',
      width: size,
      height: size,
      'aria-hidden': true,
      style: { display: 'block' },
    }, [
      h('rect', { key: 'a', x: 4.5, y: 19, width: 6, height: 10, rx: 1.5, fill: 'currentColor', opacity: 0.45 }),
      h('rect', { key: 'b', x: 15, y: 13, width: 6, height: 16, rx: 1.5, fill: 'currentColor', opacity: 0.45 }),
      h('rect', { key: 'c', x: 25.5, y: 7, width: 6, height: 22, rx: 1.5, fill: 'currentColor' }),
    ])

    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        let t = (key) => copy.zh[key] ?? key
        let localized = false
        try {
          ctx.effect(() => ctx.locale.register(NS, copy), 'llm-verifier: copy')
          const bound = ctx.locale.bind(NS)
          if (typeof bound === 'function') {
            t = bound
            localized = true
          }
        } catch {
          // Keep the literal fallback copy so the page still renders.
        }

        const iconOptions = { name: ICON_SLOT, id: 'llm-verifier' }
        ctx.slots.inject(ICON_SLOT, () => ctx.slots.register(
          iconOptions, () => h(NavIcon)))

        const options = {
          name: SLOT,
          id: 'llm-verifier',
          order: 90,
          label: () => t('nav'),
        }
        if (localized) options.locale = NS
        ctx.slots.inject(SLOT, () => ctx.slots.register(
          options, () => h(Page, { t })))
      },
    }
  },
})
