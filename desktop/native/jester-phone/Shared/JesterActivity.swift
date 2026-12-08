import ActivityKit
import Foundation
import SwiftUI

/*
 * His lock screen's Live Activities (the user, 2026-12-08: "widgets … for things such as timers, or running tasks so I
 * can see it on my lockscreen instead of having to open the app on my phone"). Four kinds, each its own look: a timer,
 * a task he's running, a reminder coming up, and a question of his waiting on them. His server says everything (what
 * kind, the words, the times) and starts, updates and ends them through Apple's push service, wherever they were
 * asked for (src/main/live-activities.js). Here: what it says, as the app and its widget extension both read it.
 *
 * Shared by the app (Phone) and the extension (Activities): the app hands over the tokens and runs the buttons
 * (LiveActivities.swift, ActivityIntents.swift), the extension draws them (JesterActivities.swift).
 */

/** Named in Apple's push as `attributes-type`: the server's ATTRIBUTES_TYPE says the same. */
struct JesterActivityAttributes: ActivityAttributes {
    /**
     * What it shows now, as the server's `contentState` sends it. Times are seconds since 1970: a Date in ActivityKit's
     * JSON counts from 2001, which nothing on a Linux server should have to know. Anything missing has a default, so
     * one sent by a newer or older server still shows rather than failing to start.
     */
    public struct ContentState: Codable, Hashable {
        /** "Pasta timer", "Opening Hulu", "Call Mom", "Send a text to Mom?" */
        var title: String
        /** A second line: a step, "Time’s up", "Done", or nothing. */
        var detail: String
        /** running, ringing, done (timer); doing, done, failed (task); soon, ringing (reminder); waiting (question). */
        var state: String
        /** When it began, in seconds since 1970 (0: not said): a timer's start, a task's. */
        var start: Double
        /** When it's due or up, in seconds since 1970 (0: not said). */
        var end: Double
        /** A question's answers: as many buttons as fit, at most three. */
        var options: [String]
        /** Whether it has a Stop: a timer, or a task on a computer. */
        var stop: Bool

        init(title: String, detail: String = "", state: String, start: Double = 0, end: Double = 0, options: [String] = [], stop: Bool = false) {
            self.title = title
            self.detail = detail
            self.state = state
            self.start = start
            self.end = end
            self.options = options
            self.stop = stop
        }

        init(from decoder: Decoder) throws {
            let box = try decoder.container(keyedBy: CodingKeys.self)
            title = try box.decodeIfPresent(String.self, forKey: .title) ?? "Jester"
            detail = try box.decodeIfPresent(String.self, forKey: .detail) ?? ""
            state = try box.decodeIfPresent(String.self, forKey: .state) ?? "running"
            start = try box.decodeIfPresent(Double.self, forKey: .start) ?? 0
            end = try box.decodeIfPresent(Double.self, forKey: .end) ?? 0
            options = try box.decodeIfPresent([String].self, forKey: .options) ?? []
            stop = try box.decodeIfPresent(Bool.self, forKey: .stop) ?? false
        }

        var startDate: Date? { start > 0 ? Date(timeIntervalSince1970: start) : nil }
        var endDate: Date? { end > 0 ? Date(timeIntervalSince1970: end) : nil }
        /** From its start to its end, for a countdown's bar: only when both are said and it's the right way round. */
        var span: ClosedRange<Date>? {
            guard let from = startDate, let to = endDate, from < to else { return nil }
            return from...to
        }
    }

    /** The server's id for it: "timer:…", "task:…", "reminder:…", "question:…". What its buttons send back. */
    var id: String
    /** timer, task, reminder or question. */
    var kind: String
}

/** His Nightshade, as his window and the phone's cards have it (src/home/home.css, phone.css). */
enum Nightshade {
    static let ground = Color(red: 0x08 / 255, green: 0x06 / 255, blue: 0x0C / 255)
    static let raised = Color(red: 0x11 / 255, green: 0x0D / 255, blue: 0x18 / 255)
    static let orb = Color(red: 0xB6 / 255, green: 0x9C / 255, blue: 0xF5 / 255)
    static let ring = Color(red: 0x8A / 255, green: 0x63 / 255, blue: 0xD8 / 255)
    static let text = Color(red: 0xEF / 255, green: 0xE9 / 255, blue: 0xF7 / 255)
    static let dim = Color(red: 0xA7 / 255, green: 0x9B / 255, blue: 0xBE / 255)
    static let faint = Color(red: 0x86 / 255, green: 0x7D / 255, blue: 0x9D / 255)
    static let ok = Color(red: 0x78 / 255, green: 0xD3 / 255, blue: 0xA6 / 255)
    static let warn = Color(red: 0xF1 / 255, green: 0xB4 / 255, blue: 0x6A / 255)
    static let bad = Color(red: 0xFF / 255, green: 0x8A / 255, blue: 0x9B / 255)

    /**
     * Its thin edge, by kind, as on the phone's cards (the user's pick, 2026-12-07 and 2026-12-08): timers and
     * reminders his lilac (--kind-task), what he's doing amber (--kind-tool), a question waiting on them rose (--kind-ok).
     */
    static func edge(_ kind: String) -> Color {
        switch kind {
        case "task": return warn
        case "question": return bad
        default: return orb
        }
    }
}
