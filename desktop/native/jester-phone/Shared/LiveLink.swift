import Foundation
import Security

/*
 * His server, reached by the app itself rather than through his page (src/main/web-gateway.js /live): for his lock
 * screen's Live Activities, iOS wakes the app with no page open, to hand over an activity's token, and runs their
 * buttons in it. Signed in with his key, as his Mac is: the key his page was given as a cookie, kept in the Keychain
 * when the page loads (LiveActivities.swift keepKey), readable after the phone's first unlock so it works locked.
 *
 * The phone is known to his server by an id made here once. Nothing here is sent anywhere but his server.
 */
final class LiveLink: @unchecked Sendable {
    static let shared = LiveLink()

    private static let phoneKey = "livePhone"
    private static let keychainService = "com.krishchavan.jester.live"
    private static let keychainAccount = "server-key"
    private static let wait: TimeInterval = 15

    /** This phone, to his server: made the first time it's asked for, and kept. */
    var phone: String {
        if let kept = UserDefaults.standard.string(forKey: Self.phoneKey), !kept.isEmpty { return kept }
        let made = "phone-" + UUID().uuidString.lowercased()
        UserDefaults.standard.set(made, forKey: Self.phoneKey)
        return made
    }

    /**
     * His server's address, as the app opens it (JesterPhoneApp.swift Jester): typed in the app, else the one it was
     * built with. Only https, but for one on this device (a test).
     */
    var origin: URL? {
        let typed = UserDefaults.standard.string(forKey: "server")
        let built = Bundle.main.object(forInfoDictionaryKey: "JesterServer") as? String
        var text = (typed ?? built ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty, !text.hasPrefix("$(") else { return nil }
        if !text.contains("://") { text = "https://" + text }
        guard let parts = URLComponents(string: text), let scheme = parts.scheme?.lowercased(), let host = parts.host?.lowercased(), !host.isEmpty else { return nil }
        let local = host == "localhost" || host == "127.0.0.1"
        guard scheme == "https" || (local && scheme == "http") else { return nil }
        var bare = URLComponents()
        bare.scheme = scheme
        bare.host = host
        bare.port = parts.port
        bare.path = "/"
        return bare.url
    }

    // MARK: The key

    /** His key, kept: nil before his page has been signed in to on this phone. */
    func key() -> String? {
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: Self.keychainService,
            kSecAttrAccount as String: Self.keychainAccount,
            kSecReturnData as String: true,
            kSecMatchLimit as String: kSecMatchLimitOne
        ]
        var found: AnyObject?
        guard SecItemCopyMatching(query as CFDictionary, &found) == errSecSuccess, let data = found as? Data else { return nil }
        return String(data: data, encoding: .utf8)
    }

    /** Kept, or kept anew if it changed: readable once the phone's been unlocked after starting up, never backed up. */
    func keep(key: String) {
        guard !key.isEmpty, key != self.key() else { return }
        let match: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: Self.keychainService,
            kSecAttrAccount as String: Self.keychainAccount
        ]
        SecItemDelete(match as CFDictionary)
        var item = match
        item[kSecValueData as String] = Data(key.utf8)
        item[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        SecItemAdd(item as CFDictionary, nil)
    }

    // MARK: Talking to his server

    /**
     * One request to /live: `body` with this phone's id added. His answer as JSON, or nil when there's no server or
     * key yet, or it couldn't be reached.
     */
    @discardableResult
    func post(_ body: [String: Any]) async -> [String: Any]? {
        guard let origin, let key = key(), let url = URL(string: "live", relativeTo: origin) else { return nil }
        var request = URLRequest(url: url, timeoutInterval: Self.wait)
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.setValue("Bearer \(key)", forHTTPHeaderField: "Authorization")
        var sent = body
        sent["phone"] = phone
        guard let data = try? JSONSerialization.data(withJSONObject: sent) else { return nil }
        request.httpBody = data
        do {
            let (answer, _) = try await URLSession.shared.data(for: request)
            return (try? JSONSerialization.jsonObject(with: answer)) as? [String: Any]
        } catch {
            return nil
        }
    }

    /** How a button press went: taken, over already there (its end never reached the phone), or not reached. */
    enum Pressed {
        case taken, over, failed
    }

    /** A button on the lock screen, pressed, told to his server. */
    func button(id: String, action: String, choice: String = "") async -> Pressed {
        var body: [String: Any] = ["op": "button", "id": id, "action": action]
        if !choice.isEmpty { body["choice"] = choice }
        guard let answer = await post(body) else { return .failed }
        if answer["ok"] as? Bool == true { return .taken }
        return answer["over"] as? Bool == true ? .over : .failed
    }
}

/** Bytes as hex, as Apple's tokens are sent on. */
func hexOf(_ data: Data) -> String {
    data.map { String(format: "%02x", $0) }.joined()
}
