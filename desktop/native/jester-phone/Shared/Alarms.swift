import ActivityKit
import AlarmKit
import AppIntents
import CryptoKit
import Foundation
import SwiftUI

/*
 * His timers and alarms, rung by this phone as its Clock rings (the user, 2026-12-15: "make alarms on my phone make
 * the phone ring instead of just one buzz from a notification"). A notification sounds once, and not at all on
 * silent; Apple's AlarmKit (iOS 26) rings through silent mode and Focus, full screen, until it's stopped. It only
 * rings what the app has set here ahead of time, so his server lists them (src/main/phone-alarms.js) and the app sets
 * them (AlarmSync.swift): as it opens, when a background push brings a new list, and when iOS wakes it for a timer's
 * Live Activity.
 *
 * Each is set at its time (a fixed date: no countdown of AlarmKit's own, as the timer's Live Activity counts down
 * already), with Stop, and on an alarm Snooze; both are told to his server (LiveLink, op "alarm"), which ends the
 * timer, or ticks the alarm off or puts it off ten minutes.
 *
 * Shared by the app and the widget extension, as the other buttons' intents are (ActivityIntents.swift): nothing here
 * uses what an extension can't.
 */

/** One of his timers or alarms, as his server lists them (phone-alarms.js alarmsOf). */
struct RingAt: Equatable, Sendable {
    /** The task's id on his server. */
    let id: String
    /** "timer", or "alarm": an alarm has Snooze. */
    let kind: String
    let title: String
    let at: Date

    init(id: String, kind: String, title: String, at: Date) {
        self.id = id
        self.kind = kind == "alarm" ? "alarm" : "timer"
        let words = title.trimmingCharacters(in: .whitespacesAndNewlines)
        self.title = words.isEmpty ? (self.kind == "alarm" ? "Alarm" : "Timer") : String(words.prefix(60))
        self.at = at
    }

    /** One as his server sends it: {id, kind, title, at}, `at` in seconds since 1970. */
    init?(_ given: Any) {
        guard let given = given as? [String: Any],
              let id = given["id"] as? String, !id.isEmpty, id.count <= 80,
              let seconds = (given["at"] as? NSNumber)?.doubleValue, seconds > 0
        else { return nil }
        self.init(id: id, kind: given["kind"] as? String ?? "timer", title: given["title"] as? String ?? "", at: Date(timeIntervalSince1970: seconds))
    }

    /** His server's list, or nil if what came isn't one. */
    static func list(_ given: Any?) -> [RingAt]? {
        guard let items = given as? [Any] else { return nil }
        return items.compactMap { RingAt($0) }
    }

    /**
     * Its alarm's id here: the same one at the same second is always the same alarm, so a list that comes twice sets
     * it once; moved to another time, it's another alarm, and the old one goes.
     */
    var alarmID: UUID {
        let seconds = Int(at.timeIntervalSince1970.rounded())
        var b = Array(SHA256.hash(data: Data("jester-alarm|\(id)|\(seconds)".utf8)).prefix(16))
        b[6] = (b[6] & 0x0F) | 0x50
        b[8] = (b[8] & 0x3F) | 0x80
        return UUID(uuid: (b[0], b[1], b[2], b[3], b[4], b[5], b[6], b[7], b[8], b[9], b[10], b[11], b[12], b[13], b[14], b[15]))
    }
}

/** What each alarm carries: which of his it is. */
@available(iOS 26.1, *)
struct JesterAlarmData: AlarmMetadata {
    var id: String
    var kind: String
}

/** Setting, keeping in step and stopping his alarms here. */
@available(iOS 26.1, *)
enum Ringer {
    /** Alarm id → {id, kind, title, at}: which of his each alarm here is (AlarmKit only says its own id). */
    private static let keptKey = "jesterAlarms"
    /** An alarm's Snooze: ten minutes, as his server's is. */
    static let snoozeSeconds: TimeInterval = 10 * 60

    static var allowed: Bool { AlarmManager.shared.authorizationState == .authorized }

    /** How iOS stands on his ringing, as his server's log says it. */
    static var allowedWord: String {
        switch AlarmManager.shared.authorizationState {
        case .authorized: return "authorized"
        case .denied: return "denied"
        default: return "notDetermined"
        }
    }

    private static func kept() -> [String: [String: Any]] {
        UserDefaults.standard.dictionary(forKey: keptKey) as? [String: [String: Any]] ?? [:]
    }

    private static func keep(_ kept: [String: [String: Any]]) {
        UserDefaults.standard.set(kept, forKey: keptKey)
    }

    /** How long ago it was to ring, in seconds: told with its Stop, for his server's log. */
    static func since(_ alarm: String) -> Double? {
        guard let at = kept()[alarm]?["at"] as? Double else { return nil }
        return Date().timeIntervalSince1970 - at
    }

    /** One forgotten: stopped or snoozed, it's no longer his to say is set. */
    static func forget(_ alarm: String) {
        var all = kept()
        all[alarm] = nil
        keep(all)
    }

    /** The ids of his that are set here now: told to his server, which then sends their notifications silent. */
    static func armedIDs() -> [String] {
        let here = Set(((try? AlarmManager.shared.alarms) ?? []).filter { $0.state != .alerting }.map { $0.id.uuidString })
        return kept().filter { here.contains($0.key) }.compactMap { $0.value["id"] as? String }
    }

    /** One set, ringing at its time: Stop, and on an alarm Snooze. */
    static func schedule(_ one: RingAt) async throws {
        let alarm = one.alarmID
        // Its name as it is, not looked up as a key: the alarm's screen is drawn by iOS, outside the app.
        let title = LocalizedStringResource(stringLiteral: one.title)
        let alert: AlarmPresentation.Alert
        if one.kind == "alarm" {
            alert = AlarmPresentation.Alert(title: title, secondaryButton: AlarmButton(text: "Snooze", textColor: .white, systemImageName: "zzz"), secondaryButtonBehavior: .custom)
        } else {
            alert = AlarmPresentation.Alert(title: title)
        }
        let attributes = AlarmAttributes<JesterAlarmData>(presentation: AlarmPresentation(alert: alert), metadata: JesterAlarmData(id: one.id, kind: one.kind), tintColor: Nightshade.orb)
        let configuration = AlarmManager.AlarmConfiguration<JesterAlarmData>(
            schedule: .fixed(one.at),
            attributes: attributes,
            stopIntent: StopAlarmIntent(alarm: alarm.uuidString, id: one.id),
            secondaryIntent: one.kind == "alarm" ? SnoozeAlarmIntent(alarm: alarm.uuidString, id: one.id, name: one.title) : nil,
            sound: .default
        )
        _ = try await AlarmManager.shared.schedule(id: alarm, configuration: configuration)
        var all = kept()
        all[alarm.uuidString] = ["id": one.id, "kind": one.kind, "title": one.title, "at": one.at.timeIntervalSince1970]
        keep(all)
    }

    /** One set if it isn't yet (from a timer's Live Activity, before his server's list has come). */
    @discardableResult
    static func add(_ one: RingAt) async -> Bool {
        guard allowed, one.at.timeIntervalSinceNow > 1 else { return false }
        if ((try? AlarmManager.shared.alarms) ?? []).contains(where: { $0.id == one.alarmID }) { return true }
        do {
            try await schedule(one)
            return true
        } catch {
            NSLog("jester-alarms: one not set: %@", String(describing: error))
            return false
        }
    }

    /**
     * His server's whole list: what's new is set, and what's no longer on it is taken off (cancelled, or moved to
     * another time). One ringing is left for its Stop: his server keeps one listed a while after its time, so a list
     * that comes as it rings doesn't end it.
     * @returns the ids of his set here now
     */
    static func sync(_ wanted: [RingAt]) async -> [String] {
        guard allowed else { return [] }
        let now = Date()
        var want: [UUID: RingAt] = [:]
        for one in wanted where one.at.timeIntervalSince(now) > 1 { want[one.alarmID] = one }
        let have = (try? AlarmManager.shared.alarms) ?? []
        for alarm in have where want[alarm.id] == nil {
            if alarm.state == .alerting { continue }
            if case .fixed(let date)? = alarm.schedule, date.timeIntervalSince(now) <= 1 { continue }
            try? AlarmManager.shared.cancel(id: alarm.id)
        }
        let set = Set(have.map(\.id))
        for (alarm, one) in want where !set.contains(alarm) {
            do {
                try await schedule(one)
            } catch {
                NSLog("jester-alarms: one not set: %@", String(describing: error))
            }
        }
        // What's kept of alarms that are gone (rung and stopped, cancelled) is let go.
        let left = Set(((try? AlarmManager.shared.alarms) ?? []).map { $0.id.uuidString })
        keep(kept().filter { left.contains($0.key) })
        return armedIDs()
    }

    /**
     * One of his ended here and now, ringing or still to come: Stop on the timer's own lock-screen card
     * (ActivityIntents.swift), on this same phone, so neither waits for his server's next push.
     */
    static func end(id: String) {
        let all = kept()
        for alarm in (try? AlarmManager.shared.alarms) ?? [] {
            guard all[alarm.id.uuidString]?["id"] as? String == id else { continue }
            if alarm.state == .alerting { try? AlarmManager.shared.stop(id: alarm.id) } else { try? AlarmManager.shared.cancel(id: alarm.id) }
            forget(alarm.id.uuidString)
        }
    }

    /** Stopped here because they were answered elsewhere ("stop" said to him, his window's Stop): only one ringing. */
    static func stop(ids: [String]) {
        guard !ids.isEmpty else { return }
        let all = kept()
        for alarm in (try? AlarmManager.shared.alarms) ?? [] where alarm.state == .alerting {
            guard let id = all[alarm.id.uuidString]?["id"] as? String, ids.contains(id) else { continue }
            try? AlarmManager.shared.stop(id: alarm.id)
        }
    }
}

/** Stop, on one of his alarms ringing: told to his server, which ends the timer or ticks the alarm off. */
struct StopAlarmIntent: LiveActivityIntent {
    static var title: LocalizedStringResource = "Stop"
    static var isDiscoverable: Bool = false
    static var openAppWhenRun: Bool = false

    /** The alarm here (its UUID), and which of his it is. */
    @Parameter(title: "Alarm") var alarm: String
    @Parameter(title: "Which") var id: String

    init() {}
    init(alarm: String, id: String) {
        self.alarm = alarm
        self.id = id
    }

    func perform() async throws -> some IntentResult {
        var body: [String: Any] = ["op": "alarm", "id": id, "action": "stop"]
        if #available(iOS 26.1, *) {
            if let after = Ringer.since(alarm) { body["after"] = after }
            if let uuid = UUID(uuidString: alarm) { try? AlarmManager.shared.stop(id: uuid) }
            Ringer.forget(alarm)
        }
        await LiveLink.shared.post(body)
        return .result()
    }
}

/**
 * Snooze, on an alarm ringing: set again here for ten minutes on at once (his server may not be reached), and told to
 * his server, which puts it off the same ten minutes. Its list then has the new time, which takes this one's place.
 */
struct SnoozeAlarmIntent: LiveActivityIntent {
    static var title: LocalizedStringResource = "Snooze"
    static var isDiscoverable: Bool = false
    static var openAppWhenRun: Bool = false

    @Parameter(title: "Alarm") var alarm: String
    @Parameter(title: "Which") var id: String
    @Parameter(title: "Name") var name: String

    init() {}
    init(alarm: String, id: String, name: String) {
        self.alarm = alarm
        self.id = id
        self.name = name
    }

    func perform() async throws -> some IntentResult {
        if #available(iOS 26.1, *) {
            if let uuid = UUID(uuidString: alarm) { try? AlarmManager.shared.stop(id: uuid) }
            Ringer.forget(alarm)
            await Ringer.add(RingAt(id: id, kind: "alarm", title: name, at: Date().addingTimeInterval(Ringer.snoozeSeconds)))
        }
        await LiveLink.shared.post(["op": "alarm", "id": id, "action": "snooze"])
        return .result()
    }
}
