import Foundation
import Security
import UIKit

/*
 * The helper (the user's choice, 2026-12-20): iCTRL's XCUITest runner, a separate app on this iPhone that reads the
 * screen and touches it, so Jester can work any app. This app stays an ordinary one: it only talks to the helper, on
 * the phone's own loopback (127.0.0.1:8200), with the client in this folder (Stardive's RunnerClient).
 *
 *   installed  iOS says something opens `ictrl://` (LSApplicationQueriesSchemes lists it), or the helper's been seen
 *              here (answered, called back, paired) and no start has found it gone since: iOS 27 said no for it
 *   running    GET /whoami answers on 127.0.0.1:8200 (it needs no key)
 *   start      with this app in front: `ictrl://start?callback=jester-phone://helper?state=started`, then up to 15 s
 *              for /whoami. The runner opens, starts its server, steps aside and opens the callback, which brings
 *              this app back (JesterPhoneApp's onOpenURL, `opened`). After a phone restart it won't open until the
 *              Developer Disk Image is mounted again (by Jester on the Mac, or iCTRL's own "Mount without a Mac").
 *   paired     the runner's key for "Jester" is in this phone's Keychain (this device only, never backed up)
 *   pair       with this app in front, after the app's own alert saying what to do: RunnerClient.pair, which waits for
 *              the user to long-press the runner's notification and tap Allow (it gives up after 60 s)
 *   stop       2 minutes after the last task ends: `config {stop_server: true}`, over the sealed channel. The runner
 *              replies, stops listening ~1 s later and lets its test end, so the runner process exits and iOS's
 *              "Automation Running" session with it. (`ictrl://stop` wouldn't do: any app can open it, so the runner
 *              only posts a notification asking the user to confirm, and calls back with status=confirm.)
 *              In the background the app is only given a little time once its task's mic has stopped, so there it's
 *              stopped as that time runs out, sooner than 2 minutes, rather than left running until Jester is opened.
 *              One left running by a task this app never finished (iOS ended the app, or it was swiped away, mid-task)
 *              is found as the app starts or comes back in front, and stopped the same way (`idleCheck`).
 */
@MainActor
final class Helper {
    static let shared = Helper()

    /** What alerts are shown over: his page's controller (Browser.swift sets it). */
    weak var over: UIViewController?

    private nonisolated static let port = 8200
    private static let startWait: TimeInterval = 15
    private static let idleFor: TimeInterval = 120
    /** What the runner opens once it's up: it adds `status=ready|failed`. */
    static let callback = "jester-phone://helper?state=started"

    /** How the last start went, as the runner's callback said: "ready", "failed", or nil before it's said. */
    private var startSaid: String?
    private var client: (key: Data, runner: RunnerClient)?

    private init() {
        NotificationCenter.default.addObserver(forName: UIApplication.didEnterBackgroundNotification, object: nil, queue: .main) { _ in
            MainActor.assumeIsolated { Helper.shared.wentAway() }
        }
        NotificationCenter.default.addObserver(forName: UIApplication.didBecomeActiveNotification, object: nil, queue: .main) { _ in
            MainActor.assumeIsolated { Helper.shared.idleCheck() }
        }
    }

    // MARK: Installed and paired

    /**
     * Whether it's installed (on main): his page's told if it changed. iOS's canOpenURL said no for the installed runner
     * on the user's iPhone (iOS 27.0.1, 2026-12-21), so it isn't the only word: the helper seen running, calling back or
     * pairing is kept (`HelperSeen.kept`) until a start finds it gone. Not yet seen and iOS saying no: its loopback is
     * asked, so opening it once from the Home Screen is enough.
     */
    @discardableResult
    func refresh() -> Bool {
        let asked = URL(string: "ictrl://").map { UIApplication.shared.canOpenURL($0) } ?? false
        let now = asked || HelperSeen.kept
        if HelperSeen.shared.set(installed: now) { PhoneHands.shared.changed() }
        if !now {
            Task {
                if await Self.answers() { Helper.shared.seen() }
            }
        }
        return now
    }

    /** The helper shown to be on this iPhone (it answered, called back, or paired): kept, and told if it's news. */
    func seen() {
        guard !HelperSeen.kept else { return }
        HelperSeen.kept = true
        NSLog("phone task: the helper was seen on this iPhone")
        refresh()
    }

    /** {installed, paired} for his page (PhoneHands.state): booleans only. Safe off main. */
    nonisolated static func state() -> [String: Bool] {
        ["installed": HelperSeen.shared.installed, "paired": credentials() != nil]
    }

    // MARK: Running

    private nonisolated static let probe: URLSession = {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.connectionProxyDictionary = [:]
        configuration.urlCache = nil
        configuration.requestCachePolicy = .reloadIgnoringLocalCacheData
        configuration.timeoutIntervalForRequest = 3
        return URLSession(configuration: configuration)
    }()

    /** Whether the runner answers its /whoami (no key needed) on this phone's loopback. */
    nonisolated static func answers(within seconds: TimeInterval = 1.5) async -> Bool {
        guard let url = URL(string: "http://127.0.0.1:\(port)/whoami") else { return false }
        let request = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: seconds)
        guard let answer = try? await probe.data(for: request), (answer.1 as? HTTPURLResponse)?.statusCode == 200 else { return false }
        return (try? JSONSerialization.jsonObject(with: answer.0)) is [String: Any]
    }

    enum Started {
        case running
        case notInFront
        case failed(String)
    }

    /** The runner started, from this app in front, and up to 15 s for it to answer. */
    func start() async -> Started {
        if await Self.answers() {
            seen()
            return .running
        }
        guard UIApplication.shared.applicationState == .active else { return .notInFront }
        guard let url = Self.startURL() else { return .failed("The helper couldn't be asked to start.") }
        startSaid = nil
        NSLog("phone task: starting the helper")
        guard await UIApplication.shared.open(url) else {
            NSLog("phone task: the helper didn't open: not kept as installed")
            HelperSeen.kept = false
            refresh()
            return .failed("The helper app didn't open. Check iCTRLUITests-Runner is still on this iPhone (or put it back with npm run helper on the Mac).")
        }
        let until = Date().addingTimeInterval(Self.startWait)
        while Date() < until {
            // The task that asked is over: not waited for (a cancelled sleep would make this spin).
            if Task.isCancelled { return .failed("The task ended before the helper started.") }
            if await Self.answers(within: 1) {
                NSLog("phone task: the helper is running")
                seen()
                return .running
            }
            if startSaid == "failed" { break }
            try? await Task.sleep(nanoseconds: 500_000_000)
        }
        NSLog("phone task: the helper didn't start (callback said %@)", startSaid ?? "nothing")
        return .failed("The helper didn't start. If it asked for your passcode, enter it, then ask again. If your iPhone restarted, its developer disk image needs mounting again: plug it into your Mac with Jester open, or use Mount without a Mac in the iCTRL app.")
    }

    /** ictrl://start?callback=…, the callback encoded whole as one query value. */
    private static func startURL() -> URL? {
        var allowed = CharacterSet.alphanumerics
        allowed.insert(charactersIn: "-._~")
        guard let value = callback.addingPercentEncoding(withAllowedCharacters: allowed) else { return nil }
        return URL(string: "ictrl://start?callback=\(value)")
    }

    /** A `jester-phone://` link opened: the runner's callback once it's up. Nothing else is done for one. */
    func opened(_ url: URL) {
        guard url.scheme?.lowercased() == "jester-phone", url.host?.lowercased() == "helper" else { return }
        let items = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems ?? []
        let status = items.first { $0.name == "status" }?.value
        startSaid = ["ready", "failed", "confirm"].contains(status ?? "") ? status : "other"
        NSLog("phone task: the helper called back (%@)", startSaid ?? "other")
        seen()
    }

    // MARK: Paired

    enum Paired {
        case paired
        case notInFront
        case refused(String)
    }

    /** A client sealed with the kept key; nil before pairing. One per key: it numbers its calls. */
    func runner() -> RunnerClient? {
        guard let kept = Self.credentials() else {
            client = nil
            return nil
        }
        if let client, client.key == kept.key { return client.runner }
        let made = RunnerClient(credentials: kept)
        client = (kept.key, made)
        return made
    }

    /** A pairing under way: its own task, so one a phone task asked for still finishes if that task ends meanwhile. */
    private var pairing: Task<Paired, Never>?

    /**
     * Paired with the runner, this app in front: the app's alert first (what to do in the runner's notification), then
     * the runner's own question, answered in its notification. Asked again while it's under way: the same pairing.
     */
    func pair() async -> Paired {
        if let pairing { return await pairing.value }
        guard UIApplication.shared.applicationState == .active else { return .notInFront }
        // Not the asking task's child: its end (his server's wait over, the task stopped) mustn't cancel the user's
        // pairing halfway (a cancelled call would fail just as they tap Allow).
        let made = Task { () -> Paired in
            let paired = await Helper.shared.pairNow()
            Helper.shared.pairing = nil
            return paired
        }
        pairing = made
        return await made.value
    }

    private func pairNow() async -> Paired {
        guard UIApplication.shared.applicationState == .active else { return .notInFront }
        guard let yes = await askToPair() else { return .refused("Jester couldn't ask on the iPhone. Open Jester there, then ask again.") }
        guard yes else { return .refused("Pairing with the helper was put off on the iPhone.") }
        NSLog("phone task: pairing with the helper")
        let asking = RunnerClient(credentials: nil)
        do {
            let granted = try await asking.pair(clientName: "Jester")
            guard Self.keep(granted) else { return .refused("The helper's key couldn't be kept on this iPhone.") }
            client = (granted.key, asking)
            NSLog("phone task: paired with the helper")
            seen()
            PhoneHands.shared.changed()
            return .paired
        } catch RunnerError.pairingDenied {
            NSLog("phone task: pairing denied or not answered")
            return .refused("Pairing wasn't allowed in the helper's notification.")
        } catch RunnerError.pairingBusy(let seconds, _) {
            return .refused("The helper is already waiting on another pairing. Try again in \(max(1, seconds)) seconds.")
        } catch {
            NSLog("phone task: pairing failed (%@)", HelperTrouble.kind(of: error))
            return .refused("Pairing with the helper didn't work: \(HelperTrouble.words(for: error))")
        }
    }

    private var asking: CheckedContinuation<Bool?, Never>?

    /** The app's own alert before the runner's: true for Pair, false for Not now, nil if it couldn't be shown. */
    private func askToPair() async -> Bool? {
        guard asking == nil, var top = over, top.viewIfLoaded?.window != nil else { return nil }
        while let next = top.presentedViewController, !next.isBeingDismissed { top = next }
        let alert = UIAlertController(
            title: "Let Jester use the helper?",
            message: "The helper will show a notification asking to pair with “Jester”. Long-press it (or swipe it left and tap View), then tap Allow. Your iPhone may ask for Face ID first.",
            preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: "Not now", style: .cancel) { [weak self] _ in self?.answered(false) })
        alert.addAction(UIAlertAction(title: "Pair", style: .default) { [weak self] _ in self?.answered(true) })
        alert.preferredAction = alert.actions.last
        return await withCheckedContinuation { (answer: CheckedContinuation<Bool?, Never>) in
            asking = answer
            top.present(alert, animated: true)
        }
    }

    private func answered(_ yes: Bool) {
        let waiting = asking
        asking = nil
        waiting?.resume(returning: yes)
    }

    /** The runner no longer knows the kept key (it drops one unused for 30 days): forgotten, so it's paired again. */
    func forget() {
        client = nil
        Self.drop()
        PhoneHands.shared.changed()
        NSLog("phone task: the helper's key was refused; forgotten")
    }

    // MARK: Stopped when idle

    private var stopAt: Date?
    private var stopper: Task<Void, Never>?
    private var hold: UIBackgroundTaskIdentifier = .invalid

    /** A task began: no stop is due. */
    func taskStarted() {
        stopAt = nil
        stopper?.cancel()
        stopper = nil
        letGo()
    }

    /** The last task ended: the runner's stopped 2 minutes from now, unless another begins. */
    func taskEnded() {
        stopAt = Date().addingTimeInterval(Self.idleFor)
        stopper?.cancel()
        stopper = Task { [weak self] in await self?.waitThenStop() }
        if UIApplication.shared.applicationState == .background { keepAwake() }
    }

    private func wentAway() {
        if stopAt != nil { keepAwake() }
    }

    private var checking = false

    /**
     * As the app starts or comes back in front, with no task here and no stop due: a helper that answers was left
     * running by a task this app never finished (iOS ended the app, or it was swiped away, mid-task). It's stopped as
     * after any task: 2 minutes from now, sooner if the app's put away. Only a paired helper can be told to stop.
     */
    func idleCheck() {
        guard !checking, stopAt == nil, PhoneTasks.shared.current == nil, Self.credentials() != nil else { return }
        checking = true
        Task {
            let running = await Self.answers()
            checking = false
            guard running, stopAt == nil, PhoneTasks.shared.current == nil else { return }
            NSLog("phone task: the helper is running with no task here: it's stopped when idle")
            taskEnded()
        }
    }

    private func waitThenStop() async {
        while let at = stopAt, !Task.isCancelled {
            if Date() >= at { break }
            // Put away with no task's mic running, the app is suspended once this runs out: stopped before then.
            if UIApplication.shared.applicationState == .background, UIApplication.shared.backgroundTimeRemaining < 12 { break }
            try? await Task.sleep(nanoseconds: 2_000_000_000)
        }
        guard !Task.isCancelled, stopAt != nil, PhoneTasks.shared.current == nil else { return }
        stopAt = nil
        await stop()
        letGo()
    }

    /** The runner stopped, over the sealed channel. */
    func stop() async {
        guard let runner = runner(), await Self.answers() else { return }
        do {
            _ = try await runner.call("config", ["stop_server": true], timeout: 5)
            NSLog("phone task: the helper was stopped")
        } catch {
            NSLog("phone task: the helper couldn't be stopped (%@)", HelperTrouble.kind(of: error))
        }
    }

    private func keepAwake() {
        guard hold == .invalid else { return }
        hold = UIApplication.shared.beginBackgroundTask(withName: "jester-helper-stop") {
            MainActor.assumeIsolated { Helper.shared.letGo() }
        }
    }

    private func letGo() {
        guard hold != .invalid else { return }
        UIApplication.shared.endBackgroundTask(hold)
        hold = .invalid
    }

    // MARK: The key, in the Keychain

    private nonisolated static let service = "com.krishchavan.jester.helper"
    private nonisolated static let account = "runner"

    nonisolated static func credentials() -> RunnerCredentials? {
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
            kSecReturnData as String: true,
            kSecMatchLimit as String: kSecMatchLimitOne
        ]
        var found: AnyObject?
        guard SecItemCopyMatching(query as CFDictionary, &found) == errSecSuccess, let data = found as? Data else { return nil }
        return try? JSONDecoder().decode(RunnerCredentials.self, from: data)
    }

    /** Kept on this device only, readable once it's been unlocked after starting up, never backed up or synced. */
    private static func keep(_ credentials: RunnerCredentials) -> Bool {
        guard let data = try? JSONEncoder().encode(credentials) else { return false }
        drop()
        let item: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
            kSecValueData as String: data,
            kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        ]
        return SecItemAdd(item as CFDictionary, nil) == errSecSuccess
    }

    private static func drop() {
        let match: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account
        ]
        SecItemDelete(match as CFDictionary)
    }
}

/** Whether the helper's installed, as last asked of iOS on main: read from anywhere (PhoneHands.state). */
final class HelperSeen: @unchecked Sendable {
    static let shared = HelperSeen()
    private let lock = NSLock()
    private var seen = false

    private static let keptKey = "helperSeenInstalled"
    /** The helper seen on this iPhone (answered, called back, paired), kept across launches until a start finds it gone. */
    static var kept: Bool {
        get { UserDefaults.standard.bool(forKey: keptKey) }
        set { UserDefaults.standard.set(newValue, forKey: keptKey) }
    }

    var installed: Bool { lock.withLock { seen } }

    /** Whether it changed. */
    func set(installed: Bool) -> Bool {
        lock.withLock {
            defer { seen = installed }
            return seen != installed
        }
    }
}

/** What went wrong with the helper, as a Result's `helper` and its words. */
enum HelperTrouble {
    /** A kind for the log: never the runner's words, which may quote the screen. */
    static func kind(of error: Error) -> String {
        switch error as? RunnerError {
        case .notPaired: return "not-paired"
        case .pairingDenied: return "pairing-denied"
        case .pairingBusy: return "pairing-busy"
        case .unauthorized(let code, _): return "unauthorized-\(code.isEmpty ? "?" : code)"
        case .unreachable: return "unreachable"
        case .rpc(let code, _): return "rpc-\(code)"
        case .timeout: return "timeout"
        case .rejected(let status, _, _): return "rejected-\(status)"
        case .invalidResponse: return "invalid-response"
        case .phoneLocked: return "locked"
        case .unknownElement: return "unknown-element"
        case .notAPhoneAction: return "not-a-phone-action"
        case nil: return error is CancellationError ? "cancelled" : "other"
        }
    }

    /** The error in plain words, for his server (not the log). */
    static func words(for error: Error) -> String {
        switch error as? RunnerError {
        case .unreachable: return "the helper isn't answering."
        case .timeout: return "the helper didn't answer in time."
        case .rpc(_, let message): return String(message.prefix(300))
        case .some(let known): return String((known.errorDescription ?? "the helper failed.").prefix(300))
        case nil: return String(error.localizedDescription.prefix(300))
        }
    }
}
