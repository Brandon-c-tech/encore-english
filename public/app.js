import { Practice, api, audioConstraints, audioError, voiceUrl } from './audio.js'

import { archiveNotice } from './journal.js'
import { Freestyle } from './live.js'
import { goals, recommend } from './goals.js'
import { freestyleReview } from './recap.js'

const $ = (sel) => document.querySelector(sel)
const $$ = (sel) => [...document.querySelectorAll(sel)]
const app = $('#app'),
  modal = $('#modal')
const esc = (s = '') =>
  String(s)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
const num = (n) => String(n).padStart(2, '0')
const stamp = (ms) => num(Math.floor(ms / 60000)) + ':' + num(Math.floor(ms / 1000) % 60)
const when = (iso) =>
  new Date(iso).toLocaleString('zh-CN', {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  })
const icon = (name, size = 18) =>
  `<svg aria-hidden="true" width="${size}" height="${size}" class="ico"><use href="/icons.svg?v=2#${name}"></use></svg>`
const btn = (action, label, cls = '', id = '', title = '') =>
  `<button type="button" class="${cls}" data-act="${action}" data-id="${esc(id)}" ${title ? 'title="' + esc(title) + '" aria-label="' + esc(title) + '"' : ''}>${label}</button>`
const listen = (file, label = '') =>
  btn(
    'listen',
    icon('volume-2', 17) + label,
    'listen' + (label ? ' withText' : ''),
    file,
    '播放英文' + (label ? '开场' : '示范'),
  )
const link = (url, label) =>
  `<a href="${esc(url)}" target="_blank" rel="noopener noreferrer">${esc(label)}${icon('arrow-up-right', 15)}</a>`
const partner = () => esc(data.profile.partner)
const prefsKey = () => 'encore-prefs:' + data.profile.id
let data,
  records = [],
  prefs = {},
  page = 'free',
  idx = 0,
  tab = 'tips',
  filter = 'all',
  detail = '',
  pendingReview = '',
  active = null
let sample, noticeTimer, meterTimer, testStream, testCtx, animation, screenAwake, backup
const kind = (r) =>
  r.focus === 'freestyle'
    ? 'Freestyle'
    : r.focus === 'phrase'
      ? '原句跟练'
      : r.focus === 'extend'
        ? '话题延展'
        : '场景还原'
const scene = () => data.scenes[idx]
const lesson = () => data.lessons[scene().id]
const extended = () => prefs.focus === 'extend'
const local = () => prefs.mode === 'guided'
const count = (id) => records.filter((r) => r.sceneId === id && r.contiguousBytes > 0).length
const complete = (id) =>
  records.some((r) => r.sceneId === id && r.status === 'complete' && r.contiguousBytes > 0)
const sourceList = (keys) =>
  `<div class="links">${keys
    .filter((k) => Object.hasOwn(data.profile.sources, k))
    .map((k) => link(...data.profile.sources[k]))
    .join('')}</div>`
function savePrefs() {
  try {
    localStorage.setItem(prefsKey(), JSON.stringify({ ...prefs, idx }))
  } catch {}
}
function notify(message) {
  clearTimeout(noticeTimer)
  ;(modal.open ? modal : document.body).append($('#notice'))
  $('#notice').textContent = message
  $('#notice').hidden = false
  noticeTimer = setTimeout(() => ($('#notice').hidden = true), 4800)
}
function haltAudio() {
  if (sample) {
    sample.pause()
    sample = null
  }
  $$('.listen.on').forEach((el) => el.classList.remove('on'))
  $$('audio').forEach((el) => el.pause())
}
async function preview(button) {
  const same = button.classList.contains('on')
  haltAudio()
  if (same) return
  sample = new Audio(voiceUrl(button.dataset.id))
  sample.playbackRate = prefs.speed
  button.classList.add('on')
  sample.onended = () => button.classList.remove('on')
  try {
    await sample.play()
  } catch (e) {
    button.classList.remove('on')
    if (e.name !== 'AbortError') notify('无法播放示范，请检查浏览器的音频设置。')
  }
}
let plan = null,
  topic = 'open',
  custom = ''
const recapPending = new Set(),
  recapErrors = new Map()
const getGoal = (id) => goals.find((g) => g.id === id)
const goalIcon = {
  followup: 'messages-square',
  priority: 'list-ordered',
  story: 'book-open',
  stance: 'speech',
  tradeoff: 'scale',
  trust: 'badge-check',
}
const choices = () => [{ id: 'open', title: '和朋友计划旅行' }, ...data.scenes]
function freeSetup() {
  const title = topic === 'custom' ? custom : choices().find((x) => x.id === topic)?.title || '自由聊天'
  const suggested = recommend(records.filter((x) => x.status !== 'recording'))
  const focus = data.profile.topicFocus[topic]
  if (focus && !suggested.includes(focus)) suggested[2] = focus
  if (focus) suggested.sort((a, b) => Number(b === focus) - Number(a === focus))
  return {
    ...prefs,
    selection: plan ? 'manual' : 'suggested',
    topic,
    custom: topic === 'custom' ? custom : '',
    plan: plan || suggested,
    title,
  }
}
function freeHome() {
  const setup = freeSetup()
  const recent = records.find(
    (x) => x.focus === 'freestyle' && x.status !== 'recording' && x.turns.some((t) => t.role === 'user'),
  )
  return `<section class="hero freestyle">
 <div class="intro">
 <div class="speaker"><span class="soundMark">${icon('audio-lines', 20)}</span> ${partner()} <i></i> <span class="tag">AI 英语搭档</span></div>
 <h1>Freestyle</h1>
 <p>像打电话一样聊英语，随时插话，慢慢想也没关系。</p>
 <div class="actions">${btn('dial', icon('phone', 19) + (data.live ? '开始通话' : '配置语音通话'), 'primary start')}${btn('topics', '<span>' + esc(setup.title) + '</span>' + icon('chevron-down', 17), 'mode', '', '更换开场话题')}</div>
 <div class="freePrivacy">${icon('lock-keyhole', 14)} 分轨录音存本机 · OpenAI 语音和文字按量计费${data.mentorModel && data.live ? (prefs.coachTier === 'fast' ? ' · 教练快速档' : ' · 教练标准档') : ''}</div>
 </div></section>
 <section class="freeGoals"><div class="goalHead"><div><h2>这次练什么</h2>
 <p>${plan ? '已自选目标。' : data.profile.topicFocus[topic] ? '根据这段会议推荐。' : recent ? '根据最近的通话推荐。' : '为你和 ' + partner() + ' 的对话选了三个目标。'}教练会换个情境，让你再用一次。</p></div>
 ${btn('goals', icon('sliders-horizontal', 16) + '调整目标', 'outline')}</div>
 <div class="goalCards">${setup.plan
   .map((id) => {
     const g = getGoal(id)
     const retry = recent?.observations?.findLast((x) => x.id === id)
     const example = retry && ['missed', 'prompted'].includes(retry.state) && retry.suggestion
     return `<article class="paper"><h3><span>${icon(goalIcon[id], 19)}</span>${g.title}</h3><p>${g.description}</p>${example ? '<small>上次通话的接话建议</small>' : ''}<div lang="en">${esc(example || g.example)}</div></article>`
   })
   .join('')}</div></section>
 <section class="backIn">${recent ? btn('detail', icon('history') + '回听上次通话 · ' + stamp(recent.durationMs), 'textButton', recent.id) : ''}
 ${btn('nav', icon('list-music') + esc(data.profile.title) + ' · ' + data.scenes.length + ' 个分段练习' + icon('arrow-right', 16), 'textButton', 'studio')}</section>`
}
function editGoals() {
  show(
    '调整通话目标',
    `<div class="modalBody"><p class="small">选 2–3 项。教练会在聊天中创造机会，优先让你自己开口。</p>
 <div class="goalPicker">${goals.map((g) => `<label><input type="checkbox" value="${g.id}" ${freeSetup().plan.includes(g.id) ? 'checked' : ''}><span><b>${g.title}</b>${g.description}</span></label>`).join('')}</div><div class="row">${btn('saveGoals', '使用所选目标', 'primary')}${btn('resetGoals', '恢复智能推荐', 'outline')}</div></div>`,
  )
}
function editTopic() {
  show(
    '开场聊什么',
    `<div class="modalBody form"><label>从轻松闲聊或会议片段开始<select id="topicSelect">${[...choices(), { id: 'custom', title: '自定义话题' }].map((s) => `<option value="${s.id}" ${topic === s.id ? 'selected' : ''}>${esc(s.title)}</option>`).join('')}</select></label>
 <label>也可以写一个话题<input id="topicText" maxlength="180" value="${esc(topic === 'custom' ? custom : '')}" placeholder="比如，和刚入职的同事聊周末计划"></label>
 <p class="small">${partner()} 会从这里聊起。你随时可以换话题，也可以用中文问一句英语怎么说。</p>
 ${btn('saveTopic', '确定开场话题', 'primary full')}</div>`,
  )
  $('#topicText').oninput = (e) => {
    if (e.target.value.trim()) $('#topicSelect').value = 'custom'
  }
  $('#topicSelect').onchange = (e) => {
    if (e.target.value === 'custom') $('#topicText').focus()
    else $('#topicText').value = ''
  }
}
function refreshFreeCall(p) {
  const g = getGoal(p.current)
  $('#substate').textContent = p.mentorState + ' · ' + g.title
  const lines = $('#lines')
  const bottom = lines.scrollHeight - lines.clientHeight - lines.scrollTop < 45
  if (!lines.hidden) {
    const visible = p.turns.slice(-64).filter((t) => t.text.trim())
    if (!visible.length)
      lines.innerHTML = '<div class="connecting">' + partner() + ' 和你都可以先开口。</div>'
    else {
      if (!lines.querySelector('.turn') || lines.firstElementChild.dataset.turn !== visible[0].id)
        lines.replaceChildren()
      visible.forEach((t, i) => {
        let el = lines.children[i]
        if (el?.dataset.turn !== t.id) {
          el = document.createElement('div')
          el.dataset.turn = t.id
          el.className = 'turn ' + t.role
          el.innerHTML = '<b>' + (t.role === 'user' ? '你' : partner()) + '</b><div></div>'
          if (lines.children[i]) lines.insertBefore(el, lines.children[i])
          else lines.append(el)
        }
        if (el.lastChild.textContent !== t.text.trim()) el.lastChild.textContent = t.text.trim()
      })
      if (bottom) lines.scrollTop = lines.scrollHeight
    }
  }
  const help = $('#help'),
    last = p.turns.findLast((t) => t.role === 'assistant')
  const key = last?.id || 'waiting'
  if (help.dataset.index !== key) {
    help.hidden = true
    help.dataset.index = key
    help.innerHTML =
      (last
        ? '<div class="liveCue">' +
          btn('cue', icon('sparkles', 15) + '根据上一句帮我接话', 'outline compact') +
          '</div>'
        : '') +
      '<b>' +
      g.title +
      '</b><p>' +
      g.description +
      '</p>'
  }
  const controls = $('#sessionFoot'),
    state = [p.muted, lines.hidden].join()
  if (controls.dataset.key === state) return
  controls.dataset.key = state
  controls.innerHTML =
    btn(
      'mute',
      icon(p.muted ? 'mic-off' : 'mic', 19),
      p.muted ? 'iconb warn' : 'iconb',
      '',
      p.muted ? '取消静音' : '静音',
    ) +
    btn(
      'captions',
      icon(lines.hidden ? 'eye' : 'captions', 20),
      'iconb',
      '',
      lines.hidden ? '显示字幕' : '隐藏字幕',
    ) +
    btn('hint', icon('lightbulb', 17) + '提示', 'outline') +
    btn('revisit', icon('repeat-2', 16) + '再练', 'outline', '', '换个情境再练当前目标') +
    btn('finish', icon('phone-off', 17) + '挂断', 'stopBtn')
}
function drawRecap(r) {
  return freestyleReview(r, { pending: recapPending.has(r.id), error: recapErrors.get(r.id) })
}
async function makeRecap(r) {
  if (!r || r.recap || recapPending.has(r.id)) return
  const display = () => {
    const el = $('.fs-summary')
    if (page === 'library' && detail === r.id && el) {
      const open = [...el.querySelectorAll('details')].map((d) => d.open)
      el.outerHTML = drawRecap(r)
      $$('.fs-summary details').forEach((d, i) => {
        if (i < open.length) d.open = open[i]
      })
    }
  }
  recapPending.add(r.id)
  recapErrors.delete(r.id)
  display()
  try {
    r.recap = await api('recap', 'POST', { id: r.id })
    const saved = records.find((x) => x.id === r.id)
    if (saved) saved.recap = r.recap
  } catch (e) {
    recapErrors.set(r.id, audioError(e))
  } finally {
    recapPending.delete(r.id)
    display()
  }
}

function mast() {
  const tabs = [
    ['free', 'audio-lines', 'Freestyle'],
    ['studio', 'list-music', '分段练习'],
    ['course', 'book-open', '教学大纲'],
    ['library', 'headphones', '录音回放'],
  ]
  $('#mast').innerHTML =
    btn('nav', '<img src="/favicon.svg" alt="">Encore', 'brand', 'free') +
    `<nav>${tabs.map(([id, i, t]) => btn('nav', icon(i, 18) + t + (id === 'library' && records.length ? '<span class="counter">' + records.length + '</span>' : ''), page === id ? 'current' : '', id)).join('')}</nav>
 <div class="tools">${btn('settings', icon('settings', 19) + '<span>练习设置</span>', 'settings', '', '练习设置')}<span class="avatar" title="${esc(data.profile.learnerLabel)}">${esc(data.profile.avatar)}</span></div>`
}
function titleBlock() {
  const { title, date, sources } = data.profile
  const info = `<div class="meta">${icon('calendar-days', 15)}${esc(date)}<i></i>${icon('clock-3', 15)}${esc(data.scenes.at(-1).end)}<i></i>${data.scenes.length} 个场景</div>`
  const reference = sources.minutes
    ? ` <a href="${esc(sources.minutes[0])}" target="_blank" rel="noopener noreferrer" title="打开会议资料" aria-label="打开会议资料">${icon('external-link', 18)}</a>`
    : ''
  return `<section class="heading"><div><h1>${esc(title)}${reference}</h1>${info}</div>
 <div class="switch" aria-label="训练目标">${btn('focus', icon('messages-square', 17) + '场景还原', !extended() ? 'chosen' : '', 'replay')}${btn('focus', icon('compass', 17) + '话题延展', extended() ? 'chosen' : '', 'extend')}</div></section>`
}
function bar() {
  const done = data.scenes.filter((s) => complete(s.id)).length
  return `<aside class="paper scenes"><div class="listTitle"><h3>练习场景</h3><span>已练 ${done} / ${data.scenes.length}</span></div>
 <div class="sceneList">${data.scenes
   .map((s, i) =>
     btn(
       'scene',
       `<span class="seq">${complete(s.id) ? icon('check', 17) : num(i + 1)}</span>
 <span class="sceneName">${esc(s.title)}<small>${s.start} – ${s.end}</small></span>${i === idx ? icon('audio-lines', 19) : count(s.id) ? '<span class="times">' + count(s.id) + ' 次</span>' : ''}`,
       i === idx ? 'sel' : '',
       i,
     ),
   )
   .join('')}</div></aside>
 ${btn('chooseScene', '<span>' + num(idx + 1) + ' / ' + num(data.scenes.length) + '</span>' + esc(scene().title) + icon('chevron-down', 17), 'mobileScene paper')}`
}
function hero() {
  const s = scene(),
    l = lesson()
  const first = extended() ? l.dialog[0] : s.turns[0].question
  return `<article class="hero">
 <div class="intro"><div class="speaker"><span class="soundMark">${icon('audio-lines', 21)}</span>${partner()} <span class="tag">AI 陪练</span><i></i>${listen(s.id + (extended() ? '-dialog-0' : '-0'), '试听')}</div>
 <h2 lang="en" class="quote ${first.length > 88 ? 'long' : ''}">${esc(first)}</h2>
 <div class="actions">${btn('start', icon('mic', 21) + '开始练习', 'primary start')}
 ${btn('modes', icon(local() ? 'headphones' : 'radio', 17) + (local() ? '本地跟练' : '实时对话') + icon('chevron-down', 15), 'mode')}</div>
 <div class="privacy">${icon('shield-check', 15)}分轨录音存本机${local() ? ' · 全程离线' : ' · 语音由 OpenAI 处理'}</div></div></article>`
}
const subtabs = [
  ['tips', 'lightbulb', '练习提示'],
  ['phrases', 'sparkles', '表达升级'],
  ['talk', 'messages-square', '接话示范'],
]
function notes() {
  return `<article class="paper notes"><div class="notebar"><div>${subtabs.map(([k, i, t]) => btn('tab', icon(i, 17) + t, k === tab ? 'chosen' : '', k)).join('')}</div>${btn('context', icon('file-text', 15) + '会议背景', 'context')}</div>
 <div class="noteBody">${tab === 'tips' ? tips() : tab === 'phrases' ? phrases() : talk()}</div></article>`
}
function tips() {
  const s = scene(),
    l = lesson()
  return `<div class="goal"><b>${extended() ? '接话任务' : '练习目标'}</b><p>${esc(extended() ? l.task : s.goal)}</p></div>
 ${
   extended()
     ? `<div class="moves">${l.moves.map((m, i) => `<div><b>${num(i + 1)}</b>${esc(m)}</div>`).join('')}</div>
 <div class="soft">${esc(l.fork)}<div class="reading">${esc(l.extra)} ${listen(s.id + '-extra')}</div></div>`
     : `<div class="anchors">${s.anchors
         .map(
           (a, i) => `<div class="anchor">
 <div><span>${esc(a.zh)}</span>${listen(s.id + '-example-' + i)}</div>
 <strong>${esc(a.en)}</strong><p lang="en">${esc(a.example)}</p></div>`,
         )
         .join('')}</div>`
 }
 <details class="bottomNote"><summary>${icon('book-open', 17)}${extended() ? '为什么练这一步' : '查看三轮参考回答'}${icon('chevron-down', 16)}</summary>
 ${extended() ? '<p>' + esc(l.why) + '</p>' : s.turns.map((t, i) => `<section class="model"><b>${num(1 + i)} · ${esc(t.question)}</b>${listen(s.id + '-' + i)}<p>${esc(t.answer)} ${listen(s.id + '-answer-' + i)}</p></section>`).join('')}</details>`
}
function phrases() {
  const s = scene()
  return `<p class="hint">${data.personal ? '对照会议转写，选一句换个语气再说一遍。转写可能有误。' : '挑一句示例原话，换个语气再说一遍。'}跟练会播放三种示范，同时在本机录音。</p>${data.phrases[
    s.id
  ]
    .map(
      (p, i) =>
        `<section class="phrase"><div class="phraseTitle"><b class="smallLabel">${p.time} · ${data.personal ? '你当时说' : '示例原句'}</b>${btn('shadow', icon('mic', 15) + '跟练三种说法', 'outline compact', i)}</div><blockquote>${esc(p.original)}</blockquote><p>${esc(p.point)}</p>
 ${[
   ['casual', '随和'],
   ['clear', '清晰'],
   ['warm', '亲切'],
 ]
   .map(
     ([k, t]) =>
       `<div class="version"><span>${t}</span><div>${esc(p[k])}</div>${listen(s.id + '-phrase-' + i + '-' + k)}</div>`,
   )
   .join('')}</section>`,
    )
    .join('')}
 <section class="phrase"><b class="smallLabel">${s.quoteTime} · 另一个说法</b>
 <blockquote>${esc(s.quote)}</blockquote><div class="reading">${esc(s.rewrite)} ${listen(s.id + '-rewrite')}</div></section>`
}
function talk() {
  const s = scene(),
    l = lesson()
  return `<div class="bridgeHeader"><div><h3>${esc(l.skill)}</h3><p class="hint">下面是模拟对话。把示范里的个人经历换成自己的故事。</p></div>
 ${!extended() ? btn('focus', icon('compass', 16) + '练习接话', 'outline', 'extend') : ''}</div>
 ${l.dialog
   .map(
     (
       t,
       i,
     ) => `<div class="exchange ${i % 2 ? 'mine' : ''}"><b>${i % 2 ? '你' : partner()}</b><div>${esc(t)} ${listen(s.id + '-dialog-' + i)}
 ${i % 2 ? '<p>' + esc(l.moves[(i - 1) / 2]) + '</p>' : ''}</div></div>`,
   )
   .join('')}
 <div class="soft">${esc(l.fork)}<div class="reading">${esc(l.extra)} ${listen(s.id + '-extra')}</div></div>`
}
function studio() {
  return `${titleBlock()}<div class="columns">${bar()}<div class="rightcol">${hero()}${notes()}${data.live ? btn('continueFree', icon('audio-lines', 17) + '带着这个话题去 Freestyle' + icon('arrow-right', 16), 'textButton') : ''}</div></div>`
}
function course() {
  const groups = data.profile.units
  return `<section class="heading"><div><h1>教学大纲</h1><p>${esc(data.profile.title)} · ${groups.length} 个单元，${data.scenes.length} 个场景</p></div>${btn('nav', icon('mic', 17) + '回到练习', 'primary', 'studio')}</section>
 <article class="courseIntro paper"><div class="overline">${icon('graduation-cap', 20)}本次训练</div><h2>把话说清楚，也给对方留一句话的空间</h2>
 <p>每次选一个场景，分三遍练。先听问题，脱稿说 30 秒。再对照两段会议原话，选一种更顺口的说法重录。最后切到话题延展，接住对方的一个细节，聊满三个来回。</p>
 <p>回放时听一听，哪句话让对方讲出了新内容？下一次，试着先分享一件自己的小事，再提问。</p></article>
 <div class="units">${groups
   .map(
     (g, j) =>
       `<section class="unit paper"><h3><span>${num(j + 1)}</span>${esc(g)}</h3>${data.scenes
         .slice(j * 2, j * 2 + 2)
         .map((s, k) => {
           const l = data.lessons[s.id],
             i = j * 2 + k
           return `<div class="lesson"><small>场景 ${num(i + 1)} · ${esc(s.title)} ${count(s.id) ? ' · 已录 ' + count(s.id) + ' 次' : ''}</small><h2>${esc(l.skill)}</h2><p>${esc(l.why)}</p><div class="task">${icon('target', 17)}<div>${esc(l.task)}</div></div>
 <div class="row">${btn('study', '还原', 'textButton', i + '-tips')}${btn('study', '换个说法', 'textButton', i + '-phrases')}${btn('study', '接着聊 ' + icon('arrow-right', 15), 'textButton', i + '-talk')}</div></div>`
         })
         .join('')}</section>`,
   )
   .join('')}</div>
 <section class="paper sources"><h3>课程依据</h3><p>${esc(data.profile.credits)}</p>${sourceList(Object.keys(data.profile.sources))}</section>`
}
function render(top = false) {
  haltAudio()
  mast()
  app.innerHTML =
    page === 'free' ? freeHome() : page === 'studio' ? studio() : page === 'course' ? course() : library()
  if (top) window.scrollTo({ top: 0, behavior: 'instant' })
  if (page === 'studio') {
    const list = $('.sceneList')
    if (list) list.scrollTop = Math.max(0, idx * 70 - 300)
  }
  savePrefs()
}
function choose(index, newTab = 'tips') {
  idx = index
  tab = newTab
  page = 'studio'
  modal.close()
  render(true)
}
function show(title, body, cls = '') {
  haltAudio()
  document.body.append($('#notice'))
  modal.className = cls
  modal.innerHTML = `<div class="modalHead"><h2>${title}</h2>${btn('close', icon('x', 21), 'iconb', '', '关闭')}</div>${body}`
  if (!modal.open) modal.showModal()
  modal.scrollTop = 0
}
function context() {
  const s = scene(),
    l = lesson()
  show(
    '会议背景',
    `<div class="modalBody"><div class="overline">${s.start} – ${s.end} · ${esc(s.en)}</div>
 <h2>${esc(s.title)}</h2><p>${esc(s.context)}</p><p>${esc(l.fact)}</p>
 <div class="soft"><b>你是 ${esc(data.profile.learnerLabel)}</b><p>AI 扮演${esc(data.profile.partnerLabel)} ${partner()}。开场和追问根据会议改写，声音由模型合成。</p></div>
 ${data.profile.sources.minutes || l.source.length ? '<h3>参考资料</h3>' + sourceList([...new Set(['minutes', ...l.source])]) : '<p>' + esc(data.profile.credits) + '</p>'}</div>`,
  )
}
function modes() {
  show(
    '选择对话方式',
    `<div class="modalBody choices">${[
      [
        'live',
        'radio',
        '实时对话',
        data.profile.partner +
          ' 会根据你说的话回应，可以打断、追问或聊到别处。语音和当前场景摘要发送至 OpenAI，按 API 用量计费。',
      ],
      [
        'guided',
        'headphones',
        '本地跟练',
        '听三段预录的模拟台词，自己控制节奏。可重听、看提示，录音留在本机，无需联网或 API。',
      ],
    ]
      .map(
        ([key, i, t, d]) =>
          `<button class="choice ${prefs.mode === key ? 'selected' : ''}" data-act="setMode" data-id="${key}" ${!data.live && key === 'live' ? 'disabled' : ''}>${icon(i, 22)}<div><b>${t}</b><p>${esc(d)}${!data.live && key === 'live' ? ' 请先在设置中查看密钥配置方法。' : ''}</p></div>${icon(prefs.mode === key ? 'circle-check' : 'chevron-right', 18)}</button>`,
      )
      .join('')}
 ${btn('settings', icon('sliders-horizontal', 16) + '练习设置', 'textButton')}</div>`,
  )
}

function settings() {
  const option = (key, name, value) =>
    `<option value="${esc(key)}" ${String(value) === String(key) ? 'selected' : ''}>${esc(name)}</option>`
  show(
    '练习设置',
    `<div class="modalBody form">
 <label>麦克风<select id="device"><option value="">系统默认麦克风</option></select></label>
 <div class="row">${btn('testMic', icon('mic', 17) + '测试麦克风', 'outline')}<meter id="signal" min="0" max="1" value="0"></meter></div>
 <p class="small">测试只显示音量，不保存声音。推荐佩戴耳机练习。</p>
 <div class="fields"><label>对方语速<select id="speed">${[0.85, 0.95, 1, 1.1].map((k) => option(k, k + ' ×', prefs.speed)).join('')}</select></label>
 <label>实时接话时机<select id="pause">${option('slow', '多等我一会儿', prefs.pause)}${option('normal', '自然接话', prefs.pause)}</select></label></div>
 ${
   data.live && data.mentorModel
     ? `<label>Freestyle 后台教练<select id="coachTier">${option('fast', 'GPT-6.1 Terra · 快速（较高费率）', prefs.coachTier)}${option('default', 'GPT-6.1 Terra · 标准', prefs.coachTier)}</select></label>
 <p class="small">两档都关闭额外推理。快速档优先处理，按更高的文字费率计费。调整后下次通话生效。</p>`
     : ''
 }
 <div class="soft"><h3>${icon('radio', 16)} OpenAI 语音服务 · ${data.live ? '已配置' : '未配置'}</h3>
 <p>${data.live ? 'Freestyle 使用 GPT-Live 1.2，按连接时长计费，静音时仍计时。分段对话使用 ' + esc(data.model) + '。教练与复盘另按文字用量计费。语速为通话偏好。' : '在项目文件夹中将 .env.example 复制为 .env，填写 OPENAI_API_KEY 后重启应用。无需密钥也可以本地跟练。'}</p>
 <p>Freestyle 会把搭档姓名和角色、开场话题、练习目标和语音发到 OpenAI。选用会议片段时还会发送英文背景与场景摘要，后台教练读取近期转写，挂断后自动生成复盘。分段实时对话发送角色、课程背景、当前场景摘要和语音。主动索取接话建议时会发送最近五段对话文字，生成复盘时会发送本轮对话文字及目标。本地跟练不会外发。</p>
 <p>当前课程为「${esc(data.profile.title)}」${data.personal ? '（本机私人课程）' : '（公开示例）'}。录音和练习记录保存在本机，目录见启动窗口。48 kHz 分轨约 11.5 MB/分钟。页面下载的是双人混音，保留全部资料请备份整个练习文件夹。</p></div>
 ${btn('saveSettings', '保存设置', 'primary full')}</div>`,
  )
  devices(prefs.device)
}
async function devices(current) {
  const select = $('#device')
  try {
    const items = (await navigator.mediaDevices.enumerateDevices()).filter(
      (d) => d.kind === 'audioinput' && d.deviceId && d.deviceId !== 'default',
    )
    select.length = 1
    items.forEach((d, i) => select.add(new Option(d.label || '麦克风 ' + (i + 1), d.deviceId)))
    if (items.some((d) => d.deviceId === current)) select.value = current
  } catch {}
}
function endTest() {
  testStream?.getTracks().forEach((t) => t.stop())
  testStream = null
  testCtx?.close().catch(() => {})
  testCtx = null
  clearInterval(meterTimer)
  if ($('#signal')) {
    $('#signal').value = 0
    $('[data-act="testMic"]').innerHTML = icon('mic', 17) + '测试麦克风'
  }
}
async function testMic(btn) {
  if (testStream) {
    endTest()
    return
  }
  btn.disabled = true
  const device = $('#device').value
  try {
    const stream = await navigator.mediaDevices.getUserMedia(audioConstraints(device))
    if (!modal.open || !btn.isConnected) {
      stream.getTracks().forEach((t) => t.stop())
      return
    }
    testStream = stream
    testCtx = new AudioContext()
    const monitor = testCtx.createAnalyser()
    testCtx.createMediaStreamSource(testStream).connect(monitor)
    const wave = new Uint8Array(monitor.fftSize)
    meterTimer = setInterval(() => {
      monitor.getByteTimeDomainData(wave)
      if ($('#signal')) $('#signal').value = Math.min(1, Math.max(...wave.map((v) => Math.abs(v - 128))) / 50)
    }, 50)
    btn.innerHTML = icon('square', 15) + '停止测试'
    devices(device)
  } catch (e) {
    endTest()
    $('.form .small').textContent = audioError(e)
  } finally {
    btn.disabled = false
  }
}
async function start(phraseIndex, free = false) {
  if (backup) {
    showBackup('上次的录音尚未保存。')
    return
  }
  if (active) return
  endTest()
  haltAudio()
  const phrase = data.phrases[scene().id]?.[phraseIndex]
  const options = phrase ? { ...prefs, mode: 'guided', focus: 'phrase', phraseIndex, phrase } : prefs
  const events = {
    change: refreshSession,
    interrupt: (why) => stop(why),
  }
  const p = (active = free
    ? new Freestyle(freeSetup(), events)
    : new Practice(scene(), lesson(), options, events))
  p.studio = data
  document.body.append($('#notice'))
  modal.className = free ? 'session free-call' : 'session'
  modal.innerHTML = `<div class="sessionHeader"><span>${icon('audio-lines', 19)} ${free ? 'Freestyle · ' + partner() : phrase ? '跟练三种说法' : esc(scene().title)}</span><div id="timer">连接中</div></div>
 <div class="sessionBody"><div class="sessionIntro"><div class="orb">${icon('audio-lines', 30)}</div>
 <h2 id="state">准备麦克风</h2>
 <div id="substate">${free ? '持续通话 · 可以随时插话' : phrase ? '本地跟练 · 三种说法' : local() ? '本地跟练' : '实时对话'} · ${free ? '双人录音' : extended() ? '话题延展' : '场景还原'}</div></div>
 ${phrase ? '<p class="shadowHelp">先听示范，再用自己的话说一遍。每次点「下一种」切换语气，录音保存在本机。</p>' : ''}
 <section id="lines" aria-label="本次对话"></section>
 <div class="helpBox" hidden id="help"></div><div id="vol"></div><p id="subwarn" hidden></p></div>
 <div class="sessionFoot" id="sessionFoot">${btn('finish', '取消', 'outline')}</div>`
  if (!modal.open) modal.showModal()
  modal.scrollTop = 0
  try {
    await p.start()
    if (p !== active || p.ending) return
    if (navigator.wakeLock)
      navigator.wakeLock
        .request('screen')
        .then((w) => {
          if (p.ending) w.release()
          else screenAwake = w
        })
        .catch(() => {})
    $('#vol').innerHTML = `<div class="meter">${Array.from({ length: 19 }, () => '<i></i>').join('')}</div>`
    const bars = $$('#vol i')
    let lastTime,
      remoteAt = -1000,
      speakingAt = -1000
    const tick = () => {
      if (active !== p || p.ending) return
      const v = p.volume()
      const time = stamp(p.elapsed())
      if (time !== lastTime) {
        $('#timer').innerHTML = '<em></em> REC &nbsp;' + time
        lastTime = time
      }
      if (free) {
        const remote = p.remoteVolume(),
          now = performance.now()
        if (remote > 0.045) remoteAt = now
        if (v > 0.09) speakingAt = now
        const status =
          now - remoteAt < 320
            ? data.profile.partner + ' 在说话'
            : p.muted
              ? '已静音'
              : now - speakingAt < 420
                ? '正在听你说'
                : '已接通，随时开口'
        if ($('#state').textContent !== status) $('#state').textContent = status
        $('.orb').style.setProperty('--power', Math.max(v, remote).toFixed(2))
      }
      bars.forEach((bar, i) => {
        bar.style.height = 3 + v * (8 + 16 * Math.abs(Math.sin(i * 4.3 + performance.now() / 160))) + 'px'
      })
      animation = requestAnimationFrame(tick)
    }
    tick()
  } catch (err) {
    if (p.ending || active !== p) return
    p.ending = true
    p.clean()
    p.discardEmpty()
    active = null
    show(
      '练习未开始',
      `<div class="modalBody"><p>${esc(audioError(err))}</p><p>录音准备好后才会开始对话。</p><div class="row">${btn(free ? 'dial' : phrase ? 'shadow' : 'start', '重新连接', 'primary', phraseIndex)}${p.guided || !p.stream ? btn('settings', '检查设备', 'outline') : btn('guidedStart', '切换到本地跟练', 'outline')}</div></div>`,
    )
  }
}
function refreshSession(p) {
  if (active !== p || !$('#state')) return
  if (!p.freestyle || !p.started || p.ending) $('#state').textContent = p.status
  if (!p.started) return
  const warning = $('#subwarn')
  warning.textContent =
    p.missing.size || p.capture?.missing.size
      ? '录音正在内存中暂存，请勿关闭。结束时会重试写入。'
      : p.record.liveWarning
        ? '语音服务出现波动，录音仍在继续。'
        : p.transcriptError
          ? '部分语音没有转写，原声仍在录制。'
          : p.record.capture?.error
            ? '独立音轨录制异常，双人混音仍在录制。'
            : p.muted
              ? '麦克风已静音。'
              : ''
  warning.hidden = !warning.textContent
  if (p.ending) {
    $('#sessionFoot').innerHTML = '正在保存录音…'
    return
  }
  if (p.freestyle) return refreshFreeCall(p)
  $('#substate').textContent =
    (p.phrase
      ? ['随和', '清晰', '亲切'][p.index] + ' · ' + (p.index + 1) + ' / 3'
      : p.guided
        ? '本地跟练 · 第 ' + (p.index + 1) + ' / 3 轮'
        : (p.extend ? '话题延展' : '场景还原') + ' · 实时对话') + '  ·  双方声音录制中'
  const lines = $('#lines')
  const bottom = lines.scrollHeight - lines.clientHeight - lines.scrollTop < 42
  lines.innerHTML =
    p.turns
      .filter((t) => t.text || !p.guided)
      .map(
        (t) =>
          `<div class="turn ${t.role}"><b>${t.role === 'user' ? '你' : p.phrase ? '示范' : partner()}</b><div>${esc(t.text || '…')}</div></div>`,
      )
      .join('') || '<div class="connecting">等 ' + partner() + ' 开口后就可以说话了。</div>'
  if (bottom) lines.scrollTop = lines.scrollHeight
  const help = $('#help')
  const last = p.turns.findLast((t) => t.role === 'assistant')
  const current = p.guided ? String(p.index) : last?.id || 'waiting'
  if (help.dataset.index !== current) {
    help.hidden = true
    help.dataset.index = current
    const s = p.scene,
      l = p.lesson
    help.innerHTML = p.phrase
      ? `<b>${esc(p.phrase.point)}</b><p>${esc(p.phrase.original)}</p>`
      : p.extend
        ? `<b>${esc(l.moves[p.index])}</b><p>${esc(l.dialog[p.index * 2 + 1])}</p><p>${esc(l.extra)}</p>`
        : p.guided
          ? `<b>${esc(s.turns[p.index].hint)}</b><p>${esc(s.turns[p.index].answer)}</p>`
          : `<b>${esc(s.goal)}</b><p>${s.anchors.map((a) => esc(a.en)).join(' · ')}</p><p>${esc(s.rewrite)}</p>`
  }
  if (!p.guided && last && !help.querySelector('.liveCue')) {
    const card = document.createElement('div')
    card.className = 'liveCue'
    card.innerHTML = btn('cue', icon('sparkles', 15) + '根据上一句帮我接话', 'outline compact')
    if (p.turns.filter((t) => t.role === 'assistant').length > 1)
      help.innerHTML = '<b>试着接住刚才的一个细节，聊聊它让你想起了什么。</b>'
    help.prepend(card)
  }
  const controls = $('#sessionFoot')
  const key = [p.muted, p.index, p.playing].join()
  if (controls.dataset.key === key) return
  controls.dataset.key = key
  controls.innerHTML =
    btn(
      'mute',
      icon(p.muted ? 'mic-off' : 'mic', 19),
      p.muted ? 'iconb warn' : 'iconb',
      '',
      p.muted ? '取消静音' : '静音',
    ) +
    btn('hint', icon('lightbulb', 17) + '提示', 'outline') +
    (p.guided
      ? btn('repeat', icon('rotate-ccw', 18), 'iconb', '', '重听本句') +
        (p.index < 2
          ? btn('next', (p.phrase ? '下一种' : '下一句') + icon('chevron-right', 16), 'primary')
          : '')
      : '') +
    btn('finish', icon('square', 15) + '结束并保存', 'stopBtn')
  if (p.playing)
    for (const b of $$('#sessionFoot [data-act="repeat"],#sessionFoot [data-act="next"]')) b.disabled = true
}
async function stop(reason = '') {
  if (!active || active.ending) return
  const p = active
  screenAwake?.release().catch(() => {})
  screenAwake = null
  cancelAnimationFrame(animation)
  try {
    const result = await p.finish(reason)
    active = null
    if (!result) {
      modal.close()
      return
    }
    openResult(result, reason)
  } catch (e) {
    p.clean()
    active = null
    if (!p.parts.length && !p.record?.capture?.frames) {
      show('录音未保存', '<div class="modalBody">' + esc(audioError(e)) + '</div>')
      return
    }
    backup = p
    showBackup(audioError(e))
  }
}
function showBackup(message) {
  show(
    '录音还在此页面中',
    `<div class="modalBody"><p id="retryError">${esc(message)} 请保留此页面，恢复本地服务后重新保存。下载混音后仍可重试保存分轨和日志。</p><div class="row">${btn('resave', '重新保存', 'primary')}${btn('backup', '下载混音', 'outline')}${btn('forgetBackup', '放弃未保存部分', 'textButton')}</div></div>`,
  )
}
function openResult(result, reason) {
  backup = null
  modal.close()
  if (result.focus === 'freestyle') plan = null
  records = [result, ...records.filter((r) => r.id !== result.id)]
  page = 'library'
  filter = result.sceneId
  detail = result.id
  render(true)
  if (
    result.focus === 'freestyle' &&
    data.live &&
    result.turns.some((t) => t.role === 'user' && /[a-z]/i.test(t.text))
  )
    makeRecap(result)
  notify(
    (!result.contiguousBytes
      ? '只保存了独立音轨和日志，混音不可用。'
      : reason
        ? reason + ' 已保留录音。'
        : '录音已保存。') +
      (result.focus === 'freestyle' ? '' : result.mode === 'live' ? '可在下方生成表达复盘。' : ''),
  )
}
function library() {
  const list = records.filter((r) => filter === 'all' || filter === r.sceneId)
  let r = list.find((r) => r.id === detail) || list[0]
  detail = r?.id || ''
  const intro = `<section class="heading"><div><h1>录音回放</h1><p>${records.length} 次练习 · 共 ${stamp(records.reduce((a, x) => a + x.durationMs, 0))} · 仅保存在本机</p></div>
 <select aria-label="按场景筛选" id="filter"><option value="all">全部场景</option><option value="freestyle" ${filter === 'freestyle' ? 'selected' : ''}>Freestyle（${count('freestyle')}）</option>${data.scenes.map((s) => `<option value="${s.id}" ${filter === s.id ? 'selected' : ''}>${esc(s.title)}（${count(s.id)}）</option>`).join('')}</select></section>`
  if (!r)
    return (
      intro +
      `<section class="empty paper"><div class="soundMark">${icon('headphones', 32)}</div><h2>${!records.length ? '还没有录音' : '这个场景还没有录音'}</h2><p>每次练习都会单独保留你和 ${partner()} 的声音，随时可以对比回听。</p>${btn('emptyPractice', '去练习' + icon('arrow-right', 18), 'primary')}</section>`
    )
  const i = data.scenes.findIndex((s) => s.id === r.sceneId)
  const l = data.lessons[r.sceneId]
  const previous = records.filter((x) => x.id !== r.id && x.sceneId === r.sceneId && x.contiguousBytes > 0)
  const hasVoice = r.turns.some((t) => t.role === 'user' && t.text)
  const watchedUser = r.turns.filter((t) => t.role === 'user' && (t.text || r.mode === 'guided'))
  const live = r.mode === 'live'
  return (
    intro +
    `<div class="columns"><aside class="paper history">${list.map((x) => btn('detail', `<b>${esc(x.sceneTitle)}</b><small>${when(x.startedAt)} · ${stamp(x.durationMs)}</small><span>${kind(x)} · ${x.mode === 'live' ? '实时' : '本地'}${x.status !== 'complete' ? ' · 中断' : ''}</span>`, x.id === detail ? 'sel' : '', x.id)).join('')}</aside>
 <article class="paper review"><div class="reviewHeading"><div><h2>${esc(r.sceneTitle)}</h2><p class="hint">${when(r.startedAt)} · ${stamp(r.durationMs)} · ${kind(r)}</p></div>${btn('redo', icon('rotate-ccw', 17) + '再练一次', 'primary', i)}</div>
 ${r.status !== 'complete' || r.contiguousChunks !== r.chunkCount ? '<p class="danger">录制中途结束，仅保留已经写入的连续片段。</p>' : ''}
 ${archiveNotice(r) ? `<p class="hint">${esc(archiveNotice(r))}</p>` : ''}
 ${r.contiguousBytes ? `<audio controls id="mainAudio" preload="metadata" src="/api/recordings/${r.id}/audio"></audio>` : '<p>没有收到音频分片。</p>'}
 <div class="smallActions">${r.contiguousBytes ? `<a href="/api/recordings/${r.id}/audio?download=1" download>${icon('download', 16)}下载录音</a>` : ''}
 ${previous.length ? btn('compare', icon('headphones', 16) + '对比回听', 'textButton') : ''}
 ${btn('remove', icon('trash-2', 15) + '删除', 'delete')}</div>
 ${previous.length ? `<section class="soft" id="compare" hidden><select aria-label="对比哪次录音" id="other">${previous.map((x) => `<option value="${x.id}">${when(x.startedAt)} · ${stamp(x.durationMs)} · ${x.mode === 'live' ? '实时' : '本地'} · ${kind(x)}</option>`).join('')}</select><audio controls preload="metadata" src="/api/recordings/${previous[0].id}/audio"></audio></section>` : ''}
 ${
   r.focus === 'freestyle'
     ? drawRecap(r)
     : `<div class="reviewBlock"><h3>${icon('sparkles', 18)}表达复盘</h3>
 ${
   r.review
     ? reviewContent(r.review)
     : `<p>${esc(r.focus === 'phrase' ? data.phrases[r.sceneId][r.phraseIndex].point : r.focus === 'extend' ? l?.task : data.scenes[i]?.goal)}</p>
 ${live && hasVoice && data.live ? `<div class="row"><button data-act="coach" class="outline" ${pendingReview ? 'disabled' : ''}>${pendingReview === r.id ? '正在生成复盘…' : '生成本次复盘'}</button><span class="small">仅发送练习文字和目标到 OpenAI</span></div>` : `<p class="small">${!live ? '本地模式保留声音和提示时间点，不上传或转写你的回答。' : '没有可复盘的英文回答或服务未配置。'}回听后，挑一句换个说法再练。</p>${btn('study', '查看原话和改写 ' + icon('arrow-right', 16), 'textButton', i + '-phrases')}`}`
 }</div>`
 }
 <div class="reviewBlock"><h3>${icon('messages-square', 18)}${live ? '对话转写' : '跟练时间线'}</h3>
 <p class="small">点击时间回听。${live ? '自动转写可能有误，打断时可能显示未播完的文字。' : '每段示范或提问结束后标记一次回答起点。'}${live && watchedUser.length ? ' · ' + watchedUser.length + ' 段回答' : ''}</p>
 <div class="transcript">${r.turns.map((t) => btn('seek', `<span>${stamp(t.at)}</span><b>${t.role === 'user' ? '你' : r.focus === 'phrase' ? '示范' : partner()}</b><div>${esc(t.text || (!live ? '回听你的回答' : '未转写'))}${t.cue ? '<div class="savedCue">接话建议 · ' + esc(t.cue.reply) + ' ' + esc(t.cue.follow) + '</div>' : ''}</div>`, '', t.at)).join('')}</div></div></article></div>`
  )
}
function reviewContent(r) {
  const { strength, rewrites, bridge, next } = r
  return `<p>${esc(strength)}</p>${rewrites
    .map(
      (x) => `<section class="feedback"><blockquote>${esc(x.original)}</blockquote><p>${esc(x.why)}</p>
 <div class="version"><span>随和</span><div>${esc(x.casual)}</div></div>
 <div class="version"><span>清晰</span><div>${esc(x.clear)}</div></div></section>`,
    )
    .join('')}
 <section class="feedback"><b>试试这样接话</b><blockquote>${esc(bridge.heard)}</blockquote><div class="reading">${esc(bridge.reply)}</div><p>${esc(bridge.reason)}</p></section>
 <div class="soft">下次试试　${esc(next)}</div>`
}
async function coach() {
  const r = records.find((x) => x.id === detail)
  if (!r || pendingReview) return
  pendingReview = detail
  const button = $('[data-act="coach"]')
  button.disabled = true
  button.textContent = '正在生成复盘…'
  try {
    const result = await api('coach', 'POST', { id: r.id })
    if (!records.includes(r)) return
    r.review = result
    try {
      await api('recordings/' + r.id, 'PUT', r)
    } catch {
      notify('复盘已生成，暂时无法写入本机。')
    }
  } catch (e) {
    notify(audioError(e))
  } finally {
    pendingReview = ''
    if (page === 'library' && !active && detail === r.id) {
      if (r.review && $('[data-act="coach"]'))
        $('[data-act="coach"]').closest('.reviewBlock').innerHTML =
          '<h3>' + icon('sparkles') + '表达复盘</h3>' + reviewContent(r.review)
      else if ($('[data-act="coach"]')) {
        const c = $('[data-act="coach"]')
        c.disabled = false
        c.textContent = '重新生成复盘'
      }
    } else if (page === 'library' && !active && $('[data-act="coach"]'))
      $('[data-act="coach"]').disabled = false
  }
}

async function action(b) {
  const { act, id } = b.dataset
  switch (act) {
    case 'continueFree':
      topic = scene().id
      custom = ''
      plan = null
      page = 'free'
      render(true)
      break
    case 'dial':
      if (!data.live) {
        settings()
        break
      }
      await start(undefined, true)
      break
    case 'goals':
      editGoals()
      break
    case 'saveGoals': {
      const ids = $$('.goalPicker input:checked').map((x) => x.value)
      if (ids.length < 2 || ids.length > 3) {
        notify('请选择 2 到 3 个目标。')
        break
      }
      plan = ids
      modal.close()
      render()
      break
    }
    case 'resetGoals':
      plan = null
      modal.close()
      render()
      break
    case 'topics':
      editTopic()
      break
    case 'saveTopic': {
      const value = $('#topicText').value.trim()
      if (!value && $('#topicSelect').value === 'custom') {
        notify('请写一个话题。')
        $('#topicText').focus()
        break
      }
      topic = value ? 'custom' : $('#topicSelect').value
      custom = value
      modal.close()
      render()
      break
    }
    case 'captions':
      $('#lines').hidden = !$('#lines').hidden
      active?.note('captions', { visible: !$('#lines').hidden })
      refreshSession(active)
      $('#lines').scrollTop = $('#lines').scrollHeight
      break
    case 'revisit':
      if (active?.revisit()) {
        notify('已请 ' + data.profile.partner + ' 换个情境，再练「' + getGoal(active.current).title + '」。')
        b.disabled = true
        setTimeout(() => (b.disabled = false), 5000)
      } else notify('暂时无法发送，稍后再试。')
      break
    case 'makeRecap':
      await makeRecap(records.find((r) => r.id === detail))
      break
    case 'nav':
      if (id === 'library') {
        filter = 'all'
        detail = ''
        records = await api('recordings')
      }
      if (active) return
      page = id
      render(true)
      break
    case 'scene':
      choose(Number(id))
      break
    case 'chooseScene':
      show('选择练习场景', '<div class="mobileList">' + bar() + '</div>')
      break
    case 'focus':
      prefs.focus = id
      tab = 'tips'
      render(true)
      break
    case 'tab':
      haltAudio()
      tab = id
      $('.notes').outerHTML = notes()
      break
    case 'context':
      context()
      break
    case 'study': {
      const [n, t] = id.split('-')
      prefs.focus = t === 'talk' ? 'extend' : 'replay'
      choose(Number(n), t)
      break
    }
    case 'modes':
      modes()
      break
    case 'setMode':
      prefs.mode = id
      modal.close()
      render()
      break
    case 'listen':
      await preview(b)
      break
    case 'settings':
      settings()
      break
    case 'testMic':
      await testMic(b)
      break
    case 'saveSettings':
      Object.assign(prefs, {
        speed: Number($('#speed').value),
        pause: $('#pause').value,
        coachTier: $('#coachTier')?.value || prefs.coachTier,
        device: $('#device').value,
      })
      endTest()
      savePrefs()
      modal.close()
      if (page === 'free') render()
      notify('设置已保存。')
      break
    case 'close':
      if (!active) modal.close()
      break
    case 'guidedStart':
      if (page === 'free') page = 'studio'
      prefs.mode = 'guided'
      render()
      await start()
      break
    case 'start':
      await start()
      break
    case 'shadow':
      await start(Number(id))
      break
    case 'mute':
      active?.toggle()
      break
    case 'cue': {
      const p = active,
        last = p?.turns.findLast((t) => t.role === 'assistant')
      if (!last || p.ending || p.guided) return
      const box = b.parentElement
      b.disabled = true
      b.textContent = '正在想怎么接话…'
      try {
        const slice = p.turns
          .slice(0, p.turns.indexOf(last) + 1)
          .slice(-5)
          .map(({ role, text }) => ({ role, text }))
        p.note('cue.request', { turnId: last.id })
        const reply = await api('cue', 'POST', { turns: slice })
        if (active !== p || !box.isConnected || p.ending) return
        p.note('cue.received', { turnId: last.id, reply, visible: !$('#help').hidden })
        last.cue = reply
        box.parentElement.innerHTML = `<b>接话示例 · ${esc(reply.tip)}</b><p>回应　${esc(reply.reply)}</p><p>追问　${esc(reply.follow)}</p>`
      } catch (e) {
        p.note('cue.error', { turnId: last.id })
        if (!box.isConnected) return
        b.disabled = false
        b.textContent = '再试一次'
        const msg = document.createElement('p')
        msg.textContent = audioError(e)
        box.replaceChildren(b, msg)
      }
      break
    }
    case 'hint':
      $('#help').hidden = !$('#help').hidden
      active?.note($('#help').hidden ? 'hint.hide' : 'hint.show', {
        index: $('#help').dataset.index,
        focus: active.current ?? active.prefs.focus,
        text: $('#help').hidden ? undefined : $('#help').innerText,
      })
      break
    case 'next':
      await active?.next()
      break
    case 'repeat':
      await active?.next(true)
      break
    case 'finish':
      await stop()
      break
    case 'backup':
      backup?.download()
      b.textContent = '再下载混音'
      break
    case 'forgetBackup':
      if (backup && window.confirm('放弃尚未写入磁盘的片段？已保存的文件会保留。')) {
        backup = null
        modal.close()
      }
      break
    case 'resave':
      if (!backup) return
      b.disabled = true
      try {
        openResult(await backup.flush())
      } catch (e) {
        $('#retryError').textContent = audioError(e)
      } finally {
        b.disabled = false
      }
      break
    case 'detail':
      if (page !== 'library') {
        filter = 'all'
        page = 'library'
        window.scrollTo(0, 0)
      }
      detail = id
      render()
      break
    case 'emptyPractice':
      if (filter === 'all' || filter === 'freestyle') {
        page = 'free'
        render(true)
        break
      }
      choose(
        Math.max(
          0,
          data.scenes.findIndex((s) => s.id === filter),
        ),
      )
      break
    case 'redo': {
      const r = records.find((x) => x.id === detail)
      if (r.focus === 'freestyle') {
        topic = r.topic || 'open'
        custom = r.custom || ''
        plan = r.plan || null
        page = 'free'
        render(true)
      } else if (r.focus === 'phrase') {
        choose(Number(id), 'phrases')
        await start(r.phraseIndex)
      } else {
        prefs.focus = r.focus || 'replay'
        prefs.mode = data.live ? r.mode : 'guided'
        choose(Number(id))
      }
      break
    }
    case 'compare':
      $('#compare').hidden = !$('#compare').hidden
      if ($('#compare').hidden) $('#compare audio').pause()
      break
    case 'remove':
      if (detail === pendingReview || recapPending.has(detail)) {
        notify('请等复盘生成后再删除。')
        return
      }
      show(
        '删除这次录音？',
        '<div class="modalBody"><p>这次练习的混音、独立音轨、日志、转写和复盘将从本机永久删除。其他练习不受影响。</p><div class="row">' +
          btn('close', '取消', 'outline') +
          btn('confirmDelete', '确认删除', 'stopBtn', detail) +
          '</div></div>',
      )
      break
    case 'confirmDelete':
      await api('recordings/' + id, 'DELETE')
      records = records.filter((r) => r.id !== id)
      modal.close()
      if (!records.length) filter = 'all'
      render()
      notify('已删除本次录音。')
      break
    case 'seek': {
      const player = $('#mainAudio')
      if (player) {
        player.currentTime = Math.max(
          0,
          Number(id) / 1000 - (records.find((r) => r.id === detail)?.focus === 'freestyle' ? 1.5 : 0.15),
        )
        await player.play()
      }
      break
    }
    case 'coach':
      await coach()
      break
    case 'refresh':
      location.reload()
      break
  }
}
document.addEventListener('click', (e) => {
  const btn = e.target.closest('button[data-act]')
  if (btn && !btn.disabled) action(btn).catch((err) => notify(audioError(err)))
})
document.addEventListener('change', (e) => {
  if (e.target.id === 'device') endTest()
  if (e.target.id === 'filter') {
    filter = e.target.value
    detail = ''
    render()
  }
  if (e.target.id === 'other') $('#compare audio').src = '/api/recordings/' + e.target.value + '/audio'
})
document.addEventListener(
  'play',
  (e) => {
    if (e.target.tagName === 'AUDIO') for (const el of $$('audio')) if (el !== e.target) el.pause()
  },
  true,
)
modal.addEventListener('click', (e) => {
  if (e.target === modal && !active) {
    const b = modal.getBoundingClientRect()
    if (e.clientX < b.x || e.clientX > b.right || e.clientY < b.y || e.clientY > b.bottom) modal.close()
  }
})
modal.addEventListener('cancel', (e) => {
  if (active) e.preventDefault()
})
modal.addEventListener('close', () => {
  if (modal.open) return
  document.body.append($('#notice'))
  endTest()
  haltAudio()
})
window.addEventListener('beforeunload', (e) => {
  if (active || backup) {
    e.preventDefault()
    e.returnValue = ''
  }
})
window.addEventListener('pagehide', () => {
  if (active && !active.ending) active.finish(true).catch(() => {})
})
async function load() {
  try {
    ;[data, records] = await Promise.all([api('studio'), api('recordings')])
    let saved = {}
    try {
      saved =
        JSON.parse(
          localStorage.getItem(prefsKey()) || (data.personal && localStorage.getItem('encore-prefs')) || '{}',
        ) || {}
    } catch {}
    prefs = {
      focus: saved.focus === 'extend' ? 'extend' : 'replay',
      mode: saved.mode === 'guided' || !data.live ? 'guided' : 'live',
      device: saved.device || '',
      pause: saved.pause || 'normal',
      coachTier: saved.coachTier === 'default' ? 'default' : 'fast',
      speed: [0.85, 0.95, 1, 1.1].includes(saved.speed) ? saved.speed : 0.95,
    }
    idx = data.scenes[saved.idx] ? Number(saved.idx) : 0
    render()
  } catch (e) {
    app.innerHTML =
      '<div class="empty paper"><h2>无法打开练习室</h2><p>' +
      esc(audioError(e)) +
      '</p>' +
      btn('refresh', '重新加载', 'primary') +
      '</div>'
  }
}
load()
