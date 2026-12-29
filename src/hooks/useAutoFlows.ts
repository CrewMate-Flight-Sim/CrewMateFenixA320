import { useEffect, useRef } from "react"

import { useTelemetryTick } from "@/hooks/useTelemetryTick"
import { startElapsedTime } from "@/services/clockChrono"
import { executeFlow } from "@/services/flows/flowRunner"
import { useFlowStore } from "@/store/flowStore"
import { useGoAroundStore } from "@/store/goAroundStore"
import { useTelemetryStore } from "@/store/telemetryStore"
import type { Telemetry } from "@/store/telemetryStore"

// Thrust lever detent (A_FC_THROTTLE_*_INPUT): 2 idle, 3 CL, 4 FLX/MCT, 5 TOGA
const DETENT_CL = 3

const leversInClb = (t: Telemetry) => t.throttleDetent1 === DETENT_CL && t.throttleDetent2 === DETENT_CL

const anyEngineOn = (t: Telemetry) => t.engineMaster1 === 1 || t.engineMaster2 === 1

const bothEnginesOff = (t: Telemetry) => t.engineMaster1 === 0 && t.engineMaster2 === 0

interface AutoFlow {
  flowId: string
  when: (t: Telemetry, prev: Telemetry, triggered: Set<string>) => boolean
  // Each flow fires once, until this happens
  rearmOn: "takeoff" | "touchdown"
  rearmOnGoAround?: boolean
}

// At most one flow per group starts in a tick, the first that matches
const AUTO_FLOW_GROUPS: AutoFlow[][] = [
  [
    {
      // Engine mode selector IGN/START to NORM
      flowId: "after_start",
      when: (t, prev) => !!t.onGround && prev.engineMode === 2 && t.engineMode === 1,
      rearmOn: "takeoff"
    },
    {
      // Both thrust levers moved to the CL detent
      flowId: "packs_on",
      when: (t, prev) => !t.onGround && !leversInClb(prev) && leversInClb(t),
      rearmOn: "touchdown"
    },
    {
      flowId: "landing",
      when: (t, prev) => !t.onGround && prev.landingGear === 0 && t.landingGear === 1,
      rearmOn: "touchdown",
      rearmOnGoAround: true
    }
  ],
  [
    {
      flowId: "after_takeoff",
      when: (t, prev) => !t.onGround && prev.flapsIndex > 0 && t.flapsIndex === 0,
      rearmOn: "touchdown",
      rearmOnGoAround: true
    },
    {
      // Spoilers disarmed; the lever is analog, so the halfway point marks the move
      flowId: "after_landing",
      when: (t, prev) => !!t.onGround && prev.speedbrakeLever < 0.5 && t.speedbrakeLever >= 0.5,
      rearmOn: "takeoff"
    },
    {
      flowId: "climb_ten_thousand_flow",
      when: (t, prev) => !t.onGround && t.vs > 100 && prev.alt < 10000 && t.alt >= 10000,
      rearmOn: "touchdown"
    },
    {
      flowId: "desc_ten_thousand_flow",
      when: (t, prev) => !t.onGround && t.vs < -100 && prev.alt > 10000 && t.alt <= 10000,
      rearmOn: "touchdown"
    },
    {
      // Parked at the gate: brake set with taxi and turnoff lights off, engines still running (SOP: just before shutdown)
      flowId: "parking_pre_shutdown",
      when: (t, _prev, triggered) =>
        triggered.has("after_landing") &&
        !!t.onGround &&
        t.parkingBrake === 1 &&
        t.taxiLight === 0 &&
        t.runwayTurnoffLight === 0 &&
        anyEngineOn(t),
      rearmOn: "takeoff"
    },
    {
      flowId: "shutdown",
      when: (t, prev) => !!t.onGround && anyEngineOn(prev) && bothEnginesOff(t),
      rearmOn: "takeoff"
    }
  ]
]

const AUTO_FLOWS = AUTO_FLOW_GROUPS.flat()

export function useAutoFlows() {
  const triggered = useRef(new Set<string>())
  const prev = useRef<Telemetry | null>(null)
  // Once per departure, until the shutdown flow
  const elapsedTimeStarted = useRef(false)
  const phase = useRef<"ground" | "airborne">("ground")

  const rearm = (matches: (flow: AutoFlow) => boolean | undefined) => {
    for (const flow of AUTO_FLOWS) if (matches(flow)) triggered.current.delete(flow.flowId)
  }

  const goAroundCount = useRef(useGoAroundStore.getState().count)
  useEffect(() => {
    return useGoAroundStore.subscribe((s) => {
      if (s.count !== goAroundCount.current) {
        goAroundCount.current = s.count
        rearm((flow) => flow.rearmOnGoAround)
      }
    })
  }, [])

  const tick = () => {
    const t = useTelemetryStore.getState().telemetry
    if (!t) {
      // Sim closed: the next flight starts fresh
      prev.current = null
      triggered.current.clear()
      elapsedTimeStarted.current = false
      return
    }
    if (t.isSlewActive) return

    // Seeded from live telemetry, or a switch already on at app start (e.g. engine mode IGN) would look like an edge
    const p = prev.current
    if (!p) {
      prev.current = t
      phase.current = t.onGround ? "ground" : "airborne"
      return
    }

    if (phase.current === "ground" && !t.onGround && t.vs > 200) {
      phase.current = "airborne"
      rearm((flow) => flow.rearmOn === "takeoff")
    }

    if (phase.current === "airborne" && t.onGround && t.ias < 80) {
      phase.current = "ground"
      rearm((flow) => flow.rearmOn === "touchdown")
    }

    // The PM starts the clock when the parking brake comes off for pushback (beacon on)
    const brakeReleased = p.parkingBrake === 1 && t.parkingBrake === 0
    if (!elapsedTimeStarted.current && t.onGround && t.beacon === 1 && brakeReleased) {
      elapsedTimeStarted.current = true
      void startElapsedTime()
    }

    if (useFlowStore.getState().executionState === "running") {
      // Engine masters keep their old value, so an engine cut off by its own flow still triggers the shutdown flow
      prev.current = { ...t, engineMaster1: p.engineMaster1, engineMaster2: p.engineMaster2 }
      return
    }

    for (const group of AUTO_FLOW_GROUPS) {
      const due = group.find((flow) => !triggered.current.has(flow.flowId) && flow.when(t, p, triggered.current))
      if (!due) continue
      triggered.current.add(due.flowId)
      if (due.flowId === "shutdown") elapsedTimeStarted.current = false
      void executeFlow(due.flowId)
    }

    prev.current = t
  }

  useTelemetryTick(tick)
}
