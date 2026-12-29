import { useEffect, useRef } from "react"

import { useTelemetryTick } from "@/hooks/useTelemetryTick"
import { isSoundPlaying, playSound } from "@/services/audio/playSounds"
import { callDeviations, newDeviationState } from "@/services/callouts/deviations"
import { callLanding, newLandingState } from "@/services/callouts/landing"
import { callRto, newRtoState, startRto } from "@/services/callouts/rto"
import { postLandingCooldown } from "@/services/postLandingCooldown"
import { useFenixDataStore } from "@/store/fenixDataStore"
import { useGoAroundStore } from "@/store/goAroundStore"
import { usePassingAltitudeStore } from "@/store/passingAltitudeStore"
import { useRtoStore } from "@/store/rtoStore"
import { useTelemetryStore } from "@/store/telemetryStore"
import type { Telemetry } from "@/store/telemetryStore"
import { useTransitionStore } from "@/store/transitionStore"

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

const crossedUp = (prev: number, curr: number, threshold: number) => prev < threshold && curr >= threshold

const crossedDown = (prev: number, curr: number, threshold: number) => prev > threshold && curr <= threshold

function rearmOnTransitions(sp: SpeedCalloutFlags, al: AltitudeCalloutFlags, t: Telemetry, p: Telemetry) {
  // Re-arm one-to-go when FCU altitude changes
  if (t.fcuAlt !== p.fcuAlt) {
    al.oneToGo = false
  }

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
}

async function callSpeeds(sp: SpeedCalloutFlags, t: Telemetry, p: Telemetry) {
  // Thrust set stays true while the levers are forward, so it re-arms on the levers instead of speed
  if (t.throttleDetent1 < DETENT_FLX && t.throttleDetent2 < DETENT_FLX) sp.calledThrustSet = false

  if (!t.onGround) return

  const v1 = Math.round(t.v1Speed ?? 0)
  const vr = Math.round(t.vrSpeed ?? 0)

  if (!sp.vrInhibit && v1 > 0 && t.ias >= v1 && t.ias < v1 + 5 && !sp.calledV1) {
    playSound("v1.ogg")
    sp.calledV1 = true
  }

  // V1 often equals VR on the A320, so rotate waits for the V1 call to finish
  const rotateDue = !sp.vrInhibit && vr > 0 && t.ias >= vr && t.ias < vr + 10 && (sp.calledV1 || v1 === 0)
  if (rotateDue && !sp.calledVr && !(await isSoundPlaying())) {
    playSound("rotate.ogg")
    sp.calledVr = true
    sp.vrInhibit = true
  }

  if (crossedUp(p.ias, t.ias, 100) && !sp.called100) {
    playSound("100_knots.ogg")
    sp.called100 = true
  }

  if (crossedDown(p.ias, t.ias, 70) && !sp.called70) {
    playSound("70_knots.ogg")
    sp.called70 = true
    postLandingCooldown.start()
  }

  if (t.ias < 80 && isTakeoffThrustSet(t) && !sp.calledThrustSet) {
    playSound("thrust_set.ogg")
    sp.calledThrustSet = true
  }
}

function callAltitudes(al: AltitudeCalloutFlags, t: Telemetry, p: Telemetry) {
  if (t.onGround) return

  const climbing = t.vs > 100
  const descending = t.vs < -100
  const fcuAlt = t.fcuAlt ?? 0
  const { transitionAltitude, transitionLevel } = useTransitionStore.getState()

  if (t.vs > 120 && t.radioAlt > 30 && !al.positiveClimb) {
    playSound("positive_climb.ogg")
    al.positiveClimb = true
  }

  if (climbing && !al.tenThousandClimb && crossedUp(p.alt, t.alt, 10000)) {
    playSound(transitionAltitude < 10000 ? "fl_100.ogg" : "ten_thousand.ogg")
    al.tenThousandClimb = true
  }

  if (descending && !al.tenThousandDescent && crossedDown(p.alt, t.alt, 10000)) {
    playSound(transitionLevel < 10000 ? "fl_100.ogg" : "ten_thousand.ogg")
    al.tenThousandDescent = true
  }

  const oneToGo =
    (climbing && crossedUp(p.alt, t.alt, fcuAlt - 1000)) || (descending && crossedDown(p.alt, t.alt, fcuAlt + 1000))
  if (!al.oneToGo && fcuAlt > 0 && oneToGo) {
    playSound("one_to_go.ogg")
    al.oneToGo = true
  }

  // Both calls prompt an altimeter change, so they are skipped once it is made (captain side STD flag)
  const onStandard = (t.baroStd ?? 0) > 0.5

  if (climbing && !al.transitionAltitude && transitionAltitude > 0 && crossedUp(p.alt, t.alt, transitionAltitude)) {
    if (!onStandard) playSound("transiton_altitude.ogg")
    al.transitionAltitude = true
  }

  if (descending && !al.transitionLevel && transitionLevel > 0 && crossedDown(p.alt, t.alt, transitionLevel)) {
    if (onStandard) playSound("transiton_level.ogg")
    al.transitionLevel = true
  }
}

function callPassingAltitude(t: Telemetry) {
  const store = usePassingAltitudeStore.getState()
  if (store.targetAltitude === null || store.hasCalled) return

  // Pressure altitude too, because the indicated one jumps when standard is set
  if (t.alt >= store.targetAltitude || t.pAlt >= store.targetAltitude) {
    playSound("now_at.ogg")
    store.markCalled()
    setTimeout(() => store.reset(), 500)
  }
}

function rearmAtTaxiSpeed(sp: SpeedCalloutFlags, t: Telemetry) {
  if (!t.onGround || t.ias >= 30) return
  sp.calledV1 = false
  sp.calledVr = false
  sp.called100 = false
  sp.vrInhibit = false
  usePassingAltitudeStore.getState().reset()
}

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

  const landing = useRef(newLandingState())
  const rto = useRef(newRtoState())
  const deviations = useRef(newDeviationState())
  const prev = useRef<Telemetry | null>(null)

  // Re-arm positive-climb callout on go-around
  const goAroundCount = useRef(useGoAroundStore.getState().count)
  useEffect(() => {
    return useGoAroundStore.subscribe((s) => {
      if (s.count !== goAroundCount.current) {
        goAroundCount.current = s.count
        altitude.current.positiveClimb = false
        deviations.current.inhibited = true
      }
    })
  }, [])

  const rtoCount = useRef(useRtoStore.getState().count)
  useEffect(() => {
    return useRtoStore.subscribe((s) => {
      if (s.count === rtoCount.current) return
      rtoCount.current = s.count
      startRto(rto.current, useTelemetryStore.getState().telemetry)
    })
  }, [])

  const tick = async () => {
    const t = useTelemetryStore.getState().telemetry
    if (!t) {
      // Sim closed: the next flight starts fresh
      if (prev.current) useTransitionStore.getState().reset()
      prev.current = null
      landing.current = newLandingState()
      rto.current = newRtoState()
      deviations.current = newDeviationState()
      return
    }
    if (t.isSlewActive) return

    // An app opened in flight missed the takeoff, so there is no positive climb to call
    if (!prev.current && !t.onGround) altitude.current.positiveClimb = true

    // Seeded from live telemetry, so an app opened in flight doesn't see an edge from zero
    const p = prev.current ?? t
    const now = Date.now()

    rearmOnTransitions(speed.current, altitude.current, t, p)
    await callSpeeds(speed.current, t, p)
    callAltitudes(altitude.current, t, p)
    callPassingAltitude(t)
    rearmAtTaxiSpeed(speed.current, t)

    await callDeviations(deviations.current, t, now)
    await callRto(rto.current, t, p.ias, now)
    await callLanding(landing.current, t, now)

    prev.current = t
  }

  useTelemetryTick(tick)
}
