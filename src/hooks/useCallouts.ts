import { useEffect, useRef } from "react"

import { useTelemetryTick } from "@/hooks/useTelemetryTick"
import { restartChrono } from "@/services/clockChrono"
import { playSound, isSoundPlaying } from "@/services/playSounds"
import { useFenixDataStore } from "@/store/fenixDataStore"
import { useGoAroundStore } from "@/store/goAroundStore"
import { usePassingAltitudeStore } from "@/store/passingAltitudeStore"
import { useRtoStore } from "@/store/rtoStore"
import { useSettingsStore } from "@/store/settingsStore"
import { useTelemetryStore } from "@/store/telemetryStore"
import type { Telemetry } from "@/store/telemetryStore"
import { useTransitionStore } from "@/store/transitionStore"

type LandingPhase = "idle" | "spoilers" | "reverser" | "decel"

interface SpeedCalloutFlags {
  calledThrustSet: boolean
  called100: boolean
  called70: boolean
  calledV1: boolean
  calledVr: boolean
  vrInhibit: boolean
}

interface AltitudeCalloutFlags {
  positiveClimb: boolean
  tenThousandClimb: boolean
  tenThousandDescent: boolean
  transitionAltitude: boolean
  transitionLevel: boolean
  oneToGo: boolean
}

interface LandingSequenceState {
  wasAirborne: boolean
  phase: LandingPhase
  phaseStartTime: number | null
  readySince: number | null
  pauseMs: number
  done: boolean
}

interface RtoState {
  active: boolean
  startedAt: number | null
  calledReverse: boolean
  calledDecel: boolean
}

interface PreviousValues {
  speed: number
  alt: number
  onGround: number
  fcuAlt: number
}

const DETENT_FLX = 4
const DETENT_TOGA = 5
const THRUST_SET_LIMIT_MARGIN = 1.5
const THRUST_SET_MIN_N1 = 73
const THRUST_SET_MAX_DELTA = 5

// Set once the E/WD N1 is near the FADEC limit for the detent; without the API, near what the FADEC demands
const isTakeoffThrustSet = (t: Telemetry) => {
  if (t.throttleDetent1 < DETENT_FLX || t.throttleDetent2 < DETENT_FLX) return false
  const { flexN1, togaN1 } = useFenixDataStore.getState()
  const limit = Math.max(t.throttleDetent1, t.throttleDetent2) >= DETENT_TOGA ? togaN1 : flexN1
  if (limit !== null) return t.engine1N1Display >= limit - THRUST_SET_LIMIT_MARGIN
  return t.engine1N1Display >= THRUST_SET_MIN_N1 && t.engine1N1DemandDelta < THRUST_SET_MAX_DELTA
}

// Fenix's own reverse flag, because the lever position check sometimes missed reverse
const isReverseSelected = (t: Telemetry) => t.engine1InReverse > 0.5 || t.engine2InReverse > 0.5

const crossedUp = (prev: number, curr: number, threshold: number) => prev < threshold && curr >= threshold

const crossedDown = (prev: number, curr: number, threshold: number) => prev > threshold && curr <= threshold

const CALL_PAUSE = { MIN: 500, MAX: 1200 }

const randomPause = () => CALL_PAUSE.MIN + Math.random() * (CALL_PAUSE.MAX - CALL_PAUSE.MIN)

const advancePhase = (ls: LandingSequenceState, next: LandingPhase, now: number) => {
  ls.phase = next
  ls.phaseStartTime = now
  ls.readySince = null
  ls.pauseMs = randomPause()
}

const completeLanding = (ls: LandingSequenceState) => {
  ls.phase = "idle"
  ls.phaseStartTime = null
  ls.done = true
}

const resetLanding = (ls: LandingSequenceState) => {
  ls.phase = "idle"
  ls.phaseStartTime = null
  ls.readySince = null
  ls.done = false
}

// The FO speaks a moment after seeing the indication and finishing the last call, not on the same frame
const sawIndication = (ls: LandingSequenceState, indication: boolean, now: number) => {
  if (!indication) {
    ls.readySince = null
    return false
  }
  ls.readySince ??= now
  return now - ls.readySince >= ls.pauseMs
}

// ─── Landing phase handlers ──────────────────────────────────────────────────

const SPOILER_TIMEOUT = 3000
const REVERSER_TIMEOUT = 3000
const DECEL_TIMEOUT = 10000

// Timeouts only fire while nothing was seen, so a late indication still in its pause isn't called missing
function handleSpoilersPhase(ls: LandingSequenceState, t: Telemetry, elapsed: number, now: number) {
  if (sawIndication(ls, t.spoilersHandlePosition > 0.1, now)) {
    playSound("spoilers.ogg")
    advancePhase(ls, "reverser", now)
  } else if (ls.readySince === null && elapsed >= SPOILER_TIMEOUT) {
    playSound("no_spoilers.ogg")
    advancePhase(ls, "reverser", now)
  }
}

function handleReverserPhase(ls: LandingSequenceState, t: Telemetry, elapsed: number, now: number) {
  if (sawIndication(ls, isReverseSelected(t), now)) {
    playSound("reverse_green.ogg")
    advancePhase(ls, "decel", now)
  } else if (ls.readySince === null && elapsed >= REVERSER_TIMEOUT) {
    playSound("no_reverse_engine_1_and_2.ogg")
    advancePhase(ls, "decel", now)
  }
}

// Autobrake lights DECEL instead of moving the pedals, so either one counts
const isBraking = (t: Telemetry) =>
  t.brakeLeftPosition > 0.1 ||
  t.brakeRightPosition > 0.1 ||
  t.autobrakeLoDecel > 0.5 ||
  t.autobrakeMedDecel > 0.5 ||
  t.autobrakeMaxDecel > 0.5

function handleDecelPhase(ls: LandingSequenceState, t: Telemetry, elapsed: number, now: number) {
  if (sawIndication(ls, isBraking(t) && t.ias > 40, now)) {
    playSound("decel.ogg")
    completeLanding(ls)
  } else if (ls.readySince === null && elapsed >= DECEL_TIMEOUT) {
    completeLanding(ls)
  }
}

const PHASE_HANDLERS: Record<
  Exclude<LandingPhase, "idle">,
  (ls: LandingSequenceState, t: Telemetry, elapsed: number, now: number) => void
> = {
  spoilers: handleSpoilersPhase,
  reverser: handleReverserPhase,
  decel: handleDecelPhase
}

// ─── Rejected takeoff ────────────────────────────────────────────────────────
// FCOM PRO-ABN-ABN-00: REVERSE GREEN, then DECEL or NO DECEL; no spoilers call, and nothing about a reverse never selected

const RTO_ARM_MIN_IAS = 40
const RTO_END_IAS = 30
const RTO_DECEL_TIMEOUT = 5000

const resetRto = (rto: RtoState) => {
  rto.active = false
  rto.startedAt = null
  rto.calledReverse = false
  rto.calledDecel = false
}

function handleRto(rto: RtoState, t: Telemetry, prevSpeed: number, now: number) {
  if (!rto.calledReverse && isReverseSelected(t)) {
    playSound("reverse_green.ogg")
    rto.calledReverse = true
    return
  }

  if (rto.calledDecel) return

  const elapsed = rto.startedAt ? now - rto.startedAt : 0

  if (isBraking(t) && t.ias < prevSpeed) {
    playSound("decel.ogg")
    rto.calledDecel = true
  } else if (elapsed >= RTO_DECEL_TIMEOUT) {
    playSound("no_decel.ogg")
    rto.calledDecel = true
  }
}

// ─── Approach deviation calls ────────────────────────────────────────────────
// FCOM PRO-NOR-SCO "Flight parameters, approach"; re-armed at most every 5 s so a value on the limit doesn't chatter

type DeviationCall = "speed" | "sinkRate" | "bank" | "pitch" | "loc" | "glide"

const DEVIATION_MIN_RA = 50
const DEVIATION_MAX_RA = 1000
const DEVIATION_REARM_MS = 5000
const LOC_DOTS_LIMIT = 0.5
const GLIDE_DOTS_LIMIT = 1
const GLIDE_MIN_RA = 100
const LOC_DEGREES_PER_DOT = 0.8
const GLIDE_DEGREES_PER_DOT = 0.4

const DEVIATION_SOUNDS: Record<DeviationCall, string> = {
  speed: "speed.ogg",
  sinkRate: "sink_rate.ogg",
  bank: "bank.ogg",
  pitch: "pitch.ogg",
  loc: "loc.ogg",
  glide: "glide.ogg"
}

function exceededDeviations(t: Telemetry): Record<DeviationCall, boolean> {
  // The sim reports nose up as negative pitch
  const pitchUp = -t.pitchDegrees
  return {
    speed: t.speedTarget > 0 && (t.ias < t.speedTarget - 5 || t.ias > t.speedTarget + 10),
    sinkRate: t.vs < -1000,
    bank: Math.abs(t.bankDegrees) > 6,
    pitch: pitchUp > 10 || pitchUp < 0,
    loc: t.locValid > 0.5 && Math.abs(t.locDeviation) / LOC_DEGREES_PER_DOT > LOC_DOTS_LIMIT,
    glide:
      t.glideValid > 0.5 &&
      t.radioAlt >= GLIDE_MIN_RA &&
      Math.abs(t.glideDeviation) / GLIDE_DEGREES_PER_DOT > GLIDE_DOTS_LIMIT
  }
}

const newDeviationState = (): Record<DeviationCall, number | null> => ({
  speed: null,
  sinkRate: null,
  bank: null,
  pitch: null,
  loc: null,
  glide: null
})

export function useCallouts() {
  const speed = useRef<SpeedCalloutFlags>({
    calledThrustSet: false,
    called100: false,
    called70: false,
    calledV1: false,
    calledVr: false,
    vrInhibit: true
  })

  const altitude = useRef<AltitudeCalloutFlags>({
    positiveClimb: false,
    tenThousandClimb: false,
    tenThousandDescent: false,
    transitionAltitude: false,
    transitionLevel: false,
    oneToGo: false
  })

  const landing = useRef<LandingSequenceState>({
    wasAirborne: false,
    phase: "idle",
    phaseStartTime: null,
    readySince: null,
    pauseMs: CALL_PAUSE.MIN,
    done: false
  })

  const prev = useRef<PreviousValues>({
    speed: 0,
    alt: 0,
    onGround: 1,
    fcuAlt: 0
  })

  // When each deviation call last played, or null while it is armed
  const deviationCalledAt = useRef(newDeviationState())
  // Takeoff and go-around pitch and climb would trip the approach limits, so the calls wait until the next approach
  const deviationInhibited = useRef(false)

  // Re-arm positive-climb callout on go-around
  const goAroundCount = useRef(useGoAroundStore.getState().count)
  useEffect(() => {
    return useGoAroundStore.subscribe((s) => {
      if (s.count !== goAroundCount.current) {
        goAroundCount.current = s.count
        altitude.current.positiveClimb = false
        deviationInhibited.current = true
      }
    })
  }, [])

  // Only on the ground above 40 kt, so a stray "stop" at the gate or in the cruise does nothing
  const rto = useRef<RtoState>({
    active: false,
    startedAt: null,
    calledReverse: false,
    calledDecel: false
  })
  const rtoCount = useRef(useRtoStore.getState().count)
  useEffect(() => {
    return useRtoStore.subscribe((s) => {
      if (s.count === rtoCount.current) return
      rtoCount.current = s.count
      const t = useTelemetryStore.getState().telemetry
      if (!t || !t.onGround || t.ias <= RTO_ARM_MIN_IAS) return
      resetRto(rto.current)
      rto.current.active = true
      rto.current.startedAt = Date.now()
    })
  }, [])

  const tick = async () => {
    const t = useTelemetryStore.getState().telemetry
    if (!t || t.isSlewActive) return

    const sp = speed.current
    const al = altitude.current
    const ls = landing.current
    const p = prev.current
    const v1 = Math.round(t.v1Speed ?? 0)
    const vr = Math.round(t.vrSpeed ?? 0)
    const now = Date.now()
    const fcuAlt = t.fcuAlt ?? 0
    const { transitionAltitude, transitionLevel } = useTransitionStore.getState()

    // Re-arm one-to-go when FCU altitude changes
    if (fcuAlt !== p.fcuAlt) {
      al.oneToGo = false
    }

    // Takeoff / landing edge detection
    if (!t.onGround && p.onGround) {
      sp.called100 = false
      sp.vrInhibit = true
      al.positiveClimb = false
      al.tenThousandClimb = false
      al.transitionAltitude = false
      al.oneToGo = false
    }

    if (t.onGround && !p.onGround) {
      sp.called70 = false
      sp.vrInhibit = true
      al.tenThousandDescent = false
      al.transitionLevel = false
      al.oneToGo = false
      // Cleared so the next flight can't use this one's values
      useTransitionStore.getState().reset()
    }

    // Speed callouts (ground)
    if (t.onGround && !sp.vrInhibit && v1 > 0 && t.ias >= v1 && t.ias < v1 + 5 && !sp.calledV1) {
      playSound("v1.ogg")
      sp.calledV1 = true
    }

    // V1 often equals VR on the A320, so rotate waits for the V1 call to finish
    if (
      t.onGround &&
      !sp.vrInhibit &&
      vr > 0 &&
      t.ias >= vr &&
      t.ias < vr + 10 &&
      (sp.calledV1 || v1 === 0) &&
      !sp.calledVr &&
      !(await isSoundPlaying())
    ) {
      playSound("rotate.ogg")
      sp.calledVr = true
      sp.vrInhibit = true
    }

    if (t.onGround && crossedUp(p.speed, t.ias, 100) && !sp.called100) {
      playSound("100_knots.ogg")
      sp.called100 = true
    }

    if (t.onGround && crossedDown(p.speed, t.ias, 70) && !sp.called70) {
      playSound("70_knots.ogg")
      sp.called70 = true
      // The clock chrono times the 3 minute engine cool down; the announcement plays when it reaches 3:00
      setTimeout(() => {
        if (useSettingsStore.getState().postLandingShutdownEnabled) {
          void restartChrono()
        }
      }, 5000)
    }

    if (t.onGround && t.ias < 80 && isTakeoffThrustSet(t) && !sp.calledThrustSet) {
      playSound("thrust_set.ogg")
      sp.calledThrustSet = true
    }

    if (!t.onGround && t.vs > 120 && t.radioAlt > 30 && !al.positiveClimb) {
      playSound("positive_climb.ogg")
      al.positiveClimb = true
    }

    if (!t.onGround && t.vs > 100 && !al.tenThousandClimb && crossedUp(p.alt, t.alt, 10000)) {
      playSound(transitionAltitude < 10000 ? "fl_100.ogg" : "ten_thousand.ogg")
      al.tenThousandClimb = true
    }

    if (!t.onGround && t.vs < -100 && !al.tenThousandDescent && crossedDown(p.alt, t.alt, 10000)) {
      playSound(transitionLevel < 10000 ? "fl_100.ogg" : "ten_thousand.ogg")
      al.tenThousandDescent = true
    }

    if (!t.onGround && t.vs > 100 && !al.oneToGo && fcuAlt > 0 && crossedUp(p.alt, t.alt, fcuAlt - 1000)) {
      playSound("one_to_go.ogg")
      al.oneToGo = true
    }

    if (!t.onGround && t.vs < -100 && !al.oneToGo && fcuAlt > 0 && crossedDown(p.alt, t.alt, fcuAlt + 1000)) {
      playSound("one_to_go.ogg")
      al.oneToGo = true
    }

    // Both calls prompt an altimeter change, so they are skipped once it is made (captain side STD flag)
    const onStandard = (t.baroStd ?? 0) > 0.5

    if (
      !t.onGround &&
      t.vs > 100 &&
      !al.transitionAltitude &&
      transitionAltitude > 0 &&
      crossedUp(p.alt, t.alt, transitionAltitude)
    ) {
      if (!onStandard) playSound("transiton_altitude.ogg")
      al.transitionAltitude = true
    }

    if (
      !t.onGround &&
      t.vs < -100 &&
      !al.transitionLevel &&
      transitionLevel > 0 &&
      crossedDown(p.alt, t.alt, transitionLevel)
    ) {
      if (onStandard) playSound("transiton_level.ogg")
      al.transitionLevel = true
    }

    // Passing altitude "now" callout
    const passingAltStore = usePassingAltitudeStore.getState()
    if (passingAltStore.targetAltitude !== null && !passingAltStore.hasCalled) {
      // Pressure altitude too, because the indicated one jumps when standard is set
      const altReached = t.alt >= passingAltStore.targetAltitude
      const pAltReached = t.pAlt >= passingAltStore.targetAltitude

      if (altReached || pAltReached) {
        playSound("now_at.ogg")
        passingAltStore.markCalled()
        setTimeout(() => {
          passingAltStore.reset()
        }, 500)
      }
    }

    // Thrust set stays true while the levers are forward, so it re-arms on the levers instead of speed
    if (t.throttleDetent1 < DETENT_FLX && t.throttleDetent2 < DETENT_FLX) {
      sp.calledThrustSet = false
    }

    // Re-arm at taxi speed
    if (t.onGround && t.ias < 30) {
      sp.calledV1 = false
      sp.calledVr = false
      sp.called100 = false
      sp.vrInhibit = false
      usePassingAltitudeStore.getState().reset()
    }

    // Approach deviation calls
    if (t.onGround) deviationInhibited.current = true
    else if (t.radioAlt > DEVIATION_MAX_RA) deviationInhibited.current = false

    const inDeviationWindow =
      useSettingsStore.getState().deviationCallsEnabled &&
      !deviationInhibited.current &&
      !t.onGround &&
      t.landingGear > 0.5 &&
      t.radioAlt >= DEVIATION_MIN_RA &&
      t.radioAlt <= DEVIATION_MAX_RA

    if (inDeviationWindow) {
      const exceeded = exceededDeviations(t)
      const calledAt = deviationCalledAt.current
      const pending = (Object.keys(exceeded) as DeviationCall[]).filter((call) => {
        if (!exceeded[call]) {
          if (calledAt[call] !== null && now - calledAt[call] >= DEVIATION_REARM_MS) calledAt[call] = null
          return false
        }
        return calledAt[call] === null
      })

      // One call per tick so they never talk over each other or the other callouts
      if (pending.length > 0 && !(await isSoundPlaying())) {
        playSound(DEVIATION_SOUNDS[pending[0]])
        calledAt[pending[0]] = now
      }
    } else {
      deviationCalledAt.current = newDeviationState()
    }

    // Landing sequence

    // Height rather than a climb, so a flight started on approach still arms; a bounce stays below 100 ft
    if (!t.onGround && t.radioAlt > 100) {
      ls.wasAirborne = true
    }

    if (t.onGround && ls.wasAirborne && ls.phase === "idle" && !ls.done) {
      advancePhase(ls, "spoilers", now)
      ls.wasAirborne = false
    }

    // Reset on sustained climb-away
    if (!t.onGround && t.vs > 500) {
      // Only reset passing altitude on actual go-around (landing sequence was active)
      if (ls.phase !== "idle" || ls.done) {
        usePassingAltitudeStore.getState().reset()
      }
      resetLanding(ls)
      ls.wasAirborne = false
    }

    // Reset on taxi
    if (t.onGround && t.ias < 30) {
      resetLanding(ls)
    }

    // Rejected takeoff - runs on its own state, the landing sequence is untouched
    if (rto.current.active) {
      if (!t.onGround || t.ias < RTO_END_IAS) {
        resetRto(rto.current)
      } else if (!(await isSoundPlaying())) {
        handleRto(rto.current, t, p.speed, now)
      }
    }

    // Waits for the previous call to finish so the sequence never overlaps; the pause counts from its end
    if (ls.phase !== "idle" && (await isSoundPlaying())) {
      ls.readySince = null
    } else if (ls.phase !== "idle") {
      const elapsed = ls.phaseStartTime ? now - ls.phaseStartTime : 0
      const handler = (PHASE_HANDLERS as Record<string, (...args: unknown[]) => unknown>)[ls.phase]
      if (typeof handler === "function") {
        handler(ls, t, elapsed, now)
      } else {
        console.warn(`[useCallouts] Unknown landing phase: ${ls.phase}`)
        // Reset landing sequence to avoid repeated errors
        resetLanding(ls)
      }
    }

    p.speed = t.ias
    p.alt = t.alt
    p.onGround = t.onGround
    p.fcuAlt = fcuAlt
  }

  useTelemetryTick(tick)
}
