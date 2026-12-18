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
 *   inside            JSON {v: 1, block, kind, files: {name: utf8 text}, at}; version = the first 16 hex of SHA-256 over it
 *
 * phoneId is the page's device id (web/shim.js deviceId, sent in its hello): what his server knows this phone by.
 */

/** The box format alone (CryptoKit, no Keychain): opened by a given key, so tools/roku-logic-check.swift can run it. */
enum SealedBox {
    struct Opened: Equatable {
        let block: String
        let kind: String
        let version: String
        let files: [String: String]
    }

    struct Refused: Error, Equatable, CustomStringConvertible {
        let description: String
        init(_ description: String) { self.description = description }
    }

    static let mostFiles = 4
    static let mostFileBytes = 64 * 1024
    static let mostBoxChars = 600 * 1024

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
        return Opened(block: block, kind: kind, version: version, files: files)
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
    private let lock = NSLock()
    private var made: P256.KeyAgreement.PrivateKey?

    /** A script's settings as kept: its kind, the version opened, and its files. */
    struct Kept {
        let kind: String
        let version: String
        let files: [String: String]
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
                  let kind = kept["kind"] as? String, let version = kept["version"] as? String, let files = kept["files"] as? [String: String]
            else { continue }
            out[block] = Kept(kind: kind, version: version, files: files)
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

    /** A box opened and its files kept for the block. Throws SealedBox.Refused (nothing kept) when it can't be. */
    func keep(box: String, phone: String, block: String, kind: String, version: String) throws -> Bool {
        guard let key = key() else { throw SealedBox.Refused("This phone has no key to open it with.") }
        let opened = try SealedBox.open(box, key: key, phone: phone, block: block, kind: kind, version: version)
        if let old = kept(block), old.version == opened.version, old.kind == opened.kind { return false }
        let row: [String: Any] = ["kind": opened.kind, "version": opened.version, "files": opened.files, "at": Date().timeIntervalSince1970 * 1000]
        guard let data = try? JSONSerialization.data(withJSONObject: row), write(data, Self.blockService, block) else {
            throw SealedBox.Refused("The Keychain wouldn't keep it.")
        }
        return true
    }
}
