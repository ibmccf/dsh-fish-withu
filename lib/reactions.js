import { readFile } from 'node:fs/promises'
import path from 'node:path'

const stride = [2, 6, 2, 2]

function shifted(segments, offset) {
  const result = []
  for (let i = 2; i < segments.length;) {
    const type = segments[i++]
    if (stride[type] === undefined) throw Error('Invalid Cubism curve segment')
    result.push(type)
    for (let k = 0; k < stride[type]; k += 2) result.push(segments[i++] + offset, segments[i++])
  }
  return result
}

function accent(Id, value, start, peak, release, duration) {
  // Cubic handles keep velocity smooth at the beginning and end of each gesture.
  const edge = (a, b, from, to) => [1, a + (b - a) / 3, from, b - (b - a) / 3, to, b, to]
  return {
    Target: 'Parameter',
    Id,
    Segments: [0, 0, 0, start, 0, ...edge(start, peak, 0, value), 0, release, value, ...edge(release, duration, value, 0)],
  }
}

/**
 * Synthesize paired opening/closing motion clips described by a profile's `motions` config.
 * `names` is the set of filenames available inside `path.join(directory, motions.dir)`.
 */
export async function reactions(directory, names, motionConfig) {
  const result = new Map()
  const list = Array.isArray(motionConfig?.tap?.reactions) ? motionConfig.tap.reactions : []
  if (!list.length) return result
  const dir = typeof motionConfig?.dir === 'string' && motionConfig.dir.trim() ? motionConfig.dir.trim() : 'Animation'
  const motionRoot = path.join(directory, dir)
  const load = async fileName => JSON.parse(await readFile(path.join(motionRoot, fileName), 'utf8'))

  for (const scene of list) {
    const { id, opening, closing } = scene ?? {}
    if (!id || !opening || !closing) continue
    if (!names.has(opening) || !names.has(closing)) continue
    const [a, b] = await Promise.all([load(opening), load(closing)])
    const holdSeconds = Number.isFinite(Number(scene.hold)) && Number(scene.hold) >= 0 ? Number(scene.hold) : 0.65
    const hold = a.Meta.Duration + holdSeconds
    const duration = hold + b.Meta.Duration
    const curves = new Map(a.Curves.map(c => [c.Id, { ...c, Segments: [...c.Segments] }]))
    for (const c of b.Curves) {
      const out = curves.get(c.Id) ?? { ...c, Segments: [0, c.Segments[1]] }
      out.Segments.push(0, hold, c.Segments[1], ...shifted(c.Segments, hold))
      curves.set(c.Id, out)
    }
    for (const item of Array.isArray(scene.accents) ? scene.accents : []) {
      if (!item || !item.param || !Number.isFinite(Number(item.value))) continue
      const start = Number.isFinite(Number(item.start)) && Number(item.start) >= 0 ? Number(item.start) : 0.1
      const ratio = Number.isFinite(Number(item.peakRatio)) && Number(item.peakRatio) > 0 && Number(item.peakRatio) <= 1 ? Number(item.peakRatio) : 1
      curves.set(item.param, accent(item.param, Number(item.value), start, a.Meta.Duration * ratio, hold, duration))
    }
    const Curves = [...curves.values()]
    let segments = 0
    let points = Curves.length
    for (const c of Curves) {
      for (let i = 2; i < c.Segments.length;) {
        const n = stride[c.Segments[i]]
        points += n / 2
        segments++
        i += 1 + n
      }
    }
    result.set(id, {
      Version: 3,
      Meta: {
        ...a.Meta,
        Duration: duration,
        Loop: false,
        CurveCount: Curves.length,
        TotalSegmentCount: segments,
        TotalPointCount: points,
        UserDataCount: 0,
        TotalUserDataSize: 0,
      },
      Curves,
    })
  }
  return result
}
