// The phone's side of config boxes (desktop/src/main/phone-seal.js), as a standalone script, so a box the Mac seals
// in Node can be proven to open with CryptoKit exactly as the iPhone app opens it. Not part of the app target: the
// app's own copy lives with its hands; this is the check the two must keep agreeing with.
//
//   swift seal-interop.swift make
//     → {"seal":"<base64 X9.63 public key, 65 bytes>","privateKey":"<base64 raw private key, 32 bytes>"}
//   swift seal-interop.swift open <privateKey> <phoneId> <block> <kind> <version> <box>
//     → the plaintext on stdout, exit 0; the reason on stderr, exit 1, for a box that doesn't open or check out.
//
// The format (both sides byte for byte):
//   shared = ECDH(e.private, phonePub), the 32-byte X coordinate
//   key    = HKDF-SHA256(ikm = shared, salt = ePub (65), info = "jester phone keep v1|" + phoneId, 32 bytes)
//   AES-256-GCM, 12-byte nonce, 16-byte tag, AAD = "\(phoneId)|\(block)|\(kind)|\(version)"
//   box    = base64( ePub(65) || nonce(12) || ciphertext || tag(16) )
// then the plaintext must be JSON with v == 1, the frame's block and kind, and SHA-256 hex[0..<16] == version.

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
default:
  FileHandle.standardError.write(Data(
    "usage: swift seal-interop.swift make\n       swift seal-interop.swift open <privateKey> <phoneId> <block> <kind> <version> <box>\n".utf8))
  exit(2)
}
