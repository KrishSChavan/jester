import AppIntents
import Foundation
import UIKit

/*
 * The app's side of Siri, Shortcuts and Control Center (the user, 2026-12-18): what the intents do once iOS has the app
 * running. Everything goes through what the app already has: his page (BrowserController.pageEvent, for listening and
 * for words said to Siri, passed on as spoken, once BrowserController.pageLive says it's there and connected to his server), the phone's
 * own script matcher (OfflineJester, which works with his server down), and the scripts this phone holds (PhoneHands).
 * Nothing here reaches his server itself.
 *
 * Found by Shared/ControlIntents.swift by its Objective-C name, so the Control Center buttons, drawn by the widget
 * extension, can hand their work here without the app setting anything up as it starts. Control Center has nothing to
 * say a button's answer with, so it's shown over the app instead (PhoneUse.note).
 */
@objc(JesterIntentsAppSide)
final class AppSide: NSObject, JesterAppSide {
    static func perform(_ ask: String) async {
        await run(ask)
    }

    @MainActor
    private static func run(_ ask: String) async {
        switch JesterAppAsk(rawValue: ask) {
        case .listen:
            if !(await listen()) { PhoneUse.note(unreachable) }
        case .flipLights:
            let said = await flipLights()
            PhoneUse.note(said)
            NSLog("phone use: Control Center lights: %@", said)
        case nil:
            NSLog("phone use: a control asked for %@, which this app doesn't know", ask)
        }
    }

    // MARK: The app in front

    /**
     * Waits for the app to be in front (up to a few seconds): an intent that opens the app is performed as it opens,
     * and his page's mic, and the lights' Bluetooth, are only the app's once it's there.
     */
    @MainActor
    static func forward() async {
        // Siri's phrases with a control in them, told the controls held now (they change as his Mac shares scripts).
        JesterShortcuts.updateAppShortcutParameters()
        let until = Date().addingTimeInterval(5)
        while UIApplication.shared.applicationState != .active, Date() < until {
            try? await Task.sleep(nanoseconds: 100_000_000)
        }
    }

    // MARK: His page

    /** What's said when his page isn't there to take it: his server is down, or this phone can't get to it. */
    static let unreachable = "Jester’s server can’t be reached right now. In his app, “Talk to Jester here” works without it."

    /** Siri's "Ask Jester" when listening couldn't start: Siri says why. */
    struct Unreachable: Error, CustomLocalizedStringResourceConvertible {
        var localizedStringResource: LocalizedStringResource { "\(AppSide.unreachable)" }
    }

    /**
     * His page listening, as a tap on his orb does (shim.js): true once it's told. False, with nothing told or kept for
     * later, when his page isn't there connected to his server (BrowserController.pageLive): listening is his server's.
     */
    @MainActor
    @discardableResult
    static func listen() async -> Bool {
        await forward()
        guard await BrowserController.pageLive() else {
            NSLog("phone use: asked to listen from Siri or Control Center, but his page isn't connected to his server")
            return false
        }
        BrowserController.pageEvent("jester-phone-listen")
        NSLog("phone use: listening, asked from Siri or Control Center")
        return true
    }

    /**
     * His words, sent to his page as if typed in its box (shim.js sends them on as it does those): true once they're
     * told to it, false (nothing told) when his page isn't there connected to his server.
     */
    @MainActor
    @discardableResult
    static func say(_ text: String) async -> Bool {
        await forward()
        guard await BrowserController.pageLive() else {
            NSLog("phone use: words from Siri not sent: his page isn't connected to his server")
            return false
        }
        BrowserController.pageEvent("jester-phone-say", detail: ["text": text])
        NSLog("phone use: %d characters said to Siri, passed to his page", text.count)
        return true
    }

    /**
     * Whether a step started by an intent counts as from outside the app: always. Siri, a Shortcut or Control Center
     * can be set off with nobody looking at the phone, so a script control that asks first takes its yes and, unless
     * iOS has just checked, Face ID or the passcode too (OfflineJester.owner). With the app in front and the phone's
     * data open, iOS has: the intents that can run one require the phone unlocked (authenticationPolicy) and open the
     * app, so there it's the yes alone, as tapping the same control in the app would be.
     */
    static let fromOutside = true

    // MARK: The lights

    /** The block of the lights this phone holds (a Cync script's settings, sealed by his Mac), if it holds one. */
    static func lightsBlock() -> String? {
        PhoneHands.shared.manifests().keys.sorted().first { PhoneHands.shared.kind(of: $0) == "cync-ble" }
    }

    /** What's said when this phone holds no lights. */
    static let noLights = "This iPhone doesn't have your lights yet. Open Jester on your Mac, and it shares them with your phone."

    /** What's said when the lights held have no On and Off controls to switch them by. */
    static let noSwitch = "Your lights script has no On and Off controls, so Jester can't switch your lights from here."

    /** One of the lights' own controls ("on", "off"), as the phone's script matcher lists it. */
    @MainActor
    static func lightsControl(_ id: String) -> OfflineControl? {
        guard let block = lightsBlock() else { return nil }
        return OfflineJester.shared.controls().first { $0.block == block && $0.control == id }
    }

    /**
     * The lights on or off, the whole home, by their script's own On or Off control (its words: "Lights on."), with its
     * yes and Face ID when it asks first (OfflineJester). Only a script with both: its program is never run directly
     * from here, so nothing it asks first about is gone around. Run by the app in front, as the lights need.
     */
    @MainActor
    static func lights(on: Bool) async -> String {
        await forward()
        guard lightsBlock() != nil else { return noLights }
        guard let control = lightsControl(on ? "on" : "off"), lightsControl(on ? "off" : "on") != nil else { return noSwitch }
        let answer = await OfflineJester.shared.run(control, value: nil, locked: fromOutside)
        NSLog("phone use: lights %@: %@", on ? "on" : "off", answer.ok ? "done" : "not done")
        return said(answer, done: on ? "Lights on." : "Lights off.")
    }

    /**
     * Control Center's Lights: off if any are on, otherwise on, by the lights' own On and Off controls (a script without
     * both isn't flipped from here). When neither asks first, the lights program's own `toggle` does it in one trip
     * over Bluetooth, the same as running whichever of the two it picks. When either does, whether any are on is
     * asked first (`status`), then that control is run as any is from outside the app: its yes, and Face ID.
     */
    @MainActor
    static func flipLights() async -> String {
        await forward()
        guard let block = lightsBlock() else { return noLights }
        guard let on = lightsControl("on"), let off = lightsControl("off") else { return noSwitch }
        if !on.askFirst && !off.askFirst {
            let did = await PhoneHands.shared.run(block: block, kind: "cync-ble", args: ["toggle"], timeoutMs: 30_000)
            felt((did["code"] as? NSNumber)?.intValue == 0)
            return worded(did, fallback: "Lights switched.")
        }
        let status = await PhoneHands.shared.run(block: block, kind: "cync-ble", args: ["status", "--json"], timeoutMs: 30_000)
        guard let lit = anyOn(status) else {
            felt(false)
            return worded(status, fallback: "I couldn't reach your lights from this iPhone.")
        }
        let answer = await OfflineJester.shared.run(lit ? off : on, value: nil, locked: fromOutside)
        felt(answer.ok)
        return said(answer, done: lit ? "Lights off." : "Lights on.")
    }

    /** A tap felt for how it went: Control Center's button gives no other sign until the note's read. */
    @MainActor
    private static func felt(_ ok: Bool) {
        UINotificationFeedbackGenerator().notificationOccurred(ok ? .success : .error)
    }

    /** The phone's matcher's own words for a control run, or a few of these if it gave none. */
    private static func said(_ answer: OfflineAnswer, done: String) -> String {
        let line = answer.said.trimmingCharacters(in: .whitespacesAndNewlines)
        return line.isEmpty ? (answer.ok ? done : "Your lights didn't answer.") : line
    }

    /** Whether any of the lights are on, from their `status --json` ({values: {power}}); nil when none were heard. */
    static func anyOn(_ did: [String: Any]) -> Bool? {
        guard (did["code"] as? NSNumber)?.intValue == 0, let out = did["out"] as? String,
              let report = (try? JSONSerialization.jsonObject(with: Data(out.utf8))) as? [String: Any],
              let values = report["values"] as? [String: Any] else { return nil }
        return values["power"] as? Bool
    }

    /**
     * A step's answer ({code, out, err, retry?}, as the lights program prints it) in a few words: "Lights on." when a
     * light said it's on now ("✓ Bedside Main: on, 80%, …"), "Lights off." when they all said off, else its error.
     */
    static func worded(_ did: [String: Any], fallback: String) -> String {
        let code = (did["code"] as? NSNumber)?.intValue ?? 1
        let out = did["out"] as? String ?? ""
        let err = (did["err"] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        let confirmed = out.split(separator: "\n").filter { $0.hasPrefix("✓") }
        if confirmed.contains(where: { $0.contains(": on") }) { return "Lights on." }
        if !confirmed.isEmpty, confirmed.allSatisfy({ $0.hasSuffix(": off") }) { return "Lights off." }
        if code == 0 { return fallback }
        if (did["retry"] as? Bool) == true { return "I couldn't reach your lights from this iPhone." }
        let line = err.split(separator: "\n").last.map(String.init) ?? ""
        let plain = line.hasPrefix("lights: ") ? String(line.dropFirst("lights: ".count)) : line
        return plain.isEmpty ? "Your lights didn't answer." : plain
    }
}
