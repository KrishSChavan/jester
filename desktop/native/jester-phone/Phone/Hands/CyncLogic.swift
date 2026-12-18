import CommonCrypto
import Foundation

/*
 * The user's Cync lights program (~/bluetooth lights/lights.py), the parts that are only thinking: no CoreBluetooth,
 * no UIKit. The phone's lights.py (CyncPhone.swift) stands on these, and tools/cync-logic-check.swift runs them with
 * plain `swiftc`, against vectors lights.py itself wrote (tools/cync-vectors.py), so what the phone says can be checked
 * against what the Mac says without an iPhone, bulbs, or the user's own setup.
 *
 * Everything here mirrors a Python function by name (in the comment above it), with its wording kept word for word:
 * his server turns the program's exit code, stdout and stderr into what he says (the manifest's `done` templates and
 * `status --json`), so the phone has to answer as the Mac's lights.py would, or he'd say it differently depending on
 * which one ran it. The one thing worded for the phone on purpose: Bluetooth being off or not allowed (CyncDevice).
 *
 * The radio itself is a protocol (CyncRadio): CyncPhone.swift speaks it with CoreBluetooth, the check with made-up
 * bulbs that answer with the real Telink crypto. So the whole command (find the bulbs, log in to the nearest, send,
 * wait for the bulbs to confirm) is this file's, and runs the same in both.
 */

// MARK: Constants (lights.py's, same names)

enum Cync {
    static let statusChar = "00010203-0405-0607-0809-0A0B0C0D1911"
    static let commandChar = "00010203-0405-0607-0809-0A0B0C0D1912"
    static let loginChar = "00010203-0405-0607-0809-0A0B0C0D1914"
    static let vendorID = 0x0211
    static let opPower = 0xD0, opBrightness = 0xD2, opColor = 0xE2, opStatus = 0xDC
    static let broadcast = 0xFFFF

    // Device-type capabilities, from the Cync app's tables (lights.py _ONOFF_ONLY, _DIMMABLE, _WHITE_TEMP, _RGB).
    static let onOffOnly: Set<Int> = [38, 39, 40, 51, 52, 53, 54, 57, 58, 59, 61, 62, 63, 64, 65, 66, 67, 68, 172]
    static let dimmable: Set<Int> = Set([1] + Array(5..<12) + [13, 14, 15] + Array(17..<38) + [47, 48, 49, 55, 56, 80, 81, 82, 83, 85]
        + Array(128..<157) + Array(158..<167) + [169, 170, 171])
    static let whiteTemp: Set<Int> = Set([5, 6, 7, 8, 10, 11, 14, 15, 19, 20, 21, 22, 23, 25, 26] + Array(28..<36) + [47, 80, 82, 83, 85]
        + Array(129..<134) + Array(135..<148) + Array(153..<157) + Array(158..<167) + [169, 170, 171])
    static let rgb: Set<Int> = Set([6, 7, 8, 21, 22, 23] + Array(30..<36) + [47, 131, 132, 133] + Array(137..<144) + [146, 147]
        + Array(153..<157) + Array(158..<167) + [169, 170, 171])
    static let knownTypes = onOffOnly.union(dimmable)

    /** COLORS, in lights.py's order (color_name's ties go to the first). */
    static let colors: [(String, [Int])] = [("red", [255, 0, 0]), ("orange", [255, 110, 0]), ("yellow", [255, 210, 0]),
                                            ("green", [0, 255, 0]), ("cyan", [0, 255, 255]), ("blue", [0, 0, 255]),
                                            ("purple", [140, 0, 255]), ("magenta", [255, 0, 255]), ("pink", [255, 60, 150])]
}

/** lights.py's timing constants, plus the waits it writes inline; the check passes a shorter scan where lights.py's was patched. */
struct CyncTiming: Sendable {
    var scanTimeout = 8.0      // SCAN_TIMEOUT: give up looking for bulbs after this long
    var scanGrace = 0.5        // SCAN_GRACE: after hearing the first bulb, listen this much longer for a closer one
    var sendGap = 0.08         // SEND_GAP: pause between commands so the mesh can relay each one
    var confirmTimeout = 1.5   // CONFIRM_TIMEOUT: how long to wait for bulbs to report their new state
    var lookingHint = 2.5      // find_bulbs: "Looking for your bulbs..." when nothing's heard by then
    var connectTimeout = 15.0  // BleakClient(timeout=15.0)
    var loginPoll = 0.1        // _login: the bulb takes a moment to answer, asked 10 times
    var firstReport = 1.5      // _login: the first report shows whether we have the right MAC bytes
}

// MARK: Python's ways with strings

enum CyncPy {
    /** str.isspace: Unicode's white space, and the four separators Python also splits on. */
    static func isSpace(_ scalar: Unicode.Scalar) -> Bool {
        scalar.properties.isWhitespace || (0x1C...0x1F).contains(scalar.value)
    }

    static func string(_ scalars: some Sequence<Unicode.Scalar>) -> String {
        var view = String.UnicodeScalarView()
        view.append(contentsOf: scalars)
        return String(view)
    }

    /** str.strip(). */
    static func strip(_ text: String) -> String {
        let scalars = Array(text.unicodeScalars)
        guard let first = scalars.firstIndex(where: { !isSpace($0) }), let last = scalars.lastIndex(where: { !isSpace($0) }) else { return "" }
        return string(scalars[first...last])
    }

    /** str.lower() / str.upper() (full case mapping, as Python's). */
    static func lower(_ text: String) -> String { text.lowercased() }
    static func upper(_ text: String) -> String { text.uppercased() }

    /** `needle in haystack`, by code point as Python compares. */
    static func contains(_ haystack: String, _ needle: String) -> Bool {
        let h = Array(haystack.unicodeScalars), n = Array(needle.unicodeScalars)
        if n.isEmpty { return true }
        if n.count > h.count { return false }
        for start in 0...(h.count - n.count) where h[start] == n[0] {
            if Array(h[start..<(start + n.count)]) == n { return true }
        }
        return false
    }

    /** `a == b` as Python compares strings: code point by code point (no Unicode equivalence). */
    static func same(_ a: String, _ b: String) -> Bool {
        a.unicodeScalars.elementsEqual(b.unicodeScalars)
    }

    /** len(text): code points. */
    static func count(_ text: String) -> Int { text.unicodeScalars.count }

    /** f"{text:<{width}}". */
    static func padded(_ text: String, _ width: Int) -> String {
        text + String(repeating: " ", count: max(0, width - count(text)))
    }

    /** text[0].upper() + text[1:]. */
    static func upperFirst(_ text: String) -> String {
        guard let first = text.unicodeScalars.first else { return text }
        return upper(String(first)) + string(text.unicodeScalars.dropFirst())
    }

    /** Python's `a < b` for strings: code point by code point. */
    static func less(_ a: String, _ b: String) -> Bool {
        var x = a.unicodeScalars.makeIterator(), y = b.unicodeScalars.makeIterator()
        while true {
            switch (x.next(), y.next()) {
            case (nil, nil): return false
            case (nil, _): return true
            case (_, nil): return false
            case let (p?, q?): if p != q { return p.value < q.value }
            }
        }
    }

    /** A Unicode decimal digit's value (what Python's int() and \d take), or nil. */
    static func decimal(_ scalar: Unicode.Scalar) -> Int? {
        guard scalar.properties.numericType == .decimal, let value = scalar.properties.numericValue else { return nil }
        return Int(value)
    }

    /** str.isprintable for one character (repr escapes the rest). */
    static func printable(_ scalar: Unicode.Scalar) -> Bool {
        if scalar == " " { return true }
        switch scalar.properties.generalCategory {
        case .control, .format, .surrogate, .privateUse, .unassigned, .lineSeparator, .paragraphSeparator, .spaceSeparator: return false
        default: return true
        }
    }

    /** repr(text), as lights.py's error messages show what was typed. */
    static func repr(_ text: String) -> String {
        let quote: Unicode.Scalar = text.unicodeScalars.contains("'") && !text.unicodeScalars.contains("\"") ? "\"" : "'"
        var out = String(quote)
        for scalar in text.unicodeScalars {
            switch scalar {
            case quote, "\\": out += "\\" + String(scalar)
            case "\t": out += "\\t"
            case "\n": out += "\\n"
            case "\r": out += "\\r"
            default:
                if scalar.value < 0x20 || scalar.value == 0x7F {
                    out += String(format: "\\x%02x", scalar.value)
                } else if scalar.value < 0x7F || printable(scalar) {
                    out.unicodeScalars.append(scalar)
                } else if scalar.value <= 0xFF {
                    out += String(format: "\\x%02x", scalar.value)
                } else if scalar.value <= 0xFFFF {
                    out += String(format: "\\u%04x", scalar.value)
                } else {
                    out += String(format: "\\U%08x", scalar.value)
                }
            }
        }
        return out + String(quote)
    }

    /**
     * int(text): spaces around, a sign, decimal digits of any script, single underscores between digits, at most 4300
     * digits. nil when Python would raise ValueError; a number past Int's range comes back as Int.max or Int.min
     * (lights.py only ever range-checks them).
     */
    static func int(_ text: String) -> Int? {
        var chars: [Character] = []
        for scalar in text.unicodeScalars {
            if isSpace(scalar) {
                chars.append(" ")
            } else if scalar.isASCII {
                chars.append(Character(scalar))
            } else if let digit = decimal(scalar) {
                chars.append(Character(String(digit)))
            } else {
                return nil
            }
        }
        while chars.first == " " { chars.removeFirst() }
        while chars.last == " " { chars.removeLast() }
        var negative = false
        if let sign = chars.first, sign == "+" || sign == "-" {
            negative = sign == "-"
            chars.removeFirst()
        }
        guard let first = chars.first, first.isASCII, first.isNumber else { return nil }
        var value = 0, digits = 0, big = false, lastWasDigit = false
        for (at, char) in chars.enumerated() {
            if char == "_" {
                guard lastWasDigit, at + 1 < chars.count, chars[at + 1].isASCII, chars[at + 1].isNumber else { return nil }
                lastWasDigit = false
                continue
            }
            guard char.isASCII, let digit = char.wholeNumberValue else { return nil }
            digits += 1
            lastWasDigit = true
            let (times, o1) = value.multipliedReportingOverflow(by: 10)
            let (plus, o2) = times.addingReportingOverflow(digit)
            if o1 || o2 { big = true } else { value = plus }
        }
        if digits > 4300 { return nil }
        if big { return negative ? Int.min : Int.max }
        return negative ? -value : value
    }

    /** int(text, 16) & 0xFFFFFFFF, for a light's saved MAC (lights.py recognise); nil where Python would raise. */
    static func hexLow32(_ text: String) -> UInt32? {
        var chars = Array(strip(text).unicodeScalars)
        var negative = false
        if let sign = chars.first, sign == "+" || sign == "-" {
            negative = sign == "-"
            chars.removeFirst()
        }
        if chars.count >= 2, chars[0] == "0", chars[1] == "x" || chars[1] == "X" {
            chars.removeFirst(2)
            if chars.first == "_" { chars.removeFirst() }
        }
        guard !chars.isEmpty else { return nil }
        var value: UInt32 = 0
        var lastWasDigit = false
        for (at, scalar) in chars.enumerated() {
            if scalar == "_" {
                guard lastWasDigit, at + 1 < chars.count, chars[at + 1] != "_" else { return nil }
                lastWasDigit = false
                continue
            }
            let digit: Int
            if let d = decimal(scalar) {
                digit = d
            } else if scalar.isASCII, let d = Int(String(scalar), radix: 16) {
                digit = d
            } else {
                return nil
            }
            value = value &* 16 &+ UInt32(digit)
            lastWasDigit = true
        }
        guard lastWasDigit else { return nil }
        return negative ? 0 &- value : value
    }

    /** round(x) on a float: to the nearest, halves to the even one. */
    static func round(_ value: Double) -> Int { Int(value.rounded(.toNearestOrEven)) }

    /** _names: "a", "a and b", "a, b and c". */
    static func names(_ names: [String]) -> String {
        names.count == 1 ? names[0] : names.dropLast().joined(separator: ", ") + " and " + (names.last ?? "")
    }
}

// MARK: JSON as Python's json.dumps writes it

/** A JSON value whose keys keep their order, written as `json.dumps(value, ensure_ascii=False)` writes it. */
indirect enum CyncJSON: Equatable {
    case null
    case bool(Bool)
    case int(Int)
    case string(String)
    case array([CyncJSON])
    case object([(String, CyncJSON)])

    static func == (a: CyncJSON, b: CyncJSON) -> Bool { a.text == b.text }

    var text: String {
        switch self {
        case .null: return "null"
        case .bool(let value): return value ? "true" : "false"
        case .int(let value): return String(value)
        case .string(let value): return Self.quoted(value)
        case .array(let items): return "[" + items.map(\.text).joined(separator: ", ") + "]"
        case .object(let pairs): return "{" + pairs.map { Self.quoted($0.0) + ": " + $0.1.text }.joined(separator: ", ") + "}"
        }
    }

    static func quoted(_ text: String) -> String {
        var out = "\""
        for scalar in text.unicodeScalars {
            switch scalar {
            case "\"": out += "\\\""
            case "\\": out += "\\\\"
            case "\n": out += "\\n"
            case "\r": out += "\\r"
            case "\t": out += "\\t"
            case "\u{08}": out += "\\b"
            case "\u{0C}": out += "\\f"
            default:
                if scalar.value < 0x20 {
                    out += String(format: "\\u%04x", scalar.value)
                } else {
                    out.unicodeScalars.append(scalar)
                }
            }
        }
        return out + "\""
    }
}

/** A dict as Python keeps one: a key set again keeps its first place. */
struct CyncOrdered {
    private(set) var pairs: [(String, CyncJSON)] = []

    mutating func set(_ key: String, _ value: CyncJSON) {
        if let at = pairs.firstIndex(where: { CyncPy.same($0.0, key) }) { pairs[at].1 = value } else { pairs.append((key, value)) }
    }

    mutating func setDefault(_ key: String, _ value: CyncJSON) {
        if !pairs.contains(where: { CyncPy.same($0.0, key) }) { pairs.append((key, value)) }
    }

    var json: CyncJSON { .object(pairs) }
}

// MARK: Telink mesh crypto

enum CyncCrypto {
    /** _aes: AES-128 on one block in Telink's byte order: key, input and output are all reversed. */
    static func aes(_ key: [UInt8], _ block: [UInt8]) -> [UInt8] {
        precondition(key.count == 16 && block.count == 16, "one 16-byte block with a 16-byte key")
        let k = Array(key.reversed()), b = Array(block.reversed())
        var out = [UInt8](repeating: 0, count: 16)
        var moved = 0
        let status = CCCrypt(CCOperation(kCCEncrypt), CCAlgorithm(kCCAlgorithmAES), CCOptions(kCCOptionECBMode),
                             k, 16, nil, b, 16, &out, 16, &moved)
        precondition(status == kCCSuccess && moved == 16, "AES failed")
        return out.reversed()
    }

    /** _mesh_secret. */
    static func meshSecret(_ name: String, _ key: String) -> [UInt8] {
        func pad(_ text: String) -> [UInt8] {
            let bytes = Array(text.utf8.prefix(16))
            return bytes + [UInt8](repeating: 0, count: 16 - bytes.count)
        }
        return zip(pad(name), pad(key)).map { $0 ^ $1 }
    }

    /** login_request: opcode 0x0c, our 8 random bytes, then proof that we know the mesh key. */
    static func loginRequest(_ name: String, _ key: String, nonce: [UInt8]) -> [UInt8] {
        let proof: [UInt8] = aes(nonce + zeros(8), meshSecret(name, key))
        return [0x0C] + nonce + Array(proof.prefix(8))
    }

    static func zeros(_ count: Int) -> [UInt8] { [UInt8](repeating: 0, count: count) }

    /** session_key. */
    static func sessionKey(_ name: String, _ key: String, ours: [UInt8], bulb: [UInt8]) -> [UInt8] {
        aes(meshSecret(name, key), ours + bulb)
    }

    /** encrypt_command: one 20-byte mesh command. mac4 = low 4 bytes of the connected bulb's MAC, least significant first. */
    static func encryptCommand(_ sk: [UInt8], mac4: [UInt8], seq: Int, dest: Int, opcode: Int, params: [UInt8] = []) -> [UInt8] {
        precondition(params.count <= 10, "at most 10 parameter bytes fit in a command")
        var p = [UInt8](repeating: 0, count: 20)
        p[0] = UInt8(seq & 0xFF); p[1] = UInt8(seq >> 8 & 0xFF); p[2] = UInt8(seq >> 16 & 0xFF)
        p[5] = UInt8(dest & 0xFF); p[6] = UInt8(dest >> 8 & 0xFF)
        p[7] = UInt8(opcode & 0xFF)
        p[8] = UInt8(Cync.vendorID & 0xFF); p[9] = UInt8(Cync.vendorID >> 8)
        for (at, byte) in params.enumerated() { p[10 + at] = byte }
        let seqBytes = Array(p[0..<3])
        var checkIn: [UInt8] = mac4
        checkIn += [0x01]
        checkIn += seqBytes
        checkIn += [0x0F]
        checkIn += zeros(7)
        var check = aes(sk, checkIn)
        for i in 0..<15 { check[i] ^= p[5 + i] }
        let tag = aes(sk, check)
        p[3] = tag[0]; p[4] = tag[1]
        var streamIn: [UInt8] = [0x00]
        streamIn += mac4
        streamIn += [0x01]
        streamIn += seqBytes
        streamIn += zeros(7)
        let stream = aes(sk, streamIn)
        for i in 0..<15 { p[5 + i] ^= stream[i] }
        return p
    }

    /** decrypt_notification. */
    static func decryptNotification(_ sk: [UInt8], mac4: [UInt8], data: [UInt8]) -> [UInt8] {
        var p = data
        var block: [UInt8] = [0x00]
        block += mac4.prefix(3)
        block += p.prefix(5)
        block += zeros(7)
        guard block.count == 16 else { return p }  // lights.py would raise; reports are never this short
        let stream = aes(sk, block)
        if p.count > 7 {
            for i in 7..<min(p.count, 23) { p[i] ^= stream[i - 7] }
        }
        return p
    }

    /** _decodes: a correctly decrypted notification carries the Telink vendor id. */
    static func decodes(_ sk: [UInt8], mac4: [UInt8], raw: [UInt8]) -> Bool {
        let p = decryptNotification(sk, mac4: mac4, data: raw)
        return p.count >= 10 && p[8] == UInt8(Cync.vendorID & 0xFF) && p[9] == UInt8(Cync.vendorID >> 8)
    }

    static func hex(_ bytes: [UInt8]) -> String { bytes.map { String(format: "%02x", $0) }.joined() }

    static func bytes(_ hex: String) -> [UInt8] {
        var out: [UInt8] = []
        var chars = hex.makeIterator()
        while let a = chars.next(), let b = chars.next() {
            out.append(UInt8(String([a, b]), radix: 16) ?? 0)
        }
        return out
    }
}

// MARK: Saved setup

/** Light: one bulb of the saved setup. A class, as lights.py tells lights apart by identity (`is`). */
final class CyncLight {
    let name: String
    let node: Int
    let mac: String
    let type: Int?

    init(name: String, node: Int, mac: String, type: Int?) {
        self.name = name
        self.node = node
        self.mac = mac
        self.type = type
    }

    /** Light.can: unknown device types get the benefit of the doubt. */
    func can(_ feature: Set<Int>) -> Bool {
        guard let type else { return true }
        return !Cync.knownTypes.contains(type) || feature.contains(type)
    }

    /** Light.kind. */
    var kind: String {
        guard let type, Cync.knownTypes.contains(type) else { return type.map { "device type \($0)" } ?? "light" }
        for (feature, label) in [(Cync.rgb, "color"), (Cync.whiteTemp, "tunable white"), (Cync.dimmable, "dimmable")] where feature.contains(type) {
            return label
        }
        return "on/off"
    }
}

/** Home. */
final class CyncHome {
    let name: String
    let meshName: String   // empty if Cync didn't say; the bulbs advertise it too
    let meshKey: String
    let lights: [CyncLight]
    let rooms: [(String, [Int])]

    init(name: String, meshName: String, meshKey: String, lights: [CyncLight], rooms: [(String, [Int])]) {
        self.name = name
        self.meshName = meshName
        self.meshKey = meshKey
        self.lights = lights
        self.rooms = rooms
    }
}

/** A light of a home, as select() hands them around. */
struct CyncTarget {
    let home: CyncHome
    let light: CyncLight
}

/** UserError: something the person running the command needs to know about or fix. `outOfRange` is OutOfRange. */
struct CyncUserError: Error, Equatable {
    let message: String
    var outOfRange = false
}

enum CyncConfig {
    /** load_homes: the homes in config.json's text (nil = no such file). `path` is where the Mac keeps it, for the message. */
    static func load(_ text: String?, path: String) throws -> [CyncHome] {
        guard let text else { throw CyncUserError(message: "No lights set up yet. Run:  lights setup") }
        let homes: [CyncHome]
        do {
            homes = try parse(text)
        } catch let problem as Problem {
            throw CyncUserError(message: "Couldn't read \(path) (\(problem.text)). Run `lights setup` again.")
        }
        guard homes.contains(where: { !$0.lights.isEmpty }) else {
            throw CyncUserError(message: "Your saved setup has no lights. Run `lights setup` again.")
        }
        return homes
    }

    /** What Python's exception would have said, where it's simple to say the same (KeyError, int()); else close. */
    struct Problem: Error { let text: String }

    private static func key(_ object: Any, _ key: String) throws -> Any {
        guard let dict = object as? [String: Any] else { throw Problem(text: "\(pyType(object)) indices must be integers or slices, not str") }
        guard let value = dict[key] else { throw Problem(text: CyncPy.repr(key)) }
        return value
    }

    private static func pyType(_ value: Any) -> String {
        switch value {
        case is NSNull: return "NoneType"
        case is [Any]: return "list"
        case is [String: Any]: return "dict"
        case is String: return "str"
        case let number as NSNumber: return CFGetTypeID(number) == CFBooleanGetTypeID() ? "bool" : (isIntegral(number) ? "int" : "float")
        default: return "object"
        }
    }

    private static func isIntegral(_ number: NSNumber) -> Bool {
        let type = String(cString: number.objCType)
        return !["f", "d"].contains(type)
    }

    private static func list(_ value: Any) throws -> [Any] {
        guard let items = value as? [Any] else { throw Problem(text: "'\(pyType(value))' object is not iterable") }
        return items
    }

    /** int(value), for a node. */
    private static func int(_ value: Any) throws -> Int {
        switch value {
        case let text as String:
            guard let number = CyncPy.int(text) else { throw Problem(text: "invalid literal for int() with base 10: \(CyncPy.repr(text))") }
            return number
        case let number as NSNumber:
            if CFGetTypeID(number) == CFBooleanGetTypeID() { return number.boolValue ? 1 : 0 }
            if isIntegral(number) { return number.intValue }
            let double = number.doubleValue
            guard double.isFinite else { throw Problem(text: "cannot convert float \(double > 0 ? "infinity" : "NaN") to integer") }
            return Int(double.rounded(.towardZero))
        default:
            throw Problem(text: "int() argument must be a string, a bytes-like object or a real number, not '\(pyType(value))'")
        }
    }

    private static func str(_ value: Any) -> String {
        if let string = value as? String { return string }
        if let number = value as? NSNumber { return number.stringValue }
        return "\(value)"
    }

    private static func parse(_ text: String) throws -> [CyncHome] {
        guard let data = try? JSONSerialization.jsonObject(with: Data(text.utf8), options: [.fragmentsAllowed]) else {
            throw Problem(text: "not valid JSON")
        }
        return try list(try key(data, "homes")).map { h in
            let name = str(try key(h, "name")), meshName = str(try key(h, "mesh_name")), meshKey = str(try key(h, "mesh_key"))
            let lights = try list(try key(h, "lights")).map { l -> CyncLight in
                let name = str(try key(l, "name"))
                let node = try int(try key(l, "node"))
                let mac = str(try key(l, "mac"))
                let raw = (l as? [String: Any])?["type"]
                var type: Int?
                if let number = raw as? NSNumber, CFGetTypeID(number) != CFBooleanGetTypeID(), isIntegral(number) { type = number.intValue }
                return CyncLight(name: name, node: node, mac: mac, type: type)
            }
            let rooms = try list((h as? [String: Any])?["rooms"] ?? [Any]()).map { r -> (String, [Int]) in
                (str(try key(r, "name")), try list(try key(r, "nodes")).map { try int($0) })
            }
            return CyncHome(name: name, meshName: meshName, meshKey: meshKey, lights: lights, rooms: rooms)
        }
    }
}

/** select: light and room names to lights. Exact names win over partial matches. */
enum CyncSelect {
    static func select(_ homes: [CyncHome], _ words: [String]) throws -> [CyncTarget] {
        if words.isEmpty || (words.count == 1 && CyncPy.same(CyncPy.lower(words[0]), "all")) {
            return homes.flatMap { home in home.lights.map { CyncTarget(home: home, light: $0) } }
        }
        let whole = words.joined(separator: " ")
        let queries = words.count > 1 && !matches(homes, whole).isEmpty ? [whole] : words
        var picked: [CyncTarget] = []
        for query in queries {
            let hits = matches(homes, query)
            if hits.isEmpty {
                throw CyncUserError(message: "No light or room called \"\(query)\". See the names with:  lights list")
            }
            picked += hits.filter { hit in picked.allSatisfy { $0.light !== hit.light } }
        }
        return picked
    }

    /** _matches. */
    static func matches(_ homes: [CyncHome], _ query: String) -> [CyncTarget] {
        let q = CyncPy.lower(CyncPy.strip(query))
        func lightsWhere(_ test: (String) -> Bool) -> [CyncTarget] {
            homes.flatMap { h in h.lights.filter { test(CyncPy.lower($0.name)) }.map { CyncTarget(home: h, light: $0) } }
        }
        func roomsWhere(_ test: (String) -> Bool) -> [CyncTarget] {
            var found: [CyncTarget] = []
            for h in homes {
                for (name, nodes) in h.rooms where test(CyncPy.lower(name)) {
                    for l in h.lights where nodes.contains(l.node) { found.append(CyncTarget(home: h, light: l)) }
                }
            }
            var kept: [CyncTarget] = []
            for (at, hit) in found.enumerated() where found[..<at].allSatisfy({ $0.light !== hit.light }) { kept.append(hit) }
            return kept
        }
        for hits in [lightsWhere { CyncPy.same($0, q) }, roomsWhere { CyncPy.same($0, q) }, lightsWhere { CyncPy.contains($0, q) }, roomsWhere { CyncPy.contains($0, q) }] where !hits.isEmpty {
            return hits
        }
        return []
    }

    /** capable: says which lights are skipped (stdout), keeps the rest; none left is a UserError. */
    static func capable(_ targets: [CyncTarget], _ feature: Set<Int>, _ what: String, _ printed: CyncPrinted) throws -> [CyncTarget] {
        for target in targets where !target.light.can(feature) {
            printed.print("- \(target.light.name): doesn't support \(what), skipped")
        }
        let keep = targets.filter { $0.light.can(feature) }
        if keep.isEmpty { throw CyncUserError(message: "None of those lights support \(what).") }
        return keep
    }
}

// MARK: State, and what a change sends

/** State: what a bulb reported. */
struct CyncState: Equatable, Sendable {
    var online: Bool
    var level: Int   // brightness 0-100; 0 means off
    var rgb: Bool    // color mode, otherwise white
    var color: Int   // white temperature 0-100, or RGB packed into 3-3-2 bits

    var on: Bool { online && level > 0 }

    static func unpacked(_ packed: Int) -> [Int] {
        [(packed >> 5) * 255 / 7, (packed >> 2 & 7) * 255 / 7, (packed & 3) * 255 / 3]
    }

    /** State.describe. */
    var describe: String {
        if !online { return "offline (switched off at the wall?)" }
        if level == 0 { return "off" }
        if rgb {
            let c = Self.unpacked(color)
            return "on, \(level)%, color #" + String(format: "%02x%02x%02x", c[0], c[1], c[2])
        }
        return "on, \(level)%, white \(color)"
    }
}

/** Change: the packets for a light, what a bulb reports once it took it, and how it's said. */
struct CyncChange {
    let packets: [(Int, [UInt8])]
    let wanted: (CyncState) -> Bool
    let label: String

    /** power. */
    static func power(_ on: Bool) -> CyncChange {
        CyncChange(packets: [(Cync.opPower, [on ? 1 : 0])], wanted: on ? { $0.on } : { $0.online && $0.level == 0 }, label: on ? "on" : "off")
    }

    /** brightness: 0 is off. */
    static func brightness(_ level: Int) -> CyncChange {
        if level == 0 { return power(false) }
        return CyncChange(packets: [(Cync.opPower, [1]), (Cync.opBrightness, [UInt8(level & 0xFF)])],
                          wanted: { $0.on && abs($0.level - level) <= 2 }, label: "\(level)%")
    }

    /** white. */
    static func white(_ value: Int) -> CyncChange {
        CyncChange(packets: [(Cync.opPower, [1]), (Cync.opColor, [0x05, UInt8(value & 0xFF)])],
                   wanted: { $0.on && !$0.rgb && abs($0.color - value) <= 3 }, label: "white \(value)")
    }

    /** color. */
    static func color(_ rgb: [Int]) -> CyncChange {
        CyncChange(packets: [(Cync.opPower, [1]), (Cync.opColor, [0x04] + rgb.map { UInt8($0 & 0xFF) })],
                   wanted: { $0.on && $0.rgb }, label: "color #" + String(format: "%02x%02x%02x", rgb[0], rgb[1], rgb[2]))
    }
}

// MARK: What's said about the lights

enum CyncWords {
    /** warmth. */
    static func warmth(_ value: Int) -> String {
        value <= 33 ? "warm white" : value <= 66 ? "neutral white" : "cool white"
    }

    /** color_name: the named color nearest a bulb's reported one (3 bits red, 3 green, 2 blue). */
    static func colorName(_ packed: Int) -> String {
        let rgb = CyncState.unpacked(packed)
        var best = Cync.colors[0].0, bestDistance = Int.max
        for (name, value) in Cync.colors {
            let distance = zip(value, rgb).map { ($0 - $1) * ($0 - $1) }.reduce(0, +)
            if distance < bestDistance { best = name; bestDistance = distance }
        }
        return best
    }

    /** summarize: a short summary, a sentence to say, and the values a remote's controls show. */
    static func summarize(_ entries: [(CyncLight, CyncState?)], _ subject: String) -> CyncJSON {
        let known = entries.compactMap { light, state in state.map { (light, $0) } }
        let online = known.filter { $0.1.online }
        let on = online.filter { $0.1.on }
        let offline = known.filter { !$0.1.online }.map(\.0.name)
        let silent = entries.filter { $0.1 == nil }.map(\.0.name)
        let one = entries.count == 1
        let subject = one ? entries[0].0.name : subject
        let every = entries.count == 2 ? "both" : "all"
        let said = CyncPy.upperFirst(subject)
        if online.isEmpty {
            return .object([("summary", .string(known.isEmpty ? "No reply" : "Offline")), ("values", .object([])),
                            ("say", .string("\(said) \(one ? "is" : "are") \(known.isEmpty ? "not answering" : "offline")."))])
        }
        var values: [(String, CyncJSON)] = [("power", .bool(!on.isEmpty))]
        var parts: [String] = []
        let count: String
        var say: String
        if on.isEmpty {
            count = one ? "Off" : "\(CyncPy.upperFirst(every)) off"
            say = one ? "\(said) is off." : "\(said) are \(every) off."
        } else {
            let level = CyncPy.round(Double(on.map(\.1.level).reduce(0, +)) / Double(on.count))
            values.append(("brightness", .int(level)))
            let whites = on.filter { !$0.1.rgb }.map(\.1.color)
            let colors = on.filter { $0.1.rgb }.map { colorName($0.1.color) }
            var mode = ""
            if !whites.isEmpty && colors.isEmpty {
                let temp = CyncPy.round(Double(whites.reduce(0, +)) / Double(whites.count))
                values.append(("temp", .int(temp)))
                mode = warmth(temp)
            } else if !colors.isEmpty && whites.isEmpty && Set(colors).count == 1 {
                values.append(("color", .string(colors[0])))
                mode = colors[0]
            }
            parts = ["\(level)%"] + (mode.isEmpty ? [] : [mode])
            let tail = " at \(level)%" + (mode.isEmpty ? "" : ", \(mode)") + "."
            if one {
                count = "On"
                say = "\(said) is on\(tail)"
            } else if on.count == entries.count {
                count = entries.count == 2 ? "Both on" : "All \(entries.count) on"
                say = "\(said) are \(every) on\(tail)"
            } else {
                count = "\(on.count) of \(entries.count) on"
                say = "\(on.count) of \(subject) \(on.count == 1 ? "is" : "are") on, \(CyncPy.names(on.map(\.0.name))),\(tail)"
            }
        }
        if !offline.isEmpty { say += " \(CyncPy.names(offline)) \(offline.count == 1 ? "is" : "are") offline." }
        if !silent.isEmpty { say += " \(CyncPy.names(silent)) didn't answer." }
        return .object([("summary", .string(([count] + parts).joined(separator: " · "))), ("say", .string(say)), ("values", .object(values))])
    }

    /** state_report: the lights at the homes in range, as JSON, `seen` by home (the homes heard) and node. */
    static func stateReport(_ homes: [CyncHome], _ seen: [ObjectIdentifier: [Int: CyncState]]) -> CyncJSON {
        let here = homes.filter { seen[ObjectIdentifier($0)] != nil }
        let where_ = here.map(\.name).joined(separator: " and ")
        let entries = here.flatMap { home in home.lights.map { ($0, seen[ObjectIdentifier(home)]?[$0.node]) } }
        if entries.isEmpty {
            return .object([("where", .string("")), ("summary", .string("Out of range")), ("values", .object([])), ("by", .object([])),
                            ("say", .string("None of your lights are within Bluetooth range of this Mac."))])
        }
        var report: [(String, CyncJSON)] = [("where", .string(where_))]
        if case .object(let pairs) = summarize(entries, "the lights at \(where_)") { report += pairs }
        var by = CyncOrdered()
        for home in homes {
            var named = home.rooms.map { name, nodes in (name, "the \(name) lights", home.lights.filter { nodes.contains($0.node) }) }
            named += home.lights.map { ($0.name, $0.name, [$0]) }
            for (name, subject, lights) in named {
                if let states = seen[ObjectIdentifier(home)] {
                    by.set(name, summarize(lights.map { ($0, states[$0.node]) }, subject))
                } else {
                    let said = CyncPy.upperFirst(subject)
                    by.setDefault(name, .object([("summary", .string("Out of range")), ("values", .object([])),
                                                 ("say", .string("\(said) \(lights.count == 1 ? "is" : "are") at \(home.name), out of Bluetooth range."))]))
                }
            }
        }
        report.append(("by", by.json))
        report.append(("lights", .array(here.flatMap { home in
            home.lights.map { light -> CyncJSON in
                let state = seen[ObjectIdentifier(home)]?[light.node]
                let white: CyncJSON = state.map { $0.online && !$0.rgb ? .int($0.color) : .null } ?? .null
                let color: CyncJSON = state.map { $0.online && $0.rgb ? .string(colorName($0.color)) : .null } ?? .null
                return .object([("name", .string(light.name)), ("home", .string(home.name)), ("online", .bool(state?.online ?? false)),
                                ("level", state.map { .int($0.level) } ?? .null), ("white", white), ("color", color)])
            }
        })))
        return .object(report)
    }

    /** list_lights. */
    static func list(_ homes: [CyncHome], _ printed: CyncPrinted) {
        for home in homes {
            printed.print("\(home.name) (\(home.lights.count) lights)")
            let width = home.lights.map { CyncPy.count($0.name) }.max() ?? 0
            // sorted(key=name.lower()): by code point, equal keys in their saved order.
            let sorted = home.lights.enumerated().sorted { a, b in
                let x = CyncPy.lower(a.element.name), y = CyncPy.lower(b.element.name)
                if CyncPy.less(x, y) { return true }
                if CyncPy.less(y, x) { return false }
                return a.offset < b.offset
            }.map(\.element)
            for light in sorted { printed.print("  \(CyncPy.padded(light.name, width))  \(light.kind)") }
            if !home.rooms.isEmpty {
                printed.print("  Rooms: " + home.rooms.map { "\($0.0) (\($0.1.count))" }.joined(separator: ", "))
            }
        }
    }
}

// MARK: The command line, as lights.py's argparse reads it

/** The first words the phone answers to, and what it says to the rest. */
enum CyncCommand {
    /** jester/phone-hands `kinds` for cync-ble. */
    static let verbs = ["on", "off", "toggle", "brightness", "dim", "temp", "color", "status", "list"]

    /** What the phone says to setup, scan, serve and anything else, with exit 2 (argparse's own code for a line it won't take). */
    static let needsMac = "That needs your Mac."
}

/** A command line, read as lights.py's build_parser() reads it (Python 3.14's argparse, ported for this one parser). */
enum CyncArgs {
    struct Parsed: Equatable {
        var command: String
        var which: [String] = []
        var quick = false
        var json = false
        var number: Int?
        var rgb: [Int]?
    }

    enum Outcome: Equatable {
        case ok(Parsed)
        case error(String)   // what argparse printed on stderr; exit 2
        case needsMac        // help, setup, scan, serve, or not a command
    }

    private enum Kind { case help, verbose, quick, json }

    private struct Opt {
        let strings: [String]
        let kind: Kind
        var name: String { strings.joined(separator: "/") }
    }

    private struct Pos {
        let name: String
        let many: Bool
        let convert: ((String) -> Result<Parsed, ArgFailure>)?
    }

    private struct ArgFailure: Error { let text: String }

    private struct Spec {
        let prog: String
        let usage: String
        let options: [Opt]
        let positionals: [Pos]
        var optionStrings: [(String, Opt)] { options.flatMap { opt in opt.strings.map { ($0, opt) } } }
        func lookup(_ string: String) -> Opt? { optionStrings.first { $0.0 == string }?.1 }
    }

    private static let help = Opt(strings: ["-h", "--help"], kind: .help)
    private static let verbose = Opt(strings: ["-v", "--verbose"], kind: .verbose)
    private static let quick = Opt(strings: ["--quick"], kind: .quick)
    private static let jsonOpt = Opt(strings: ["--json"], kind: .json)

    private static func spec(_ command: String) -> Spec? {
        let which = Pos(name: "WHICH", many: true, convert: nil)
        func number(_ name: String) -> Pos {
            Pos(name: name, many: false) { text in
                switch percent(text) {
                case .success(let value): return .success(Parsed(command: "", number: value))
                case .failure(let failure): return .failure(ArgFailure(text: failure.text))
                }
            }
        }
        switch command {
        case "on", "off", "toggle":
            return Spec(prog: command, usage: "usage: lights \(command) [-h] [-v] [--quick] [WHICH ...]", options: [help, verbose, quick], positionals: [which])
        case "brightness", "dim":
            return Spec(prog: "brightness", usage: "usage: lights brightness [-h] [-v] [--quick] level [WHICH ...]", options: [help, verbose, quick],
                        positionals: [number("level"), which])
        case "temp":
            return Spec(prog: "temp", usage: "usage: lights temp [-h] [-v] [--quick] value [WHICH ...]", options: [help, verbose, quick],
                        positionals: [number("value"), which])
        case "color":
            let rgb = Pos(name: "COLOR", many: false) { text in
                switch color(text) {
                case .success(let value): return .success(Parsed(command: "", rgb: value))
                case .failure(let failure): return .failure(ArgFailure(text: failure.text))
                }
            }
            return Spec(prog: "color", usage: "usage: lights color [-h] [-v] [--quick] COLOR [WHICH ...]", options: [help, verbose, quick], positionals: [rgb, which])
        case "status":
            return Spec(prog: "status", usage: "usage: lights status [-h] [-v] [--json]", options: [help, verbose, jsonOpt], positionals: [])
        case "list":
            return Spec(prog: "list", usage: "usage: lights list [-h] [-v]", options: [help, verbose], positionals: [])
        default:
            return nil
        }
    }

    struct Failure: Error { let text: String }

    /** _percent. */
    static func percent(_ text: String) -> Result<Int, Failure> {
        var stripped = Array(CyncPy.strip(text).unicodeScalars)
        while stripped.last == "%" { stripped.removeLast() }
        guard let value = CyncPy.int(CyncPy.string(stripped)) else {
            return .failure(Failure(text: "expected a number from 0 to 100, got \(CyncPy.repr(text))"))
        }
        guard (0...100).contains(value) else { return .failure(Failure(text: "must be from 0 to 100")) }
        return .success(value)
    }

    /** _color: a name, #rrggbb or r,g,b. */
    static func color(_ text: String) -> Result<[Int], Failure> {
        let t = CyncPy.lower(CyncPy.strip(text))
        if let named = Cync.colors.first(where: { CyncPy.same($0.0, t) }) { return .success(named.1) }
        let scalars = Array(t.unicodeScalars)
        let digits = scalars.first == "#" ? Array(scalars.dropFirst()) : scalars
        if digits.count == 6, digits.allSatisfy({ ("0"..."9").contains($0) || ("a"..."f").contains($0) }) {
            let hex = CyncPy.string(digits)
            return .success(stride(from: 0, to: 6, by: 2).map { Int(hex.dropFirst($0).prefix(2), radix: 16) ?? 0 })
        }
        let parts = t.split(separator: ",", omittingEmptySubsequences: false).map { CyncPy.int(String($0)) }
        if parts.allSatisfy({ $0 != nil }), parts.count == 3, parts.allSatisfy({ (0...255).contains($0!) }) {
            return .success(parts.map { $0! })
        }
        return .failure(Failure(text: "unknown color \(CyncPy.repr(text)): use \(Cync.colors.map(\.0).joined(separator: ", ")), #rrggbb or r,g,b"))
    }

    /** parse_args. */
    static func parse(_ argv: [String]) -> Outcome {
        var rest = argv[...]
        while let first = rest.first, first.hasPrefix("-") {
            let isVerbose = first == "-v" || (first.count >= 3 && "--verbose".hasPrefix(first))
            guard isVerbose else { return .needsMac }
            rest = rest.dropFirst()
        }
        guard let command = rest.first, let spec = spec(command) else { return .needsMac }
        var parsed = Parsed(command: command)
        do {
            let extras = try parseSub(spec, Array(rest.dropFirst()), &parsed)
            if !extras.isEmpty {
                return .error("usage: lights [-h] [-v] COMMAND ...\nlights: error: unrecognized arguments: \(extras.joined(separator: " "))\n")
            }
            return .ok(parsed)
        } catch SubStop.help {
            return .needsMac
        } catch SubStop.error(let message) {
            return .error("\(spec.usage)\nlights \(spec.prog): error: \(message)\n")
        } catch {
            return .needsMac
        }
    }

    private enum SubStop: Error {
        case help
        case error(String)
    }

    private struct OptTuple {
        let opt: Opt?
        let string: String
        let sep: String?
        let explicit: String?
    }

    /** _negative_number_matcher: '-\.?\d'. */
    private static func negativeLike(_ s: [Unicode.Scalar]) -> Bool {
        guard s.first == "-", s.count >= 2 else { return false }
        if CyncPy.decimal(s[1]) != nil { return true }
        return s[1] == "." && s.count >= 3 && CyncPy.decimal(s[2]) != nil
    }

    /** _parse_optional. */
    private static func parseOptional(_ spec: Spec, _ arg: String) -> [OptTuple]? {
        let s = Array(arg.unicodeScalars)
        guard let first = s.first, first == "-" else { return nil }
        if let opt = spec.lookup(arg) { return [OptTuple(opt: opt, string: arg, sep: nil, explicit: nil)] }
        if s.count == 1 { return nil }
        if let eq = s.firstIndex(of: "=") {
            let left = CyncPy.string(s[..<eq])
            if let opt = spec.lookup(left) { return [OptTuple(opt: opt, string: left, sep: "=", explicit: CyncPy.string(s[(eq + 1)...]))] }
        }
        let tuples = optionTuples(spec, s)
        if !tuples.isEmpty { return tuples }
        if negativeLike(s) { return nil }
        if s.contains(" ") { return nil }
        return [OptTuple(opt: nil, string: arg, sep: nil, explicit: nil)]
    }

    /** _get_option_tuples (allow_abbrev). */
    private static func optionTuples(_ spec: Spec, _ s: [Unicode.Scalar]) -> [OptTuple] {
        func partition(_ s: [Unicode.Scalar]) -> ([Unicode.Scalar], String?, String?) {
            guard let eq = s.firstIndex(of: "=") else { return (s, nil, nil) }
            return (Array(s[..<eq]), "=", CyncPy.string(s[(eq + 1)...]))
        }
        func hasPrefix(_ string: String, _ prefix: [Unicode.Scalar]) -> Bool {
            let x = Array(string.unicodeScalars)
            return x.count >= prefix.count && Array(x[..<prefix.count]) == prefix
        }
        var result: [OptTuple] = []
        if s[0] == "-" && s[1] == "-" {
            let (prefix, sep, explicit) = partition(s)
            for (string, opt) in spec.optionStrings where hasPrefix(string, prefix) {
                result.append(OptTuple(opt: opt, string: string, sep: sep, explicit: explicit))
            }
        } else {
            let (prefix, sep, explicit) = partition(s)
            let short = CyncPy.string(s[..<2]), shortExplicit = CyncPy.string(s[2...])
            for (string, opt) in spec.optionStrings {
                if string == short {
                    result.append(OptTuple(opt: opt, string: string, sep: "", explicit: shortExplicit))
                } else if hasPrefix(string, prefix) {
                    result.append(OptTuple(opt: opt, string: string, sep: sep, explicit: explicit))
                }
            }
        }
        return result
    }

    /** _parse_known_args for a subcommand's parser: the namespace into `parsed`, the extras returned. */
    private static func parseSub(_ spec: Spec, _ args: [String], _ parsed: inout Parsed) throws -> [String] {
        var pattern: [Character] = []
        var optionAt: [Int: [OptTuple]] = [:]
        var afterDashes = false
        for (at, arg) in args.enumerated() {
            if afterDashes {
                pattern.append("A")
            } else if arg == "--" {
                pattern.append("-")
                afterDashes = true
            } else if let tuples = parseOptional(spec, arg) {
                optionAt[at] = tuples
                pattern.append("O")
            } else {
                pattern.append("A")
            }
        }
        var positionals = spec.positionals
        var seen: Set<String> = []
        var extras: [String] = []

        func take(_ pos: Pos, _ strings: [String]) throws {
            seen.insert(pos.name)
            if pos.many {
                parsed.which = strings
            } else if let convert = pos.convert, let text = strings.first {
                switch convert(text) {
                case .success(let value):
                    if let number = value.number { parsed.number = number }
                    if let rgb = value.rgb { parsed.rgb = rgb }
                case .failure(let failure):
                    throw SubStop.error("argument \(pos.name): \(failure.text)")
                }
            }
        }

        func nargsPattern(_ pos: Pos) -> String { pos.many ? "(-*[A-]*)" : "(-*A-*)" }

        func matchPartial(_ selected: String) -> [Int] {
            guard !positionals.isEmpty else { return [] }
            for count in stride(from: positionals.count, through: 1, by: -1) {
                let regex = try! NSRegularExpression(pattern: positionals[0..<count].map(nargsPattern).joined())
                let whole = NSRange(location: 0, length: (selected as NSString).length)
                guard let match = regex.firstMatch(in: selected, options: [.anchored], range: whole) else { continue }
                var result = (1...count).map { match.range(at: $0).length }
                let end = match.range.location + match.range.length
                if end < whole.length, Array(selected)[end] == "O" {
                    while let last = result.last, last == 0 { result.removeLast() }
                }
                return result
            }
            return []
        }

        func consumePositionals(_ start: Int) throws -> Int {
            let counts = matchPartial(String(pattern[start...]))
            var at = start
            for (pos, count) in zip(positionals, counts) {
                var strings = Array(args[at..<(at + count)])
                if pattern[at..<(at + count)].contains("-"), let dashes = strings.firstIndex(of: "--") { strings.remove(at: dashes) }
                at += count
                try take(pos, strings)
            }
            positionals.removeFirst(counts.count)
            return at
        }

        func consumeOptional(_ start: Int) throws -> Int {
            let tuples = optionAt[start]!
            if tuples.count > 1 {
                throw SubStop.error("ambiguous option: \(args[start]) could match \(tuples.map(\.string).joined(separator: ", "))")
            }
            var opt = tuples[0].opt, string = tuples[0].string, sep = tuples[0].sep, explicit = tuples[0].explicit
            var taken: [Opt] = []
            var stop = start + 1
            while true {
                guard let action = opt else {
                    extras.append(args[start])
                    return start + 1
                }
                guard let given = explicit else {
                    taken.append(action)
                    stop = start + 1
                    break
                }
                let s = Array(string.unicodeScalars)
                guard s[1] != "-", !given.isEmpty else { throw SubStop.error("argument \(action.name): ignored explicit argument \(CyncPy.repr(given))") }
                if (sep.map { !$0.isEmpty } ?? false) || given.unicodeScalars.first == "-" {
                    throw SubStop.error("argument \(action.name): ignored explicit argument \(CyncPy.repr(given))")
                }
                taken.append(action)
                let char = s[0], next = given.unicodeScalars.first!
                string = String(char) + String(next)
                if let found = spec.lookup(string) {
                    opt = found
                    let rest = Array(given.unicodeScalars.dropFirst())
                    if rest.isEmpty {
                        sep = nil
                        explicit = nil
                    } else if rest[0] == "=" {
                        sep = "="
                        explicit = CyncPy.string(rest.dropFirst())
                    } else {
                        sep = ""
                        explicit = CyncPy.string(rest)
                    }
                } else {
                    extras.append(String(char) + given)
                    stop = start + 1
                    break
                }
            }
            for action in taken {
                switch action.kind {
                case .help: throw SubStop.help
                case .verbose: break
                case .quick: parsed.quick = true
                case .json: parsed.json = true
                }
            }
            return stop
        }

        var start = 0
        let maxOption = optionAt.keys.max() ?? -1
        while start <= maxOption {
            var next = start
            while next <= maxOption, optionAt[next] == nil { next += 1 }
            if start != next {
                let end = try consumePositionals(start)
                if end > start {
                    start = end
                    continue
                }
                start = end
            }
            if optionAt[start] == nil {
                extras += args[start..<next]
                start = next
            }
            start = try consumeOptional(start)
        }
        let stop = try consumePositionals(start)
        extras += args[stop...]
        let missing = spec.positionals.filter { !$0.many && !seen.contains($0.name) }.map(\.name)
        if !missing.isEmpty { throw SubStop.error("the following arguments are required: \(missing.joined(separator: ", "))") }
        return extras
    }
}

// MARK: What was printed

/** stdout and stderr so far: what's answered if the run is stopped partway, as Node's execFile keeps them. */
final class CyncPrinted: @unchecked Sendable {
    private let lock = NSLock()
    private var outText = ""
    private var errText = ""

    func print(_ line: String) {
        lock.lock()
        outText += line + "\n"
        lock.unlock()
    }

    func error(_ text: String) {
        lock.lock()
        errText += text
        lock.unlock()
    }

    var out: String {
        lock.lock()
        defer { lock.unlock() }
        return outText
    }

    var err: String {
        lock.lock()
        defer { lock.unlock() }
        return errText
    }
}

/** One command's answer: what lights.py would exit with and print; `retry` = another device may do better (no bulbs heard, no Bluetooth). */
struct CyncOutcome: Equatable {
    var code: Int32
    var out: String
    var err: String
    var retry: Bool
}

// MARK: The radio

/** One advertisement heard: the peripheral's id (iOS and macOS hide the MAC), its signal, name and manufacturer data. */
struct CyncAdvert: Sendable {
    let id: String
    let rssi: Int
    let localName: String?
    /** All manufacturer data, company id included: CoreBluetooth's kCBAdvDataManufacturerData as it is, which is what bleak hands lights.py. */
    let blob: [UInt8]
}

/** Why the radio can't listen at all: said in the device's own words, and another device is asked (retry). */
enum CyncRadioDown: Error, Equatable {
    case off, unauthorized, unsupported, notReady
}

/** A Bluetooth failure on one bulb, worded as str(exc) or the exception's name is in lights.py ("TimeoutError"). */
struct CyncBleError: Error, Equatable {
    let text: String
    static let timeout = CyncBleError(text: "TimeoutError")
}

/** The device the run is on, for the few things said in its own words. */
enum CyncDevice: Sendable {
    case iPhone, mac

    func says(_ down: CyncRadioDown) -> String {
        switch (self, down) {
        case (.iPhone, .off): return "Bluetooth is off on this iPhone."
        case (.mac, .off): return "Bluetooth is off on this Mac."
        case (.iPhone, .unauthorized): return "Jester isn't allowed to use Bluetooth (Settings › Jester)."
        case (.mac, .unauthorized): return "Jester isn't allowed to use Bluetooth (System Settings › Privacy & Security › Bluetooth)."
        case (.iPhone, .unsupported): return "This iPhone has no Bluetooth Jester can use."
        case (.mac, .unsupported): return "This Mac has no Bluetooth Jester can use."
        case (.iPhone, .notReady): return "Bluetooth isn't ready on this iPhone yet."
        case (.mac, .notReady): return "Bluetooth isn't ready on this Mac yet."
        }
    }
}

/**
 * What lights.py asks of bleak. Every write is a write with response (bleak's `response=True`, CoreBluetooth's
 * .withResponse); `notify` subscribes (setNotifyValue) and may throw, with the handler still called for what arrives
 * (newer Cync bulbs lack the descriptor macOS subscribes with, and still send their reports).
 */
protocol CyncRadio: AnyObject, Sendable {
    /** Starts listening; adverts go to `heard` (on any thread) until stopScan. Throws CyncRadioDown. */
    func scan(_ heard: @escaping @Sendable (CyncAdvert) -> Void) async throws
    func stopScan() async
    /** Connects to the peripheral heard as `id`, services and characteristics found; `dropped` when the bulb lets go later. */
    func connect(_ id: String, timeout: Double, dropped: @escaping @Sendable () -> Void) async throws -> CyncConnection
}

protocol CyncConnection: AnyObject, Sendable {
    func write(_ characteristic: String, _ data: [UInt8]) async throws
    func read(_ characteristic: String) async throws -> [UInt8]
    func notify(_ characteristic: String, _ handler: @escaping @Sendable ([UInt8]) -> Void) async throws
    func disconnect() async
}

/** Bulb: one of your bulbs, heard advertising. */
struct CyncBulb {
    let id: String
    let rssi: Int
    let advertisedName: String   // the mesh name
    let blob: [UInt8]
    let light: CyncLight?        // nil if only the mesh name matched
    let mac4: [UInt8]?           // low 4 MAC bytes, least significant first: the packet nonce

    var label: String { light?.name ?? "a bulb advertising \(advertisedName)" }

    /**
     * recognise: match an advertisement to a saved light. iOS and macOS hide Bluetooth MAC addresses, but Telink bulbs
     * put the low 4 bytes of theirs in the manufacturer data.
     */
    static func recognise(_ home: CyncHome, _ advert: CyncAdvert) -> CyncBulb? {
        let name = advert.localName ?? ""
        for delta in [0, 1, -1] {  // Wi-Fi models may list a MAC one off from the Bluetooth one
            for light in home.lights {
                guard let low = CyncPy.hexLow32(light.mac) else { continue }
                let value = UInt32(truncatingIfNeeded: Int64(low) + Int64(delta))
                let mac4 = [UInt8(value & 0xFF), UInt8(value >> 8 & 0xFF), UInt8(value >> 16 & 0xFF), UInt8(value >> 24)]
                if contains(advert.blob, mac4) {
                    return CyncBulb(id: advert.id, rssi: advert.rssi, advertisedName: name, blob: advert.blob, light: light, mac4: mac4)
                }
            }
        }
        if !home.meshName.isEmpty && CyncPy.upper(name) == home.meshName {
            return CyncBulb(id: advert.id, rssi: advert.rssi, advertisedName: name, blob: advert.blob, light: nil, mac4: nil)
        }
        return nil
    }

    static func contains(_ blob: [UInt8], _ part: [UInt8]) -> Bool {
        guard blob.count >= part.count else { return false }
        return (0...(blob.count - part.count)).contains { Array(blob[$0..<($0 + part.count)]) == part }
    }

    /** find_bulbs' order: bulbs whose MAC we know first, then the strongest signal; equal ones keep the order heard. */
    static func ranked(_ bulbs: [CyncBulb]) -> [CyncBulb] {
        bulbs.enumerated().sorted { a, b in
            let x = (a.element.mac4 != nil ? 1 : 0, a.element.rssi), y = (b.element.mac4 != nil ? 1 : 0, b.element.rssi)
            return x != y ? x > y : a.offset < b.offset
        }.map(\.element)
    }

    /** MeshLink._pick_mac4: the MAC bytes that decrypt the first reports, from the advertisement if not the known ones. */
    static func pickMac4(sk: [UInt8], raws: [[UInt8]], known: [UInt8]?, blob: [UInt8]) -> [UInt8]? {
        if raws.isEmpty { return known }
        let windows = blob.count >= 4 ? (0..<(blob.count - 3)).map { Array(blob[$0..<($0 + 4)]) } : []
        for mac4 in (known.map { [$0] } ?? []) + windows where raws.prefix(3).allSatisfy({ CyncCrypto.decodes(sk, mac4: mac4, raw: $0) }) {
            return mac4
        }
        return known
    }
}

// MARK: Waiting

/** asyncio.Event with wait_for's timeout: set, clear, and wait (true when set; false when the time ran out or the task was cancelled). */
final class CyncSignal: @unchecked Sendable {
    private let lock = NSLock()
    private var isSet = false
    private var next = 0
    private var waiters: [Int: CheckedContinuation<Bool, Never>] = [:]
    private var expired: Set<Int> = []

    func set() {
        lock.lock()
        isSet = true
        let woken = waiters
        waiters = [:]
        lock.unlock()
        for waiter in woken.values { waiter.resume(returning: true) }
    }

    func clear() {
        lock.lock()
        isSet = false
        lock.unlock()
    }

    var value: Bool {
        lock.lock()
        defer { lock.unlock() }
        return isSet
    }

    private func expire(_ id: Int) {
        lock.lock()
        let waiter = waiters.removeValue(forKey: id)
        if waiter == nil { expired.insert(id) }
        lock.unlock()
        waiter?.resume(returning: false)
    }

    private func ticket() -> Int? {
        lock.withLock {
            if isSet { return nil }
            next += 1
            return next - 1
        }
    }

    /** Registers the waiter unless it's already set, its time already ran out, or the task was cancelled. */
    private func register(_ id: Int, _ waiter: CheckedContinuation<Bool, Never>) {
        lock.lock()
        if isSet {
            lock.unlock()
            waiter.resume(returning: true)
        } else if expired.remove(id) != nil || Task.isCancelled {
            lock.unlock()
            waiter.resume(returning: false)
        } else {
            waiters[id] = waiter
            lock.unlock()
        }
    }

    func wait(_ timeout: Double) async -> Bool {
        guard let id = ticket() else { return true }
        let timer = Task { [weak self] in
            try? await Task.sleep(nanoseconds: UInt64(max(0, timeout) * 1_000_000_000))
            self?.expire(id)
        }
        defer { timer.cancel() }
        return await withTaskCancellationHandler {
            await withCheckedContinuation { (waiter: CheckedContinuation<Bool, Never>) in register(id, waiter) }
        } onCancel: {
            expire(id)
        }
    }
}

// MARK: One logged-in bulb

private struct LoginRejected: Error {}

/** MeshLink: a logged-in connection to one bulb, which relays commands to the whole mesh. */
final class CyncMeshLink: @unchecked Sendable {
    let home: CyncHome
    let bulbs: [CyncBulb]
    private let radio: CyncRadio
    private let timing: CyncTiming
    private let random: @Sendable (Int) -> [UInt8]
    private let lock = NSLock()
    private var connection: CyncConnection?
    private var sk: [UInt8]?
    private var mac4: [UInt8]?
    private var seq: Int
    private var states: [Int: CyncState] = [:]
    private var raw: [[UInt8]] = []
    private let firstReport = CyncSignal()
    private let changed = CyncSignal()
    private var lost = false

    init(home: CyncHome, bulbs: [CyncBulb], radio: CyncRadio, timing: CyncTiming, random: @escaping @Sendable (Int) -> [UInt8]) {
        self.home = home
        self.bulbs = bulbs
        self.radio = radio
        self.timing = timing
        self.random = random
        // random.randrange(1, 0xFFFFFF)
        let bytes = random(4)
        seq = 1 + Int((UInt32(bytes[0]) | UInt32(bytes[1]) << 8 | UInt32(bytes[2]) << 16 | UInt32(bytes[3]) << 24) % UInt32(0xFFFFFE))
    }

    func state(_ node: Int) -> CyncState? {
        lock.lock()
        defer { lock.unlock() }
        return states[node]
    }

    var allStates: [Int: CyncState] {
        lock.lock()
        defer { lock.unlock() }
        return states
    }

    /** __aenter__: the nearest of the first three bulbs that lets us in; a refused key ends the command. */
    func open() async throws {
        var problems: [String] = []
        for bulb in bulbs.prefix(3) {
            do {
                try await login(bulb)
                return
            } catch is LoginRejected {
                await close()
                throw CyncUserError(message: "The bulbs rejected the saved key. If you reset or re-added bulbs in the Cync app, run `lights setup` again.")
            } catch let stop where stop is CancellationError || stop is CyncRadioDown {
                await close()
                throw stop
            } catch {
                // A flaky radio link: try the next-closest bulb.
                problems.append("\(bulb.label): \(Self.said(error))")
                await close()
            }
        }
        throw CyncUserError(message: "Heard your bulbs but couldn't connect (" + problems.joined(separator: "; ") + "). "
                                + "If the Cync app is open on your phone, close it and try again.")
    }

    /** str(exc) or type(exc).__name__. */
    static func said(_ error: Error) -> String {
        if let ble = error as? CyncBleError { return ble.text.isEmpty ? "BleakError" : ble.text }
        let text = (error as NSError).localizedDescription
        return text.isEmpty ? "\(type(of: error))" : text
    }

    private func login(_ bulb: CyncBulb) async throws {
        let name = home.meshName.isEmpty ? bulb.advertisedName : home.meshName
        let key = home.meshKey
        lock.withLock { lost = false }
        let connection = try await radio.connect(bulb.id, timeout: timing.connectTimeout) { [weak self] in
            guard let self else { return }
            self.lock.withLock { self.lost = true }
        }
        lock.withLock { self.connection = connection }
        let nonce = random(8)
        try await connection.write(Cync.loginChar, CyncCrypto.loginRequest(name, key, nonce: nonce))
        var reply: [UInt8] = []
        for _ in 0..<10 {  // the bulb takes a moment to answer
            try await Self.sleep(timing.loginPoll)
            reply = try await connection.read(Cync.loginChar)
            if reply.first == 0x0D || reply.first == 0x0E { break }
        }
        if reply.first == 0x0E { throw LoginRejected() }
        guard reply.first == 0x0D, reply.count >= 9 else {
            throw CyncBleError(text: "unexpected login reply \(reply.isEmpty ? "(empty)" : CyncCrypto.hex(reply))")
        }
        let sessionKey = CyncCrypto.sessionKey(name, key, ours: nonce, bulb: Array(reply[1..<9]))
        lock.withLock { sk = sessionKey }
        do {
            try await connection.notify(Cync.statusChar) { [weak self] data in self?.notified(data) }
        } catch is CancellationError {
            throw CancellationError()
        } catch {
            // Newer Cync bulbs lack the descriptor Apple's Bluetooth subscribes with, so it refuses. The bulbs still
            // send their reports after the 0x01 write below, and CoreBluetooth still passes them on.
        }
        try await connection.write(Cync.statusChar, [0x01])  // "report everyone's status"
        // The first report shows whether we have the right MAC bytes for encryption.
        _ = await firstReport.wait(timing.firstReport)
        try Task.checkCancellation()
        let reports = lock.withLock { raw }
        guard let picked = CyncBulb.pickMac4(sk: sessionKey, raws: reports, known: bulb.mac4, blob: bulb.blob) else {
            throw CyncBleError(text: "couldn't work out this bulb's encryption details")
        }
        let all = lock.withLock {
            mac4 = picked
            return raw
        }
        for report in all { decode(report) }
    }

    /** _on_notify. */
    private func notified(_ data: [UInt8]) {
        lock.lock()
        guard sk != nil, data.count >= 18 else {
            lock.unlock()
            return
        }
        if mac4 == nil {  // still logging in: keep it until we know how to decrypt
            if raw.count < 50 { raw.append(data) }
            lock.unlock()
            firstReport.set()
        } else {
            lock.unlock()
            decode(data)
        }
    }

    /** _decode. */
    private func decode(_ data: [UInt8]) {
        lock.lock()
        guard let sk, let mac4 else {
            lock.unlock()
            return
        }
        let p = CyncCrypto.decryptNotification(sk, mac4: mac4, data: data)
        guard p[7] == UInt8(Cync.opStatus) else {
            lock.unlock()
            return
        }
        for i in [10, 14] {  // each report covers two devices: node, online, level, color
            let node = Int(p[i]), online = p[i + 1], level = Int(p[i + 2]), color = Int(p[i + 3])
            if node != 0 { states[node] = CyncState(online: online != 0, level: level & 0x7F, rgb: level & 0x80 != 0, color: color) }
        }
        lock.unlock()
        changed.set()
    }

    /** The next command packet and the connection it goes out on (the sequence number moves on). */
    private func packet(_ dest: Int, _ opcode: Int, _ params: [UInt8]) -> ([UInt8], CyncConnection)? {
        lock.withLock {
            guard let sk, let mac4, let connection else { return nil }
            let packet = CyncCrypto.encryptCommand(sk, mac4: mac4, seq: seq, dest: dest, opcode: opcode, params: params)
            seq = seq < 0xFFFFFF ? seq + 1 : 1
            return (packet, connection)
        }
    }

    func send(_ dest: Int, _ opcode: Int, _ params: [UInt8] = []) async throws {
        guard let (packet, connection) = packet(dest, opcode, params) else { throw CyncBleError(text: "not connected") }
        try await connection.write(Cync.commandChar, packet)
    }

    func requestStatus() async throws {
        let connection = lock.withLock { self.connection }
        guard let connection else { throw CyncBleError(text: "not connected") }
        try await connection.write(Cync.statusChar, [0x01])
        try await send(Cync.broadcast, Cync.opStatus, [0x10])
    }

    /** wait_for: until every node reports a state that passes `wanted`; the nodes that did. */
    func waitFor(_ nodes: [Int], _ wanted: (CyncState) -> Bool, _ timeout: Double) async throws -> Set<Int> {
        let deadline = ProcessInfo.processInfo.systemUptime + timeout
        while true {
            try Task.checkCancellation()
            changed.clear()
            let now = allStates
            let good = Set(nodes.filter { now[$0].map(wanted) ?? false })
            let remaining = deadline - ProcessInfo.processInfo.systemUptime
            if good.count == Set(nodes).count || remaining <= 0 { return good }
            _ = await changed.wait(remaining)
        }
    }

    /** refresh: make sure we have a current report from every node, if they're reachable. */
    func refresh(_ nodes: [Int]) async throws {
        if try await waitFor(nodes, { _ in true }, 0.8).count < Set(nodes).count {
            try await requestStatus()
            _ = try await waitFor(nodes, { _ in true }, 1.2)
        }
    }

    func close() async {
        let connection: CyncConnection? = lock.withLock {
            let connection = self.connection
            self.connection = nil
            sk = nil
            mac4 = nil
            raw.removeAll()
            states.removeAll()
            return connection
        }
        firstReport.clear()
        await connection?.disconnect()
    }

    static func sleep(_ seconds: Double) async throws {
        try Task.checkCancellation()
        try await Task.sleep(nanoseconds: UInt64(max(0, seconds) * 1_000_000_000))
    }
}

// MARK: A whole command

/**
 * One command line, run as lights.py's main() runs it (not `serve`: the phone logs in for each command and lets go
 * at the end, so the Mac's serve or the Cync app can use the bulbs). Made per run with the box's files
 * ("config.json", the Mac's ~/.config/cync-lights/config.json) and the radio it acts through.
 */
final class CyncRun: @unchecked Sendable {
    let files: [String: String]
    let radio: CyncRadio
    let device: CyncDevice
    let timing: CyncTiming
    let configPath: String
    let random: @Sendable (Int) -> [UInt8]
    let printed = CyncPrinted()
    private let lock = NSLock()
    private var heardNothing = false

    init(files: [String: String], radio: CyncRadio, device: CyncDevice = .iPhone, timing: CyncTiming = CyncTiming(),
         configPath: String = "~/.config/cync-lights/config.json",
         random: @escaping @Sendable (Int) -> [UInt8] = { count in (0..<count).map { _ in UInt8.random(in: 0...255) } }) {
        self.files = files
        self.radio = radio
        self.device = device
        self.timing = timing
        self.configPath = configPath
        self.random = random
    }

    /** Runs the command line: {code, out, err, retry}. Throws only CancellationError (the time ran out): what was printed by then is in `printed`. */
    func run(_ argv: [String]) async throws -> CyncOutcome {
        let parsed: CyncArgs.Parsed
        switch CyncArgs.parse(argv) {
        case .needsMac: return CyncOutcome(code: 2, out: "", err: CyncCommand.needsMac + "\n", retry: false)
        case .error(let said): return CyncOutcome(code: 2, out: "", err: said, retry: false)
        case .ok(let ok): parsed = ok
        }
        do {
            let code = try await command(parsed)
            let retry = lock.withLock { heardNothing }
            return CyncOutcome(code: code, out: printed.out, err: printed.err, retry: retry)
        } catch let problem as CyncUserError {
            printed.error("lights: \(problem.message)\n")
            return CyncOutcome(code: 1, out: printed.out, err: printed.err, retry: problem.outOfRange)
        } catch let down as CyncRadioDown {
            printed.error("lights: \(device.says(down))\n")
            return CyncOutcome(code: 1, out: printed.out, err: printed.err, retry: true)
        } catch is CancellationError {
            throw CancellationError()
        } catch {
            printed.error("lights: Bluetooth problem: \(CyncMeshLink.said(error))\n")
            return CyncOutcome(code: 1, out: printed.out, err: printed.err, retry: false)
        }
    }

    /** command. */
    private func command(_ args: CyncArgs.Parsed) async throws -> Int32 {
        let homes = try CyncConfig.load(files["config.json"], path: configPath)
        if args.command == "list" {
            CyncWords.list(homes, printed)
            return 0
        }
        let everything = homes.flatMap { home in home.lights.map { CyncTarget(home: home, light: $0) } }
        if args.command == "status" {
            if args.json { return try await statusJSON(homes) }
            return try await eachHome(everything, reportAway: true) { link, lights in try await self.showStatus(link, lights) }
        }
        var targets = try CyncSelect.select(homes, args.which)
        let named = !args.which.isEmpty && !(args.which.count == 1 && CyncPy.same(CyncPy.lower(args.which[0]), "all"))
        if args.command == "toggle" {
            return try await eachHome(targets, reportAway: named) { link, lights in try await self.toggle(link, lights) }
        }
        let change: CyncChange
        switch args.command {
        case "on", "off":
            change = .power(args.command == "on")
        case "brightness", "dim":
            let level = args.number ?? 0
            change = .brightness(level)
            if level != 0 { targets = try CyncSelect.capable(targets, Cync.dimmable, "brightness", printed) }
        case "temp":
            change = .white(args.number ?? 0)
            targets = try CyncSelect.capable(targets, Cync.whiteTemp, "white temperature", printed)
        default:
            change = .color(args.rgb ?? [0, 0, 0])
            targets = try CyncSelect.capable(targets, Cync.rgb, "color", printed)
        }
        let quick = args.quick
        return try await eachHome(targets, reportAway: named) { link, lights in try await self.apply(link, lights, change, quick: quick) }
    }

    /** find_bulbs: listen for the homes' bulbs in one scan; each home's bulbs, best first (none for homes out of range). */
    private func findBulbs(_ homes: [CyncHome]) async throws -> [[CyncBulb]] {
        final class Heard: @unchecked Sendable {
            let lock = NSLock()
            var order: [[String]]
            var bulbs: [[String: CyncBulb]]
            var finished = false
            var grace: Task<Void, Never>?
            init(_ count: Int) {
                order = Array(repeating: [], count: count)
                bulbs = Array(repeating: [:], count: count)
            }
        }
        let heard = Heard(homes.count)
        let done = CyncSignal()
        let wanted = homes.map { Set($0.lights.map(\.node)).count }.reduce(0, +)
        let grace = timing.scanGrace
        let onAdvert: @Sendable (CyncAdvert) -> Void = { advert in
            heard.lock.lock()
            for (index, home) in homes.enumerated() {
                guard let bulb = CyncBulb.recognise(home, advert) else { continue }
                if heard.bulbs.allSatisfy(\.isEmpty) {
                    heard.grace = Task {
                        try? await Task.sleep(nanoseconds: UInt64(grace * 1_000_000_000))
                        if !Task.isCancelled { done.set() }
                    }
                }
                if heard.bulbs[index][advert.id] == nil { heard.order[index].append(advert.id) }
                heard.bulbs[index][advert.id] = bulb
                break
            }
            let count = heard.bulbs.map { Set($0.values.compactMap { $0.light?.node }).count }.reduce(0, +)
            heard.lock.unlock()
            if count >= wanted { done.set() }
        }
        let printed = self.printed
        let hintAfter = timing.lookingHint
        let hint = Task {
            try? await Task.sleep(nanoseconds: UInt64(hintAfter * 1_000_000_000))
            let cancelled = Task.isCancelled
            heard.lock.withLock {
                if !cancelled && !heard.finished && heard.bulbs.allSatisfy(\.isEmpty) { printed.error("Looking for your bulbs...\n") }
            }
        }
        do {
            try await radio.scan(onAdvert)
        } catch {
            hint.cancel()
            await radio.stopScan()
            throw error
        }
        _ = await done.wait(timing.scanTimeout)
        heard.lock.withLock {
            heard.finished = true
            heard.grace?.cancel()
        }
        hint.cancel()
        await radio.stopScan()
        try Task.checkCancellation()
        return heard.lock.withLock {
            homes.indices.map { index in CyncBulb.ranked(heard.order[index].compactMap { heard.bulbs[index][$0] }) }
        }
    }

    /**
     * each_home: run `action` on the targeted lights in every home that's within Bluetooth range, logging in to one
     * bulb of each in turn and letting go after. `quiet` prints nothing of its own (for --json).
     */
    private func eachHome(_ targets: [CyncTarget], reportAway: Bool, quiet: Bool = false,
                          _ action: @escaping (CyncMeshLink, [CyncLight]) async throws -> Int32) async throws -> Int32 {
        var homes: [CyncHome] = []
        for target in targets where !homes.contains(where: { $0 === target.home }) { homes.append(target.home) }
        let nearby = try await findBulbs(homes)
        let here = homes.indices.filter { !nearby[$0].isEmpty }
        if here.isEmpty {
            lock.withLock { heardNothing = true }
            let where_ = homes.map { "\"\($0.name)\"" }.joined(separator: " or ")
            throw CyncUserError(message: "Couldn't hear any bulbs from \(where_). Check they have power (wall switch on) "
                                    + "and this Mac is within Bluetooth range; `lights scan` shows what it can hear.", outOfRange: true)
        }
        var code: Int32 = 0
        for (index, home) in homes.enumerated() {
            if !here.contains(index) {
                if reportAway && !quiet { printed.print("- \(home.name): out of Bluetooth range, skipped") }
                continue
            }
            if here.count > 1 && !quiet { printed.print("\(home.name):") }
            let lights = targets.filter { $0.home === home }.map(\.light)
            let link = CyncMeshLink(home: home, bulbs: nearby[index], radio: radio, timing: timing, random: random)
            try await link.open()
            do {
                code = max(code, try await action(link, lights))
            } catch {
                await link.close()
                throw error
            }
            await link.close()
        }
        return code
    }

    /**
     * apply: send a change, wait for the bulbs to report it, resend once to any that didn't. Every light in the home at
     * once goes out as one broadcast the mesh relays. `quick` sends and doesn't wait (a slider being dragged).
     */
    private func apply(_ link: CyncMeshLink, _ lights: [CyncLight], _ change: CyncChange, quick: Bool) async throws -> Int32 {
        var pending = lights
        let everyone = Set(link.home.lights.map(\.node))
        for attempt in 0..<2 {
            if attempt == 0 && pending.count > 1 && Set(pending.map(\.node)) == everyone {
                for (opcode, params) in change.packets {
                    try await link.send(Cync.broadcast, opcode, params)
                    try await CyncMeshLink.sleep(timing.sendGap)
                }
            } else {
                for light in pending {
                    for (opcode, params) in change.packets {
                        try await link.send(light.node, opcode, params)
                        try await CyncMeshLink.sleep(timing.sendGap)
                    }
                }
            }
            if quick {
                for light in lights { printed.print("→ \(light.name): sent \"\(change.label)\"") }
                return 0
            }
            let nodes = pending.map(\.node)
            if try await link.waitFor(nodes, change.wanted, timing.confirmTimeout).count < Set(nodes).count {
                try await link.requestStatus()
                _ = try await link.waitFor(nodes, change.wanted, 1.0)
            }
            pending = pending.filter { light in
                guard let state = link.state(light.node) else { return true }
                return state.online && !change.wanted(state)  // offline bulbs aren't worth a retry
            }
            if pending.isEmpty || attempt == 1 { break }
        }
        for light in lights {
            let state = link.state(light.node)
            if let state, change.wanted(state) {
                printed.print("✓ \(light.name): \(state.describe)")
            } else if let state, !state.online {
                printed.print("✗ \(light.name): \(state.describe)")
            } else {
                printed.print("? \(light.name): sent \"\(change.label)\" but the bulb didn't confirm")
            }
        }
        return 0
    }

    /** toggle: off if any are on, otherwise on. */
    private func toggle(_ link: CyncMeshLink, _ lights: [CyncLight]) async throws -> Int32 {
        try await link.refresh(lights.map(\.node))
        let anyOn = lights.contains { link.state($0.node)?.on ?? false }
        return try await apply(link, lights, .power(!anyOn), quick: false)
    }

    /** show_status. */
    private func showStatus(_ link: CyncMeshLink, _ lights: [CyncLight]) async throws -> Int32 {
        try await link.refresh(lights.map(\.node))
        let width = lights.map { CyncPy.count($0.name) }.max() ?? 0
        for light in lights {
            printed.print("  \(CyncPy.padded(light.name, width))  \(link.state(light.node)?.describe ?? "no reply (out of range or no power?)")")
        }
        return 0
    }

    /** status_json: never an OutOfRange error; homes not heard are said to be out of range. */
    private func statusJSON(_ homes: [CyncHome]) async throws -> Int32 {
        let seenLock = NSLock()
        var seen: [ObjectIdentifier: [Int: CyncState]] = [:]
        do {
            _ = try await eachHome(homes.flatMap { home in home.lights.map { CyncTarget(home: home, light: $0) } }, reportAway: false, quiet: true) { link, lights in
                try await link.refresh(lights.map(\.node))
                let states = link.allStates
                seenLock.withLock { seen[ObjectIdentifier(link.home)] = states }
                return 0
            }
        } catch let problem as CyncUserError where problem.outOfRange {
        }
        printed.print(CyncWords.stateReport(homes, seen).text)
        return 0
    }
}
