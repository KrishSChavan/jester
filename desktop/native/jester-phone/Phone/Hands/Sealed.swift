import CryptoKit
import Foundation
import Security

/*
 * A script's settings, sent from the Mac to this phone so only this phone can read them (the user, 2026-12-18:
 * "never readable by the server"). His server holds and passes on only the sealed box; the Mac seals it to this
 * phone's public key, and the private key never leaves this phone's Keychain.
 *
 * The box (both sides must match byte for byte; the Mac's side is in desktop/src/main):
 *   the phone's key   P-256 key agreement, made once here, kept in the Keychain (after first unlock, this device only)
 *   the Mac           an ephemeral P-256 key pair e; shared = ECDH(e, phone) (the 32-byte X coordinate)
 *   key               HKDF-SHA256(shared, salt = e's public key (65 bytes, X9.63), info = "jester phone keep v1|<phoneId>"), 32 bytes
 *   sealed            AES-256-GCM, 12-byte nonce, 16-byte tag, AAD = "<phoneId>|<block>|<kind>|<version>"
 *   box               base64(ePub (65) || nonce (12) || ciphertext || tag (16))
 *   inside            JSON {v: 1, block, kind, files: {name: utf8 text}, at, manifest?}; version = the first 16 hex of SHA-256 over it
 *
 * `manifest` (the block's checked jester.json, as the Mac's scripts.js holds it) came later: signed with the rest, so his
 * server can't change what a phrase does, and the version changes when it does. With it the phone can match the
 * script's phrases itself when his server is down (Phone/Offline), and Siri and Control Center can name its controls.
 * A box without one (an older Mac) still opens; its block just has no manifest here.
 *
 * phoneId is the page's device id (web/shim.js deviceId, sent in its hello): what his server knows this phone by.
 *
 * Signed (Pairing.swift): every box also carries the id of the Mac that sealed it and that Mac's signature over the
 * box and its frame. A box is kept only when the signature is good for the Mac key pinned when the user paired this
 * phone with that Mac, so his server can't hand this phone settings it made up (or the box of another Mac it claims
 * to be). Boxes kept before pairing existed carry no Mac and count as not held: they come again, signed, once paired.
 *
 * Never older: the signature has no counter, so a box this Mac really signed stays good, and his server could hand
 * one back later to put old settings in place of new (an old Roku address, a mesh key from before a reset). Inside,
 * `at` is when the block's files last changed (the Mac's, so it only goes forward), and a box whose `at` is before the
 * one held is refused. (A block whose files go back in time, an older copy put back with its date kept, comes again
 * once one of them is saved.)
 */

/** The box format alone (CryptoKit, no Keychain): opened by a given key, so tools/roku-logic-check.swift can run it. */
enum SealedBox {
    struct Opened: Equatable {
        let block: String
        let kind: String
        let version: String
        let files: [String: String]
        /** When its files last changed on the Mac (ms since 1970, the plaintext's `at`); 0 if it didn't say. */
        var at: Double = 0
        /** The block's manifest, as JSON (an object), if the box carried one. */
        var manifest: Data?
    }

    struct Refused: Error, Equatable, CustomStringConvertible {
        let description: String
        init(_ description: String) { self.description = description }
    }

    static let mostFiles = 4
    static let mostFileBytes = 64 * 1024
    static let mostBoxChars = 600 * 1024
    /** A manifest bigger than this is left out (the user's two real ones are 15 KB together). */
    static let mostManifestBytes = 128 * 1024

    /** The version of what's inside: the first 16 hex characters of SHA-256 over the plaintext as sent. */
    static func version(of plaintext: Data) -> String {
        String(SHA256.hash(data: plaintext).map { String(format: "%02x", $0) }.joined().prefix(16))
    }

    static func info(phone: String) -> Data { Data("jester phone keep v1|\(phone)".utf8) }
    static func aad(phone: String, block: String, kind: String, version: String) -> Data { Data("\(phone)|\(block)|\(kind)|\(version)".utf8) }

    /** A file name a box may carry: plain, in the script's own folder (manifest `share`). */
    static func goodName(_ name: String) -> Bool {
        !name.isEmpty && name.count <= 100 && !name.contains("/") && !name.contains("\\") && !name.hasPrefix(".") && !name.contains("..")
    }

    /** The box opened and checked against everything its frame says it is; else why not. */
    static func open(_ box: String, key: P256.KeyAgreement.PrivateKey, phone: String, block: String, kind: String, version: String) throws -> Opened {
        guard box.count <= mostBoxChars, let bytes = Data(base64Encoded: box), bytes.count >= 65 + 12 + 16 else { throw Refused("The box isn't one.") }
        let ePub = bytes.prefix(65)
        let nonce = bytes.dropFirst(65).prefix(12)
        let sealed = bytes.dropFirst(65 + 12)
        let plaintext: Data
        do {
            let theirs = try P256.KeyAgreement.PublicKey(x963Representation: ePub)
            let shared = try key.sharedSecretFromKeyAgreement(with: theirs)
            let symmetric = shared.hkdfDerivedSymmetricKey(using: SHA256.self, salt: Data(ePub), sharedInfo: info(phone: phone), outputByteCount: 32)
            let gcm = try AES.GCM.SealedBox(nonce: AES.GCM.Nonce(data: nonce), ciphertext: sealed.dropLast(16), tag: sealed.suffix(16))
            plaintext = try AES.GCM.open(gcm, using: symmetric, authenticating: aad(phone: phone, block: block, kind: kind, version: version))
        } catch {
            throw Refused("The box wasn't sealed for this phone, or was changed on the way.")
        }
        guard let inside = (try? JSONSerialization.jsonObject(with: plaintext)) as? [String: Any] else { throw Refused("What's inside isn't JSON.") }
        guard let v = inside["v"] as? NSNumber, CFGetTypeID(v) != CFBooleanGetTypeID(), v.doubleValue == 1 else { throw Refused("It's a box of another kind (v isn't 1).") }
        guard inside["block"] as? String == block, inside["kind"] as? String == kind else { throw Refused("The box is for another script.") }
        guard Self.version(of: plaintext) == version else { throw Refused("The box's version doesn't match what's inside.") }
        guard let raw = inside["files"] as? [String: Any], raw.count <= mostFiles else { throw Refused("The box's files aren't a list of up to \(mostFiles).") }
        var files: [String: String] = [:]
        for (name, text) in raw {
            guard goodName(name), let text = text as? String, text.utf8.count <= mostFileBytes else { throw Refused("The box carries a file it may not: \(name).") }
            files[name] = text
        }
        let at = (inside["at"] as? NSNumber).flatMap { CFGetTypeID($0) == CFBooleanGetTypeID() ? nil : $0.doubleValue } ?? 0
        return Opened(block: block, kind: kind, version: version, files: files, at: at.isFinite ? at : 0, manifest: manifest(inside["manifest"]))
    }

    /**
     * The box's manifest as JSON, if it carried an object of a fit size. Anything else is left out rather than refused:
     * the settings still run his steps, and a manifest is only for matching phrases here.
     */
    static func manifest(_ given: Any?) -> Data? {
        guard let object = given as? [String: Any], JSONSerialization.isValidJSONObject(object),
              let data = try? JSONSerialization.data(withJSONObject: object), data.count <= mostManifestBytes else { return nil }
        return data
    }

    /** Whether a box made at `at` is older than the settings held, made at `held`: then it's refused (see the top). */
    static func older(_ at: Double, than held: Double) -> Bool {
        at < held
    }
}

/**
 * Pairing's bytes alone (Pairing.swift says why and how): CryptoKit and the system's random source only, no Keychain or
 * UI, so the macOS checks (tools/roku-logic-check.swift's build line) compile with this file as it is.
 */
enum PairCrypto {
    static let commitLabel = Data("jester pair commit v1".utf8)
    static let codeLabel = Data("jester pair code v1".utf8)
    static let keyBytes = 65
    static let nonceBytes = 32

    /** SHA256("jester pair commit v1" ‖ PKp ‖ Np): what the phone is bound to before it sees the Mac's half. */
    static func commit(phoneKey: Data, nonce: Data) -> Data {
        Data(SHA256.hash(data: commitLabel + phoneKey + nonce))
    }

    /** The six digits both screens show, as a number under 1 000 000. */
    static func code(phoneKey: Data, macKey: Data, phoneNonce: Data, macNonce: Data) -> Int {
        let digest = Array(SHA256.hash(data: codeLabel + phoneKey + macKey + phoneNonce + macNonce))
        let first = UInt32(digest[0]) << 24 | UInt32(digest[1]) << 16 | UInt32(digest[2]) << 8 | UInt32(digest[3])
        return Int(first % 1_000_000)
    }

    /** The code as read aloud off a screen: "123 456" (zero-padded, as the Mac shows it). */
    static func shown(_ code: Int) -> String {
        let digits = String(format: "%06d", code)
        return "\(digits.prefix(3)) \(digits.suffix(3))"
    }

    /** What the Mac signs for each box: the box and everything its frame says it is. */
    static func keepMessage(phone: String, block: String, kind: String, version: String, box: String) -> Data {
        Data("jester phone keep v1|\(phone)|\(block)|\(kind)|\(version)|\(box)".utf8)
    }

    /** A Mac's signing key from its base64, if it is one: 65 bytes, a point on P-256. */
    static func macKey(_ base64: String) -> Data? {
        guard let bytes = Data(base64Encoded: base64), bytes.count == keyBytes, bytes.first == 0x04,
              (try? P256.Signing.PublicKey(x963Representation: bytes)) != nil else { return nil }
        return bytes
    }

    /** Whether `sig` (base64 raw r‖s, 64 bytes) is the Mac key's signature over `message`. */
    static func signed(_ sig: String, by macKey: Data, over message: Data) -> Bool {
        guard let raw = Data(base64Encoded: sig), raw.count == 64,
              let key = try? P256.Signing.PublicKey(x963Representation: macKey),
              let signature = try? P256.Signing.ECDSASignature(rawRepresentation: raw) else { return false }
        return key.isValidSignature(signature, for: message)
    }

    /** `count` bytes from the system's random source; nil only if it won't give them. */
    static func random(_ count: Int) -> Data? {
        var bytes = [UInt8](repeating: 0, count: count)
        guard SecRandomCopyBytes(kSecRandomDefault, count, &bytes) == errSecSuccess else { return nil }
        return Data(bytes)
    }
}

/**
 * This phone's sealing key and the scripts' settings opened from boxes, all in the Keychain: readable once the phone's
 * been unlocked after starting up (so a step can run while it's locked), never backed up or moved to another phone.
 */
final class Sealed: @unchecked Sendable {
    static let shared = Sealed()

    private static let keyService = "com.krishchavan.jester.hands"
    private static let keyAccount = "seal-key"
    private static let blockService = "com.krishchavan.jester.hands.blocks"
    /** The Macs this phone is paired with: Mac id → their signing key (Pairing.swift), next to the seal key. */
    private static let macService = "com.krishchavan.jester.hands.macs"
    private let lock = NSLock()
    private var made: P256.KeyAgreement.PrivateKey?

    /** A script's settings as kept: its kind, the version opened, and its files. */
    struct Kept {
        let kind: String
        let version: String
        let files: [String: String]
        /** The paired Mac that signed it. */
        let mac: String
        /** When its files last changed on that Mac (the box's `at`): an older box isn't taken in its place. */
        var sealedAt: Double = 0
        /** The block's checked manifest (its controls, phrases, askFirst), when the box carried one. */
        var manifest: [String: Any]?
    }

    /** A Mac this phone is paired with: its signing key (65 bytes, X9.63) and the name it showed. */
    struct PinnedMac {
        let key: Data
        let name: String
        let at: Double
    }

    /** A Mac id as his server sends it (its device id): plain, so it's also fit as a Keychain account. */
    static func goodMacId(_ id: String) -> Bool {
        id.range(of: #"^[A-Za-z0-9_-]{8,64}$"#, options: .regularExpression) != nil
    }

    private func item(_ service: String, _ account: String?) -> [String: Any] {
        var query: [String: Any] = [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service]
        if let account { query[kSecAttrAccount as String] = account }
        return query
    }

    private func write(_ data: Data, _ service: String, _ account: String) -> Bool {
        let match = item(service, account)
        SecItemDelete(match as CFDictionary)
        var add = match
        add[kSecValueData as String] = data
        add[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        return SecItemAdd(add as CFDictionary, nil) == errSecSuccess
    }

    private func read(_ service: String, _ account: String) -> Data? {
        var query = item(service, account)
        query[kSecReturnData as String] = true
        query[kSecMatchLimit as String] = kSecMatchLimitOne
        var found: AnyObject?
        guard SecItemCopyMatching(query as CFDictionary, &found) == errSecSuccess else { return nil }
        return found as? Data
    }

    /** The phone's private key: the one kept, else made now and kept. nil only if the Keychain won't keep one. */
    func key() -> P256.KeyAgreement.PrivateKey? {
        lock.lock()
        defer { lock.unlock() }
        if let made { return made }
        if let raw = read(Self.keyService, Self.keyAccount), let kept = try? P256.KeyAgreement.PrivateKey(rawRepresentation: raw) {
            made = kept
            return kept
        }
        let fresh = P256.KeyAgreement.PrivateKey()
        guard write(fresh.rawRepresentation, Self.keyService, Self.keyAccount) else { return nil }
        made = fresh
        return fresh
    }

    /** The public key his Mac seals to: X9.63 uncompressed (65 bytes), base64. "" when there's no key. */
    var publicKey: String {
        key()?.publicKey.x963Representation.base64EncodedString() ?? ""
    }

    /** Every script whose settings this phone holds. */
    func all() -> [String: Kept] {
        var query = item(Self.blockService, nil)
        query[kSecReturnData as String] = true
        query[kSecReturnAttributes as String] = true
        query[kSecMatchLimit as String] = kSecMatchLimitAll
        var found: AnyObject?
        guard SecItemCopyMatching(query as CFDictionary, &found) == errSecSuccess, let rows = found as? [[String: Any]] else { return [:] }
        var out: [String: Kept] = [:]
        for row in rows {
            guard let block = row[kSecAttrAccount as String] as? String, let data = row[kSecValueData as String] as? Data,
                  let kept = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
                  let kind = kept["kind"] as? String, let version = kept["version"] as? String, let files = kept["files"] as? [String: String],
                  // Kept before boxes were signed: not held, so his server sends it again once this phone is paired.
                  let mac = kept["mac"] as? String, !mac.isEmpty
            else { continue }
            out[block] = Kept(kind: kind, version: version, files: files, mac: mac, sealedAt: (kept["sealedAt"] as? NSNumber)?.doubleValue ?? 0,
                              manifest: kept["manifest"] as? [String: Any])
        }
        return out
    }

    /** {block: version} of what's held: jester/phone-hands `held`. */
    func held() -> [String: String] {
        all().mapValues(\.version)
    }

    func kept(_ block: String) -> Kept? {
        all()[block]
    }

    /**
     * A box opened and its files kept for the block, if a Mac this phone is paired with signed it. Throws
     * SealedBox.Refused (nothing kept) when it can't be.
     */
    func keep(box: String, phone: String, block: String, kind: String, version: String, mac: String, sig: String) throws -> Bool {
        guard !mac.isEmpty, !sig.isEmpty else { throw SealedBox.Refused("The box isn't signed by a Mac (pair this iPhone with your Mac first).") }
        guard Self.goodMacId(mac), let pinned = pinned(mac) else { throw SealedBox.Refused("This iPhone isn't paired with that Mac yet.") }
        guard PairCrypto.signed(sig, by: pinned.key, over: PairCrypto.keepMessage(phone: phone, block: block, kind: kind, version: version, box: box)) else {
            throw SealedBox.Refused("The box isn't signed by the Mac this iPhone is paired with.")
        }
        guard let key = key() else { throw SealedBox.Refused("This phone has no key to open it with.") }
        let opened = try SealedBox.open(box, key: key, phone: phone, block: block, kind: kind, version: version)
        let old = kept(block)
        if let old, old.version == opened.version, old.kind == opened.kind, old.mac == mac { return false }
        if let old, SealedBox.older(opened.at, than: old.sealedAt) {
            throw SealedBox.Refused("The box is older than the settings this iPhone has (sent again, or out of order).")
        }
        var row: [String: Any] = ["kind": opened.kind, "version": opened.version, "files": opened.files, "mac": mac,
                                  "sealedAt": opened.at, "at": Date().timeIntervalSince1970 * 1000]
        if let manifest = opened.manifest.flatMap({ (try? JSONSerialization.jsonObject(with: $0)) as? [String: Any] }) { row["manifest"] = manifest }
        guard let data = try? JSONSerialization.data(withJSONObject: row), write(data, Self.blockService, block) else {
            throw SealedBox.Refused("The Keychain wouldn't keep it.")
        }
        return true
    }

    // MARK: Paired Macs

    /** The ids of the Macs this phone is paired with (PhoneHands' state: his server sends only their boxes). */
    func pinnedMacs() -> [String] {
        var query = item(Self.macService, nil)
        query[kSecReturnAttributes as String] = true
        query[kSecMatchLimit as String] = kSecMatchLimitAll
        var found: AnyObject?
        guard SecItemCopyMatching(query as CFDictionary, &found) == errSecSuccess, let rows = found as? [[String: Any]] else { return [] }
        return rows.compactMap { $0[kSecAttrAccount as String] as? String }.filter { Self.goodMacId($0) && pinned($0) != nil }
    }

    /** The Mac paired under this id, if it is. */
    func pinned(_ mac: String) -> PinnedMac? {
        guard Self.goodMacId(mac), let data = read(Self.macService, mac),
              let row = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
              let key = (row["key"] as? String).flatMap(PairCrypto.macKey) else { return nil }
        return PinnedMac(key: key, name: row["name"] as? String ?? "", at: (row["at"] as? NSNumber)?.doubleValue ?? 0)
    }

    /** The user tapped Matches: this Mac's key trusted for its id, replacing any before. */
    func pin(mac: String, key: Data, name: String) -> Bool {
        guard Self.goodMacId(mac), PairCrypto.macKey(key.base64EncodedString()) != nil else { return false }
        let row: [String: Any] = ["key": key.base64EncodedString(), "name": name, "at": Date().timeIntervalSince1970 * 1000]
        guard let data = try? JSONSerialization.data(withJSONObject: row) else { return false }
        return write(data, Self.macService, mac)
    }

    /** A Mac forgotten: its boxes are no longer taken until it's paired again. Kept settings stay until replaced. */
    func forget(mac: String) {
        SecItemDelete(item(Self.macService, mac) as CFDictionary)
    }
}
