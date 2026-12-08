import UIKit
import UserNotifications

/*
 * His notifications on the iPhone (the user's phone redesign, 2026-12-07): the website's Web Push never reaches an
 * app's WebKit, so the app takes Apple's own. iOS is asked once (Settings › Devices › Turn on, through page.js), the
 * app gets a token from Apple, and his page hands it to his server (home/devices-page.js), which sends to it
 * (main/apns.js). Apple may change the token, so it's got again each time the app opens, and the page sends it again.
 *
 * One come while he's in front isn't shown by iOS: his page shows it as one of his own notes (onPush in page.js).
 * One tapped brings him up, and his page is told which (onOpen), so a reply's goes to him talking.
 */

/** The app's delegate, for what only one has: Apple's token. */
final class AppDelegate: NSObject, UIApplicationDelegate {
    func application(_ application: UIApplication, didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil) -> Bool {
        UNUserNotificationCenter.current().delegate = Notifier.shared
        Notifier.shared.launched()
        // His lock screen's Live Activities: their tokens, wanted whether the app opened or was woken for one.
        LiveActivities.shared.begin()
        return true
    }

    func application(_ application: UIApplication, didRegisterForRemoteNotificationsWithDeviceToken deviceToken: Data) {
        Notifier.shared.registered(deviceToken)
    }

    func application(_ application: UIApplication, didFailToRegisterForRemoteNotificationsWithError error: Error) {
        Notifier.shared.failed(error)
    }
}

/** A notification, as his page is told of it: {title, body, tag}. */
struct Told: Sendable {
    let title: String
    let body: String
    let tag: String

    init(_ content: UNNotificationContent) {
        title = content.title
        body = content.body
        tag = content.userInfo["tag"] as? String ?? (content.threadIdentifier == "jester" ? "" : content.threadIdentifier)
    }

    var detail: [String: Any] { ["title": title, "body": body, "tag": tag] }
}

@MainActor
final class Notifier: NSObject, UNUserNotificationCenterDelegate {
    static let shared = Notifier()
    typealias Answer = ([String: Any]) -> Void

    /** How long the page waits for Apple's token after asking: it usually comes in well under a second. */
    private static let tokenWait: TimeInterval = 10
    private static let stateWait: TimeInterval = 4

    /** Apple's token for this app on this phone, as hex, once it's come this launch. */
    private(set) var token: String?
    private var waiting: [(id: Int, answer: (String?) -> Void)] = []
    private var asked = 0
    /** The page, told of a notification in front or tapped. */
    weak var page: BrowserController?
    /** One tapped before his page could be told: told once it's shown. */
    private var tapped: Told?

    /**
     * Which of Apple's push services the token is from: an app signed for development (Xcode's, `npm run phone`) gets
     * the sandbox's. What the app's profile says, else development (the simulator has none).
     */
    static let env: String = {
        guard let file = Bundle.main.url(forResource: "embedded", withExtension: "mobileprovision"),
              let data = try? Data(contentsOf: file),
              let text = String(data: data, encoding: .isoLatin1),
              let start = text.range(of: "<?xml"),
              let end = text.range(of: "</plist>", range: start.upperBound..<text.endIndex),
              let plist = try? PropertyListSerialization.propertyList(from: Data(text[start.lowerBound..<end.upperBound].utf8), format: nil) as? [String: Any],
              let entitlements = plist["Entitlements"] as? [String: Any],
              let aps = entitlements["aps-environment"] as? String
        else { return "development" }
        return aps == "production" ? "production" : "development"
    }()

    private static func allowed(_ status: UNAuthorizationStatus) -> Bool {
        status == .authorized || status == .provisional || status == .ephemeral
    }

    private static func word(_ status: UNAuthorizationStatus) -> String {
        switch status {
        case .authorized, .ephemeral: return "authorized"
        case .provisional: return "provisional"
        case .denied: return "denied"
        default: return "notDetermined"
        }
    }

    /** As the app opens: the token got again if notifications are on (it may have changed). */
    func launched() {
        UNUserNotificationCenter.current().getNotificationSettings { settings in
            let status = settings.authorizationStatus
            Task { @MainActor in
                if Self.allowed(status) { UIApplication.shared.registerForRemoteNotifications() }
            }
        }
    }

    /** What iOS says, and the token if notifications are on (waited for a moment if it's on its way). */
    func state(_ answer: @escaping Answer) {
        UNUserNotificationCenter.current().getNotificationSettings { settings in
            let status = settings.authorizationStatus
            Task { @MainActor in self.answer(status, wait: Self.stateWait, answer) }
        }
    }

    /** iOS asked (only the first time: after that it keeps its answer), then as state. */
    func enable(_ answer: @escaping Answer) {
        UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound, .badge]) { _, _ in
            UNUserNotificationCenter.current().getNotificationSettings { settings in
                let status = settings.authorizationStatus
                Task { @MainActor in self.answer(status, wait: Self.tokenWait, answer) }
            }
        }
    }

    private func answer(_ status: UNAuthorizationStatus, wait: TimeInterval, _ answer: @escaping Answer) {
        let reply = { (token: String?) in
            var said: [String: Any] = ["status": Self.word(status), "env": Self.env, "bundle": Bundle.main.bundleIdentifier ?? ""]
            if let token { said["token"] = token }
            answer(said)
        }
        guard Self.allowed(status) else { return reply(nil) }
        if let token { return reply(token) }
        asked += 1
        let id = asked
        waiting.append((id, reply))
        UIApplication.shared.registerForRemoteNotifications()
        DispatchQueue.main.asyncAfter(deadline: .now() + wait) { [weak self] in
            guard let self, let at = self.waiting.firstIndex(where: { $0.id == id }) else { return }
            self.waiting.remove(at: at).answer(nil)
        }
    }

    func registered(_ deviceToken: Data) {
        let hex = deviceToken.map { String(format: "%02x", $0) }.joined()
        token = hex
        flush(hex)
    }

    func failed(_ error: Error) {
        // The simulator before Xcode 14, or no network: the page is told there's no token, and says so.
        flush(nil)
    }

    private func flush(_ token: String?) {
        let answers = waiting
        waiting = []
        for waiting in answers { waiting.answer(token) }
    }

    // MARK: Notifications come

    /**
     * One come while he's in front: his page shows it as his own note, and iOS nothing. Only when his page is there
     * to show it, though: loading (just opened, or loaded again after iOS took its process back), or a page that
     * isn't his screen (the sign-in, the card over a server that can't be reached), nothing would, and a timer's or
     * a reminder's notification would be gone for good. Then iOS shows it, as it would with him put away, and keeps
     * it with the others.
     */
    nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification) async -> UNNotificationPresentationOptions {
        let told = Told(notification.request.content)
        return await MainActor.run {
            guard let page = self.page, page.shown, page.pushListened else { return [.banner, .list, .sound] }
            page.tell("jester-push", told)
            return []
        }
    }

    /** One tapped: he's brought up, and his page told which. */
    nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse, withCompletionHandler completionHandler: @escaping () -> Void) {
        let told = Told(response.notification.request.content)
        completionHandler()
        Task { @MainActor in
            if let page = self.page, page.shown { page.tell("jester-push-open", told) } else { self.tapped = told }
        }
    }

    /** His page is shown: one tapped before it was is told now. */
    func pageShown() {
        guard let told = tapped else { return }
        tapped = nil
        page?.tell("jester-push-open", told)
    }
}
