import AppIntents

/*
 * What Siri knows to say to Jester without any setting up (the user, 2026-12-18), and what Spotlight and the Shortcuts
 * app list under Jester. Every phrase names the app, as Apple requires: "Ask Jester", "Tell Jester", "Turn on the
 * lights with Jester". Run Control's phrases carry the control ("Lights: On with Jester"), whichever ones the phone
 * holds when Siri was last told (updateAppShortcutParameters: as the app starts, Browser.swift; as what it holds changes,
 * PhoneHands; and as the intents run, AppSide.forward).
 */
struct JesterShortcuts: AppShortcutsProvider {
    static var appShortcuts: [AppShortcut] {
        AppShortcut(
            intent: AskJesterIntent(),
            phrases: [
                "Ask \(.applicationName)",
                "Talk to \(.applicationName)",
                "Open \(.applicationName) listening"
            ],
            shortTitle: "Ask Jester",
            systemImageName: "waveform"
        )
        AppShortcut(
            intent: TellJesterIntent(),
            phrases: [
                "Tell \(.applicationName)",
                "Tell \(.applicationName) something",
                "Say something to \(.applicationName)"
            ],
            shortTitle: "Tell Jester",
            systemImageName: "text.bubble"
        )
        AppShortcut(
            intent: LightsOnIntent(),
            phrases: [
                "Turn on the lights with \(.applicationName)",
                "Lights on with \(.applicationName)",
                "\(.applicationName) lights on"
            ],
            shortTitle: "Lights On",
            systemImageName: "lightbulb.fill"
        )
        AppShortcut(
            intent: LightsOffIntent(),
            phrases: [
                "Turn off the lights with \(.applicationName)",
                "Lights off with \(.applicationName)",
                "\(.applicationName) lights off"
            ],
            shortTitle: "Lights Off",
            systemImageName: "lightbulb.slash"
        )
        AppShortcut(
            intent: RunControlIntent(),
            phrases: [
                "Run \(\.$control) with \(.applicationName)",
                "\(.applicationName) \(\.$control)"
            ],
            shortTitle: "Run a Control",
            systemImageName: "slider.horizontal.3"
        )
    }

    static var shortcutTileColor: ShortcutTileColor = .purple
}
