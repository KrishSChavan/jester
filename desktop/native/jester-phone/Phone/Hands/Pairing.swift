import Foundation
import UIKit

/*
 * Pairing this phone with his Mac, so a server that was taken over can't read a script's settings (the Cync mesh key
 * is control of the user's lights). Without it the Mac seals for whatever phone key the server hands it, and this
 * phone opens any box sealed to its own key: a server could give the Mac its own key, or give this phone boxes it made.
 *
 * Once, the user compares a 6-digit code on both screens, each shown by that device's own native UI, never by the web
 * page (his server writes the page, so the page could show any number it liked). After that:
 *   - the Mac seals only for the phone key it pinned (desktop/src/main/phone-pair.js, phone-hands.js sealBoxes)
 *   - this phone keeps only boxes signed by a Mac key it pinned (Sealed.keep)
 *
 * The messages (his server only carries them; jester/phone-pair, web/shim.js hands them to `jesterPhone.hands.pair`):
 *   ask    server → phone {mac: {id, name}}: the native "Pair this iPhone with <name>?" [Pair] [Not now]
 *            Pair      → Np made (32 random bytes), answered {step: 'start', mac, seal: b64(PKp), commit: b64}
 *            Not now   → remembered a day for that Mac, answered {step: 'later', mac}
 *   mac    server → phone {mac, sign: b64(PKm), nonce: b64(Nm)}: the code shown natively, "Your Mac should show
 *          123 456" [Matches] [Cancel], and answered at once {step: 'reveal', mac, nonce: b64(Np)}
 *            Matches   → PKm pinned for that Mac id (Keychain, next to the seal key); Cancel → nothing pinned
 *   failed server → phone: the Mac couldn't go on after Pair (asleep, busy, refused); said in the app's own words, and
 *          only for a pairing this phone started, so the server can't put up alerts of its own. With the code up, it's
 *          taken down first: the Mac isn't showing it, so Matches would trust a key the Mac never confirmed
 *   done   server → phone {mac, paired}: the Mac's dialog answered. Not paired, with this Mac's code up, the code is
 *          taken down and that's said; paired, nothing changes (the user still compares, and taps Matches here)
 *
 * His server picks the Mac ids and names it asks about, so it could ask again and again under new ids: at most
 * `mostAsks` questions are shown in `askWindow`, whichever Macs they're for.
 *
 * The bytes (PairCrypto, in Sealed.swift so the macOS checks compile it; the Mac's are desktop/src/main/phone-pair.js,
 * both proven against each other by tools/seal-interop.swift):
 *   commit = SHA256(utf8("jester pair commit v1") ‖ PKp ‖ Np)
 *   code   = uint32 big-endian(first 4 bytes of SHA256(utf8("jester pair code v1") ‖ PKp ‖ PKm ‖ Np ‖ Nm)) mod 1 000 000
 *   sig    = ECDSA-P256-SHA256 by PKm over utf8("jester phone keep v1|<phone>|<block>|<kind>|<version>|<box>"), raw r‖s
 * PKp and PKm are 65-byte X9.63 uncompressed P-256 public keys. Why it holds: the phone commits to (PKp, Np) before it
 * sees (PKm, Nm), and reveals Np only after; the Mac sends Nm only once it holds the commit. A server in the middle has
 * to fix one side's inputs before it learns the other's nonce, so a key it swapped in matches the code one time in a
 * million.
 */

/**
 * The phone's side of pairing: his page hands it each jester/phone-pair frame (Browser.swift `hands-pair`) and sends
 * back what this answers. Everything the user sees or taps here is UIKit's own alert over the page.
 */
@MainActor
final class Pairing {
    static let shared = Pairing()

    /** What's shown over: his page's controller (Browser.swift sets it). */
    weak var over: UIViewController?

    /** A pairing Pair was tapped for, waiting for the Mac's half: Np stays here until the code is shown. */
    private struct Started {
        let name: String
        let phoneKey: Data
        let nonce: Data
        let at: Date
    }

    private var started: [String: Started] = [:]
    /** The question on screen now, and the page's answer waiting on it (one at a time). */
    private var asking: (alert: UIAlertController, reply: ([String: Any]?) -> Void)?
    /** The code on screen now, if one is, and the Mac it's for. */
    private weak var codeShown: UIAlertController?
    private var codeFor: String?

    /** A Pair the Mac doesn't answer within this is let go (the Mac's own pairing ends long before). */
    private static let startedFor: TimeInterval = 10 * 60
    /** "Not now" holds this long for that Mac: the user said so (spec: a day). */
    private static let laterFor: TimeInterval = 24 * 60 * 60
    private static let laterKey = "handsPairLater"
    /** At most this many pairing questions in this long, for any Macs (see the top of this file). */
    private static let mostAsks = 3
    private static let askWindow: TimeInterval = 60 * 60
    private static let askedKey = "handsPairAsked"

    // MARK: Frames

    /** A Mac as a frame names it: its id (what his server knows it by) and a name fit to show. */
    private struct Mac {
        let id: String
        let name: String
        var frame: [String: Any] { ["id": id, "name": name] }
    }

    private static func mac(_ given: Any?) -> Mac? {
        guard let given = given as? [String: Any], let id = given["id"] as? String, Sealed.goodMacId(id) else { return nil }
        // Shown in the phone's own alert: one line, no control characters, not so long it pushes the rest off.
        let raw = (given["name"] as? String ?? "").unicodeScalars.filter { !CharacterSet.controlCharacters.contains($0) }
        let name = String(String.UnicodeScalarView(raw)).trimmingCharacters(in: .whitespacesAndNewlines)
        return Mac(id: id, name: name.isEmpty ? "your Mac" : String(name.prefix(60)))
    }

    private static func frame(_ step: String, _ mac: Mac, _ more: [String: Any] = [:]) -> [String: Any] {
        ["type": "jester/phone-pair", "step": step, "mac": mac.frame].merging(more) { _, new in new }
    }

    /**
     * One frame from his server. `reply` is called exactly once, on main: with the frame his page sends back, or nil.
     * For `ask` that's after the user taps; for `mac`, at once (the code stays on screen for the user).
     */
    func handle(_ frame: [String: Any], reply: @escaping ([String: Any]?) -> Void) {
        guard frame["type"] as? String == "jester/phone-pair", let mac = Self.mac(frame["mac"]) else { return reply(nil) }
        switch frame["step"] as? String {
        case "ask": ask(mac, reply: reply)
        case "mac": macAnswered(mac, sign: frame["sign"] as? String ?? "", nonce: frame["nonce"] as? String ?? "", reply: reply)
        case "failed":
            failed(mac)
            reply(nil)
        case "done":
            if frame["paired"] as? Bool == false { notPaired(mac) }
            reply(nil)
        default: reply(nil)
        }
    }

    /** His page went away (another loaded, or WebKit's process ended): a question it waits on is taken down. */
    func pageGone() {
        guard let waiting = asking else { return }
        asking = nil
        waiting.alert.dismiss(animated: false)
        waiting.reply(nil)
    }

    // MARK: Ask

    private func ask(_ mac: Mac, reply: @escaping ([String: Any]?) -> Void) {
        if saidLater(mac.id) { return reply(Self.frame("later", mac)) }
        // One question at a time, and only so many: his server asks again later.
        guard asking == nil, codeShown == nil, mayAsk() else { return reply(nil) }
        guard let phoneKey = Sealed.shared.key()?.publicKey.x963Representation else { return reply(nil) }
        let alert = UIAlertController(
            title: "Pair this iPhone with \(mac.name)?",
            message: "Your Mac will send it the settings your scripts share (lights, projector).",
            preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: "Not now", style: .cancel) { [weak self] _ in
            guard let self, let waiting = self.asking else { return }
            self.asking = nil
            self.later(mac.id)
            waiting.reply(Self.frame("later", mac))
        })
        alert.addAction(UIAlertAction(title: "Pair", style: .default) { [weak self] _ in
            guard let self, let waiting = self.asking else { return }
            self.asking = nil
            guard let nonce = PairCrypto.random(PairCrypto.nonceBytes) else { return waiting.reply(nil) }
            // A newer Pair for the same Mac replaces one still waiting: only the latest Np is ever revealed.
            self.started[mac.id] = Started(name: mac.name, phoneKey: phoneKey, nonce: nonce, at: Date())
            waiting.reply(Self.frame("start", mac, [
                "seal": phoneKey.base64EncodedString(),
                "commit": PairCrypto.commit(phoneKey: phoneKey, nonce: nonce).base64EncodedString(),
            ]))
        })
        alert.preferredAction = alert.actions.last
        guard present(alert) else { return reply(nil) }
        asked()
        asking = (alert, reply)
    }

    /** Whether another question may be shown now (`mostAsks` in `askWindow`). */
    private func mayAsk() -> Bool {
        let now = Date().timeIntervalSince1970
        return Self.asksShown().filter { now - $0 >= 0 && now - $0 < Self.askWindow }.count < Self.mostAsks
    }

    private func asked() {
        let now = Date().timeIntervalSince1970
        UserDefaults.standard.set(Self.asksShown().filter { now - $0 >= 0 && now - $0 < Self.askWindow } + [now], forKey: Self.askedKey)
    }

    private static func asksShown() -> [Double] {
        (UserDefaults.standard.array(forKey: askedKey) as? [Double]) ?? []
    }

    // MARK: The Mac's half, and the code

    private func macAnswered(_ mac: Mac, sign: String, nonce: String, reply: @escaping ([String: Any]?) -> Void) {
        started = started.filter { Date().timeIntervalSince($0.value.at) < Self.startedFor }
        guard let mine = started[mac.id], let macKey = PairCrypto.macKey(sign),
              let macNonce = Data(base64Encoded: nonce), macNonce.count == PairCrypto.nonceBytes else { return reply(nil) }
        // Np is revealed once: a second "mac" for this pairing finds nothing.
        started[mac.id] = nil
        let code = PairCrypto.shown(PairCrypto.code(phoneKey: mine.phoneKey, macKey: macKey, phoneNonce: mine.nonce, macNonce: macNonce))
        let alert = UIAlertController(
            title: "Your Mac should show \(code)",
            message: "Tap Matches only if \(mine.name) shows these same six numbers. Then tap Matches on your Mac too.",
            preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: "Cancel", style: .cancel) { [weak self] _ in self?.codeFor = nil })
        alert.addAction(UIAlertAction(title: "Matches", style: .default) { [weak self] _ in
            self?.codeFor = nil
            // The pin replaces any earlier one for this Mac id: re-pairing is how a changed Mac is trusted again.
            guard Sealed.shared.pin(mac: mac.id, key: macKey, name: mine.name) else { return }
            self?.forgetLater(mac.id)
            UINotificationFeedbackGenerator().notificationOccurred(.success)
            // His server is told this phone now takes that Mac's boxes (PhoneHands state `macs`), and sends them.
            PhoneHands.shared.changed()
        })
        alert.preferredAction = alert.actions.last
        codeShown?.dismiss(animated: false)
        // Np only goes out once the code is on screen: shown nowhere, the user couldn't check it, so nothing's revealed.
        guard present(alert) else { return reply(nil) }
        codeShown = alert
        codeFor = mac.id
        reply(Self.frame("reveal", mac, ["nonce": mine.nonce.base64EncodedString()]))
    }

    /**
     * This Mac's code taken down, if it's up: the Mac isn't showing it (it couldn't take the reveal, or its dialog was
     * answered "Doesn't Match"), so Matches here would trust a key it never confirmed. True if it was up.
     */
    private func takeCodeDown(_ mac: Mac) -> Bool {
        guard let shown = codeShown, codeFor == mac.id else { return false }
        codeShown = nil
        codeFor = nil
        shown.dismiss(animated: false)
        return true
    }

    /** The Mac couldn't take a Pair this phone sent, or its code: let go, and said so (in fixed words, not the server's). */
    private func failed(_ mac: Mac) {
        let name: String
        if takeCodeDown(mac) {
            name = mac.name
        } else {
            guard let mine = started.removeValue(forKey: mac.id), asking == nil, codeShown == nil else { return }
            name = mine.name
        }
        let alert = UIAlertController(
            title: "Couldn’t pair with \(name)",
            message: "Your Mac didn’t answer or was busy. Jester will ask again later.",
            preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: "OK", style: .default) { _ in })
        _ = present(alert)
    }

    /** The Mac's dialog was answered "Doesn't Match" (or not at all) while this phone's code was up. */
    private func notPaired(_ mac: Mac) {
        guard takeCodeDown(mac) else { return }
        let alert = UIAlertController(
            title: "Not paired with \(mac.name)",
            message: "Your Mac didn’t confirm the code, so nothing was paired. Jester will ask again later.",
            preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: "OK", style: .default) { _ in })
        _ = present(alert)
    }

    // MARK: Showing

    /** Shown over whatever is on top of his page now; false if there's nothing to show it over. */
    private func present(_ alert: UIAlertController) -> Bool {
        guard var top = over, top.viewIfLoaded?.window != nil else { return false }
        while let next = top.presentedViewController, !next.isBeingDismissed { top = next }
        top.present(alert, animated: true)
        return true
    }

    // MARK: Not now, remembered

    private func saidLater(_ mac: String) -> Bool {
        guard let at = (UserDefaults.standard.dictionary(forKey: Self.laterKey) as? [String: Double])?[mac] else { return false }
        let since = Date().timeIntervalSince1970 - at
        return since >= 0 && since < Self.laterFor
    }

    private func later(_ mac: String) {
        var said = (UserDefaults.standard.dictionary(forKey: Self.laterKey) as? [String: Double]) ?? [:]
        let now = Date().timeIntervalSince1970
        said = said.filter { now - $0.value < Self.laterFor }
        said[mac] = now
        UserDefaults.standard.set(said, forKey: Self.laterKey)
    }

    private func forgetLater(_ mac: String) {
        var said = (UserDefaults.standard.dictionary(forKey: Self.laterKey) as? [String: Double]) ?? [:]
        guard said.removeValue(forKey: mac) != nil else { return }
        UserDefaults.standard.set(said, forKey: Self.laterKey)
    }
}
