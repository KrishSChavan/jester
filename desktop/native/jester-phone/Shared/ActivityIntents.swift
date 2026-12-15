import ActivityKit
import AppIntents
import Foundation

/*
 * The buttons on his lock screen's Live Activities (the user's picks, 2026-12-08): Stop on a timer or a task, Done and
 * Snooze on a reminder that's come, and a question's answers. Each is told to his server (LiveLink), which does it
 * as if it were said or tapped in the app: a timer stopped, a reminder ticked off or put off ten minutes, a task on
 * the Mac stopped, an answer given. iOS runs them in the app, woken without opening it.
 *
 * Done what a press means at once where it can: what's stopped, done or answered leaves the lock screen there and
 * then, rather than when his server's end of it arrives; and so does one his server says is over already, whose
 * end never reached the phone.
 */

/** The activity on this phone for his server's id, if it's still here. */
private func activity(_ id: String) -> Activity<JesterActivityAttributes>? {
    Activity<JesterActivityAttributes>.activities.first { $0.attributes.id == id }
}

/** Off the lock screen now: pressed, it's over. */
private func endHere(_ id: String) async {
    await activity(id)?.end(nil, dismissalPolicy: .immediate)
}

/** Stop: a timer cancelled (or stopped ringing), or a task on a computer stopped. */
struct StopActivityIntent: LiveActivityIntent {
    static var title: LocalizedStringResource = "Stop"
    static var isDiscoverable: Bool = false

    @Parameter(title: "Which") var id: String

    init() {}
    init(id: String) {
        self.id = id
    }

    func perform() async throws -> some IntentResult {
        // A timer's: its alarm on this phone (Alarms.swift), ringing or to come, ended here at once.
        if #available(iOS 26.1, *), id.hasPrefix("timer:") { Ringer.end(id: String(id.dropFirst("timer:".count))) }
        let pressed = await LiveLink.shared.button(id: id, action: "stop")
        // A task says how stopping went, from his server; a timer's just gone.
        if pressed == .over || (pressed == .taken && id.hasPrefix("timer:")) { await endHere(id) }
        return .result()
    }
}

/** Done: a reminder that's come, ticked off. */
struct DoneActivityIntent: LiveActivityIntent {
    static var title: LocalizedStringResource = "Done"
    static var isDiscoverable: Bool = false

    @Parameter(title: "Which") var id: String

    init() {}
    init(id: String) {
        self.id = id
    }

    func perform() async throws -> some IntentResult {
        if await LiveLink.shared.button(id: id, action: "done") != .failed { await endHere(id) }
        return .result()
    }
}

/** Snooze: a reminder that's come, put off ten minutes. His server counts it down again. */
struct SnoozeActivityIntent: LiveActivityIntent {
    static var title: LocalizedStringResource = "Snooze 10 Minutes"
    static var isDiscoverable: Bool = false

    @Parameter(title: "Which") var id: String

    init() {}
    init(id: String) {
        self.id = id
    }

    func perform() async throws -> some IntentResult {
        if await LiveLink.shared.button(id: id, action: "snooze") == .over { await endHere(id) }
        return .result()
    }
}

/**
 * An answer to his question: "Yes", "No", or one of his choices. Only once the phone knows it's them (Face ID or the
 * passcode): nobody else may answer for them from a locked phone (the user's pick, 2026-12-08).
 */
struct AnswerActivityIntent: LiveActivityIntent {
    static var title: LocalizedStringResource = "Answer"
    static var isDiscoverable: Bool = false
    static var authenticationPolicy: IntentAuthenticationPolicy = .requiresAuthentication

    @Parameter(title: "Which") var id: String
    @Parameter(title: "Answer") var choice: String

    init() {}
    init(id: String, choice: String) {
        self.id = id
        self.choice = choice
    }

    func perform() async throws -> some IntentResult {
        if await LiveLink.shared.button(id: id, action: "answer", choice: choice) != .failed { await endHere(id) }
        return .result()
    }
}
