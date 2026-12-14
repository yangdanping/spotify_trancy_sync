type Side = 'spotify' | 'trancy'
interface Sample {
  id: string
  title: string
  t: number
  duration: number
  rate: number
  playing: boolean
  muted: boolean
  at: number
  kind: string
  hidden: boolean
  issue: string
  unavailable?: boolean
  revision?: number
  seeks?: number
  visibleTime?: number
}
interface Anchor {
  s: number
  t: number
}
interface Cut {
  side: Side
  start: number
  end: number
}
interface Profile {
  cuts?: Cut[]
  draft?: Pick<Cut, 'side' | 'start'>
  offset: number
  points: Anchor[]
  linear: boolean
  durations?: [number, number]
}
interface View {
  s?: Sample
  t?: Sample
  pair: string
  profile: Profile
  enabled: boolean
  warning: string
  matches: number
  status: string
  available: boolean
}
interface Command {
  id: string
  time: number
  rate: number
  playing: boolean
  force: boolean
  at: number
}
interface Envelope {
  start: number
  values: number[]
  error: string
}
declare function fingerprint(el: HTMLMediaElement | undefined, signal: AbortSignal): Promise<Envelope>
