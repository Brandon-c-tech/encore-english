// Also imported by the local coach. No private meeting text or model-generated instructions.
export const goals = [
  {
    id: 'followup',
    title: '接住细节再追问',
    description: '挑出对方刚提到的一个细节，顺着它多问一句。',
    example: 'Three times? What made you go back?',
    guide:
      'Share one surprising detail about a friend or a creative project, then pause without asking a question so they can follow up.',
  },
  {
    id: 'priority',
    title: '说清优先级',
    description: '说明先做什么、为什么，给另一件事留出位置。',
    example: 'I’d book the room first. We can sort out the snacks tomorrow.',
    guide: 'Bring up two plausible things to do with limited time and invite their choice and reason.',
  },
  {
    id: 'story',
    title: '聊一件自己的事',
    description: '分享一段亲身经历，讲出一个具体动作或意外。',
    example: 'Last time we planned a trip, I spent an hour looking for one link in our group chat.',
    guide:
      'Offer a short relatable mishap and leave room for them to share a specific experience of their own.',
  },
  {
    id: 'stance',
    title: '自然表达观点',
    description: '先说判断，再补理由。拿不准时，保留一处恰当的限定。',
    example: 'My hunch is that the intro is too long. I’d show the result first.',
    guide:
      'Offer a debatable opinion about an idea already in the conversation and give them room to take a position.',
  },
  {
    id: 'tradeoff',
    title: '区分初次参与和再次参与',
    description: '用一个例子说明人们为什么愿意来，什么又能让他们回来。',
    example: 'Free coffee might draw a crowd, but good company brings people back.',
    guide: 'Suggest an idea that attracts first-time visitors and wonder aloud what would make them return.',
  },
  {
    id: 'trust',
    title: '表达信任与授权',
    description: '说清哪些事由对方决定，什么时候可以一起讨论。',
    example: 'I trust your judgment on the format. Let’s check in if the goal changes.',
    guide: 'Act like a teammate who is unsure what to decide alone and let them clarify ownership.',
  },
]

const states = ['missed', 'prompted', 'independent', 'transfer']
export function summarize(plan, observations = []) {
  const rows = new Map()
  for (const id of plan) {
    if (goals.some((g) => g.id === id))
      rows.set(id, { id, opportunities: 0, missed: 0, prompted: 0, independent: 0, transfer: 0 })
  }
  const covered = new Set()
  for (const obs of observations || []) {
    const row = rows.get(obs?.id)
    if (!row || !states.includes(obs.state)) continue
    const key = obs.id + '|' + obs.turnId
    if (obs.turnId != null && covered.has(key)) continue
    covered.add(key)
    row.opportunities++
    row[obs.state]++
  }
  return [...rows.values()]
}

export function recommend(records = []) {
  const history = records.filter(
    (r) =>
      r?.focus === 'freestyle' &&
      Array.isArray(r.plan) &&
      r.plan.length &&
      (r.observations?.length || r.turns?.some((t) => t.role === 'user' && t.text?.trim())),
  )
  if (!history.length) return ['followup', 'priority', 'story']
  // Carry over up to two needs. Keep a fresh slot for a goal least recently practiced.
  const latest = summarize(history[0].plan, history[0].observations)
  const score = (r) =>
    r.transfer ? 0 : r.missed * 3 + r.prompted * 2 - r.independent + (r.opportunities ? 0 : 1)
  const carry = latest
    .filter((r) => score(r) > 0)
    .sort((a, b) => score(b) - score(a))
    .map((r) => r.id)
    .slice(0, 2)
  const last = (id) => {
    const i = history.findIndex((r) => r.plan.includes(id))
    return i === -1 ? Infinity : i
  }
  const fresh = goals
    .map((g) => g.id)
    .filter((id) => !carry.includes(id))
    .sort((a, b) => last(b) - last(a))
  return [...carry, ...fresh].slice(0, 3)
}
