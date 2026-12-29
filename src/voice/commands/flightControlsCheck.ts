import { playSound, waitForSoundFinished } from "@/services/audio/playSounds"
import { executeFlow } from "@/services/flows/flowRunner"
import { useFlightControlsCheckStore } from "@/store/flightControlsCheckStore"
import { useTelemetryStore } from "@/store/telemetryStore"
import type { Telemetry } from "@/store/telemetryStore"

// Surface position, so each call waits for the surface to reach its stop, not just the stick
// Fenix stops measured on the ground: elevator 200 up / 50.75 down, left aileron 17.6 left / 183.4 right, rudder 1 / 200
const ELEVATOR_FULL_UP = 195
const ELEVATOR_FULL_DOWN = 55
const AILERON_FULL_LEFT = 22
const AILERON_FULL_RIGHT = 178
const RUDDER_FULL_LEFT = 5
const RUDDER_FULL_RIGHT = 195
const NEUTRAL = 100
const NEUTRAL_TOLERANCE = 5

const isNeutral = (position: number) => Math.abs(position - NEUTRAL) < NEUTRAL_TOLERANCE

interface Step {
  label: string
  condition: (t: Telemetry) => boolean
  sound: string
}

const STEPS: Step[] = [
  {
    label: "Move the elevator full up",
    condition: (t) => t.elevatorDeflection > ELEVATOR_FULL_UP,
    sound: "full_up.ogg"
  },
  {
    label: "Move the elevator full down",
    condition: (t) => t.elevatorDeflection < ELEVATOR_FULL_DOWN,
    sound: "full_down.ogg"
  },
  { label: "Elevator back to neutral", condition: (t) => isNeutral(t.elevatorDeflection), sound: "neutral.ogg" },

  {
    label: "Move the ailerons full left",
    condition: (t) => t.aileronDeflection < AILERON_FULL_LEFT,
    sound: "full_left.ogg"
  },
  {
    label: "Move the ailerons full right",
    condition: (t) => t.aileronDeflection > AILERON_FULL_RIGHT,
    sound: "full_right.ogg"
  },
  { label: "Ailerons back to neutral", condition: (t) => isNeutral(t.aileronDeflection), sound: "neutral.ogg" },

  {
    label: "Move the rudder full left",
    condition: (t) => t.rudderDeflection < RUDDER_FULL_LEFT,
    sound: "full_left.ogg"
  },
  {
    label: "Move the rudder full right",
    condition: (t) => t.rudderDeflection > RUDDER_FULL_RIGHT,
    sound: "full_right.ogg"
  },
  { label: "Rudder back to neutral", condition: (t) => isNeutral(t.rudderDeflection), sound: "neutral.ogg" }
]

function waitFor(condition: (t: Telemetry) => boolean): Promise<void> {
  return new Promise((resolve) => {
    // Check immediately in case the condition is already true
    const current = useTelemetryStore.getState().telemetry
    if (current && condition(current)) {
      resolve()
      return
    }

    // Subscribe — fires on every telemetry push from the backend
    const unsub = useTelemetryStore.subscribe((state) => {
      const t = state.telemetry
      if (t && condition(t)) {
        unsub()
        resolve()
      }
    })
  })
}

// Bumped on every call, so a check still waiting goes quiet once a newer one starts
let latestCheck = 0

export async function flightControlsCheck() {
  const check = ++latestCheck
  await waitForSoundFinished()

  // Each step is watched from the moment the previous one is reached, so an input made while the FO is talking still counts
  let previous = Promise.resolve()
  const reached = STEPS.map((step) => (previous = previous.then(() => waitFor(step.condition))))

  const { setStep } = useFlightControlsCheckStore.getState()
  for (const [index, step] of STEPS.entries()) {
    setStep({ label: step.label, index, total: STEPS.length })
    await reached[index]
    if (check !== latestCheck) return
    await playSound(step.sound)
    await waitForSoundFinished()
  }
  setStep(null)

  executeFlow("after_flight_controls_check")
}
