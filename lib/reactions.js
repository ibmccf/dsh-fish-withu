import { readFile } from 'node:fs/promises'
import path from 'node:path'

const scenes = [
  ['wave', '默认手切举手', '举手切默认手', 'key7', 0.8, -12, 5],
  ['grass', '狗尾草切换出来', '狗尾草切回默认手', 'key4', 0.85, 0, -6],
  ['point', '竖手指切出来动画', '竖手指切回默认', 'key5', 0.9, 0, 4],
]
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
  const edge = (a,b,from,to) => [1,a+(b-a)/3,from,b-(b-a)/3,to,b,to]
  return {Target:'Parameter', Id, Segments:[0,0,0,start,0,...edge(start,peak,0,value),0,release,value,...edge(release,duration,value,0)]}
}
export async function reactions(directory, names) {
  const result = new Map()
  const load = async name => JSON.parse(await readFile(path.join(directory,'Animation',`${name}.motion3.json`),'utf8'))
  for (const [key,opening,closing,face,strength,lean,tilt] of scenes) {
    if (![opening,closing].every(name => names.has(`${name}.motion3.json`))) continue
    const [a,b] = await Promise.all([load(opening),load(closing)])
    const hold = a.Meta.Duration + 0.65
    const duration = hold + b.Meta.Duration
    const curves = new Map(a.Curves.map(c => [c.Id,{...c,Segments:[...c.Segments]}]))
    for (const c of b.Curves) {
      const out = curves.get(c.Id) ?? {...c,Segments:[0,c.Segments[1]]}
      out.Segments.push(0,hold,c.Segments[1],...shifted(c.Segments,hold))
      curves.set(c.Id,out)
    }
    curves.set(face,accent(face,strength,0.15,a.Meta.Duration,hold,duration))
    if (lean !== 0) curves.set('LeanInput',accent('LeanInput',lean,0.05,a.Meta.Duration*0.8,hold,duration))
    curves.set('AngleZ',accent('AngleZ',tilt,0.08,a.Meta.Duration*0.9,hold,duration))
    const Curves = [...curves.values()]
    let segments=0, points=Curves.length
    for (const c of Curves) for (let i=2;i<c.Segments.length;) {const n=stride[c.Segments[i]];points+=n/2;segments++;i+=1+n}
    result.set(key,{Version:3,Meta:{...a.Meta,Duration:duration,Loop:false,CurveCount:Curves.length,TotalSegmentCount:segments,TotalPointCount:points,UserDataCount:0,TotalUserDataSize:0},Curves})
  }
  return result
}
