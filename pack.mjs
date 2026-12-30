import { lstat, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { goals } from './public/goals.js'

const validId = (s) =>
  typeof s === 'string' &&
  /^[a-z][a-z0-9-]{0,63}$/.test(s) &&
  !['open', 'custom', 'freestyle', 'all', 'constructor'].includes(s)
const string = (s) => typeof s === 'string' && s.trim().length > 0
const labels = (items, n) => Array.isArray(items) && items.length === n && items.every(string)
const fields = (obj, keys) => keys.every((k) => string(obj?.[k]))
const time = (s) => typeof s === 'string' && /^\d{2,3}:[0-5]\d$/.test(s)
const check = (v, what) => {
  if (!v) throw Error('课程包格式错误，请检查 ' + what)
}

export function validatePack(pack, scenes, lessons, phrases) {
  check(pack?.version === 1 && validId(pack.id), 'pack.json · version / id')
  check(
    fields(pack, [
      'title',
      'date',
      'partner',
      'learnerLabel',
      'partnerLabel',
      'avatar',
      'credits',
      'role',
      'learnerRole',
      'background',
    ]),
    'pack.json · 课程与角色',
  )
  check(Array.isArray(pack.redactions) && pack.redactions.every(string), 'pack.json · redactions')
  check(
    pack.sources && typeof pack.sources === 'object' && !Array.isArray(pack.sources),
    'pack.json · sources',
  )
  for (const [id, source] of Object.entries(pack.sources)) {
    check(
      validId(id) && labels(source, 2) && URL.canParse(source[0]) && new URL(source[0]).protocol === 'https:',
      'sources.' + id,
    )
  }
  check(Array.isArray(scenes) && scenes.length, 'scenes.json')
  check(labels(pack.units, Math.ceil(scenes.length / 2)), 'pack.json · units（每两个场景为一单元）')
  const ids = new Set()
  for (const s of scenes) {
    const id = s?.id
    check(validId(id) && !ids.has(id), 'scenes.json · 场景 ID')
    ids.add(id)
    check(
      time(s.start) &&
        time(s.end) &&
        time(s.quoteTime) &&
        fields(s, ['title', 'en', 'context', 'goal', 'quote', 'rewrite', 'challenge']),
      id + ' · 场景',
    )
    check(
      Array.isArray(s.turns) &&
        s.turns.length === 3 &&
        s.turns.every((t) => fields(t, ['question', 'hint', 'answer'])),
      id + ' · turns',
    )
    check(
      Array.isArray(s.anchors) &&
        s.anchors.length === 3 &&
        s.anchors.every((t) => fields(t, ['example', 'en', 'zh'])),
      id + ' · anchors',
    )
    const l = lessons?.[id]
    check(
      fields(l, ['skill', 'why', 'task', 'fact', 'seed', 'fork', 'extra']) &&
        labels(l.moves, 3) &&
        labels(l.dialog, 6),
      id + ' · lessons.json',
    )
    check(
      Array.isArray(l.source) &&
        l.source.every((k) => typeof k === 'string' && Object.hasOwn(pack.sources, k)),
      id + ' · source',
    )
    const lines = phrases?.[id]
    check(
      Array.isArray(lines) &&
        lines.length === 2 &&
        lines.every((t) => time(t?.time) && fields(t, ['original', 'point', 'warm', 'clear', 'casual'])),
      id + ' · phrases.json',
    )
    check(
      goals.some((g) => g.id === pack.topicFocus?.[id]),
      id + ' · topicFocus',
    )
  }
  for (const [name, table] of Object.entries({ lessons, phrases, topicFocus: pack.topicFocus }))
    check(
      Object.keys(table).every((key) => ids.has(key)),
      name + ' · 存在多余的场景',
    )
}

export function voiceFiles(scenes) {
  const suffixes = ['extra', 'rewrite']
  for (let i = 0; i < 3; i++) suffixes.push(i, 'answer-' + i, 'example-' + i)
  for (let i = 0; i < 6; i++) suffixes.push('dialog-' + i)
  for (let i = 0; i < 2; i++)
    for (const tone of ['casual', 'clear', 'warm']) suffixes.push(`phrase-${i}-${tone}`)
  return new Set(scenes.flatMap((s) => suffixes.map((k) => s.id + '-' + k + '.mp3')))
}

// The UI receives an explicit set of presentation fields. The server retains
// the redaction list, prompt context and filesystem paths.
export async function loadPack(root) {
  const names = ['pack', 'scenes', 'lessons', 'phrases']
  const [pack, scenes, lessons, phrases] = await Promise.all(
    names.map(async (name) => {
      const path = join(root, name + '.json')
      check((await lstat(path)).isFile(), name + '.json')
      return JSON.parse(await readFile(path, 'utf8'))
    }),
  )
  validatePack(pack, scenes, lessons, phrases)
  const files = voiceFiles(scenes)
  const voice = join(root, 'voice')
  check((await lstat(voice)).isDirectory(), 'voice/')
  await Promise.all(
    [...files].map(async (name) => {
      const stat = await lstat(join(voice, name)).catch(() => null)
      check(stat?.isFile() && stat.size > 0, 'voice/' + name)
    }),
  )
  const {
    id,
    title,
    date,
    partner,
    partnerLabel,
    learnerLabel,
    avatar,
    credits,
    topicFocus,
    sources,
    units,
  } = pack
  const profile = {
    id,
    title,
    date,
    partner,
    partnerLabel,
    learnerLabel,
    avatar,
    credits,
    topicFocus,
    sources,
    units,
  }
  return { pack, scenes, lessons, phrases, profile, files, voice }
}
