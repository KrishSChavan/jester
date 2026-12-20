import Foundation
import LocalAuthentication
import UIKit

/*
 * Jester on this iPhone when his server can't be reached (the user, 2026-12-18): his scripts' phrases, matched and run
 * here, and said as his server says them. The matching and the wording are ScriptWords.swift (script-words.js and the
 * parts of scripts.js it needs, ported and checked against them vector for vector); the steps run on PhoneHands, as
 * they do when his server sends them. "Talk to Jester here" (OfflineView.swift) uses it, and so do Siri, Shortcuts and
 * Control Center (Intents/AppSide.swift), which is why they work with his server down too.
 *
 * What's trusted. Each block's manifest came inside the box his Mac signed (Sealed.swift), so a step's command line is
 * only ever built from it: the control's own arguments, with a value and an aim it allows (stepArgs). The scenes come
 * from his server, unsigned (jester/phone-scripts), so a scene only names steps. What's run, and whether it asks first,
 * is the signed manifests' to say: a scene that says it asks first is asked about, and one that says it doesn't can't
 * keep a control that does from asking (ScriptsView.asksFirst reads each step's control).
 *
 * A scene runs here only when every step of it can, as his server has it (phone-hands.js nowPart): half a scene, with
 * the rest left for a Mac that can't be reached, isn't what was asked for.
 *
 * Asking first is a native question over whatever's on screen, as Pairing.swift asks its own: "Run Lights: Off?",
 * answered Run or Not now, and a no if nobody answers within a minute. From outside the app (`locked`: Siri, a
 * Shortcut, Control Center, which can be set off with nobody looking), it also takes Face ID or the passcode, unless iOS
 * has just checked. Every intent that gets here requires the phone unlocked (authenticationPolicy
 * .requiresAuthentication) and opens the app. So with the app in front and the phone's data open, the phone's owner
 * unlocked it, and the yes is tapped on its own screen. Anyone holding it unlocked could open the app and tap the same
 * control, which takes only the yes, so a second Face ID there would guard nothing. When the app isn't in front, or the
 * phone is locked, it's asked, and anything but a yes is a no.
 *
 * Logged as `phone offline:`, with a block's and a control's ids at most: never the words said, nor what a script printed.
 */

/** What the phone said to something asked of it. */
struct OfflineAnswer {
    /** What's said back: the script's own words for how it went, or why nothing was run. */
    let said: String
    /**
     * Whether this phone answered for it: the words were a phrase of a script it runs (handle), or the control is one
     * it holds (run). When false, it's for his server, if that can be reached (TellJesterIntent sends it on).
     */
    let matched: Bool
    /** Whether it ran, and worked. */
    let ok: Bool
}

/** One control of one script this phone holds, as Siri, Shortcuts and the screen offer it. */
struct OfflineControl: Hashable {
    /** The script's block, as his Mac sealed it to this phone. */
    let block: String
    /** The control's id in its manifest ("on", "brightness"). */
    let control: String
    /** "Lights: On": the script's name and the control's. */
    let label: String
    /** "button", "ask", "slider", or (on the screen only) "choices". */
    let kind: String
    /** Its signed manifest says to ask before it's run. */
    let askFirst: Bool
    /** A slider's ends; nil for anything else. */
    let min: Double?
    let max: Double?
}

/** One of a "choices" control's choices, as the screen's menu lists it. */
struct OfflineChoice: Hashable, Identifiable {
    let label: String
    let value: String
    var id: String { value }
}

/** One control as the screen shows it: a button, a slider with its step and unit, or a menu of its choices. */
struct OfflineItem: Hashable, Identifiable {
    let control: OfflineControl
    /** The control's own label ("On"), under its script's name. */
    let title: String
    let step: Double
    let unit: String
    let choices: [OfflineChoice]
    var id: OfflineControl { control }
}

/** A held script as the screen shows it: its name, and the controls this phone runs, in its manifest's order. */
struct OfflineBlock: Identifiable {
    let id: String
    let name: String
    let items: [OfflineItem]
}

@MainActor
final class OfflineJester {
    static let shared = OfflineJester()

    private init() {}

    // MARK: What's said when nothing's run

    /** As much as his typed box takes (TellJesterIntent's too). */
    private static let longest = 2000
    static let sayOne = "Say or type one of your scripts’ phrases."
    static let notNow = "I can only do things right now while your server’s down: it’s the one that keeps things for later."
    static let noScripts = "This iPhone doesn’t have your scripts yet. Open Jester on your Mac, and it shares them with your phone."
    static let noMatch = "That isn’t one of your scripts’ phrases, and they’re all I can do while your server’s down."
    static let needsMac = "That needs your Mac, and I can’t reach it while your server’s down."
    static let gone = "This iPhone doesn’t have that one any more. Open Jester on your Mac to share your scripts again."
    /** His server's own words for a no (conversation.js). */
    static let refused = "Okay, I won’t."
    static let notAsked = "That one asks first, and I couldn’t ask you here, so I didn’t run it."
    static let notOwner = "I didn’t run it: Face ID or your passcode didn’t confirm it’s you."

    // MARK: Words

    /**
     * A sentence, said or typed: one of the held scripts' phrases is run here, after its yes when it asks first, and
     * how it went is said as his server says it. Anything else isn't this phone's, and says so (matched false).
     */
    func handle(_ sentence: String, locked: Bool) async -> OfflineAnswer {
        let text = String(sentence.trimmingCharacters(in: .whitespacesAndNewlines).prefix(Self.longest))
        guard !text.isEmpty else { return OfflineAnswer(said: Self.sayOne, matched: false, ok: false) }
        let said = JSString(text)
        // "At 7", "in 10 minutes": only his server keeps something for later, and running it now isn't what was asked.
        if ScriptWords.timedWords(said) {
            NSLog("phone offline: words put at a time: left for his server")
            return OfflineAnswer(said: Self.notNow, matched: false, ok: false)
        }
        let held = held()
        guard !held.view.blocks.isEmpty else {
            NSLog("phone offline: no scripts held here")
            return OfflineAnswer(said: Self.noScripts, matched: false, ok: false)
        }
        guard let asked = held.view.match(said) else {
            NSLog("phone offline: words matched none of the scripts held")
            return OfflineAnswer(said: Self.noMatch, matched: false, ok: false)
        }
        switch asked {
        case .scene(let id):
            guard let scene = held.view.scene(id) else { return OfflineAnswer(said: Self.noMatch, matched: false, ok: false) }
            return await go([asked.step], scene: scene, held: held, locked: locked)
        case .control:
            return await go([asked.step], scene: nil, held: held, locked: locked)
        }
    }

    // MARK: Controls

    /**
     * The controls Siri and Shortcuts offer: each held script's buttons, questions ("ask") and sliders that this phone
     * runs itself. A "choices" control needs one of its choices, which they have no way to give (a level is all), and a
     * "text" control's words are his model's to hear out; the screen has the choices (screen()).
     */
    func controls() -> [OfflineControl] {
        screen().flatMap(\.items).map(\.control).filter { $0.kind != "choices" }
    }

    /** Each held script with the controls this phone runs itself, for the screen: its buttons, sliders and choices. */
    func screen() -> [OfflineBlock] {
        let held = held()
        return held.view.blocks.compactMap { block in
            guard let kind = held.kinds[block.id] else { return nil }
            let items = block.manifest.controls.compactMap { Self.item($0, of: block, kind: kind) }
            return items.isEmpty ? nil : OfflineBlock(id: block.id.string, name: block.manifest.name.string, items: items)
        }
    }

    /**
     * One control, run as a phrase for it would be, with a level for a slider (nil: none, which a slider needs): its
     * yes first, when it asks first. Matched is false only when this phone doesn't run it (any more).
     */
    func run(_ control: OfflineControl, value: Double?, locked: Bool) async -> OfflineAnswer {
        await runStep(control, value: value.map { JSAny.number($0) }, locked: locked)
    }

    /** One of a "choices" control's choices (the screen's menus), by its value. */
    func run(_ control: OfflineControl, choice: String, locked: Bool) async -> OfflineAnswer {
        await runStep(control, value: .string(JSString(choice)), locked: locked)
    }

    private func runStep(_ control: OfflineControl, value: JSAny?, locked: Bool) async -> OfflineAnswer {
        let held = held()
        guard let block = held.view.block(.string(JSString(control.block))), block.manifest.control(JSString(control.control)) != nil else {
            NSLog("phone offline: %@.%@ isn't held here any more", control.block, control.control)
            return OfflineAnswer(said: Self.gone, matched: false, ok: false)
        }
        var step = JSObject([("script", .string(block.id)), ("control", .string(JSString(control.control)))])
        if let value { step.set("value", value) }
        return await go([.object(step)], scene: nil, held: held, locked: locked)
    }

    // MARK: The scripts held

    /** The scripts this phone holds, as his words see them, and the kind each runs as ("roku-ecp", "cync-ble"). */
    private struct Held {
        let view: ScriptsView
        let kinds: [JSString: String]
    }

    private func held() -> Held {
        let given = PhoneHands.shared.manifests()
        var blocks: [(id: JSString, manifest: ScriptManifest)] = []
        var kinds: [JSString: String] = [:]
        // One order, always (his Mac's own order of its scripts isn't kept here): of two phrases as good, the first wins.
        for id in given.keys.sorted() {
            guard let kind = PhoneHands.shared.kind(of: id), let manifest = ScriptManifest(JSAny(foundation: given[id])) else { continue }
            blocks.append((JSString(id), manifest))
            kinds[JSString(id)] = kind
        }
        return Held(view: ScriptsView(blocks: blocks, scenes: PhoneHands.shared.scenes().compactMap(Self.scene)), kinds: kinds)
    }

    /**
     * A scene as his server sends it (phone-hands.js scenesTo), read again here, as it came unsigned: its id, name and
     * askFirst, and steps that only name a script's control, with a value and an aim. Anything else a step carries is
     * left behind, a scene inside it too; a scene with no steps left is none.
     */
    private static func scene(_ raw: [String: Any]) -> JSAny? {
        let given = JSAny(foundation: raw)
        guard let id = given["id"].text, let list = given["steps"].items else { return nil }
        let steps: [JSAny] = list.compactMap { (step: JSAny) -> JSAny? in
            guard let script = step["script"].text, let control = step["control"].text else { return nil }
            var kept = JSObject([("script", .string(script)), ("control", .string(control))])
            switch step["value"] {
            case .string, .number: kept.set("value", step["value"])
            default: break
            }
            if let aim = step["aim"].text, !aim.isEmpty { kept.set("aim", .string(aim)) }
            return .object(kept)
        }
        guard !steps.isEmpty else { return nil }
        let name: JSString = given["name"].isNullish ? "" : JS.string(given["name"])
        var askFirst = false
        if case .bool(true) = given["askFirst"] { askFirst = true }
        return .object(JSObject([("id", .string(id)), ("name", .string(name)), ("askFirst", .bool(askFirst)), ("steps", .array(steps))]))
    }

    /** One control on the screen, if this phone runs it: tried as it would be run (stepArgs), with no aim (all of them). */
    private static func item(_ control: ScriptManifest.Control, of block: (id: JSString, manifest: ScriptManifest), kind: String) -> OfflineItem? {
        func runs(_ value: JSAny?) -> Bool {
            var step = JSObject([("script", .string(block.id)), ("control", .string(control.id))])
            if let value { step.set("value", value) }
            guard case .ok(let built) = ScriptWords.stepArgs(block.manifest, .object(step)) else { return false }
            return phoneRuns(kind, built.args.map(\.string))
        }
        var choices: [OfflineChoice] = []
        switch control.kind {
        case "button", "ask":
            guard runs(nil) else { return nil }
        case "slider":
            guard runs(.number(control.min)) else { return nil }
        case "choices":
            for choice in control.choices ?? [] where !choices.contains(where: { $0.value == choice.value.string }) && runs(.string(choice.value)) {
                choices.append(OfflineChoice(label: choice.label.string, value: choice.value.string))
            }
            guard !choices.isEmpty else { return nil }
        default:
            // A "text" control's words (a title to find, a profile's name) are his model's to hear out, with his server.
            return nil
        }
        let name = block.manifest.name.string
        let title = control.label.string
        let slider = control.kind == "slider"
        let offered = OfflineControl(block: block.id.string, control: control.id.string, label: title.isEmpty ? name : "\(name): \(title)",
                                     kind: control.kind.string, askFirst: control.askFirst, min: slider ? control.min : nil, max: slider ? control.max : nil)
        return OfflineItem(control: offered, title: title.isEmpty ? control.id.string : title, step: slider ? control.step : 1,
                           unit: control.unit.string, choices: choices)
    }

    /**
     * Whether this phone runs a command line itself: its kind's program here takes it (RokuCommand, CyncArgs). What
     * they won't take is the Mac's: the projector's screen read, diagnose, a title his server finds, the lights' setup.
     */
    private static func phoneRuns(_ kind: String, _ args: [String]) -> Bool {
        guard let verbs = PhoneHands.kinds[kind], let first = args.first, verbs.contains(first) else { return false }
        switch kind {
        case "roku-ecp": return RokuCommand.parse(args) != nil
        case "cync-ble": return CyncArgs.parse(args) != .needsMac
        default: return false
        }
    }

    // MARK: Running

    /** A step ready to run here: its block, the kind that runs it, and its command line from the signed manifest. */
    private struct Planned {
        let block: JSString
        let kind: String
        let manifest: ScriptManifest
        let built: ScriptWords.Built
    }

    private enum Plan {
        case ready(Planned)
        /** Not this phone's: a script it doesn't hold, or a command line only the Mac runs. */
        case notHere
        /** Its manifest can't make it a command line: why, in words (stepArgs). */
        case wrong(JSString)
    }

    private func plan(_ step: JSAny, _ held: Held) -> Plan {
        guard let block = held.view.block(step["script"]), let kind = held.kinds[block.id] else { return .notHere }
        switch ScriptWords.stepArgs(block.manifest, step) {
        case .failed(let why):
            return .wrong(why)
        case .ok(let built):
            guard Self.phoneRuns(kind, built.args.map(\.string)) else { return .notHere }
            return .ready(Planned(block: block.id, kind: kind, manifest: block.manifest, built: built))
        }
    }

    /**
     * What was asked (one control's step, or {scene}), run here if every step of it can be: asked about first when
     * any of it asks, then each step in turn, and said as his server says one step, or a scene.
     */
    private func go(_ asked: [JSAny], scene: JSAny?, held: Held, locked: Bool) async -> OfflineAnswer {
        let steps = scene.map { $0["steps"].items ?? [] } ?? asked
        let name: JSString = scene.map { JS.string($0["name"]) } ?? ""
        var planned: [Planned] = []
        for step in steps {
            switch plan(step, held) {
            case .ready(let one):
                planned.append(one)
            case .notHere:
                NSLog("phone offline: %@ isn't this phone's to run", scene == nil ? Self.ids(step) : "a step of a scene")
                let said = scene == nil ? Self.needsMac : "The \(name.string) scene needs your Mac, and I can’t reach it while your server’s down."
                return OfflineAnswer(said: said, matched: false, ok: false)
            case .wrong(let why):
                NSLog("phone offline: %@ can't be run as asked", scene == nil ? Self.ids(step) : "a step of a scene")
                // A scene's as his server words a scene's failure; its scenes may be newer than this phone's, so it's theirs.
                return scene == nil ? OfflineAnswer(said: why.string, matched: true, ok: false)
                    : OfflineAnswer(said: (name + ": " + why).string, matched: false, ok: false)
            }
        }
        if held.view.asksFirst(asked) {
            let label = held.view.label(asked).string
            let title = label.isEmpty ? "Run it?" : "Run \(label)?"
            switch await confirm(title) {
            case nil:
                NSLog("phone offline: asks first, and couldn't be asked: not run")
                return OfflineAnswer(said: Self.notAsked, matched: true, ok: false)
            case false?:
                NSLog("phone offline: asks first, and the answer was no: not run")
                return OfflineAnswer(said: Self.refused, matched: true, ok: false)
            case true?:
                break
            }
            if locked, !(await owner(label.isEmpty ? "Run one of your scripts" : "Run \(label)")) {
                NSLog("phone offline: Face ID or the passcode didn't confirm it: not run")
                return OfflineAnswer(said: Self.notOwner, matched: true, ok: false)
            }
        }
        var outcomes: [ScriptWords.Outcome] = []
        for one in planned { outcomes.append(await runHere(one)) }
        // As scripts.js runAll says them: a scene's as one (sceneOutcome), then all of what was asked as one.
        let outcome = scene == nil ? ScriptWords.allOutcome(outcomes) : ScriptWords.allOutcome([ScriptWords.sceneOutcome(name, outcomes)])
        return OfflineAnswer(said: outcome.text.string, matched: true, ok: outcome.ok)
    }

    /** One step on this phone, said as his server says a phone's (phone-hands.js onPhone, scripts.js outcomeOf). */
    private func runHere(_ one: Planned) async -> ScriptWords.Outcome {
        // The manifest's seconds (his Mac keeps them 1 to 300), or 30, as his server gives the phone a step.
        let seconds = one.manifest.timeout.isFinite && one.manifest.timeout != 0 ? one.manifest.timeout : 30
        let ids = "\(one.block.string).\(one.built.control.id.string)"
        NSLog("phone offline: %@ runs here", ids)
        let did = await PhoneHands.shared.run(block: one.block.string, kind: one.kind, args: one.built.args.map(\.string), timeoutMs: seconds * 1000)
        let code = (did["code"] as? NSNumber)?.doubleValue ?? 1
        let result = ScriptWords.RunResult(code: code, out: JSString(did["out"] as? String ?? ""), err: JSString(did["err"] as? String ?? ""))
        NSLog("phone offline: %@ ran here: exit %@", ids, JS.string(code).string)
        let outcome = ScriptWords.outcomeOf(one.manifest, one.built, result)
        // The phone's plain "That needs your Mac." is for his server to pass to the Mac; with neither there, it's said whole.
        if code != 0, Self.needsMacSaid(result.err), outcome.text == "That needs your Mac." {
            return ScriptWords.Outcome(ok: false, text: JSString(Self.needsMac))
        }
        return outcome
    }

    /** phone-hands.js NEEDS_MAC, /^(?:Error:\s*)?That needs your Mac\b/, on what the step printed as an error. */
    private static func needsMacSaid(_ err: JSString) -> Bool {
        var line = JS.trim(err)
        if line.starts(with: "Error:") {
            var at = 6
            while at < line.count, JS.isSpace(line.u[at]) { at += 1 }
            line = line.slice(at)
        }
        let phrase: JSString = "That needs your Mac"
        return line.starts(with: phrase) && (line.count == phrase.count || !JS.isWord(line.u[phrase.count]))
    }

    /** A step's block and control, for the log: ids, nothing said. */
    private static func ids(_ step: JSAny) -> String {
        let script = step["script"].text?.string ?? "?"
        let control = step["control"].text?.string ?? "?"
        return "\(script.prefix(64)).\(control.prefix(32))"
    }

    // MARK: Asking first

    /** The question on screen now, and its answer waited on: one at a time. */
    private var asking: (alert: UIAlertController, answer: CheckedContinuation<Bool, Never>)?
    /** Not answered in this long, it's a no: nobody's there to say yes. */
    private static let askSeconds: UInt64 = 60

    /** A native yes or no over whatever's on screen: true for Run, false for Not now or no answer, nil if it couldn't be asked. */
    private func confirm(_ title: String) async -> Bool? {
        guard asking == nil, let top = Self.top() else { return nil }
        let alert = UIAlertController(title: title, message: "Your script asks before this runs.", preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: "Not now", style: .cancel) { [weak self] _ in self?.answered(false) })
        alert.addAction(UIAlertAction(title: "Run", style: .default) { [weak self] _ in self?.answered(true) })
        alert.preferredAction = alert.actions.last
        return await withCheckedContinuation { (answer: CheckedContinuation<Bool, Never>) in
            asking = (alert, answer)
            top.present(alert, animated: true)
            Task { @MainActor [weak self, weak alert] in
                try? await Task.sleep(nanoseconds: Self.askSeconds * 1_000_000_000)
                guard let self, let alert, self.asking?.alert === alert else { return }
                alert.dismiss(animated: true)
                self.answered(false)
            }
        }
    }

    private func answered(_ yes: Bool) {
        guard let waiting = asking else { return }
        asking = nil
        waiting.answer.resume(returning: yes)
    }

    /** What's on top now, over his page or this phone's own screen: where a question is shown (as Pairing.swift shows its). */
    private static func top() -> UIViewController? {
        let windows = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.flatMap(\.windows)
        guard var top = Pairing.shared.over?.viewIfLoaded?.window?.rootViewController ?? windows.first(where: \.isKeyWindow)?.rootViewController else { return nil }
        while let next = top.presentedViewController, !next.isBeingDismissed { top = next }
        return top
    }

    /**
     * Face ID or the passcode, for a run from outside the app that asks first, unless iOS has just checked: the app in
     * front, with the phone's data open, is the phone unlocked by its owner (see the top of this file). Anything but a
     * yes, it isn't run. With no passcode set there's nothing to check against, and the yes alone stands.
     */
    private func owner(_ reason: String) async -> Bool {
        if UIApplication.shared.applicationState == .active, UIApplication.shared.isProtectedDataAvailable { return true }
        let context = LAContext()
        var error: NSError?
        guard context.canEvaluatePolicy(.deviceOwnerAuthentication, error: &error) else {
            let none = error?.domain == LAErrorDomain && error?.code == LAError.Code.passcodeNotSet.rawValue
            NSLog("phone offline: Face ID or the passcode can't be asked (%@)", none ? "no passcode set" : "not available now")
            return none
        }
        return await withCheckedContinuation { (answer: CheckedContinuation<Bool, Never>) in
            context.evaluatePolicy(.deviceOwnerAuthentication, localizedReason: reason) { ok, _ in answer.resume(returning: ok) }
        }
    }
}
