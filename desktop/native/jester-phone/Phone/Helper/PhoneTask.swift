import ActivityKit
import Foundation
import UIKit

/*
 * Jester working any app on this iPhone (the user's choices, 2026-12-20): his brain on his server decides each step,
 * and this app does it through the helper (Helper.swift), on the phone's own loopback only.
 *
 * His page asks (page.js `hands.task({task, caption})`, Browser.swift `hands-task`), and is answered at once: yes, or
 * why not (no helper installed, not signed in). Then, here:
 *
 *   the mic       kept on for the task (TaskEar), which keeps the app running while the helper works other apps, and
 *                 hears "stop" and "cancel" (and "no" in a countdown), and the answer to a question his server asked
 *                 through this phone: yes or no, or, for an open question, the next thing said (Hearing.swift says
 *                 when; nothing else heard leaves the phone)
 *   the lock      a Live Activity (Shared/PhoneTaskActivity.swift): the task, its step, a countdown with Cancel, Stop
 *   screen
 *   the helper    started and paired if it has to be, while the app's in front
 *   his server    POST /phone-task, long-polled: {phone, task, done?} → a command, `wait`, `end` (with words to say)
 *                 or `gone`; each command's Result sent with the next poll. {phone, task, said} for what's heard.
 *
 * The commands: `screen` (read it, with a picture if asked: the Observation is kept, and `n` refers to it), `act` (the
 * actions in order, against that screen, which is let go once any of them has run: every `act` needs a fresh read),
 * `say` (spoken here; with `ask`, a question whose answer is listened for once it's been said). Before any action
 * Stardive's RiskGate flags (a tap on send, post, pay, buy, delete…, Return where it commits, a tap at an unmarked spot
 * there, a sideways swipe across a list row), the phone counts down itself, whatever his server says: the warning's
 * spoken, then 3 seconds of listening in which "stop", "cancel", "no" or the Live Activity's Cancel stops it (Cancel
 * works throughout). Nothing is ever typed into a password field, and no line break, tab or other control character
 * is typed (the helper types "\n" as Return).
 *
 * Its log lines (`phone task:`) carry ids, kinds and counts only, and the words stop, cancel, yes and no: never what's on
 * the screen, typed, or said as an answer.
 */
@MainActor
final class PhoneTasks {
    static let shared = PhoneTasks()

    /** The task working now, if one is. */
    private(set) var current: PhoneTask?

    /** His page's `hands.task`: answered at once, the slow part after. */
    func begin(task: String, caption: String) -> [String: Any] {
        guard task.range(of: "^[0-9a-fA-F]{32}$", options: .regularExpression) != nil else {
            return ["ok": false, "why": "That isn't a task from Jester's server."]
        }
        guard Helper.shared.refresh() else {
            return ["ok": false, "why": "The helper app isn't installed on this iPhone, so Jester can't work its apps."]
        }
        guard LiveLink.shared.origin != nil, LiveLink.shared.key() != nil else {
            return ["ok": false, "why": "Jester's app on this iPhone isn't signed in to his server yet. Open it once while signed in."]
        }
        if let current, current.id == task { return ["ok": true] }
        // His server gave a new one: the one before is over here (his server ends it when it stops hearing from it).
        current?.abandon()
        let words = caption.replacingOccurrences(of: "\n", with: " ").trimmingCharacters(in: .whitespacesAndNewlines)
        let made = PhoneTask(id: task, caption: words.isEmpty ? "Working on your iPhone" : String(words.prefix(80)))
        current = made
        Helper.shared.taskStarted()
        made.begin()
        return ["ok": true]
    }

    /** A task's over: the helper's stopped 2 minutes from now if no other begins. */
    func finished(_ task: PhoneTask) {
        guard current === task else { return }
        current = nil
        Helper.shared.taskEnded()
    }

    /** The Live Activity's Stop. A task this process isn't running (iOS started the app for the button) is told to his server, and its card taken down. */
    func stop(task: String) async {
        if let current, current.id == task {
            current.stopAsked(by: "the Stop button")
            return
        }
        NSLog("phone task: %@ Stop pressed, not running here", String(task.prefix(8)))
        _ = await PhoneTaskLink.post(["task": task, "said": "stop"], timeout: 10)
        for activity in Activity<PhoneTaskAttributes>.activities where activity.attributes.task == task {
            await activity.end(nil, dismissalPolicy: .immediate)
        }
    }

    /** The Live Activity's Cancel: the countdown cancelled. */
    func cancel(task: String) {
        guard let current, current.id == task else { return }
        current.cancelCountdown(by: "the Cancel button")
    }

    /**
     * As the app starts: cards left from tasks an earlier run of the app never finished, taken down, and the helper, if
     * one of those left it running, stopped as it is after any task (Helper.idleCheck).
     */
    func endLeftovers() {
        let running = current?.id
        Task {
            for activity in Activity<PhoneTaskAttributes>.activities where activity.attributes.task != running {
                await activity.end(nil, dismissalPolicy: .immediate)
            }
        }
        Helper.shared.idleCheck()
    }
}

/** The Live Activity's buttons reach the app here (Shared/PhoneTaskActivity.swift), found by this name. */
@objc(JesterPhoneTaskAppSide)
final class PhoneTaskSide: NSObject, PhoneTaskAppSide {
    static func stop(task: String) async {
        await stopHere(task)
    }

    static func cancel(task: String) async {
        await cancelHere(task)
    }

    @MainActor
    private static func stopHere(_ task: String) async {
        await PhoneTasks.shared.stop(task: task)
    }

    @MainActor
    private static func cancelHere(_ task: String) async {
        PhoneTasks.shared.cancel(task: task)
    }
}

/** POST /phone-task, signed in with his key as /live is (LiveLink). */
enum PhoneTaskLink {
    private static let session: URLSession = {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.timeoutIntervalForRequest = 35
        configuration.waitsForConnectivity = false
        return URLSession(configuration: configuration)
    }()

    /** His answer as JSON; `{ok: false, gone: true}` when he says there's no such task or won't let this phone in; nil when he couldn't be reached. */
    static func post(_ body: [String: Any], timeout: TimeInterval) async -> [String: Any]? {
        guard let origin = LiveLink.shared.origin, let key = LiveLink.shared.key(), let url = URL(string: "phone-task", relativeTo: origin) else {
            return ["ok": false, "gone": true]
        }
        var request = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: timeout)
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.setValue("Bearer \(key)", forHTTPHeaderField: "Authorization")
        var sent = body
        sent["phone"] = LiveLink.shared.phone
        guard let data = try? JSONSerialization.data(withJSONObject: sent) else { return nil }
        request.httpBody = data
        guard let reply = try? await session.data(for: request) else { return nil }
        let status = (reply.1 as? HTTPURLResponse)?.statusCode ?? 0
        let json = (try? JSONSerialization.jsonObject(with: reply.0)) as? [String: Any]
        if status == 200, let json { return json }
        // Not signed in, no such endpoint, or no such task: nothing more will come of it.
        if (400..<500).contains(status) && status != 408 && status != 429 { return json?["gone"] != nil ? json : ["ok": false, "gone": true] }
        return nil
    }
}

/** The helper, ready for a command, or why not (a Result's `helper` and `error`). */
enum HelperReady: Sendable {
    case ready(RunnerClient)
    case trouble(kind: String, words: String)
}

/** One task, from his page's `hands.task` until his server says it's over. */
@MainActor
final class PhoneTask {
    let id: String
    let caption: String

    private let began = Date()
    private let ear = TaskEar()
    private let voice = TaskVoice()
    private var activity: Activity<PhoneTaskAttributes>?
    private var shown: PhoneTaskAttributes.ContentState
    private var loop: Task<Void, Never>?
    private var over = false
    private var stopping = false
    /** The screen read last: what `act`'s element numbers refer to. */
    private var observation: Observation?
    /**
     * What the last tap landed on (its screen's element, and that screen's app), for where typing goes: nil when that's
     * unknown. A fresh read keeps it only if the same element is found again there.
     */
    private var lastTapped: (element: ScreenElement, app: String)?
    /** The last command's Result, given again if his server sends the same command again (a tap is never done twice). */
    private var lastResult: (id: Int, result: [String: Any])?
    private var countdown: Countdown?
    /** What's heard is taken by this (Hearing.swift): the question waiting, if any, and whether a countdown runs. */
    private var listening = HeardGate()
    /** Closes a question's window once its time's up. */
    private var questionWatch: Task<Void, Never>?

    // The helper's readiness, worked out once and again when it stops answering.
    private var prep: Task<HelperReady, Never>?
    private var prepared: HelperReady?
    private var stage = ""
    private var startsTried = 0
    private var pairAsked = false
    private var answeredAt = Date.distantPast

    private static let mostElements = 400
    private static let mostText = 200
    private static let mostBody = 2_900_000

    init(id: String, caption: String) {
        self.id = id
        self.caption = caption
        shown = .init(step: "Getting ready", state: "working", start: began.timeIntervalSince1970)
    }

    private var short: String { String(id.prefix(8)) }

    private func log(_ what: String) {
        NSLog("phone task: %@ %@", short, what)
    }

    // MARK: Beginning and ending

    func begin() {
        log("started")
        showCard()
        ear.onHeard = { [weak self] utterance in self?.heard(utterance) }
        voice.ear = ear
        // His page's mic is muted while the task's own ear has it.
        BrowserController.taskHoldsMic(true)
        // The mic, then the helper (starting it puts this app away for a moment, and only the mic keeps it running).
        prep = Task { [weak self] in
            guard let self else { return HelperReady.trouble(kind: "unreachable", words: "The task ended.") }
            let listening = await self.ear.start()
            self.log(listening ? "mic on" : "mic off")
            return await self.prepareHelper()
        }
        loop = Task { [weak self] in await self?.run() }
    }

    /** Replaced by a newer task: over here at once. */
    func abandon() {
        finish("replaced", state: "stopped")
        loop?.cancel()
    }

    private func finish(_ how: String, state: String, step: String = "") {
        guard !over else { return }
        over = true
        countdown?.cancel()
        questionWatch?.cancel()
        listening.close()
        voice.stop()
        ear.stop()
        prep?.cancel()
        BrowserController.taskHoldsMic(false)
        log("ended (\(how))")
        shown.state = state
        shown.step = step
        shown.countdownEnd = 0
        endCard()
        PhoneTasks.shared.finished(self)
    }

    // MARK: His server

    private func run() async {
        var done: [String: Any]?
        var failingSince: Date?
        while !over, !Task.isCancelled {
            var body: [String: Any] = ["task": id]
            if let done { body["done"] = done }
            let answer = await PhoneTaskLink.post(body, timeout: 30)
            if over || Task.isCancelled { return }
            guard let answer else {
                // Not reached: the same again in a moment, with the same Result, until it's been too long.
                let since = failingSince ?? Date()
                failingSince = since
                if Date().timeIntervalSince(since) > 45 {
                    return finish("server not reached", state: "failed", step: "Lost touch with Jester's server")
                }
                try? await Task.sleep(nanoseconds: 1_500_000_000)
                continue
            }
            failingSince = nil
            done = nil
            if answer["gone"] as? Bool == true { return finish("gone", state: stopping ? "stopped" : "done") }
            if answer["end"] as? Bool == true { return await end(saying: answer["say"] as? String) }
            if let command = answer["cmd"] as? [String: Any] { done = await perform(command) }
        }
    }

    /** His server's end: its last words said, then over. */
    private func end(saying words: String?) async {
        closeQuestion()
        let said = (words ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        if !said.isEmpty {
            shown.step = "Done"
            updateCard()
            await voice.sayAndWait(said, within: 30)
        }
        finish("end", state: stopping ? "stopped" : "done")
    }

    /**
     * Something heard, sent on: answered at once by his server. `said` is stop, yes, no or answer; `ask` the question's
     * number (yes, no and answer); `text` an open question's answer, which is never logged.
     */
    private func tell(_ said: String, ask: Int? = nil, text: String? = nil) {
        log(ask.map { "said \(said) (question \($0))" } ?? "said \(said)")
        let task = id
        Task {
            var body: [String: Any] = ["task": task, "said": said]
            if let ask { body["ask"] = ask }
            if let text { body["text"] = text }
            _ = await PhoneTaskLink.post(body, timeout: 10)
        }
    }

    // MARK: What's heard, and the buttons

    private func heard(_ utterance: Utterance) {
        guard !over else { return }
        switch listening.take(utterance, now: Date()) {
        case .cancelCountdown:
            cancelCountdown(by: "voice")
        case .stopTask:
            stopAsked(by: "voice")
        case .send(let said, let ask, let text):
            closeQuestion()
            tell(said, ask: ask, text: text)
        case .ignore(let why):
            // The word if it was one (stop, cancel, yes, no); never what else was said.
            log("heard \(utterance.word?.rawValue ?? "words"), not taken (\(why))")
            if listening.question == nil { closeQuestion() }
        }
    }

    /** A question's line said through: its answer's listened for, from the end of the ear's deaf tail, for 30 seconds. */
    private func questionSaid(_ ask: Int, said: Bool) {
        guard !over, listening.question?.ask == ask else { return }
        guard said else {
            log("question \(ask) cut off: no answer taken")
            return closeQuestion()
        }
        guard let question = listening.said(ask: ask, from: Date().addingTimeInterval(TaskEar.deafAfter)) else { return }
        log("question \(ask) said\(question.open ? " (open)" : ""): listening for its answer")
        ear.expect(words: question.open, hints: question.options)
        questionWatch?.cancel()
        // Long enough for an answer begun just inside the 30 seconds to be finished.
        let closeAfter = TaskEar.deafAfter + HeardGate.window + 12
        questionWatch = Task { [weak self] in
            try? await Task.sleep(nanoseconds: UInt64(closeAfter * 1_000_000_000))
            guard !Task.isCancelled, let self, self.listening.question?.ask == ask else { return }
            self.log("question \(ask): no answer heard")
            self.closeQuestion()
        }
    }

    /** No question waits any more: nothing but stop, cancel and a countdown's no is listened for. */
    private func closeQuestion() {
        listening.close()
        questionWatch?.cancel()
        questionWatch = nil
        ear.expect(words: false, hints: [])
    }

    /** Stop, said or pressed: his server's told and ends it; the step under way stops before its next action. */
    func stopAsked(by who: String) {
        guard !over, !stopping else { return }
        stopping = true
        log("stop (\(who))")
        countdown?.cancel()
        voice.stop()
        shown.state = "stopping"
        shown.countdownEnd = 0
        updateCard()
        closeQuestion()
        tell("stop")
        // His server ends it (the held poll answered `end`); if it can't be reached, it's ended here.
        Task { [weak self] in
            try? await Task.sleep(nanoseconds: 12_000_000_000)
            self?.finish("stopped here", state: "stopped")
        }
    }

    func cancelCountdown(by who: String) {
        guard let countdown, !countdown.cancelled else { return }
        log("countdown cancelled (\(who))")
        countdown.cancel()
        voice.stop()
    }

    // MARK: The helper, ready

    private func prepareHelper() async -> HelperReady {
        guard Helper.shared.refresh() else {
            return .trouble(kind: "not-installed", words: "The helper app isn't installed on this iPhone.")
        }
        if !(await Helper.answers()) {
            guard UIApplication.shared.applicationState == .active, startsTried < 2 else {
                return .trouble(kind: "not-running", words: "The helper isn't running. Open Jester on the iPhone and ask again, so it can start it.")
            }
            startsTried += 1
            stage = "starting"
            step("Starting the helper")
            switch await Helper.shared.start() {
            case .running: break
            case .notInFront:
                return .trouble(kind: "not-running", words: "The helper isn't running. Open Jester on the iPhone and ask again, so it can start it.")
            case .failed(let words):
                return .trouble(kind: "not-running", words: words)
            }
        }
        if Helper.shared.runner() == nil {
            // Just started, the helper calls this app back: pairing needs it in front.
            await waitForFront(6)
            guard !pairAsked, UIApplication.shared.applicationState == .active else {
                return .trouble(kind: "not-paired", words: "Jester isn't paired with the helper. Open Jester on the iPhone and ask again to pair them.")
            }
            pairAsked = true
            stage = "pairing"
            step("Pairing with the helper")
            switch await Helper.shared.pair() {
            case .paired: break
            case .notInFront:
                return .trouble(kind: "not-paired", words: "Jester isn't paired with the helper. Open Jester on the iPhone and ask again to pair them.")
            case .refused(let words):
                return .trouble(kind: "not-paired", words: words)
            }
        }
        stage = ""
        guard let runner = Helper.shared.runner() else {
            return .trouble(kind: "not-paired", words: "Jester isn't paired with the helper.")
        }
        answeredAt = Date()
        step("Working")
        return .ready(runner)
    }

    private func waitForFront(_ seconds: TimeInterval) async {
        let until = Date().addingTimeInterval(seconds)
        while UIApplication.shared.applicationState != .active, Date() < until, !Task.isCancelled {
            try? await Task.sleep(nanoseconds: 200_000_000)
        }
    }

    /** The helper ready within `seconds`, or why not. */
    private func helper(within seconds: TimeInterval) async -> HelperReady {
        if let prepared {
            switch prepared {
            case .ready(let runner):
                // Not heard from for a while: asked whether it's still there before it's used.
                if Date().timeIntervalSince(answeredAt) < 60 { return .ready(runner) }
                if await Helper.answers() {
                    answeredAt = Date()
                    return .ready(runner)
                }
                prep = nil
            case .trouble:
                prep = nil
            }
            self.prepared = nil
        }
        if prep == nil { prep = Task { [weak self] in await self?.prepareHelper() ?? .trouble(kind: "unreachable", words: "The task ended.") } }
        guard let prep else { return .trouble(kind: "unreachable", words: "The helper isn't answering.") }
        if let ready = await within(seconds, { await prep.value }) {
            prepared = ready
            return ready
        }
        // Still under way: said as it stands, and kept going for the next command.
        switch stage {
        case "starting": return .trouble(kind: "not-running", words: "The helper is still starting on the iPhone.")
        case "pairing": return .trouble(kind: "not-paired", words: "Waiting for the user to tap Allow in the helper's notification on the iPhone.")
        default: return .trouble(kind: "unreachable", words: "The helper didn't answer in time.")
        }
    }

    // MARK: Commands

    private func perform(_ command: [String: Any]) async -> [String: Any] {
        guard let number = command["id"] as? NSNumber else { return ["id": 0, "ok": false, "error": "The command had no id."] }
        let id = number.intValue
        if let last = lastResult, last.id == id {
            log("cmd \(id) again: answered as before")
            return last.result
        }
        let op = command["op"] as? String ?? ""
        // Stop asked for: nothing more is read or done; his server is ending it.
        if stopping, op != "say" {
            log("cmd \(id) \(op == "act" ? "act" : "screen"): stopping")
            return ["id": id, "ok": false, "done": 0, "cancelled": true, "error": "Stopped by the user."]
        }
        let result: [String: Any]
        switch op {
        case "screen":
            result = await screen(id, picture: command["picture"] as? Bool == true)
        case "act":
            result = await act(id, command["actions"] as? [Any] ?? [], approved: command["approved"] as? Bool == true)
        case "say":
            result = await say(id, command)
        default:
            log("cmd \(id) unknown")
            result = ["id": id, "ok": false, "error": "Jester's iPhone app doesn't know that command."]
        }
        lastResult = (id, result)
        return result
    }

    /** A Result for trouble with the helper itself. */
    private func trouble(_ id: Int, _ kind: String, _ words: String, done: Int? = nil) -> [String: Any] {
        log("cmd \(id) helper \(kind)")
        var result: [String: Any] = ["id": id, "ok": false, "helper": kind, "error": words]
        if let done { result["done"] = done }
        return result
    }

    /** A Result for a call to the helper that failed. */
    private func failed(_ id: Int, _ error: Error, done: Int? = nil) async -> [String: Any] {
        let kind = HelperTrouble.kind(of: error)
        log("cmd \(id) failed (\(kind))")
        var result: [String: Any] = ["id": id, "ok": false]
        if let done { result["done"] = done }
        switch error as? RunnerError {
        case .unreachable:
            prepared = nil
            let running = await Helper.answers()
            result["helper"] = running ? "unreachable" : "not-running"
            result["error"] = running ? "The helper didn't answer." : "The helper stopped running on the iPhone."
        case .notPaired:
            result["helper"] = "not-paired"
            result["error"] = "Jester isn't paired with the helper."
        case .unauthorized(let code, _) where code == "auth_failed":
            Helper.shared.forget()
            prepared = nil
            pairAsked = false
            result["helper"] = "not-paired"
            result["error"] = "The helper no longer knows Jester, so they need pairing again."
        case .phoneLocked:
            result["locked"] = true
            result["error"] = "The iPhone is locked, so no app can be opened. Unlock it and ask again."
        default:
            result["error"] = "The helper couldn't do that: " + HelperTrouble.words(for: error)
        }
        return result
    }

    // MARK: screen

    private func screen(_ id: Int, picture: Bool) async -> [String: Any] {
        let started = Date()
        // A fresh read asked for: the one before isn't acted on again, even if this one fails.
        observation = nil
        let runner: RunnerClient
        switch await helper(within: 14) {
        case .trouble(let kind, let words): return trouble(id, kind, words)
        case .ready(let ready): runner = ready
        }
        let left = max(3, 18 - Date().timeIntervalSince(started))
        do {
            guard let seen = try await within(left, { try await runner.observe(includeImage: picture) }) else {
                log("cmd \(id) screen too slow")
                return ["id": id, "ok": false, "error": "The screen took too long to read."]
            }
            observation = seen
            // The field tapped last, kept only if it's still there (same app, found again); else where typing goes isn't known.
            if let tapped = lastTapped {
                lastTapped = tapped.app == seen.appBundleID ? seen.again(tapped.element).map { ($0, tapped.app) } : nil
            }
            answeredAt = Date()
            log("cmd \(id) screen: \(seen.elements.count) elements\(seen.jpeg != nil ? ", picture" : "")")
            return ["id": id, "ok": true, "screen": Self.json(seen)]
        } catch {
            return await failed(id, error)
        }
    }

    /** The Screen his server reads: {app, name?, width, height, keyboard, elements, jpeg?}. */
    private static func json(_ seen: Observation) -> [String: Any] {
        var elements: [[String: Any]] = []
        for element in seen.elements.prefix(mostElements) {
            let name = element.name.isEmpty ? element.label : element.name
            var item: [String: Any] = [
                "n": element.index, "kind": element.kind, "label": String(name.prefix(mostText)),
                "x": rounded(element.x), "y": rounded(element.y), "w": rounded(element.width), "h": rounded(element.height)
            ]
            let onOff = ["Switch", "Toggle", "CheckBox", "RadioButton"].contains(element.kind)
            if onOff, element.value == "1" || element.value == "0" {
                item["on"] = element.value == "1"
            } else if !element.value.isEmpty, element.value != name {
                item["value"] = String(element.value.prefix(mostText))
            }
            if !element.identifier.isEmpty { item["id"] = String(element.identifier.prefix(mostText)) }
            if element.isTextInput { item["input"] = true }
            if element.isSecure {
                item["secure"] = true
                // A password field's value is never sent, whatever it shows (dots, or the length).
                item["value"] = nil
            }
            if element.isKey { item["key"] = true }
            if element.isToggle { item["toggle"] = true }
            elements.append(item)
        }
        var screen: [String: Any] = [
            "app": seen.appBundleID, "width": rounded(seen.width), "height": rounded(seen.height),
            "keyboard": seen.keyboardVisible, "elements": elements
        ]
        if !seen.appName.isEmpty { screen["name"] = String(seen.appName.prefix(mostText)) }
        // Within what his server takes in one poll (3 MB), with room for the rest.
        if let jpeg = seen.jpeg, (jpeg.count / 3 + 1) * 4 < mostBody - 400_000 { screen["jpeg"] = jpeg.base64EncodedString() }
        return screen
    }

    private static func rounded(_ value: Double) -> Double {
        (value * 10).rounded() / 10
    }

    // MARK: act

    private func act(_ id: Int, _ given: [Any], approved: Bool) async -> [String: Any] {
        // A step: whatever his server asked through this phone is over here (an answer's no longer taken).
        closeQuestion()
        guard given.count <= 20 else { return ["id": id, "ok": false, "done": 0, "error": "That's too many actions for one step."] }
        var actions: [Action] = []
        for (index, item) in given.enumerated() {
            guard let action = Self.action(item) else {
                return ["id": id, "ok": false, "done": 0, "error": "Action \(index + 1) isn't one the iPhone knows."]
            }
            // The helper types "\n" as the Return key: typed text could send with no countdown. Return is `enter`.
            if case .type(let text) = action, RiskGate.hasControlCharacters(text) {
                log("cmd \(id) act: a control character in typed text, refused")
                return ["id": id, "ok": false, "done": 0, "error": "Action \(index + 1) types a line break, tab or other control character, which the iPhone doesn't type (a line break is the Return key). Type plain text, and send enter for Return."]
            }
            actions.append(action)
        }
        guard !actions.isEmpty else { return ["id": id, "ok": true, "done": 0] }
        // Every action is judged on the screen read last, RiskGate's countdown too. A tap after another step would land
        // where that screen's element was, on a screen the first step may have changed: a Send that's there now was
        // never seen, so never counted down. So a tap only comes first, and open or home only last, as his server
        // already sends them (phone-loop.js); here too, so a server that's been taken over can't slip one past.
        if let at = actions.indices.dropFirst().first(where: { Self.isTap(actions[$0]) }) {
            log("cmd \(id) act: a tap after another step, refused")
            return ["id": id, "ok": false, "done": 0, "error": "Action \(at + 1) is a tap after another step: read the screen again and send it first in the next step."]
        }
        if let at = actions.indices.dropLast().first(where: { Self.endsGroup(actions[$0]) }) {
            log("cmd \(id) act: a step after open or home, refused")
            return ["id": id, "ok": false, "done": 0, "error": "Action \(at + 1) leaves the screen: read it again before what comes after it."]
        }
        // Every act on a screen read for it: the one read is let go once any action's run (below), so a tap is never aimed,
        // or judged, on a screen an earlier step changed.
        guard let seen = observation else {
            log("cmd \(id) act: no screen read for it, refused")
            return ["id": id, "ok": false, "done": 0, "error": "Read the screen first: the actions' numbers refer to it, and each step needs a fresh read."]
        }
        let runner: RunnerClient
        switch await helper(within: 12) {
        case .trouble(let kind, let words): return trouble(id, kind, words, done: 0)
        case .ready(let ready): runner = ready
        }
        // A locked phone: nothing's done (taps would land on the lock screen).
        if let lock = try? await within(3, { try await runner.call("is_locked", [:], timeout: 3) }), lock["locked"]?.boolValue == true {
            log("cmd \(id) act: locked")
            return ["id": id, "ok": false, "done": 0, "locked": true, "error": "The iPhone is locked. Unlock it and ask again."]
        }
        let kinds = actions.map(Self.kind).joined(separator: ",")
        var done = 0
        // Once an action's been tried, the screen may have changed: it's let go, whatever the result.
        var tried = false
        defer { if tried { observation = nil } }
        for (index, action) in actions.enumerated() {
            if stopping || over {
                log("cmd \(id) act [\(kinds)]: stopped after \(done)")
                return ["id": id, "ok": false, "done": done, "cancelled": true, "error": "Stopped by the user."]
            }
            if let problem = seen.problem(with: action) {
                return ["id": id, "ok": false, "done": done, "error": "Action \(index + 1): \(problem)."]
            }
            if case .type = action, let why = typingRefused(on: seen) {
                log("cmd \(id) act [\(kinds)]: typing refused (password field)")
                return ["id": id, "ok": false, "done": done, "error": why]
            }
            if let risk = RiskGate.risk(of: action, in: seen) {
                switch await countDown(risk, approved: approved) {
                case .go:
                    break
                case .cancelled:
                    log("cmd \(id) act [\(kinds)]: cancelled at \(done)")
                    return ["id": id, "ok": false, "done": done, "cancelled": true, "risky": risk, "error": "The user cancelled “\(risk)” on the iPhone."]
                case .stopped:
                    log("cmd \(id) act [\(kinds)]: stopped at \(done)")
                    return ["id": id, "ok": false, "done": done, "cancelled": true, "risky": risk, "error": "Stopped by the user."]
                }
            }
            step(Self.describe(action, on: seen))
            tried = true
            do {
                if case .wait(let seconds) = action {
                    await pause(min(10, max(0, seconds.isFinite ? seconds : 0)))
                } else {
                    let limit: TimeInterval = { if case .open = action { return 14 } else { return 6 } }()
                    guard try await within(limit, { try await runner.perform(action, decidedFrom: seen) }) != nil else {
                        log("cmd \(id) act [\(kinds)]: \(Self.kind(action)) too slow after \(done)")
                        return ["id": id, "ok": false, "done": done, "error": "The helper didn't finish action \(index + 1) in time; it may still happen."]
                    }
                }
            } catch {
                return await failed(id, error, done: done)
            }
            done += 1
            answeredAt = Date()
            switch action {
            case .tap, .tapPoint: lastTapped = seen.target(of: action).map { ($0, seen.appBundleID) }
            case .enter, .home, .open: lastTapped = nil
            default: break
            }
            if index < actions.count - 1 { await pause(0.35) }
        }
        log("cmd \(id) act [\(kinds)]: done \(done)")
        step("Working")
        return ["id": id, "ok": true, "done": done]
    }

    /** Why typing now would go into a password field, or nil. Where it goes is the field tapped last, if known. */
    private func typingRefused(on seen: Observation) -> String? {
        let refusal = "That's a password field. Jester never types into one: the user types it themselves."
        if let tapped = lastTapped?.element {
            if tapped.isSecure { return refusal }
            if tapped.isTextInput { return nil }
        }
        // Not known: with a password field on the screen, it could be the one focused.
        return seen.elements.contains(where: \.isSecure) ? refusal : nil
    }

    /** A wait that a stop cuts short. */
    private func pause(_ seconds: TimeInterval) async {
        let until = Date().addingTimeInterval(seconds)
        while Date() < until, !stopping, !over {
            try? await Task.sleep(nanoseconds: UInt64(min(0.25, max(0.01, until.timeIntervalSinceNow)) * 1_000_000_000))
        }
    }

    /** {do: tap|tap_at|type|enter|swipe|home|open|wait, …} as Stardive's Action. */
    private static func action(_ item: Any) -> Action? {
        guard let item = item as? [String: Any], let kind = item["do"] as? String else { return nil }
        let number = { (key: String) -> Double? in (item[key] as? NSNumber)?.doubleValue.nonNaN }
        switch kind {
        case "tap":
            guard let n = (item["n"] as? NSNumber)?.intValue, n >= 1 else { return nil }
            return .tap(element: n)
        case "tap_at":
            guard let x = number("x"), let y = number("y") else { return nil }
            return .tapPoint(x: x, y: y)
        case "type":
            guard let text = item["text"] as? String, !text.isEmpty, text.count <= 2000 else { return nil }
            return .type(text: text)
        case "enter":
            return .enter
        case "swipe":
            guard let direction = SwipeDirection(rawValue: item["dir"] as? String ?? "") else { return nil }
            return .swipe(direction)
        case "home":
            return .home
        case "open":
            guard let app = item["app"] as? String, !app.trimmingCharacters(in: .whitespaces).isEmpty, app.count <= 100 else { return nil }
            return .open(app: app)
        case "wait":
            return .wait(seconds: min(10, max(0, number("s") ?? 1)))
        default:
            return nil
        }
    }

    /** An action's kind, for the log. */
    /** A tap by number or by place: aimed with the screen read last. */
    private static func isTap(_ action: Action) -> Bool {
        switch action {
        case .tap, .tapPoint: true
        default: false
        }
    }

    /** Open and home leave the screen the group was chosen on altogether. */
    private static func endsGroup(_ action: Action) -> Bool {
        switch action {
        case .open, .home: true
        default: false
        }
    }

    private static func kind(_ action: Action) -> String {
        switch action {
        case .tap: "tap"
        case .tapPoint: "tap_at"
        case .type: "type"
        case .enter: "enter"
        case .swipe: "swipe"
        case .home: "home"
        case .open: "open"
        case .wait: "wait"
        }
    }

    /** The step, for the Live Activity on this phone: never what's typed. */
    private static func describe(_ action: Action, on seen: Observation) -> String {
        switch action {
        case .tap:
            let label = seen.target(of: action).map { $0.name.isEmpty ? $0.label : $0.name } ?? ""
            return label.isEmpty ? "Tapping" : "Tapping “\(String(label.prefix(40)))”"
        case .tapPoint: return "Tapping"
        case .type: return "Typing"
        case .enter: return "Pressing Return"
        case .swipe(let direction): return direction == .up || direction == .down ? "Scrolling" : "Swiping"
        case .home: return "Going to the Home Screen"
        case .open(let app): return "Opening \(String(app.prefix(40)))"
        case .wait: return "Waiting"
        }
    }

    // MARK: The countdown

    enum Counted {
        case go, cancelled, stopped
    }

    /**
     * Before a step RiskGate flags: the warning said ("Tapping Send in 3 seconds. Say stop to cancel."), then 3 seconds
     * of listening in which "stop", "cancel", "no" or the Live Activity's Cancel stop it. The ear is deaf to its own
     * voice, so the 3 seconds begin only once the warning's over and it hears again (TaskEar.hearing); the Live
     * Activity's Cancel works throughout, the warning included.
     * At most about 3 + 9 + 2 + 3 seconds, within what his server waits for each action (the contract's B).
     */
    private func countDown(_ risk: String, approved: Bool) async -> Counted {
        let gate = Countdown()
        countdown = gate
        // No question is answered during a countdown: his server's moved on to a step.
        closeQuestion()
        listening.countdownBegan()
        ear.counting = true
        defer {
            countdown = nil
            listening.countdownOver(at: Date())
            ear.counting = false
        }
        let doing = Self.doing(risk)
        log("countdown (\(approved ? "approved" : "not approved") step)")
        shown.state = "countdown"
        shown.risky = doing
        shown.countdownEnd = 0
        updateCard()
        // His server's line still being said is let finish, for a moment; then the warning.
        await voice.quiet(within: 3)
        if !gate.cancelled, !stopping, !over {
            await voice.sayAndWait("\(doing) in 3 seconds. Say stop to cancel.", within: 9)
        }
        // Still playing (a slow voice): cut, so the ear hears again.
        voice.stop()
        var outcome = Counted.go
        if !gate.cancelled, !stopping, !over {
            if !(await ear.hearing(within: 2)) { log("countdown: not hearing, Cancel only") }
        }
        if !gate.cancelled, !stopping, !over {
            let until = Date().addingTimeInterval(3)
            shown.countdownEnd = until.timeIntervalSince1970
            updateCard()
            while Date() < until, !gate.cancelled, !stopping, !over {
                try? await Task.sleep(nanoseconds: 50_000_000)
            }
        }
        if stopping || over { outcome = .stopped } else if gate.cancelled { outcome = .cancelled }
        if !stopping {
            shown.state = "working"
            shown.countdownEnd = 0
            shown.risky = ""
            shown.step = outcome == .cancelled ? "Cancelled" : shown.step
            updateCard()
        }
        return outcome
    }

    /** "Tap Send" → "Tapping Send"; "Send with the Return key" → "Sending with the Return key". */
    private static func doing(_ risk: String) -> String {
        let short = String(risk.prefix(60))
        if short.hasPrefix("Tap ") { return "Tapping " + short.dropFirst(4) }
        if short.hasPrefix("Send ") { return "Sending " + short.dropFirst(5) }
        if short.hasPrefix("Swipe ") { return "Swiping " + short.dropFirst(6) }
        return short
    }

    // MARK: say

    /**
     * His server's line, said. With `ask` (a whole number), it's a question asked through this phone: its answer is
     * listened for once the line's been said through (yes or no, or with `open`, the next thing said; `options`: up to
     * 4 expected answers, hints for hearing them). A newer line ends any question before it.
     */
    private func say(_ id: Int, _ command: [String: Any]) async -> [String: Any] {
        let text = command["text"] as? String ?? ""
        closeQuestion()
        // Stopping: his server's ending it, so nothing more's asked here.
        guard !stopping, let ask = Self.whole(command["ask"]), !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
            log("cmd \(id) say")
            await voice.say(text, within: 4)
            return ["id": id, "ok": true]
        }
        let open = command["open"] as? Bool == true
        let options = (command["options"] as? [Any] ?? []).compactMap { ($0 as? String).map(HeardGate.clean) }.filter { !$0.isEmpty }
        listening.asked(PhoneQuestion(ask: ask, open: open, options: Array(options.prefix(4).map { String($0.prefix(80)) })))
        log("cmd \(id) say: question \(ask)\(open ? " (open)" : "")")
        await voice.say(text, within: 4) { [weak self] said in self?.questionSaid(ask, said: said) }
        return ["id": id, "ok": true]
    }

    /** A JSON whole number (not a bool, not a fraction), as an Int. */
    private static func whole(_ value: Any?) -> Int? {
        guard let number = value as? NSNumber, CFGetTypeID(number) != CFBooleanGetTypeID() else { return nil }
        let double = number.doubleValue
        guard double.isFinite, double.rounded() == double, abs(double) < 1e15 else { return nil }
        return Int(double)
    }

    // MARK: The Live Activity

    private func showCard() {
        guard ActivityAuthorizationInfo().areActivitiesEnabled else { return }
        do {
            activity = try Activity.request(attributes: PhoneTaskAttributes(task: id, caption: caption), content: .init(state: shown, staleDate: nil), pushType: nil)
        } catch {
            log("no Live Activity (\((error as NSError).code))")
        }
    }

    private func step(_ words: String) {
        guard !over, !stopping, shown.step != words || shown.state != "working" else { return }
        shown.step = words
        if shown.state != "countdown" { shown.state = "working" }
        updateCard()
    }

    private func updateCard() {
        guard let activity else { return }
        let state = shown
        Task { await activity.update(.init(state: state, staleDate: nil)) }
    }

    private func endCard() {
        guard let activity else { return }
        let state = shown
        Task { await activity.end(.init(state: state, staleDate: nil), dismissalPolicy: .after(Date().addingTimeInterval(8))) }
    }
}

/** A countdown under way: cancelled by "stop", "cancel" or the Cancel button. */
@MainActor
final class Countdown {
    private(set) var cancelled = false

    func cancel() {
        cancelled = true
    }
}

private extension Double {
    /** Itself, unless it's NaN or infinite. */
    var nonNaN: Double? { isFinite ? self : nil }
}
