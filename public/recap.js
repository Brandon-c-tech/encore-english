import { goals, summarize } from './goals.js'

const escape = (value) =>
  String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
const icon = (name, size = 16) =>
  `<svg class="ico" width="${size}" height="${size}" aria-hidden="true"><use href="/icons.svg#${name}"></use></svg>`
const label = { missed: '可再试', prompted: '提示后说出', independent: '自主使用', transfer: '换话题也能用' }
const goalMap = new Map(goals.map((g) => [g.id, g]))
const list = (x) => (Array.isArray(x) ? x : [])
const seek = (at) => {
  if (!Number.isFinite(at) || at < 0) return ''
  const sec = Math.floor(at / 1000)
  const stamp = [Math.floor(sec / 60), sec % 60].map((n) => String(n).padStart(2, '0')).join(':')
  return `<button type="button" class="fs-seek" data-act="seek" data-id="${Math.round(at)}" aria-label="从 ${stamp} 回听">${icon('play', 12)}${stamp}</button>`
}
function goalRow(row, observations, record) {
  const goal = goalMap.get(row.id)
  if (!goal) return ''
  const evidence = observations.filter((o) => o.id === row.id).sort((a, b) => a.at - b.at)
  const counts = Object.entries(label)
    .filter(([key]) => row[key])
    .map(([key, name]) => `<span>${name} <b>${Number(row[key])}</b></span>`)
    .join('')
  return `<details class="fs-goal">
    <summary><b>${escape(goal.title)}</b><span class="fs-counts">${counts || '还没观察到机会'}</span>${icon('chevron-down')}</summary>
    <p class="fs-instruction">${escape(goal.description)}</p>
    ${
      evidence
        .map(
          (obs) => `<article class="fs-observation">
      <div class="fs-label">${record.contiguousBytes === 0 ? '' : seek(obs.at)}${label[obs.state]} · 你说</div>
      <p lang="en">${escape(obs.quote)}</p>
      <p>${escape(obs.reason)}</p>
      ${obs.suggestion ? `<p class="fs-alternative"><b>试试</b><span lang="en">${escape(obs.suggestion)}</span></p>` : ''}
    </article>`,
        )
        .join('') || `<p class="fs-alternative"><b>示例</b><span lang="en">${escape(goal.example)}</span></p>`
    }
  </details>`
}

function quote(at, who, text) {
  return `<div class="fs-quote">${seek(at)}<b>${who}</b><span>${escape(text)}</span></div>`
}
function resultHTML(result) {
  const rewrites = list(result.rewrites).filter(Boolean).slice(0, 5)
  const bridges = list(result.bridges).filter(Boolean).slice(0, 3)
  return `${
    result.strength
      ? `<article class="fs-highlight"><b>这句值得保留</b>
    ${quote(result.strengthAt, '你', result.strengthQuote)}<p>${escape(result.strength)}</p></article>`
      : ''
  }
    ${result.next ? `<div class="fs-next">${icon('target', 18)}<p><b>下次试试</b> ${escape(String(result.next).replace(/^下次(?:通话时)?(?:试试|试着|尽量)?[，、 ]*/, ''))}</p></div>` : ''}
    ${
      rewrites.length
        ? `<details open class="fs-examples"><summary>换个说法 <span>${rewrites.length} 句</span>${icon('chevron-down')}</summary>
      ${rewrites
        .map(
          (x) => `<article>
        ${quote(x.at, '你', x.original)}
        <div class="version"><span>随和</span><div lang="en">${escape(x.casual)}</div></div>
        <div class="version"><span>清晰</span><div lang="en">${escape(x.clear)}</div></div>
        <p>${escape(x.why)}</p></article>`,
        )
        .join('')}</details>`
        : ''
    }
    ${
      bridges.length
        ? `<details open class="fs-examples"><summary>还可以怎么聊 <span>${bridges.length} 处</span>${icon('chevron-down')}</summary>
      ${bridges
        .map(
          (x) => `<article>
        ${quote(x.at, '搭档', x.heard)}${quote(x.userAt, '你', x.original)}
        <div class="version"><span>接话</span><div lang="en">${escape(x.reply)}</div></div>
        <p>${escape(x.reason)}</p></article>`,
        )
        .join('')}</details>`
        : ''
    }`
}

export function freestyleReview(record, { pending = false, error = '' } = {}) {
  const turns = list(record.turns).filter((t) => t?.role === 'user' && typeof t.text === 'string')
  const voices = new Map(turns.map((t) => [t.id, t]))
  const hasEnglish = turns.some((t) => /[A-Za-z]/.test(t.text))
  const plan = list(record.plan).filter((id) => goalMap.has(id))
  const observations = []
  const used = new Set()
  for (const obs of list(record.observations)) {
    if (!obs) continue
    const t = voices.get(obs.turnId)
    if (
      !t ||
      !Object.hasOwn(label, obs.state) ||
      !plan.includes(obs.id) ||
      !obs.quote ||
      !t.text.includes(obs.quote)
    )
      continue
    const key = obs.id + '|' + obs.turnId
    if (used.has(key)) continue
    used.add(key)
    observations.push({ ...obs, at: t.at })
  }
  const rows = summarize(plan, observations)
  const takeaway =
    observations.find((x) => x.state === 'missed' && x.suggestion) || observations.find((x) => x.suggestion)
  return `<section class="reviewBlock fs-summary">
    <h3>${icon('sparkles', 18)}自由通话复盘</h3>
    <p class="small">${observations.length ? '展开目标，点击时间回听对应原话。' : '教练暂时没有标记到具体片段。'}转写可能有误，请以录音为准。</p>
    ${rows.map((row) => goalRow(row, observations, record)).join('')}
    ${
      record.recap
        ? resultHTML(record.recap)
        : `
      ${takeaway ? `<article class="fs-highlight"><b>再试一次</b>${quote(takeaway.at, '你', takeaway.quote)}<p>${escape(takeaway.reason)}</p><p class="fs-alternative"><b>试试</b><span lang="en">${escape(takeaway.suggestion)}</span></p></article>` : ''}
      ${error ? `<p role="alert" class="danger">${escape(error)}</p>` : ''}
      ${
        hasEnglish
          ? `<div class="fs-generate">
        <button type="button" class="outline" data-act="makeRecap" ${pending ? 'disabled' : ''}>${pending ? '正在整理表达和接话建议…' : error ? '重新生成复盘' : '生成完整复盘'}</button>
        <span class="small">使用本次对话文字和练习目标，录音保留在本机。</span>
      </div>`
          : '<p class="small">这次没有可供复盘的英文回答。</p>'
      }`
    }
  </section>`
}
