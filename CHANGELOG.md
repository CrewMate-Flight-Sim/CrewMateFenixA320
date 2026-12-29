# Changelog

## [1.0.1] - xxxx-xx-xx

- If you started a checklist or flow while another was running, you could not cancel the new one - "cancel checklist" and the stop button now work - @marxio09dio
- The shutdown flow did not start when "shutdown engine two" cut the last running engine - it now starts once both engines are off - @marxio09dio
- With "Hold checklist on incorrect item" off, a checklist with a failed item still showed as complete - the main window now lists what failed - @marxio09dio
- The FO could say "reverse green" or "decel" a second time - each is now called once per landing or rejected takeoff - @marxio09dio
- Opening the app in flight could set off callouts that did not apply, like "ten thousand" - the FO now waits for the next real one - @marxio09dio
- After closing the sim, the app still showed as connected and did not pick up a restarted sim - it now shows "Waiting for the aircraft" and reconnects by itself - @marxio09dio

## [1.0.0] - 2026-12-28

- Talking to ATC in another app could trigger the FO - a new Hold to mute button in Settings mutes the mic while held, and can be the same button as your ATC talk key - @marxio09dio
- Opening Settings with a specific microphone selected restarted the speech engine, so the FO missed anything said at that moment - it now keeps listening - @marxio09dio
- The main window was hard to read at a glance - it now shows in a word whether the FO can hear you, the current flow or checklist item with its progress, and what you can say - @marxio09dio
- A flow could end with steps that never took effect and say nothing - the FO now tries a switch again, and the main window lists what is still not done and offers to run the flow again - @marxio09dio
- Takeoff flaps or trim missing from the MCDU were skipped without a word - the main window now shows them as not done, and the FO says "check flaps" - @marxio09dio
- The engine shutdown, parking and securing flows could be started in flight - the FO now refuses them until the aircraft is on the ground - @marxio09dio
- "Set go around altitude" dialed 0 when the missed approach altitude in the Landing Plan was empty - the FO now leaves the dial alone - @marxio09dio
- The FO called "glide" on small glideslope deviations and down to 50 ft - the call now comes above 1 dot and stops below 100 ft - @marxio09dio
- The FO started the APU in the preliminary cockpit preparation when external power was off - the APU is now always left to the PF, who can say "start the APU" - @alexlenh
- Dome light went off at the end of the After Start flow - the FO now turns it off on "clear left" - @marxio09dio
- The FO always switched the wing lights on at 10,000 ft in descent, which is not standard everywhere - it can now be switched off in Settings - @marxio09dio
- The flight controls check gave no hint of the order the FO expects - the main window now shows the next position to move to - @marxio09dio
- "You can say" showed phrases like "flaps X" - it now shows the next flap setting and the engine number - @marxio09dio
- The FO ignored commands while outside or during a checklist without saying why - the main window now shows the reason - @marxio09dio
- The preflight countdown could not be stopped - it now has a Stop button - @marxio09dio
- Flows were one long list - they are now grouped by phase of flight, with the current phase first - @marxio09dio
- The user manual was only in the installation folder - a Manual button in Settings now opens it - @marxio09dio
- Esc did nothing in Settings and the plan windows - it now closes them - @marxio09dio
- Voice Sensitivity worked the opposite way its name suggests - it is now called Required confidence and behaves as before - @marxio09dio
- Keep on top was forgotten when CrewMate closed - it is now remembered - @marxio09dio
- CrewMate has a new icon - @marxio09dio

## [0.9.1] - 2026-11-13

- Engine cool down was 5 minutes; it is now 3 minutes - @marxio09dio
- Cool down call played after the engines were already shut down; the timer now stops silently once both engines are off - @marxio09dio
- "Not passed" warning could play twice after landing; it now plays once per landing - @marxio09dio
- FO rushed on right after switching on external power; the FO now waits 5 seconds - @marxio09dio
- FO always started the APU in the preliminary cockpit preparation; with external power on, the APU is now left to the PF - @marxio09dio
- APU fire test ended before the bell rang; the button is now held longer and the FO calls it as the test starts - @marxio09dio
- Flight controls check could miss an input made while the FO was talking, so it had to be repeated; those inputs now count - @marxio09dio
- Yellow electric pump was not switched correctly and failed the parking checklist; the FO now presses the button, and the flow and checklist read its light - @marxio09dio
- "Start the APU" only pressed the start button correctly the first time; it now works every time - @marxio09dio

## [0.9.0]

- First public release - @marxio09dio
