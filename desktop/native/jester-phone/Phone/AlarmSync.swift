import ActivityKit
import AlarmKit
import Foundation
import UIKit

/*
 * The app's side of his timers and alarms ringing here (Shared/Alarms.swift): iOS asked once whether he may (only
 * with the app in front), and his server's list of them kept in step each way it can come:
 *
 *   hello       as the app opens or comes to the front, his server's answer has it (LiveActivities.swift)
 *   a push      a background push from his server each time it changes (AppDelegate, Notifier.swift)
 *   a timer     iOS waking the app for a timer's Live Activity: set from it at once, then the list asked for
 *
 * After each, what's set here is told back (op "alarms"), and its notification then comes with no sound.
 */
@MainActor
final class AlarmSync {
    static let shared = AlarmSync()

    private var begun = false
    private var asking = false
    private var pending: Task<Void, Never>?
    /** What was last told his server, so the same isn't told again. */
    private var told: [String]?

    /** As the app starts: iOS asked whenever it comes to the front and hasn't been yet. */
    func begin() {
        guard !begun else { return }
        begun = true
        NotificationCenter.default.addObserver(forName: UIApplication.didBecomeActiveNotification, object: nil, queue: .main) { _ in
            Task { @MainActor in await AlarmSync.shared.ask() }
        }
        if UIApplication.shared.applicationState == .active { Task { await ask() } }
    }

    /** "Allow Jester to schedule alarms and timers?": once, in front; then his list's set. */
    func ask() async {
        guard #available(iOS 26.1, *) else { return }
        guard !asking, AlarmManager.shared.authorizationState == .notDetermined else { return }
        asking = true
        _ = try? await AlarmManager.shared.requestAuthorization()
        asking = false
        NSLog("jester-alarms: allowed? %@", Ringer.allowedWord)
        await refresh()
    }

    /** His server's list as it came (a hello's answer, a push), and any it says to stop ringing. */
    func take(_ given: Any?, stop: Any? = nil) async {
        guard #available(iOS 26.1, *) else { return }
        if let ids = stop as? [String] { Ringer.stop(ids: ids) }
        guard let list = RingAt.list(given) else { return }
        let armed = await Ringer.sync(list)
        await tell(armed)
    }

    /** His server asked for the list, and it's taken. */
    func refresh() async {
        guard #available(iOS 26.1, *) else { return }
        let armed = Ringer.armedIDs()
        guard let answer = await LiveLink.shared.post(["op": "alarms", "armed": armed, "allowed": Ringer.allowedWord]) else { return }
        told = armed
        await take(answer["alarms"])
    }

    /** A refresh in a moment: the activities iOS lists as the app starts ask for one each. */
    func refreshSoon() {
        pending?.cancel()
        pending = Task {
            try? await Task.sleep(for: .milliseconds(800))
            guard !Task.isCancelled else { return }
            await refresh()
        }
    }

    /**
     * A timer's Live Activity, seen (iOS woke the app for its token, maybe with no network yet): its alarm set from
     * what it shows, then the list asked for. Its id is the server's "timer:<task id>".
     */
    func fromActivity(_ activity: Activity<JesterActivityAttributes>) {
        guard #available(iOS 26.1, *), activity.attributes.kind == "timer", activity.attributes.id.hasPrefix("timer:") else { return }
        let state = activity.content.state
        guard state.state == "running", let end = state.endDate, end.timeIntervalSinceNow > 1 else { return }
        let one = RingAt(id: String(activity.attributes.id.dropFirst("timer:".count)), kind: "timer", title: state.title, at: end)
        Task {
            await Ringer.add(one)
            refreshSoon()
        }
    }

    private func tell(_ armed: [String]) async {
        guard #available(iOS 26.1, *), armed.sorted() != told?.sorted() else { return }
        told = armed
        await LiveLink.shared.post(["op": "alarms", "armed": armed, "allowed": Ringer.allowedWord])
    }
}
