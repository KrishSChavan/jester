import AppIntents
import Foundation

/*
 * What his Control Center buttons do (the user, 2026-12-18: Siri and Control Center start Jester's actions). A
 * control is drawn by the widget extension (Activities/JesterControls.swift), so the intent it runs has to be a type
 * the extension knows: these live here, in Shared, compiled into both. But the work is the app's alone: listening is
 * his page's, and the lights go over Bluetooth, which only the app in front may use (CyncPhone refuses in the
 * background), with the settings his Mac sealed to it in the app's Keychain. So each one opens the app
 * (openAppWhenRun), and iOS then performs it in the app's process, where it hands the work to the app's side.
 *
 * How it finds the app's side: by name, at run time. The app's class (Phone/Intents/AppSide.swift) is registered with
 * Objective-C as "JesterIntentsAppSide"; in the app that name is found, in the extension it isn't, and there the
 * intent only opens the app. That way nothing has to be set as the app starts, and the extension never links, or
 * reaches, the Keychain or Bluetooth. No App Group either: nothing is shared between the two processes, as the
 * buttons show no state (a toggle would need the lights' state in the extension, which is what an App Group is for).
 */

/** What a control asks of the app. */
enum JesterAppAsk: String, Sendable {
    /** The app forward, listening, as a tap on his orb does. */
    case listen
    /** The lights, the whole home, off if any are on, otherwise on. */
    case flipLights
}

/** The app's side of the controls: one class in the app (Phone/Intents/AppSide.swift), registered by that name. */
protocol JesterAppSide: AnyObject {
    static func perform(_ ask: String) async
}

enum JesterApp {
    /** The Objective-C name the app's class is registered under. */
    static let sideName = "JesterIntentsAppSide"

    /** Whether this process is the app (not the widget extension): only there is the app's side found. */
    static var side: JesterAppSide.Type? {
        NSClassFromString(sideName) as? JesterAppSide.Type
    }

    /** Handed to the app; in the extension, nothing: the app is opening, and asked again there. */
    static func perform(_ ask: JesterAppAsk) async {
        guard let side else {
            NSLog("phone use: %@ asked outside the app (the control's extension): only opening it", ask.rawValue)
            return
        }
        await side.perform(ask.rawValue)
    }
}

/** Control Center's "Ask Jester": the app forward, listening. Not listed in Shortcuts: Siri's is AskJesterIntent. */
struct AskJesterControlIntent: AppIntent {
    static var title: LocalizedStringResource = "Ask Jester"
    static var description = IntentDescription("Opens Jester, listening.")
    static var openAppWhenRun: Bool = true
    static var isDiscoverable: Bool = false

    init() {}

    func perform() async throws -> some IntentResult {
        await JesterApp.perform(.listen)
        return .result()
    }
}

/**
 * Control Center's "Lights": the lights this phone holds (his Cync script's settings, sealed by his Mac), all of them,
 * off if any are on, otherwise on, by the script's own On and Off controls; one that asks first gets its yes in the app.
 * The phone must be unlocked (Face ID) before any of it, and how it went is shown over the app, as Control Center itself
 * says nothing.
 */
struct FlipLightsControlIntent: AppIntent {
    static var title: LocalizedStringResource = "Lights"
    static var description = IntentDescription("Turns your lights off if any are on, otherwise on, from this iPhone.")
    static var openAppWhenRun: Bool = true
    static var isDiscoverable: Bool = false
    static var authenticationPolicy: IntentAuthenticationPolicy = .requiresAuthentication

    init() {}

    func perform() async throws -> some IntentResult {
        await JesterApp.perform(.flipLights)
        return .result()
    }
}
