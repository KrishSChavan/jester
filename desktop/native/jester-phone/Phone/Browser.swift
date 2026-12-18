import SwiftUI
import UIKit
import WebKit

struct BrowserView: UIViewControllerRepresentable {
    let jester: Jester
    let server: Server

    func makeUIViewController(context: Context) -> BrowserController {
        let controller = BrowserController(jester: jester, server: server)
        jester.browser = controller
        return controller
    }

    func updateUIViewController(_ controller: BrowserController, context: Context) {}
}

/**
 * His server's pages, in WebKit as Safari shows them, with what the app does for them:
 *
 *   the mic      his pages may use it with nothing asked (iOS asks about the app once, ever: the whole point of it)
 *   his voice    plays with no tap first (a browser plays nothing until it's touched: web/shim.js `ready`)
 *   where        page.js, answered by Whereabouts
 *   elsewhere    another site's page opens in Safari (a Google sign-in won't open in an app's WebKit at all)
 *   edge to edge his page is drawn under the status bar, the Dynamic Island and the home indicator, and keeps clear
 *                of them itself (env(safe-area-inset-*), and `jesterPhone.insets` from page.js)
 *   a tap felt   page.js `haptic`, here
 *   notifications  page.js `push`, answered by Notifier
 *   his voice    page.js `voice`, made by VoiceMaker
 *   its hands    page.js `hands`, answered by PhoneHands: the projector and the lights run from here, and the
 *                settings for them; pairing with his Mac (Pairing.swift) asked and shown by the app itself, over the page
 */
final class BrowserController: UIViewController, WKNavigationDelegate, WKUIDelegate, WKScriptMessageHandlerWithReply {
    private let server: Server
    private weak var jester: Jester?
    private var web: WKWebView!
    private let whereabouts = Whereabouts()

    init(jester: Jester, server: Server) {
        self.jester = jester
        self.server = server
        super.init(nibName: nil, bundle: nil)
    }

    required init?(coder: NSCoder) {
        fatalError("Made in code only.")
    }

    override func loadView() {
        let config = WKWebViewConfiguration()
        // Kept between launches: his sign-in (a year's cookie) and the page's own storage (this device's id).
        config.websiteDataStore = .default()
        config.allowsInlineMediaPlayback = true
        config.mediaTypesRequiringUserActionForPlayback = []
        // A page he opens for the user (a search's source, a mail, a briefing's item) comes from his server as
        // jester/open-url, after the tap's gone (web/shim.js window.open): let it through to createWebViewWith,
        // which hands it to Safari. iOS's WebKit blocks a window.open that isn't a tap's own otherwise.
        config.preferences.javaScriptCanOpenWindowsAutomatically = true
        // Safari's own words but "Safari", and the app's name, which the page knows it by (web/shim.js keepsMic).
        let version = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "0"
        config.applicationNameForUserAgent = "Mobile/15E148 JesterPhone/\(version)"
        let content = config.userContentController
        if let file = Bundle.main.url(forResource: "page", withExtension: "js"), let source = try? String(contentsOf: file, encoding: .utf8) {
            // What only the app knows, for page.js to read first: the phone's island and its room at the edges.
            let told = Self.json(["version": version, "island": Self.island(Self.windowInsets.top), "insets": ["top": Self.windowInsets.top, "bottom": Self.windowInsets.bottom], "voice": VoiceMaker.shared.pageState, "keyboard": "own"])
            content.addUserScript(WKUserScript(source: "globalThis.jesterPhoneNative = \(told);\n\(source)", injectionTime: .atDocumentStart, forMainFrameOnly: true, in: .page))
        }
        content.addScriptMessageHandler(Relay(to: self), contentWorld: .page, name: "jester")

        let web = WKWebView(frame: .zero, configuration: config)
        web.navigationDelegate = self
        web.uiDelegate = self
        // No white before his page is drawn, or around it when it's pulled past its edge.
        web.isOpaque = false
        web.backgroundColor = Look.inkUI
        web.scrollView.backgroundColor = Look.inkUI
        web.underPageBackgroundColor = Look.inkUI
        web.allowsLinkPreview = false
        // Edge to edge: his page goes under the status bar and the home indicator, and pads itself; nothing pulls past
        // its edges (his page scrolls inside itself, where it scrolls at all).
        web.scrollView.contentInsetAdjustmentBehavior = .never
        web.scrollView.bounces = false
        // The keyboard is the page's to make room for, from what keyboardMoves tells it, and only the page's: WebKit
        // making room as well (scrolling the page up to the box, shrinking its viewport) came partway through the
        // page's own move and shifted his screen again (the user, 2026-12-15: "glitchy at times"). Unhooked as
        // Capacitor's keyboard plugin does; the page is told so (`keyboard: own`, page.js).
        for name in [UIResponder.keyboardWillChangeFrameNotification, UIResponder.keyboardDidChangeFrameNotification, UIResponder.keyboardWillShowNotification, UIResponder.keyboardDidShowNotification, UIResponder.keyboardWillHideNotification] {
            NotificationCenter.default.removeObserver(web, name: name, object: nil)
        }
        // Safari on the Mac can look inside (Develop › this iPhone), as it can at his website in Safari.
        web.isInspectable = true
        self.web = web
        view = web
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        Notifier.shared.page = self
        // His voice here, fetched, measured or let go: his page tells his server (web/shim.js makes-voice).
        VoiceMaker.shared.onChange = { [weak self] state in self?.tell("jester-voice", detail: state) }
        // What the phone holds changed (a box kept): his page tells his server what it can do now (web/shim.js).
        PhoneHands.shared.onChange = { [weak self] state in self?.tell("jester-hands", detail: state) }
        // Pairing's questions and its code are shown over this page, by the app: never by the page itself.
        Pairing.shared.over = self
        // The keyboard coming or going, told the moment it starts (with how far and how long), so his box rides up
        // with it rather than jumping once it's there (the user, 2026-12-07: the swipe up was "blocky"). The page's
        // visualViewport is only told after.
        NotificationCenter.default.addObserver(self, selector: #selector(keyboardMoves(_:)), name: UIResponder.keyboardWillChangeFrameNotification, object: nil)
        NotificationCenter.default.addObserver(self, selector: #selector(keyboardMoves(_:)), name: UIResponder.keyboardWillHideNotification, object: nil)
        NotificationCenter.default.addObserver(self, selector: #selector(cameBack), name: UIApplication.didBecomeActiveNotification, object: nil)
        micWatch = web.observe(\.microphoneCaptureState, options: [.new]) { [weak self] _, _ in
            DispatchQueue.main.async { self?.unmuteMic() }
        }
        web.load(URLRequest(url: jester?.firstPage ?? server.origin))
    }

    // MARK: The mic, back in front

    private var micWatch: NSKeyValueObservation?

    /**
     * WebKit mutes an app's page's mic as the app's put away, and coming back the page's mic could stay muted: open,
     * sending only silence (the user, 2026-12-07: back from another app he heard nothing, even with the orb tapped).
     * Muted while the app's in front is never what he wants: the page lets go of the mic itself when he isn't listening.
     */
    @objc private func cameBack() {
        unmuteMic()
        // Back in front: his server's told what's on the lock screen here, and says what's over.
        Task { await LiveActivities.shared.hello() }
    }

    private func unmuteMic() {
        guard UIApplication.shared.applicationState == .active, web.microphoneCaptureState == .muted else { return }
        web.setMicrophoneCaptureState(.active, completionHandler: nil)
    }

    /** How much of his page the keyboard will cover, and over how long: `jester-keyboard` on the page's window. */
    @objc private func keyboardMoves(_ note: Notification) {
        guard let info = note.userInfo, let window = view.window else { return }
        let duration = (info[UIResponder.keyboardAnimationDurationUserInfoKey] as? Double) ?? 0.25
        var height: CGFloat = 0
        if note.name != UIResponder.keyboardWillHideNotification, let end = (info[UIResponder.keyboardFrameEndUserInfoKey] as? NSValue)?.cgRectValue {
            let page = web.convert(web.bounds, to: window)
            height = max(0, page.maxY - max(page.minY, end.minY))
        }
        tell("jester-keyboard", detail: ["height": Double(height), "duration": duration])
    }

    /** Whether his page is shown (loaded, not being replaced): what's told to it now reaches it. */
    private(set) var shown = false
    /** Whether the page shown shows a notification come while he's in front (page.js onPush said so): his screen does. */
    private(set) var pushListened = false

    /** His page told of something, as an event on its window: a notification come or tapped (Notifier), its room. */
    func tell(_ event: String, _ told: Told) {
        tell(event, detail: told.detail)
    }

    private func tell(_ event: String, detail: [String: Any]) {
        guard shown else { return }
        web.callAsyncJavaScript("window.dispatchEvent(new CustomEvent(name, { detail }))", arguments: ["name": event, "detail": detail], in: nil, in: .page, completionHandler: nil)
    }

    override func viewSafeAreaInsetsDidChange() {
        super.viewSafeAreaInsetsDidChange()
        tellInsets()
    }

    private func tellInsets() {
        let insets = view.window?.safeAreaInsets ?? view.safeAreaInsets
        tell("jester-phone-insets", detail: ["top": insets.top, "bottom": insets.bottom, "island": Self.island(insets.top)])
    }

    /** The window's room at its edges, before there's a page: what the page is first told. */
    private static var windowInsets: UIEdgeInsets {
        UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.flatMap(\.windows).first?.safeAreaInsets ?? .zero
    }

    /** A portrait iPhone with a Dynamic Island has 59 to 62 points above its page; with a notch, 44 to 50. */
    private static func island(_ top: CGFloat) -> Bool {
        UIDevice.current.userInterfaceIdiom == .phone && top >= 51
    }

    private static func json(_ value: [String: Any]) -> String {
        guard let data = try? JSONSerialization.data(withJSONObject: value), let text = String(data: data, encoding: .utf8) else { return "{}" }
        return text
    }

    // MARK: A tap felt (page.js haptic)

    private func haptic(_ style: String) {
        switch style {
        case "success": UINotificationFeedbackGenerator().notificationOccurred(.success)
        case "warning": UINotificationFeedbackGenerator().notificationOccurred(.warning)
        case "error": UINotificationFeedbackGenerator().notificationOccurred(.error)
        case "selection": UISelectionFeedbackGenerator().selectionChanged()
        case "light": UIImpactFeedbackGenerator(style: .light).impactOccurred()
        case "medium": UIImpactFeedbackGenerator(style: .medium).impactOccurred()
        case "heavy": UIImpactFeedbackGenerator(style: .heavy).impactOccurred()
        case "soft": UIImpactFeedbackGenerator(style: .soft).impactOccurred()
        case "rigid": UIImpactFeedbackGenerator(style: .rigid).impactOccurred()
        default: break
        }
    }

    /** His page again: the one that was showing, or his first. */
    func retry() {
        let showing = web.url.flatMap { server.owns($0) ? $0 : nil }
        web.load(URLRequest(url: showing ?? server.origin))
    }

    // MARK: The mic

    func webView(_ webView: WKWebView, requestMediaCapturePermissionFor origin: WKSecurityOrigin, initiatedByFrame frame: WKFrameInfo, type: WKMediaCaptureType, decisionHandler: @escaping @MainActor (WKPermissionDecision) -> Void) {
        // His pages, and only the mic: anything else is WebKit's to ask about, as it would.
        decisionHandler(type == .microphone && server.owns(origin) && server.owns(frame.securityOrigin) ? .grant : .prompt)
    }

    // MARK: Where the phone is (page.js)

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage, replyHandler: @escaping @MainActor (Any?, String?) -> Void) {
        guard message.frameInfo.isMainFrame, server.owns(message.frameInfo.securityOrigin), let asked = message.body as? [String: Any] else {
            return replyHandler(nil, "Only his pages ask this.")
        }
        switch asked["t"] as? String {
        case "where-state":
            replyHandler(whereabouts.state, nil)
        case "where":
            let high = asked["high"] as? Bool ?? false
            let maximumAge = (asked["maximumAge"] as? NSNumber)?.doubleValue ?? 0
            whereabouts.locate(high: high, maximumAgeMs: maximumAge) { replyHandler($0, nil) }
        case "haptic":
            haptic(asked["style"] as? String ?? "")
            replyHandler(true, nil)
        case "push-state":
            Notifier.shared.state { replyHandler($0, nil) }
        case "push-enable":
            Notifier.shared.enable { replyHandler($0, nil) }
        case "push-listening":
            pushListened = true
            replyHandler(true, nil)
        case "voice-make":
            let speed = (asked["speed"] as? NSNumber)?.doubleValue ?? 1
            VoiceMaker.shared.make(text: asked["text"] as? String ?? "", voice: asked["voice"] as? String ?? "", tight: asked["tight"] as? Bool ?? false, speed: speed) { replyHandler($0, nil) }
        case "voice-warm":
            VoiceMaker.shared.warm(voice: asked["voice"] as? String ?? "")
            replyHandler(true, nil)
        case "hands-state":
            replyHandler(PhoneHands.shared.state(), nil)
        case "hands-do":
            let block = asked["block"] as? String ?? ""
            let kind = asked["kind"] as? String ?? ""
            let args = asked["args"] as? [String] ?? []
            let timeoutMs = (asked["timeoutMs"] as? NSNumber)?.doubleValue ?? 30_000
            Task {
                let did = await PhoneHands.shared.run(block: block, kind: kind, args: args, timeoutMs: timeoutMs)
                replyHandler(did, nil)
            }
        case "hands-keep":
            let block = asked["block"] as? String ?? ""
            let kind = asked["kind"] as? String ?? ""
            let version = asked["version"] as? String ?? ""
            let box = asked["box"] as? String ?? ""
            let phone = asked["phone"] as? String ?? ""
            let mac = asked["mac"] as? String ?? ""
            let sig = asked["sig"] as? String ?? ""
            Task {
                do {
                    replyHandler(try await PhoneHands.shared.keep(block: block, kind: kind, version: version, box: box, phone: phone, mac: mac, sig: sig), nil)
                } catch {
                    replyHandler(nil, String(describing: error))
                }
            }
        case "hands-pair":
            // A jester/phone-pair frame from his server. Answered once the user's tapped (ask), or at once with the
            // code left on screen (mac); never blocking here: the alert's buttons call back on main.
            guard let frame = asked["frame"] as? [String: Any] else { return replyHandler(nil, nil) }
            Pairing.shared.handle(frame) { replyHandler($0, nil) }
        default:
            replyHandler(nil, "Nothing’s answered to that.")
        }
    }

    // MARK: His pages here, anyone else's in Safari

    func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction, decisionHandler: @escaping @MainActor (WKNavigationActionPolicy) -> Void) {
        guard let url = navigationAction.request.url else { return decisionHandler(.cancel) }
        let scheme = url.scheme?.lowercased() ?? ""
        if ["about", "blob", "data", "javascript"].contains(scheme) || server.owns(url) { return decisionHandler(.allow) }
        // A frame inside his page (a map, a video) stays in it.
        if let frame = navigationAction.targetFrame, !frame.isMainFrame, scheme == "http" || scheme == "https" { return decisionHandler(.allow) }
        UIApplication.shared.open(url)
        decisionHandler(.cancel)
    }

    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration, for navigationAction: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        // A new tab: there are none here. His own page opens in place; anyone else's in Safari.
        if let url = navigationAction.request.url {
            if server.owns(url) { webView.load(navigationAction.request) } else if url.scheme != nil { UIApplication.shared.open(url) }
        }
        return nil
    }

    // MARK: When his server can't be reached

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        failed(error)
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        failed(error)
    }

    /** How the page being opened was answered, when that was an error: the card says it once the page is shown. */
    private var answeredWith: String?

    func webView(_ webView: WKWebView, didStartProvisionalNavigation navigation: WKNavigation!) {
        answeredWith = nil
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        shown = true
        tellInsets()
        // What it was told as it opened may be old by now (measured meanwhile).
        tell("jester-voice", detail: VoiceMaker.shared.pageState)
        Notifier.shared.pageShown()
        // Signed in: his key kept for the lock screen's Live Activities, and his server told what's here.
        LiveActivities.shared.pageLoaded(server: server)
    }

    func webView(_ webView: WKWebView, decidePolicyFor navigationResponse: WKNavigationResponse, decisionHandler: @escaping @MainActor (WKNavigationResponsePolicy) -> Void) {
        // Tailscale answers for his server when it's down (502): its page is shown, and the card over it.
        if navigationResponse.isForMainFrame, let answered = navigationResponse.response as? HTTPURLResponse {
            let words = HTTPURLResponse.localizedString(forStatusCode: answered.statusCode)
            answeredWith = answered.statusCode >= 500 ? "It answered \(answered.statusCode) (\(words))." : nil
        }
        decisionHandler(.allow)
    }

    func webView(_ webView: WKWebView, didCommit navigation: WKNavigation!) {
        // The page before is gone now; the new one's told things once it's finished loading, and says itself
        // whether it shows notifications (page.js onPush).
        shown = false
        pushListened = false
        jester?.trouble = answeredWith
        // A pairing question the page before was waiting on has no one to answer now.
        Pairing.shared.pageGone()
    }

    /** WebKit's page process ended (iOS takes it back from an app in the background): his page again. */
    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        // No page is there to show a notification, or be told one, until it's loaded again (didFinish): one come
        // meanwhile is shown as a banner (Notifier), and a load that never ends leaves it so.
        shown = false
        pushListened = false
        Pairing.shared.pageGone()
        retry()
    }

    private func failed(_ error: Error) {
        let failure = error as NSError
        // Left for another page, or for Safari (decidePolicyFor): nothing went wrong.
        if failure.domain == NSURLErrorDomain && failure.code == NSURLErrorCancelled { return }
        if failure.domain == "WebKitErrorDomain" && failure.code == 102 { return }
        jester?.trouble = failure.localizedDescription
    }
}

/** The page's questions to the controller, without the page keeping it alive (WebKit holds its handlers). */
private final class Relay: NSObject, WKScriptMessageHandlerWithReply {
    private weak var to: WKScriptMessageHandlerWithReply?

    init(to: WKScriptMessageHandlerWithReply) {
        self.to = to
    }

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage, replyHandler: @escaping @MainActor (Any?, String?) -> Void) {
        guard let to else { return replyHandler(nil, "Jester’s app has closed this page.") }
        to.userContentController(userContentController, didReceive: message, replyHandler: replyHandler)
    }
}
