const wordEdge = /[\p{Script=Latin}\p{N}_]/u

function literal(value) {
  // Match names in unspaced Chinese text without masking parts of English words.
  const start = wordEdge.test(value[0]) ? '(?<![\\p{Script=Latin}\\p{N}_])' : ''
  const end = wordEdge.test(value.at(-1)) ? '(?![\\p{Script=Latin}\\p{N}_])' : ''
  const escaped = value.replace(/[.*+?^$()|[\]{}\\]/g, '\\$&')
  return start + escaped + end
}

// Build a per-request text filter. The server keeps this list local and
// never mutates the transcript used for playback.
export function makeRedactor(pack = {}, marker = '[name]') {
  const aliases = Array.isArray(pack.redactions) ? pack.redactions : []
  const names = [pack.partner?.trim() || 'Alex', ...aliases]
    .filter((name) => typeof name === 'string' && name.trim())
    .map((name) => name.trim())
    .sort((a, b) => b.length - a.length)
  const pattern = new RegExp([...new Set(names)].map(literal).join('|'), 'giu')
  return (text) =>
    text
      .replace(/(?:https?:\/\/|www\.)[^\s]+|\S+@\S+\.\S+|\b(?:\d[ -]?){8,}\b/gi, marker)
      .replace(pattern, marker)
      .replace(
        /\b([Mm]y name is|[Cc]all me|[Hh]i|[Hh]ey|[Hh]ello)[ ,]+[A-Z][a-z]+(?: [A-Z][a-z]+)?\b/g,
        '$1 ' + marker,
      )
}
