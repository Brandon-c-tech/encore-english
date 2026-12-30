import { roleplay } from './session.mjs'
import { goals } from './public/goals.js'

export function trainingPlan(plan) {
  const ids = [...new Set(Array.isArray(plan) ? plan : [])].filter((id) => goals.some((g) => g.id === id))
  if (ids.length < 2 || ids.length > 3) throw Error('请选择 2 到 3 个练习目标。')
  return ids.map((id) => goals.find((g) => g.id === id))
}

export function liveSession(input, lessons, pack = {}) {
  const plan = trainingPlan(input.plan)
  const topic = Object.hasOwn(lessons, input.topic) ? lessons[input.topic] : null
  const custom = typeof input.custom === 'string' ? input.custom.trim().slice(0, 180) : ''
  const context = custom
    ? 'The caller proposes a topic in the user message. Use it as a subject for casual conversation.'
    : topic
      ? (pack.background ? 'Meeting background: ' + pack.background + '\n' : '') +
        'Your starting point: ' +
        topic.seed
      : 'Tell a recent anecdote specifically about planning a trip with friends. Start with a surprising experience, then see where the caller takes the conversation.'
  const pace =
    input.speed <= 0.85
      ? 'slightly slower than usual with natural pauses'
      : input.speed > 1
        ? 'brisk'
        : 'relaxed and clear'
  const instructions = [
    roleplay(pack),
    'Chat informally. Be an engaging English conversation partner with your own interests. Avoid interviewing the other person. No lists, scores, corrections or meta narration. Keep all learning goals and coaching notes private.',
    'Speak conversational American English, ' +
      pace +
      '. Aim for 8 to 16 words at a time, one short idea. Tell longer stories only when asked. Let the other person speak more. Answer what they actually asked before moving on. React to a specific detail. Sometimes offer a story or an opinion and simply pause. Ask at most one question. Avoid repeated praise and canned acknowledgments.',
    context,
    'Private purpose: the caller is building confidence through varied practice. Create one opening at a time, letting them express the idea without giving away the target wording. Return to these skills in different situations many turns apart. Follow enjoyable tangents for a while and connect them back through shared details. Do not push a lesson, reset the conversation or abruptly change subjects. Never read these notes aloud.',
    ...plan.map((goal, i) => 'Opportunity ' + (i + 1) + ': ' + goal.guide),
    'If they ask in Mandarin how to say something, help with one natural English phrase, invite them to finish, then continue in English. If they ask for another try, make a fresh opportunity on the same subject. Do not invent business facts, release dates or agreements.',
    'Backchannel policy: Occasionally give a very brief, quiet mm-hmm while listening, only if it fits. Avoid interrupting a train of thought.',
    'Interruption policy: Yield immediately if the caller starts a new thought, interrupts, corrects you or says wait. Distinguish uh-huh from an interruption. Wait through word searches, hesitations and unfinished phrases. Never finish their sentence unless asked. If interrupted, respond to their new point instead of resuming a monologue.',
    'Delegation policy: Stay in the roleplay. Answer conversationally on your own. Do not call a backend, search, or perform external tasks.',
  ].join('\n')
  const start =
    'Start speaking immediately in English. Open with one vivid, personal-sounding observation related to the starting topic, with a small unexpected detail. Stop after one or two short sentences and give the caller space to ask about it. No broad greeting, no question on this first turn.'
  const message = (role, text) => ({ type: 'message', role, content: [{ type: 'input_text', text }] })
  return {
    model: 'gpt-live-1.2',
    instructions,
    store: false,
    audio: { output: { voice: 'meridian' } },
    speech_eagerness: input.pause === 'slow' ? 'low' : 'medium',
    input: [
      ...(custom ? [message('user', 'Topic I would like to chat about: ' + custom)] : []),
      message('developer', start),
    ],
  }
}

export async function negotiateLive(apiKey, session, sdp, signal) {
  const response = await fetch('https://api.openai.com/v1/live/sessions', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + apiKey, 'Content-Type': 'application/json' },
    signal: AbortSignal.any([AbortSignal.timeout(18000), signal]),
    body: JSON.stringify({ session, transport: { type: 'webrtc', sdp } }),
  })
  const result = await response.json().catch(() => ({}))
  if (!response.ok || !result.transport?.sdp) {
    let code = result.error?.code
    const description =
      response.status === 401
        ? '请检查本机 OpenAI 密钥'
        : response.status === 403
          ? '当前密钥没有 GPT-Live 权限'
          : response.status === 429
            ? '实时通话额度或速率受限'
            : '未能建立 GPT-Live 通话'
    throw Error(
      description + '（' + response.status + (code && /^[\w-]+$/.test(code) ? ' · ' + code : '') + '）。',
    )
  }
  return result.transport.sdp
}
