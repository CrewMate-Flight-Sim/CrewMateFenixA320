import { emit } from "@tauri-apps/api/event"
import { getCurrentWindow } from "@tauri-apps/api/window"
import { useEffect } from "react"

import { PlanField } from "@/components/PlanField"
import { Button } from "@/components/ui/button"
import { NativeSelect } from "@/components/ui/native-select"
import { useCloseOnEscape } from "@/hooks/useCloseOnEscape"
import { usePerformanceStore } from "@/store/performanceStore"

export function TakeoffWindow() {
  const { takeoff, setTakeoffData } = usePerformanceStore()

  useCloseOnEscape()

  useEffect(() => {
    getCurrentWindow()
      .show()
      .catch(() => {})
  }, [])

  const handleSelectChange = (e: React.ChangeEvent<HTMLSelectElement>) => {
    const { name, value } = e.target
    setTakeoffData({ [name]: value } as Partial<typeof takeoff>)
    emit("takeoff-updated", { ...takeoff, [name]: value })
  }

  return (
    <main className="flex h-screen flex-col gap-2.5 bg-background p-3.5 text-foreground">
      <div className="grid grid-cols-2 gap-2.5">
        <PlanField id="packs" label="Packs">
          <NativeSelect id="packs" name="packs" value={takeoff.packs} onChange={handleSelectChange}>
            <option value="on">ON</option>
            <option value="off">OFF</option>
            <option value="apu">APU TO PACK</option>
          </NativeSelect>
        </PlanField>

        <PlanField
          id="antiIce"
          label="Anti ice"
          hint="With ENG or ENG+WING, the After Start flow leaves the flaps up. Ask for them when close to the runway."
        >
          <NativeSelect id="antiIce" name="antiIce" value={takeoff.antiIce} onChange={handleSelectChange}>
            <option value="off">OFF</option>
            <option value="oneng">ENG</option>
            <option value="onengwing">ENG+WING</option>
          </NativeSelect>
        </PlanField>
      </div>

      <Button onClick={() => getCurrentWindow().close()} className="mt-auto w-full">
        Close
      </Button>
    </main>
  )
}
