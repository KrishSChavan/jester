import AppIntents
import SwiftUI
import WidgetKit

/*
 * His Control Center buttons (iOS 18 and later; the user, 2026-12-18): "Ask Jester" and "Lights". Both open the app
 * to do it (Shared/ControlIntents.swift says why): listening is his page's, and the lights go over Bluetooth, which only
 * the app in front may use. Plain buttons, not toggles: a toggle shows the lights' state, which the extension can't
 * know without an App Group the app would have to keep in step.
 */

@available(iOS 18.0, *)
struct AskJesterControl: ControlWidget {
    static let kind = "com.krishchavan.jester.iphone.control.ask"

    var body: some ControlWidgetConfiguration {
        StaticControlConfiguration(kind: Self.kind) {
            ControlWidgetButton(action: AskJesterControlIntent()) {
                Label("Ask Jester", systemImage: "waveform")
            }
        }
        .displayName("Ask Jester")
        .description("Opens Jester, listening.")
    }
}

@available(iOS 18.0, *)
struct LightsControl: ControlWidget {
    static let kind = "com.krishchavan.jester.iphone.control.lights"

    var body: some ControlWidgetConfiguration {
        StaticControlConfiguration(kind: Self.kind) {
            ControlWidgetButton(action: FlipLightsControlIntent()) {
                Label("Lights", systemImage: "lightbulb")
            }
        }
        .displayName("Lights")
        .description("Your lights off if any are on, otherwise on, from this iPhone.")
    }
}
