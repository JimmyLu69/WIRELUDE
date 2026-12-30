import { laneOrder, type Lane, type Processor } from './production.ts'
// Intrinsic latency only. Musical echoes, IR onset and pre-delay are intentional.
// The offline linear-phase equalizer removes its group delay internally.
export function latencyFrames(f: Processor) {
  if (!f.bypass && f.amount && f.kind === 'autoPhase') return 128
  return !f.bypass && f.amount && f.kind === 'studioDrive' ? 4 : 0
}
export function alignment(lanes: Lane[], master: Processor[]) {
  const strips = new Map<string, { input: number; output: number }>()
  const arrival = (id: string) => strips.get(id)?.output ?? 0
  function strip(chain: Processor[], feeds: Lane[]) {
    let input = Math.max(0, ...feeds.map((l) => arrival(l.id))),
      offset = 0
    for (const f of chain) {
      if (f.key && !f.bypass) input = Math.max(input, arrival(f.key) - offset)
      offset += latencyFrames(f)
    }
    return { input, output: input + offset }
  }
  for (const l of laneOrder(lanes))
    strips.set(
      l.id,
      strip(
        l.chain,
        lanes.filter((f) => f.parent === l.id || f.send === l.id),
      ),
    )
  return {
    strips,
    master: strip(
      master,
      lanes.filter((l) => !l.parent),
    ),
    arrival,
  }
}
