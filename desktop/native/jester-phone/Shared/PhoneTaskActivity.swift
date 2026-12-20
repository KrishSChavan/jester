import ActivityKit
import AppIntents
import Foundation

/*
 * A task Jester's working on this iPhone through the helper (Phone/Helper/PhoneTask.swift), on the lock screen and in
 * the Dynamic Island: what he was asked, the step he's on, a countdown with Cancel before he sends, posts, pays or
 * deletes anything, and Stop. Started by the app itself, not by his server's push (its own attributes, so his server's
 * Live Activities never see it); drawn by the widget extension (Activities/PhoneTaskLiveActivity.swift).
 *
 * Its buttons are LiveActivityIntents, which iOS performs in the app's process: they reach the app's side by its
 * Objective-C name, as the Control Center buttons do (ControlIntents.swift). In the extension that name isn't found,
 * and they do nothing there.
 */
struct PhoneTaskAttributes: ActivityAttributes {
    public struct ContentState: Codable, Hashable {
        /** What he's doing now: "Opening Messages", "Tapping “Search”", "Typing". */
        var step: String
        /** working, countdown, stopping, done, stopped or failed. */
        var state: String
        /** When the task began, in seconds since 1970. */
        var start: Double
        /** When a countdown ends, in seconds since 1970; 0 while there's none, or it hasn't begun (his warning's said first). */
        var countdownEnd: Double
        /** What the countdown is before: "Tapping Send". */
        var risky: String

        init(step: String, state: String, start: Double, countdownEnd: Double = 0, risky: String = "") {
            self.step = step
            self.state = state
            self.start = start
            self.countdownEnd = countdownEnd
            self.risky = risky
        }

        var startDate: Date? { start > 0 ? Date(timeIntervalSince1970: start) : nil }
        var countdownDate: Date? { countdownEnd > 0 ? Date(timeIntervalSince1970: countdownEnd) : nil }
        var finished: Bool { ["done", "stopped", "failed"].contains(state) }
    }

    /** His server's id for the task (32 hex characters): what the buttons say. */
    var task: String
    /** What he was asked, in a few words (at most 80 characters). */
    var caption: String
}

/** The app's side of these buttons: one class in the app (Phone/Helper/PhoneTask.swift), registered by name. */
protocol PhoneTaskAppSide: AnyObject {
    static func stop(task: String) async
    static func cancel(task: String) async
}

enum PhoneTaskApp {
    static let sideName = "JesterPhoneTaskAppSide"

    static var side: PhoneTaskAppSide.Type? {
        NSClassFromString(sideName) as? PhoneTaskAppSide.Type
    }
}

/** Stop: the task stopped, his server told. Never needs Face ID: stopping is always safe. */
struct StopPhoneTaskIntent: LiveActivityIntent {
    static var title: LocalizedStringResource = "Stop"
    static var isDiscoverable: Bool = false

    @Parameter(title: "Task") var task: String

    init() {}
    init(task: String) {
        self.task = task
    }

    func perform() async throws -> some IntentResult {
        if let side = PhoneTaskApp.side { await side.stop(task: task) } else { NSLog("phone task: Stop pressed outside the app") }
        return .result()
    }
}

/** Cancel: the countdown before a send, post, payment or delete cancelled, so that step isn't done. */
struct CancelPhoneStepIntent: LiveActivityIntent {
    static var title: LocalizedStringResource = "Cancel"
    static var isDiscoverable: Bool = false

    @Parameter(title: "Task") var task: String

    init() {}
    init(task: String) {
        self.task = task
    }

    func perform() async throws -> some IntentResult {
        if let side = PhoneTaskApp.side { await side.cancel(task: task) } else { NSLog("phone task: Cancel pressed outside the app") }
        return .result()
    }
}
