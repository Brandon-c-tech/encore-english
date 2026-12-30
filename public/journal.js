import { goals } from './goals.js'

// Snapshot only the selected material. Preferences can also contain a device ID.
export function trainingSnapshot(p, studio = {}) {
  const { scene, lesson, prefs, phrase } = p
  const base = {
    version: 1,
    language: 'en-US',
    mode: prefs.mode,
    focus: prefs.focus,
    speed: prefs.speed,
    pause: p.guided ? undefined : prefs.pause,
    partner: p.guided ? 'example' : studio.profile?.partner,
    packId: studio.profile?.id,
    model: p.guided ? undefined : p.freestyle ? p.record.engine : studio.model,
  }
  if (p.freestyle) {
    const topicLesson = studio.lessons?.[prefs.topic]
    return structuredClone({
      ...base,
      topic: prefs.topic,
      title: prefs.title,
      custom: prefs.custom || undefined,
      seed: topicLesson?.seed,
      skill: topicLesson?.skill,
      task: topicLesson?.task,
      goals: p.plan.map((id) => goals.find((g) => g.id === id)).filter(Boolean),
      initialFocus: p.current,
      goalSelection: prefs.selection,
      coach: { model: studio.mentorModel, tier: prefs.coachTier === 'default' ? 'default' : 'fast' },
    })
  }
  const meeting = {
    id: scene.id,
    title: scene.title,
    from: scene.start,
    to: scene.end,
    context: scene.context,
  }
  if (phrase) return structuredClone({ ...base, meeting, task: phrase.point, phrase, variants: p.variant })
  const material = p.extend
    ? {
        skill: lesson.skill,
        task: lesson.task,
        dialog: lesson.dialog,
        moves: lesson.moves,
        extra: lesson.extra,
        fork: lesson.fork,
      }
    : {
        task: scene.goal,
        beats: scene.beats,
        prompts: scene.turns,
        challenge: scene.challenge,
        rewrite: scene.rewrite,
      }
  return structuredClone({ ...base, meeting, ...material, anchors: scene.anchors, seed: lesson.seed })
}

// Keep receipt time and the audio graph's clock separate from provider timestamps.
// The latter include remote processing and network delay.
export function audioFrame(p) {
  return p.ctx && Number.isFinite(p.ctx.currentTime)
    ? Math.round(p.ctx.currentTime * p.ctx.sampleRate)
    : undefined
}
export function journalTime(p) {
  return p.startTime != null ? Math.round(performance.now() - p.startTime) : 0
}
export function archiveNotice(record) {
  const c = record.capture
  if (!c) return ''
  if (c.status === 'unavailable') return '这次无法单独采集声音，仍保留双人混音和练习记录。'
  if (
    c.status === 'incomplete' ||
    !record.pcm?.finalized ||
    record.pcm?.frames !== c.frames ||
    record.pcm?.chunks !== c.chunks
  )
    return '这次的独立音轨未完整保存。已写入的片段和双人混音仍保留在本机。'
  if (c.source === 'call' || c.processing === 'on' || c.fallback)
    return '这次的麦克风分轨可能含通话降噪或其他处理，实际设置已记录。'
  return ''
}
