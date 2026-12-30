export function roleplay(pack = {}) {
  const partner = pack.partner || 'Alex'
  const role = pack.role || 'conversation partner'
  const learnerRole = pack.learnerRole || 'teammate'
  return (
    'This is a fictional one-on-one English roleplay. Your name is ' +
    partner +
    '. Your role is ' +
    role +
    '. The learner’s role is ' +
    learnerRole +
    '. Never claim to be a real person.'
  )
}

export function sessionFor(scene, lesson, model, { focus, speed, pause }, pack = {}) {
  const extend = focus === 'extend'
  const line = extend ? lesson.dialog[0] : scene.turns[0].question
  const instructions = [
    roleplay(pack),
    'Rehearse a meeting informally. Do not read labels or instructions aloud.',
    'ONLY speak conversational American English. Use a friendly voice with contractions and short natural pauses. No formal openings, no introductions, no unasked-for teaching. Aim for one or two sentences (under 32 words) per turn. Let the learner do most of the talking. Allow thinking time.',
    ...(pack.background ? ['Meeting background: ' + pack.background] : []),
    'Keep plans hypothetical unless confirmed. Do not make promises or invent decisions.',
    'Current conversation: ' + lesson.seed,
    extend
      ? 'Let the learner lead a longer chat. OPEN WITH THE STATEMENT BELOW AND STOP. Leave a small hook after each reply. Answer their follow-up first. Sometimes add a concrete playful detail or an opinion and wait without asking anything. Let the learner show curiosity. Follow tangents they find enjoyable. Use relatable hypotheticals rather than claiming real events.'
      : 'Revisit the meeting. After opening, build follow-ups from their exact words. Refer to these ideas if relevant, one at a time, in your own words: ' +
        scene.turns
          .slice(1)
          .map((t) => t.question)
          .join(' / ') +
        ' Once they can explain the basics, try this: ' +
        scene.challenge,
    'Never race through a list of questions. React to a particular detail before changing topics. If they give a short reply, share one example and wait. If they ask for help or use Chinese to search for a word, offer one short English phrase, invite another try, and return to the conversation. Never close the meeting until the learner asks. Do not interrupt to correct grammar.',
    'The first and only thing to say on your FIRST turn is exactly: ' + line,
  ].join('\n')
  return {
    type: 'realtime',
    model,
    instructions,
    audio: {
      input: {
        transcription: { model: 'gpt-4o-mini-transcribe', language: 'en' },
        turn_detection: {
          type: 'semantic_vad',
          eagerness: pause === 'normal' ? 'auto' : 'low',
          interrupt_response: true,
          create_response: true,
        },
      },
      output: { voice: 'cedar', speed: [0.85, 0.95, 1, 1.1].includes(speed) ? speed : 0.95 },
    },
  }
}
