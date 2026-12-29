import { playSound } from "@/services/audio/playSounds"
import { chronoSeconds, restartChrono, stopChrono } from "@/services/clockChrono"
import { useSettingsStore } from "@/store/settingsStore"
import { useTelemetryStore } from "@/store/telemetryStore"
import type { Telemetry } from "@/store/telemetryStore"

// Right for the 3 minute cool down: the Fenix clock counts every tick
const THRESHOLD = 300
const CHRONO_START_DELAY_MS = 5000
const NOSE_LIGHT_OFF = 0

const isEnabled = () => useSettingsStore.getState().postLandingShutdownEnabled

// The panel clock times the 3 minute engine cool down
class PostLandingCooldown {
  private active = false
  // Armed only by a reset on the ground, so a chrono already past 3:00 at app start or touchdown stays quiet
  private expired = true
  private afterLandingDone = false
  private warningPlayed = false

  constructor() {
    useTelemetryStore.subscribe(({ telemetry }) => {
      if (!telemetry) return
      this.followChrono(telemetry)
      this.warnWhenParkedEarly(telemetry)
    })
  }

  start(): void {
    setTimeout(() => {
      if (isEnabled()) void restartChrono()
    }, CHRONO_START_DELAY_MS)
  }

  isCoolingDown(): boolean {
    return isEnabled() && this.active
  }

  flowCompleted(flowId: string): void {
    this.afterLandingDone = flowId === "after_landing"
  }

  // Once per landing: parking and the shutdown request would otherwise both say it
  async warnNotPassed(): Promise<void> {
    if (this.warningPlayed) return
    this.warningPlayed = true
    await playSound("three_minutes_not_passed.ogg")
  }

  private followChrono(t: Telemetry): void {
    if (typeof t.foChrono !== "number") return

    // A chrono started for takeoff would otherwise reach 3:00 in the climb
    if (!t.onGround) {
      this.active = false
      this.expired = true
      return
    }

    const chrono = chronoSeconds(t.foChrono)
    const enginesOff = t.engineMaster1 === 0 && t.engineMaster2 === 0

    // Chrono reset or cleared: re-arm, unless the engines are already off and there is nothing to time
    if (chrono <= 0) {
      this.active = false
      this.expired = enginesOff
      this.afterLandingDone = false
      this.warningPlayed = false
      return
    }

    if (this.expired) return

    // Both engines shut down before the time is up: the cool down is over, so the chrono stops without a call
    if (enginesOff) {
      this.active = false
      this.expired = true
      void stopChrono()
      return
    }

    this.active = chrono < THRESHOLD
    if (!this.active) {
      this.expired = true
      void this.announceExpiry()
    }
  }

  private async announceExpiry(): Promise<void> {
    await stopChrono()
    await playSound("three_minutes.ogg")
  }

  // Parking brake set and nose light off after landing means the engines are about to be shut down
  private warnWhenParkedEarly(t: Telemetry): void {
    if (!this.isCoolingDown() || !this.afterLandingDone) return
    if (t.parkingBrake > 0.5 && t.taxiLight === NOSE_LIGHT_OFF) void this.warnNotPassed()
  }
}

export const postLandingCooldown = new PostLandingCooldown()
