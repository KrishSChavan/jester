// The phone's side of config boxes (desktop/src/main/phone-seal.js), as a standalone script, so a box the Mac seals
// in Node can be proven to open with CryptoKit exactly as the iPhone app opens it. Not part of the app target: the
// app's own copy lives with its hands; this is the check the two must keep agreeing with.
//
//   swift seal-interop.swift make
//     → {"seal":"<base64 X9.63 public key, 65 bytes>","privateKey":"<base64 raw private key, 32 bytes>"}
//   swift seal-interop.swift open <privateKey> <phoneId> <block> <kind> <version> <box>
//     → the plaintext on stdout, exit 0; the reason on stderr, exit 1, for a box that doesn't open or check out.
//
// And pairing (the app's side is PairCrypto in Phone/Hands/Sealed.swift, the Mac's desktop/src/main/phone-pair.js):
//   swift seal-interop.swift pair <phoneSeal> <macSign> <phoneNonce> <macNonce>     (all base64)
//     → {"commit":"<base64>","code":<0…999999>,"shown":"123 456"}
//   swift seal-interop.swift make-sign
//     → {"sign":"<base64 X9.63 public signing key, 65 bytes>","privateKey":"<base64 raw private key, 32 bytes>"}
//   swift seal-interop.swift sign <privateKey> <phoneId> <block> <kind> <version> <box>
//     → the box's signature, base64 raw r‖s (64 bytes)
//   swift seal-interop.swift verify <macSign> <sig> <phoneId> <block> <kind> <version> <box>
//     → "signed", exit 0; "not signed" on stderr, exit 1
//
// The format (both sides byte for byte):
//   shared = ECDH(e.private, phonePub), the 32-byte X coordinate
//   key    = HKDF-SHA256(ikm = shared, salt = ePub (65), info = "jester phone keep v1|" + phoneId, 32 bytes)
//   AES-256-GCM, 12-byte nonce, 16-byte tag, AAD = "\(phoneId)|\(block)|\(kind)|\(version)"
//   box    = base64( ePub(65) || nonce(12) || ciphertext || tag(16) )
// then the plaintext must be JSON with v == 1, the frame's block and kind, and SHA-256 hex[0..<16] == version.
//
// Pairing:
//   commit = SHA256(utf8("jester pair commit v1") ‖ PKp ‖ Np)
//   code   = uint32 big-endian(first 4 bytes of SHA256(utf8("jester pair code v1") ‖ PKp ‖ PKm ‖ Np ‖ Nm)) mod 1 000 000
//   sig    = ECDSA-P256-SHA256(PKm private, utf8("jester phone keep v1|<phoneId>|<block>|<kind>|<version>|<box>")), raw r‖s

import CryptoKit
import Foundation

struct Refused: Error { let why: String }

func versionOf(_ plaintext: Data) -> String {
  String(SHA256.hash(data: plaintext).map { String(format: "%02x", $0) }.joined().prefix(16))
}

func openBox(privateKey: Data, phoneId: String, block: String, kind: String, version: String, box: String) throws -> String {
  guard let bytes = Data(base64Encoded: box), bytes.count >= 65 + 12 + 16 else { throw Refused(why: "That isn't a box") }
  let ePub = bytes.prefix(65)
  let nonce = bytes.dropFirst(65).prefix(12)
  let sealed = bytes.dropFirst(65 + 12).dropLast(16)
  let tag = bytes.suffix(16)
  let mine = try P256.KeyAgreement.PrivateKey(rawRepresentation: privateKey)
  let theirs = try P256.KeyAgreement.PublicKey(x963Representation: ePub)
  let shared = try mine.sharedSecretFromKeyAgreement(with: theirs)
  let key = shared.hkdfDerivedSymmetricKey(
    using: SHA256.self, salt: Data(ePub), sharedInfo: Data("jester phone keep v1|\(phoneId)".utf8), outputByteCount: 32)
  let sealedBox = try AES.GCM.SealedBox(nonce: AES.GCM.Nonce(data: nonce), ciphertext: sealed, tag: tag)
  let aad = Data("\(phoneId)|\(block)|\(kind)|\(version)".utf8)
  let plain = try AES.GCM.open(sealedBox, using: key, authenticating: aad)
  guard let said = try? JSONSerialization.jsonObject(with: plain) as? [String: Any] else {
    throw Refused(why: "That box doesn't hold JSON")
  }
  // JSON true also bridges to 1; only the number 1 is version 1.
  guard let v = said["v"] as? NSNumber, CFGetTypeID(v) != CFBooleanGetTypeID(), v == 1 else {
    throw Refused(why: "That box is a kind this phone doesn't know")
  }
  guard said["block"] as? String == block, said["kind"] as? String == kind else {
    throw Refused(why: "That box is for another block")
  }
  guard versionOf(plain) == version else { throw Refused(why: "That box isn't the version it says") }
  guard let text = String(data: plain, encoding: .utf8) else { throw Refused(why: "That box isn't text") }
  return text
}

func pairCommit(phoneKey: Data, nonce: Data) -> Data {
  Data(SHA256.hash(data: Data("jester pair commit v1".utf8) + phoneKey + nonce))
}

func pairCode(phoneKey: Data, macKey: Data, phoneNonce: Data, macNonce: Data) -> Int {
  let digest = Array(SHA256.hash(data: Data("jester pair code v1".utf8) + phoneKey + macKey + phoneNonce + macNonce))
  let first = UInt32(digest[0]) << 24 | UInt32(digest[1]) << 16 | UInt32(digest[2]) << 8 | UInt32(digest[3])
  return Int(first % 1_000_000)
}

func pairShown(_ code: Int) -> String {
  let digits = String(format: "%06d", code)
  return "\(digits.prefix(3)) \(digits.suffix(3))"
}

func keepMessage(_ fields: ArraySlice<String>) -> Data {
  Data((["jester phone keep v1"] + fields).joined(separator: "|").utf8)
}

/** The base64 argument as bytes of the given length; else the script says which and stops. */
func bytes(_ text: String, _ count: Int, _ what: String) -> Data {
  guard let data = Data(base64Encoded: text), data.count == count else {
    FileHandle.standardError.write(Data("\(what) isn't \(count) bytes of base64\n".utf8))
    exit(1)
  }
  return data
}

func printJSON(_ value: [String: Any]) {
  let json = try! JSONSerialization.data(withJSONObject: value, options: [.sortedKeys])
  print(String(data: json, encoding: .utf8)!)
}

let args = Array(CommandLine.arguments.dropFirst())
switch args.first {
case "make":
  let key = P256.KeyAgreement.PrivateKey()
  let made = [
    "seal": key.publicKey.x963Representation.base64EncodedString(),
    "privateKey": key.rawRepresentation.base64EncodedString(),
  ]
  let json = try JSONSerialization.data(withJSONObject: made, options: [.sortedKeys])
  print(String(data: json, encoding: .utf8)!)
case "open" where args.count == 7:
  guard let raw = Data(base64Encoded: args[1]) else {
    FileHandle.standardError.write(Data("That private key isn't base64\n".utf8))
    exit(1)
  }
  do {
    let text = try openBox(
      privateKey: raw, phoneId: args[2], block: args[3], kind: args[4], version: args[5], box: args[6])
    FileHandle.standardOutput.write(Data(text.utf8))
  } catch let refused as Refused {
    FileHandle.standardError.write(Data("\(refused.why)\n".utf8))
    exit(1)
  } catch {
    FileHandle.standardError.write(Data("The box didn't open: \(error)\n".utf8))
    exit(1)
  }
case "pair" where args.count == 5:
  let phoneKey = bytes(args[1], 65, "The phone's key")
  let macKey = bytes(args[2], 65, "The Mac's key")
  let phoneNonce = bytes(args[3], 32, "The phone's nonce")
  let macNonce = bytes(args[4], 32, "The Mac's nonce")
  // Both keys must be P-256 points, as the app takes them (PairCrypto.macKey, the Keychain's seal key).
  guard (try? P256.KeyAgreement.PublicKey(x963Representation: phoneKey)) != nil,
        (try? P256.Signing.PublicKey(x963Representation: macKey)) != nil else {
    FileHandle.standardError.write(Data("A key isn't a P-256 point\n".utf8))
    exit(1)
  }
  let code = pairCode(phoneKey: phoneKey, macKey: macKey, phoneNonce: phoneNonce, macNonce: macNonce)
  printJSON(["commit": pairCommit(phoneKey: phoneKey, nonce: phoneNonce).base64EncodedString(), "code": code, "shown": pairShown(code)])
case "make-sign":
  let key = P256.Signing.PrivateKey()
  printJSON(["sign": key.publicKey.x963Representation.base64EncodedString(), "privateKey": key.rawRepresentation.base64EncodedString()])
case "sign" where args.count == 7:
  do {
    let key = try P256.Signing.PrivateKey(rawRepresentation: bytes(args[1], 32, "The private key"))
    let sig = try key.signature(for: keepMessage(args[2...6]))
    print(sig.rawRepresentation.base64EncodedString())
  } catch {
    FileHandle.standardError.write(Data("Couldn't sign: \(error)\n".utf8))
    exit(1)
  }
case "verify" where args.count == 8:
  // As the app checks a box before it opens it (Sealed.keep, PairCrypto.signed).
  guard let macKey = Data(base64Encoded: args[1]), let raw = Data(base64Encoded: args[2]), raw.count == 64,
        let key = try? P256.Signing.PublicKey(x963Representation: macKey),
        let sig = try? P256.Signing.ECDSASignature(rawRepresentation: raw),
        key.isValidSignature(sig, for: keepMessage(args[3...7])) else {
    FileHandle.standardError.write(Data("not signed\n".utf8))
    exit(1)
  }
  print("signed")
default:
  FileHandle.standardError.write(Data(
    ("usage: swift seal-interop.swift make\n       swift seal-interop.swift open <privateKey> <phoneId> <block> <kind> <version> <box>\n"
      + "       swift seal-interop.swift pair <phoneSeal> <macSign> <phoneNonce> <macNonce>\n       swift seal-interop.swift make-sign\n"
      + "       swift seal-interop.swift sign <privateKey> <phoneId> <block> <kind> <version> <box>\n"
      + "       swift seal-interop.swift verify <macSign> <sig> <phoneId> <block> <kind> <version> <box>\n").utf8))
  exit(2)
}
