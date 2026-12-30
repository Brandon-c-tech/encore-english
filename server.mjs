import { createServer } from 'node:http'
import { readFile, mkdir } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { join, dirname, resolve, extname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRecordingHandler } from './recordings.mjs'
import { coach, cue } from './coach.mjs'
import { liveSession, negotiateLive, trainingPlan } from './freestyle.mjs'
import { assess, mentorModel } from './mentor.mjs'
import { sessionFor } from './session.mjs'
import { loadPack } from './pack.mjs'

const home = dirname(fileURLToPath(import.meta.url))
if (existsSync(join(home, '.env'))) process.loadEnvFile(join(home, '.env'))
// A deliberate demo run uses a distinct port and ignores personal storage overrides.
const demoOnly = process.argv.includes('--demo')
const personal = !demoOnly && !!process.env.ENCORE_PACK?.trim()
const root = personal ? resolve(home, process.env.ENCORE_PACK.trim()) : join(home, 'packs', 'demo')
const { pack, profile, scenes, lessons, phrases, files, voice } = await loadPack(root)
if (process.argv.includes('--check')) {
  console.log(`课程包已验证 · ${scenes.length} 个场景 · ${files.size} 段示范音频`)
  process.exit(0)
}
const port = Number(demoOnly ? process.env.ENCORE_DEMO_PORT || 3972 : process.env.PORT || 3971)
const dir = resolve(
  home,
  personal
    ? process.env.ENCORE_DATA || join(root, 'recordings')
    : process.env.ENCORE_DEMO_DATA || join(home, 'data', 'demo', 'recordings'),
)
const packMode = personal ? 'personal' : 'demo'
if (process.argv.includes('--launch-info')) {
  console.log(port, packMode)
  process.exit(0)
}
await mkdir(dir, { recursive: true, mode: 0o700 })
const handleRecording = createRecordingHandler(dir)
const apiKey = process.env.OPENAI_API_KEY?.trim()
const model = process.env.OPENAI_REALTIME_MODEL || 'gpt-realtime-mini'
const reviews = new Map()
async function makeRecap(id) {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(id || ''))
    throw Error('请选择一条通话。')
  if (!reviews.has(id)) {
    const task = (async () => {
      const record = await handleRecording.lookup(id)
      if (record.focus !== 'freestyle' || record.status === 'recording') throw Error('请先结束自由通话。')
      if (record.recap) return record.recap
      const { recap } = await import('./recap.mjs')
      const result = await recap(apiKey, record, pack)
      await handleRecording.storeRecap(id, result)
      return result
    })().finally(() => reviews.delete(id))
    reviews.set(id, task)
  }
  return reviews.get(id)
}
const types = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.mp3': 'audio/mpeg',
}
function send(res, status, obj, type = 'application/json; charset=utf-8') {
  res.writeHead(status, { 'Content-Type': type })
  res.end(typeof obj === 'string' || Buffer.isBuffer(obj) ? obj : JSON.stringify(obj))
}
async function getInput(req) {
  const chunks = []
  let size = 0
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += chunk.length
    if (size > 128 * 1024) throw new Error('请求过大')
    chunks.push(chunk)
  }
  return JSON.parse(Buffer.concat(chunks).toString())
}
const sameHost = new Set(['127.0.0.1:' + port, 'localhost:' + port])
const server = createServer(async (req, res) => {
  const fail = (code, error) => send(res, code, { error })
  res.setHeader('Cache-Control', 'no-store')
  res.setHeader('X-Content-Type-Options', 'nosniff')
  res.setHeader('X-Frame-Options', 'DENY')
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin')
  res.setHeader('Referrer-Policy', 'no-referrer')
  res.setHeader('Permissions-Policy', 'microphone=(self), camera=(), geolocation=()')
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; media-src 'self' blob:; style-src 'self' 'unsafe-inline'",
  )
  try {
    const host = req.headers.host
    const origin = 'http://' + host
    const write = !['GET', 'HEAD'].includes(req.method)
    if (
      !sameHost.has(host) ||
      (req.headers.origin && req.headers.origin !== origin) ||
      (write && req.headers['x-encore'] !== '1') ||
      req.headers['sec-fetch-site'] === 'cross-site'
    )
      return fail(403, '仅限本机练习页面访问')
    const url = new URL(req.url, origin)
    if (url.origin !== origin) return fail(403, '无效地址')
    const path = url.pathname
    if (await handleRecording(req, res, url)) return
    if (path === '/api/health' && !write)
      return send(res, 200, {
        app: 'Encore',
        packMode,
        live: !!apiKey,
        freestyle: true,
        captureVersion: 1,
        mentorModel,
      })
    if (path === '/api/studio' && !write)
      return send(res, 200, {
        profile,
        personal,
        scenes,
        phrases,
        lessons,
        captureVersion: 1,
        live: !!apiKey,
        model,
        mentorModel,
      })
    if (
      req.method === 'POST' &&
      ['/api/session', '/api/coach', '/api/cue', '/api/mentor', '/api/recap', '/api/freestyle'].includes(path)
    ) {
      if (!apiKey) return fail(503, '本机未配置 OpenAI 密钥。可在设置里查看说明，或使用本地跟练。')
      let input
      try {
        input = await getInput(req)
      } catch {
        return fail(400, '请求格式有误，请重新开始。')
      }
      if (path === '/api/recap') {
        try {
          return send(res, 200, await makeRecap(input?.id))
        } catch (e) {
          return fail(422, e.code || e instanceof TypeError ? '无法读取本次通话或保存复盘。' : e.message)
        }
      }
      if (path === '/api/mentor') {
        try {
          trainingPlan(input?.plan)
          return send(res, 200, await assess(apiKey, input, pack))
        } catch (e) {
          return fail(422, e instanceof TypeError ? '教练未能分析这段对话。' : e.message)
        }
      }
      if (path === '/api/freestyle') {
        if (
          typeof input?.sdp !== 'string' ||
          !input.sdp.startsWith('v=0') ||
          !input.sdp.includes('m=audio') ||
          input.sdp.includes('m=video')
        )
          return fail(400, '仅支持音频通话。')
        const ctrl = new AbortController()
        res.on('close', () => {
          if (!res.writableEnded) ctrl.abort()
        })
        try {
          const session = liveSession(input, lessons, pack)
          const answer = await negotiateLive(apiKey, session, input.sdp, ctrl.signal)
          return send(res, 200, answer, 'application/sdp')
        } catch (e) {
          return fail(502, e.name === 'Error' ? e.message : '连接 GPT-Live 失败，请检查网络后重试。')
        }
      }
      if (path === '/api/cue') {
        try {
          return send(res, 200, await cue(apiKey, input?.turns, pack))
        } catch (err) {
          return fail(422, err.message)
        }
      }
      if (path === '/api/coach') {
        if (!/^[\da-f-]{36}$/.test(input?.id || '')) return fail(400, '请选择一条录音。')
        let record
        try {
          record = JSON.parse(await readFile(join(dir, input.id, 'meta.json'), 'utf8'))
        } catch {
          return fail(404, '没有找到练习记录。')
        }
        const scene = scenes.find((x) => x.id === record.sceneId)
        if (!scene || record.mode !== 'live') return fail(400, '请选择实时对话练习。')
        try {
          return send(res, 200, await coach({ apiKey, record, scene, lesson: lessons[scene.id], pack }))
        } catch (err) {
          return fail(422, err.message)
        }
      }
      const scene = scenes.find((x) => x.id === input?.sceneId)
      if (
        !scene ||
        typeof input.sdp !== 'string' ||
        !input.sdp.startsWith('v=0') ||
        !input.sdp.includes('m=audio') ||
        input.sdp.includes('m=video')
      )
        return fail(400, '音频连接参数不完整。')
      const session = sessionFor(scene, lessons[scene.id], model, input, pack)
      const fd = new FormData()
      fd.set('sdp', input.sdp)
      fd.set('session', JSON.stringify(session))
      const ctrl = new AbortController()
      res.on('close', () => {
        if (!res.writableEnded) ctrl.abort()
      })
      try {
        const r = await fetch('https://api.openai.com/v1/realtime/calls', {
          method: 'POST',
          headers: { Authorization: 'Bearer ' + apiKey },
          body: fd,
          signal: AbortSignal.any([AbortSignal.timeout(18000), ctrl.signal]),
        })
        if (!r.ok) {
          const code = (await r.json().catch(() => ({}))).error?.code
          return fail(
            502,
            r.status === 401
              ? 'OpenAI 密钥无效，请检查本地配置。'
              : r.status === 429
                ? '实时语音的额度或速率受限，请稍后重试。'
                : '实时语音连接失败（' +
                  r.status +
                  (code && /^[\w-]+$/.test(code) ? ' · ' + code : '') +
                  '）。请检查模型和网络。',
          )
        }
        return send(res, 200, await r.text(), 'application/sdp')
      } catch {
        return fail(502, '无法连到实时语音服务，请检查网络或切换到本地跟练。')
      }
    }
    if (write) return fail(405, '请求方式不支持。')
    const file = path === '/' ? '/index.html' : path
    if (!/^\/(?:[a-z0-9-]+\.(?:js|html|png|css|svg)|voice\/[a-z0-9-]+\.mp3)$/.test(file))
      return fail(404, '没有此文件。')
    const isVoice = file.startsWith('/voice/')
    const name = file.slice('/voice/'.length)
    if (isVoice && !files.has(name)) return fail(404, '没有此文件。')
    const asset = await readFile(isVoice ? join(voice, name) : join(home, 'public', file)).catch(() => null)
    if (!asset) return fail(404, '资源不存在。')
    if (/\.(png|svg)$/.test(file)) res.setHeader('Cache-Control', 'private, max-age=3600')
    return send(res, 200, asset, types[extname(file)])
  } catch (error) {
    if (!res.headersSent && !res.destroyed) fail(500, '本地服务出错，请检查磁盘空间与目录权限。')
    else res.destroy()
  }
})
server.listen(port, '127.0.0.1', () =>
  console.log(
    'Encore  http://127.0.0.1:' +
      port +
      (personal ? '\n当前课程  本机私人课程' : '\n当前课程  公开示例') +
      '\n录音目录  ' +
      dir +
      '\n' +
      (apiKey ? '可使用实时对话和本地跟练' : '可使用本地跟练') +
      ' · 按 Control + C 关闭服务',
  ),
)
