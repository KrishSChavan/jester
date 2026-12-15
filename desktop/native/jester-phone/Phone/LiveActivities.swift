import ActivityKit
import Foundation
import SwiftUI
import UIKit
import WebKit

/*
 * The app's side of his lock screen's Live Activities (the user, 2026-12-08: timers, tasks he's running, reminders
 * coming up and his questions, on the lock screen without opening the app). His server starts them by Apple's push,
 * with a token iOS gives the app for that; iOS then wakes the app, page or no page, with a token for each one's
 * updates. Both go to his server from here (LiveLink, POST /live).
 *
 *   hello   as the app opens or comes to the front: the start token, whether Live Activities are on for it, and the
 *           ones it has; his server answers with those that are over, which are ended here
 *   token   an activity's own token, as iOS gives it (and again if it changes)
 *   gone    one swiped away or ended: nothing more is sent to it, and it isn't put back
 */
@MainActor
final class LiveActivities {
    static let shared = LiveActivities()

    private var startToken: String?
    private var watched = Set<String>()
    private var begun = false

    /** As the app starts, in front or woken in the background: everything iOS will say is listened for. */
    func begin() {
        guard !begun else { return }
        begun = true
        if #available(iOS 17.2, *) {
            Task {
                for await data in Activity<JesterActivityAttributes>.pushToStartTokenUpdates {
                    let token = hexOf(data)
                    guard token != startToken else { continue }
                    startToken = token
                    await hello()
                }
            }
        }
        Task {
            for await activity in Activity<JesterActivityAttributes>.activityUpdates {
                watch(activity)
            }
        }
        for activity in Activity<JesterActivityAttributes>.activities { watch(activity) }
        Task {
            for await _ in ActivityAuthorizationInfo().activityEnablementUpdates {
                await hello()
            }
        }
        #if DEBUG
        if let folder = ProcessInfo.processInfo.environment["JESTER_ACTIVITY_PICTURES"] { drawAll(to: folder) }
        if ProcessInfo.processInfo.environment["JESTER_ACTIVITY_DEMO"] == "1" { demo() }
        #endif
    }

    /** One of his, on this phone: its token and its end are told to his server. */
    private func watch(_ activity: Activity<JesterActivityAttributes>) {
        guard watched.insert(activity.id).inserted else { return }
        let id = activity.attributes.id
        // A timer's: its alarm set here, as iOS may have woken the app only for this (AlarmSync.swift).
        AlarmSync.shared.fromActivity(activity)
        Task {
            for await data in activity.pushTokenUpdates {
                await LiveLink.shared.post(["op": "token", "id": id, "token": hexOf(data)])
            }
        }
        Task {
            for await state in activity.activityStateUpdates {
                switch state {
                case .dismissed, .ended:
                    await LiveLink.shared.post(["op": "gone", "id": id])
                    return
                default:
                    continue
                }
            }
        }
    }

    /** Told to his server as the app opens or comes back: and what it says is over, ended here. */
    func hello() async {
        let info = ActivityAuthorizationInfo()
        let mine = Activity<JesterActivityAttributes>.activities
        let has = mine.filter { $0.activityState == .active || $0.activityState == .stale }.map { $0.attributes.id }
        var body: [String: Any] = ["op": "hello", "enabled": info.areActivitiesEnabled, "frequent": info.frequentPushesEnabled, "has": has]
        if let startToken {
            body["start"] = ["token": startToken, "env": Notifier.env, "bundle": Bundle.main.bundleIdentifier ?? ""]
        }
        // Which of his timers and alarms ring here (AlarmSync.swift): his server keeps that only while it runs.
        if #available(iOS 26.1, *) {
            body["armed"] = Ringer.armedIDs()
            body["allowed"] = Ringer.allowedWord
        }
        guard let answer = await LiveLink.shared.post(body) else { return }
        if let end = answer["end"] as? [String], !end.isEmpty {
            for activity in mine where end.contains(activity.attributes.id) {
                await activity.end(nil, dismissalPolicy: .immediate)
            }
        }
        // His timers and alarms, for this phone to ring (AlarmSync.swift).
        if let alarms = answer["alarms"] { await AlarmSync.shared.take(alarms) }
    }

    /**
     * His page has loaded, signed in: his key is in its cookie (HttpOnly, the app's own store), kept in the Keychain
     * for when iOS wakes the app with no page; then hello.
     */
    func pageLoaded(server: Server) {
        WKWebsiteDataStore.default().httpCookieStore.getAllCookies { cookies in
            let host = server.host
            let cookie = cookies.first { $0.name == "jester_key" && $0.domain.trimmingCharacters(in: CharacterSet(charactersIn: ".")).lowercased() == host }
            if let value = cookie?.value.removingPercentEncoding ?? cookie?.value, !value.isEmpty { LiveLink.shared.keep(key: value) }
            Task { @MainActor in await self.hello() }
        }
    }

    // MARK: Checking them (debug builds only)

    #if DEBUG
    /** Each kind, drawn as the lock screen would: PNGs in `folder`, for checking the look without a phone. */
    private func drawAll(to folder: String) {
        let now = Date().timeIntervalSince1970
        let shown: [(String, String, JesterActivityAttributes.ContentState)] = [
            ("timer-running", "timer", .init(title: "Pasta timer", state: "running", start: now - 180, end: now + 462, stop: true)),
            ("timer-ringing", "timer", .init(title: "Pasta timer", detail: "Time’s up", state: "ringing", start: now - 600, end: now, stop: true)),
            ("task-doing", "task", .init(title: "Opening Hulu", detail: "Click “Krish”", state: "doing", start: now - 42, stop: true)),
            ("task-done", "task", .init(title: "Opening Hulu", detail: "Done", state: "done", start: now - 80)),
            ("reminder-soon", "reminder", .init(title: "Call Mom", state: "soon", end: now + 1500)),
            ("reminder-ringing", "reminder", .init(title: "Call Mom", detail: "Now", state: "ringing", end: now)),
            ("question-yes-no", "question", .init(title: "Send a text to Mom?", state: "waiting", options: ["Yes", "No"])),
            ("question-choices", "question", .init(title: "Which Hulu profile, Krish or Sandeep?", state: "waiting", options: ["Krish", "Sandeep"]))
        ]
        // A path, or a folder's name in the app's own Documents (a simulator's, read with simctl get_app_container).
        let base = folder.hasPrefix("/") ? URL(fileURLWithPath: folder) : FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0].appendingPathComponent(folder)
        try? FileManager.default.createDirectory(at: base, withIntermediateDirectories: true)
        for (name, kind, state) in shown {
            let card = ActivityLockScreen(id: "\(kind):demo", kind: kind, state: state)
                .background(Nightshade.ground.opacity(0.94))
                .clipShape(RoundedRectangle(cornerRadius: 22, style: .continuous))
                .frame(width: 370)
                .environment(\.colorScheme, .dark)
            let renderer = ImageRenderer(content: card)
            renderer.scale = 3
            if let image = renderer.uiImage, let data = image.pngData() {
                try? data.write(to: base.appendingPathComponent("\(name).png"))
            }
            // The island, compact: his orb beside the camera, the time left or how it stands on its right.
            let look = ActivityLook(kind: kind, state: state, stale: false)
            let island = HStack(spacing: 0) {
                IslandLeading(look: look).padding(.leading, 10)
                Spacer(minLength: 126)
                IslandTrailing(look: look).padding(.trailing, 12)
            }
            .frame(width: 250, height: 37)
            .background(Capsule().fill(.black))
            .padding(8)
            .background(Color(white: 0.92))
            .environment(\.colorScheme, .dark)
            let drawn = ImageRenderer(content: island)
            drawn.scale = 3
            if let image = drawn.uiImage, let data = image.pngData() {
                try? data.write(to: base.appendingPathComponent("island-\(name).png"))
            }
        }
    }

    /** One of each, started here: for the Dynamic Island in a simulator. */
    private func demo() {
        let now = Date().timeIntervalSince1970
        let made: [(String, JesterActivityAttributes.ContentState)] = [
            ("timer", .init(title: "Pasta timer", state: "running", start: now - 60, end: now + 540, stop: true)),
            ("question", .init(title: "Send a text to Mom?", state: "waiting", options: ["Yes", "No"]))
        ]
        // Once the app's in front: iOS starts one only from there.
        Task { @MainActor in
            while UIApplication.shared.applicationState != .active { try? await Task.sleep(for: .milliseconds(200)) }
            for (kind, state) in made {
                do {
                    _ = try Activity.request(attributes: JesterActivityAttributes(id: "\(kind):demo", kind: kind), content: .init(state: state, staleDate: nil), pushType: nil)
                    NSLog("jester-live: demo %@ started", kind)
                } catch {
                    NSLog("jester-live: demo %@ not started: %@", kind, String(describing: error))
                }
            }
        }
    }
    #endif
}
