import type { Telemetry } from "@/store/telemetryStore"

// Fenix's own reverse flag, because the lever position check sometimes missed reverse
export const isReverseSelected = (t: Telemetry) => t.engine1InReverse > 0.5 || t.engine2InReverse > 0.5

// Autobrake lights DECEL instead of moving the pedals, so either one counts
export const isBraking = (t: Telemetry) =>
  t.brakeLeftPosition > 0.1 ||
  t.brakeRightPosition > 0.1 ||
  t.autobrakeLoDecel > 0.5 ||
  t.autobrakeMedDecel > 0.5 ||
  t.autobrakeMaxDecel > 0.5
