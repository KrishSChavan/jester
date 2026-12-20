import Foundation

/*
 * His scripts' words on this phone, for when his server can't be reached (the user, 2026-12-18): which control a
 * sentence asks for, among the scripts this phone holds; that step's arguments, from the manifest alone; and what he
 * says after, worded as his server words it. A port of script-words.js (the matcher), the parts of script-manifest.js
 * and scripts.js it uses, voice-commands.js numberFrom and timed-words.js. Foundation alone, so
 * tools/script-words-check.swift builds it with swiftc on the Mac and checks it against what the real JS answers
 * (tools/script-words-vectors.mjs), vector for vector.
 *
 * Byte for byte means JS's rules, not Swift's: text is UTF-16 code units, compared one by one (Swift's == calls "é"
 * and "e" with a combining accent the same, the JS doesn't); toLowerCase with its final sigma, and JS's own whitespace
 * (U+FEFF is, U+0085 isn't); numbers written and read as String(n), Number(s) and toFixed do; each regular expression
 * matched by hand as JS's engine would match it. A word read off an object's prototype isn't copied ("constructor" is
 * a key of every JS object): a phrase no one would say, where the JS itself goes wrong.
 */

// MARK: Text as JS has it

/** A JS string: UTF-16 code units, compared one by one. */
struct JSString: Hashable, ExpressibleByStringLiteral, CustomStringConvertible {
    var u: [UInt16]

    init(_ units: [UInt16]) { u = units }
    init(_ text: String) { u = Array(text.utf16) }
    init(stringLiteral value: String) { u = Array(value.utf16) }

    var string: String { String(decoding: u, as: UTF16.self) }
    var description: String { string }
    var isEmpty: Bool { u.isEmpty }
    var count: Int { u.count }

    static func + (a: JSString, b: JSString) -> JSString { JSString(a.u + b.u) }

    /** slice(from, to), with JS's ends: negative from the end, past it clamped. */
    func slice(_ from: Int, _ to: Int? = nil) -> JSString {
        let n = u.count
        func at(_ i: Int) -> Int { i < 0 ? Swift.max(0, n + i) : Swift.min(i, n) }
        let a = at(from), b = at(to ?? n)
        return a < b ? JSString(Array(u[a..<b])) : JSString([])
    }

    func starts(with p: JSString, at i: Int = 0) -> Bool {
        guard i >= 0, i + p.u.count <= u.count else { return false }
        for k in 0..<p.u.count where u[i + k] != p.u[k] { return false }
        return true
    }

    func ends(with p: JSString) -> Bool { u.count >= p.u.count && starts(with: p, at: u.count - p.u.count) }

    /** includes(p): anywhere in it. */
    func contains(_ p: JSString) -> Bool {
        guard p.u.count <= u.count else { return false }
        return (0...(u.count - p.u.count)).contains { starts(with: p, at: $0) }
    }
}

/** A JSON value as the JS holds it, undefined kept apart from null. */
indirect enum JSAny {
    case undefined
    case null
    case bool(Bool)
    case number(Double)
    case string(JSString)
    case array([JSAny])
    case object(JSObject)

    /** value?.key: undefined on anything but an object, or for a key it hasn't. */
    subscript(key: JSString) -> JSAny {
        if case .object(let object) = self { return object[key] ?? .undefined }
        return .undefined
    }

    var text: JSString? { if case .string(let s) = self { return s }; return nil }
    var number: Double? { if case .number(let n) = self { return n }; return nil }
    var items: [JSAny]? { if case .array(let a) = self { return a }; return nil }
    var isObject: Bool { if case .object = self { return true }; return false }
    var isNullish: Bool {
        switch self {
        case .undefined, .null: return true
        default: return false
        }
    }

    /** JS's ToBoolean. */
    var truthy: Bool {
        switch self {
        case .undefined, .null: return false
        case .bool(let b): return b
        case .number(let n): return n != 0 && !n.isNaN
        case .string(let s): return !s.isEmpty
        case .array, .object: return true
        }
    }

    /**
     * From JSONSerialization's objects: the app's manifests and scenes, as Sealed.swift and PhoneHands keep them. Their
     * keys lose their order on the way, which nothing here reads.
     */
    init(foundation value: Any?) {
        switch value {
        case nil:
            self = .undefined
        case is NSNull:
            self = .null
        case let text as String:
            self = .string(JSString(text))
        case let number as NSNumber:
            self = CFGetTypeID(number) == CFBooleanGetTypeID() ? .bool(number.boolValue) : .number(number.doubleValue)
        case let list as [Any]:
            self = .array(list.map { JSAny(foundation: $0) })
        case let table as [String: Any]:
            var object = JSObject()
            for key in table.keys.sorted() { object.set(JSString(key), JSAny(foundation: table[key])) }
            self = .object(object)
        default:
            self = .undefined
        }
    }
}

/** A JS object's own keys and values: a key set again keeps its place, as JSON.parse and Object.fromEntries keep it. */
struct JSObject {
    private(set) var keys: [JSString] = []
    private var table: [JSString: JSAny] = [:]

    init() {}
    init(_ pairs: [(JSString, JSAny)]) {
        for (key, value) in pairs { set(key, value) }
    }

    subscript(key: JSString) -> JSAny? { table[key] }

    mutating func set(_ key: JSString, _ value: JSAny) {
        if table.updateValue(value, forKey: key) == nil { keys.append(key) }
    }

    /** Its keys in JS's order (Object.entries): array indices first, ascending, then the rest as they were made. */
    var entries: [(key: JSString, value: JSAny)] {
        let indices = keys.compactMap { key in JS.arrayIndex(key).map { (key, $0) } }.sorted { $0.1 < $1.1 }.map(\.0)
        let rest = keys.filter { JS.arrayIndex($0) == nil }
        return (indices + rest).map { ($0, table[$0]!) }
    }
}

/** JS's own rules for text and numbers, where Swift's differ. */
enum JS {
    /** \s, and what trim() takes off: JS's WhiteSpace and LineTerminator. */
    static func isSpace(_ c: UInt16) -> Bool {
        switch c {
        case 0x09...0x0D, 0x20, 0xA0, 0x1680, 0x2000...0x200A, 0x2028, 0x2029, 0x202F, 0x205F, 0x3000, 0xFEFF: return true
        default: return false
        }
    }

    static func isDigit(_ c: UInt16) -> Bool { c >= 0x30 && c <= 0x39 }
    /** \w and \b's word characters, without the u flag: ASCII alone. */
    static func isWord(_ c: UInt16) -> Bool { isDigit(c) || (c >= 0x41 && c <= 0x5A) || (c >= 0x61 && c <= 0x7A) || c == 0x5F }
    static func isTerminator(_ c: UInt16) -> Bool { c == 0x0A || c == 0x0D || c == 0x2028 || c == 0x2029 }

    static func trim(_ s: JSString) -> JSString {
        var a = 0, b = s.u.count
        while a < b, isSpace(s.u[a]) { a += 1 }
        while b > a, isSpace(s.u[b - 1]) { b -= 1 }
        return a == 0 && b == s.u.count ? s : JSString(Array(s.u[a..<b]))
    }

    /** replace(/\s+/g, ' ') */
    static func collapse(_ s: JSString) -> JSString {
        var out: [UInt16] = []
        out.reserveCapacity(s.u.count)
        var inRun = false
        for c in s.u {
            if isSpace(c) {
                if !inRun { out.append(0x20) }
                inRun = true
            } else {
                out.append(c)
                inRun = false
            }
        }
        return JSString(out)
    }

    /** split(c): every piece, empty ones too. */
    static func split(_ s: JSString, _ separator: UInt16) -> [JSString] {
        var parts: [JSString] = []
        var start = 0
        for (i, c) in s.u.enumerated() where c == separator {
            parts.append(JSString(Array(s.u[start..<i])))
            start = i + 1
        }
        parts.append(JSString(Array(s.u[start...])))
        return parts
    }

    static func join<S: Sequence>(_ parts: S, _ separator: JSString) -> JSString where S.Element == JSString {
        var out: [UInt16] = []
        var first = true
        for part in parts {
            if !first { out += separator.u }
            out += part.u
            first = false
        }
        return JSString(out)
    }

    // MARK: Case

    /** The code point at i, and how many units it takes; nil for a lone surrogate. */
    private static func scalar(_ u: [UInt16], _ i: Int) -> (Unicode.Scalar?, Int) {
        let c = u[i]
        if c >= 0xD800, c <= 0xDBFF, i + 1 < u.count, u[i + 1] >= 0xDC00, u[i + 1] <= 0xDFFF {
            return (Unicode.Scalar(0x10000 + ((UInt32(c) - 0xD800) << 10) + (UInt32(u[i + 1]) - 0xDC00)), 2)
        }
        return (Unicode.Scalar(UInt32(c)), 1)
    }

    /** The code point that ends just before i. */
    private static func scalar(before i: Int, _ u: [UInt16]) -> (Unicode.Scalar?, Int) {
        let c = u[i - 1]
        if c >= 0xDC00, c <= 0xDFFF, i >= 2, u[i - 2] >= 0xD800, u[i - 2] <= 0xDBFF {
            return (Unicode.Scalar(0x10000 + ((UInt32(u[i - 2]) - 0xD800) << 10) + (UInt32(c) - 0xDC00)), 2)
        }
        return (Unicode.Scalar(UInt32(c)), 1)
    }

    /**
     * toLowerCase: each code point's full lowercase, and Σ as ς at a word's end (Unicode's Final_Sigma, as ICU reads
     * it: a case-ignorable character is passed over before asking whether one is cased). Swift's lowercased() has no
     * final sigma: "ΟΔΟΣ" would be "οδοσ".
     */
    static func lower(_ s: JSString) -> JSString {
        let u = s.u
        var out: [UInt16] = []
        out.reserveCapacity(u.count)
        var i = 0
        while i < u.count {
            let c = u[i]
            if c < 0x80 {
                out.append(c >= 0x41 && c <= 0x5A ? c + 0x20 : c)
                i += 1
                continue
            }
            let (found, length) = scalar(u, i)
            if let found {
                if found.value == 0x3A3 { out.append(finalSigma(u, i, length) ? 0x3C2 : 0x3C3) }
                else { out += Array(found.properties.lowercaseMapping.utf16) }
            } else {
                out.append(c)
            }
            i += length
        }
        return JSString(out)
    }

    private static func finalSigma(_ u: [UInt16], _ i: Int, _ length: Int) -> Bool {
        var j = i
        var before = false
        while j > 0 {
            let (found, size) = scalar(before: j, u)
            j -= size
            guard let found else { break }
            if found.properties.isCaseIgnorable { continue }
            before = found.properties.isCased
            break
        }
        guard before else { return false }
        var k = i + length
        while k < u.count {
            let (found, size) = scalar(u, k)
            k += size
            guard let found else { return true }
            if found.properties.isCaseIgnorable { continue }
            return !found.properties.isCased
        }
        return true
    }

    /** toUpperCase: each code point's full uppercase ("ß" is "SS"). */
    static func upper(_ s: JSString) -> JSString {
        let u = s.u
        var out: [UInt16] = []
        var i = 0
        while i < u.count {
            let c = u[i]
            if c < 0x80 {
                out.append(c >= 0x61 && c <= 0x7A ? c - 0x20 : c)
                i += 1
                continue
            }
            let (found, length) = scalar(u, i)
            if let found { out += Array(found.properties.uppercaseMapping.utf16) } else { out.append(c) }
            i += length
        }
        return JSString(out)
    }

    /**
     * A unit as a regular expression with the i flag and no u flag compares it (Canonicalize): its uppercase if that's
     * one unit, and never from past ASCII into it ("ſ" isn't an "s" to it).
     */
    static func canon(_ c: UInt16) -> UInt16 {
        if c < 0x80 { return c >= 0x61 && c <= 0x7A ? c - 0x20 : c }
        guard let found = Unicode.Scalar(UInt32(c)) else { return c }
        let up = Array(found.properties.uppercaseMapping.utf16)
        return up.count == 1 && up[0] >= 0x80 ? up[0] : c
    }

    /** Whether `p` is at i, any case, as /i compares (p's own units, each against one). */
    static func startsCaseless(_ s: JSString, _ p: JSString, at i: Int = 0) -> Bool {
        guard i >= 0, i + p.u.count <= s.u.count else { return false }
        for k in 0..<p.u.count where canon(s.u[i + k]) != canon(p.u[k]) { return false }
        return true
    }

    // MARK: Numbers

    /** String(n): JS's shortest digits that read back as n, laid out as JS lays them out. */
    static func string(_ n: Double) -> JSString {
        if n.isNaN { return "NaN" }
        if n == 0 { return "0" }
        if n.isInfinite { return n < 0 ? "-Infinity" : "Infinity" }
        if n < 0 { return "-" + string(-n) }
        let (digits, point) = shortest(n)
        let k = digits.count
        let zero: UInt16 = 0x30
        var out: [UInt16]
        if k <= point, point <= 21 {
            out = digits + [UInt16](repeating: zero, count: point - k)
        } else if 0 < point, point <= 21 {
            out = Array(digits[0..<point]) + [0x2E] + Array(digits[point...])
        } else if -6 < point, point <= 0 {
            out = [zero, 0x2E] + [UInt16](repeating: zero, count: -point) + digits
        } else {
            let e = point - 1
            let exponent = Array(((e < 0 ? "-" : "+") + String(Swift.abs(e))).utf16)
            out = k == 1 ? digits + [0x65] + exponent : [digits[0], 0x2E] + Array(digits[1...]) + [0x65] + exponent
        }
        return JSString(out)
    }

    /**
     * n's shortest round-trip digits, with no zeros at either end, and where the point goes (n = 0.digits × 10^point).
     * Swift's description is the same shortest, nearest digits; only its layout differs ("1e+16", "100.0").
     */
    private static func shortest(_ n: Double) -> ([UInt16], Int) {
        let text = Array(n.description.utf16)
        var mantissa = text[...]
        var exponent = 0
        if let e = text.firstIndex(where: { $0 == 0x65 || $0 == 0x45 }) {
            mantissa = text[..<e]
            exponent = Int(String(decoding: text[(e + 1)...], as: UTF16.self)) ?? 0
        }
        var digits: [UInt16] = []
        var whole = 0
        var past = false
        for c in mantissa {
            if c == 0x2E {
                past = true
                continue
            }
            digits.append(c)
            if !past { whole += 1 }
        }
        var lead = 0
        while lead < digits.count - 1, digits[lead] == 0x30 { lead += 1 }
        digits.removeFirst(lead)
        while digits.count > 1, digits.last == 0x30 { digits.removeLast() }
        return (digits, whole + exponent - lead)
    }

    /**
     * Number(s): JS's own reading. Its whitespace trimmed, empty is 0; 0x, 0o and 0b whole numbers with no sign;
     * Infinity with or without one; ASCII digits alone ("１２" is NaN), no "_". Swift's Double(s) reads "0x1A" and
     * isn't asked anything it would read differently: the literal is checked here, then rebuilt plainly.
     */
    static func number(_ s: JSString) -> Double {
        let t = trim(s).u
        if t.isEmpty { return 0 }
        if t.count > 2, t[0] == 0x30 {
            switch t[1] {
            case 0x78, 0x58: return integer(t[2...], bits: 4)
            case 0x6F, 0x4F: return integer(t[2...], bits: 3)
            case 0x62, 0x42: return integer(t[2...], bits: 1)
            default: break
            }
        }
        var i = 0
        var negative = false
        if t[0] == 0x2B || t[0] == 0x2D {
            negative = t[0] == 0x2D
            i = 1
        }
        if Array(t[i...]) == Array("Infinity".utf16) { return negative ? -.infinity : .infinity }
        var whole: [UInt16] = []
        var fraction: [UInt16] = []
        while i < t.count, isDigit(t[i]) {
            whole.append(t[i])
            i += 1
        }
        if i < t.count, t[i] == 0x2E {
            i += 1
            while i < t.count, isDigit(t[i]) {
                fraction.append(t[i])
                i += 1
            }
        }
        if whole.isEmpty, fraction.isEmpty { return .nan }
        var exponent: [UInt16] = [0x30]
        if i < t.count, t[i] == 0x65 || t[i] == 0x45 {
            i += 1
            var sign: [UInt16] = []
            if i < t.count, t[i] == 0x2B || t[i] == 0x2D {
                sign = [t[i]]
                i += 1
            }
            var digits: [UInt16] = []
            while i < t.count, isDigit(t[i]) {
                digits.append(t[i])
                i += 1
            }
            if digits.isEmpty { return .nan }
            exponent = sign + digits
        }
        if i != t.count { return .nan }
        var literal: [UInt16] = negative ? [0x2D] : []
        literal += whole.isEmpty ? [0x30] : whole
        literal.append(0x2E)
        literal += fraction.isEmpty ? [0x30] : fraction
        literal.append(0x65)
        literal += exponent
        return Double(String(decoding: literal, as: UTF16.self)) ?? .nan
    }

    /** A 0x, 0o or 0b number's digits, rounded to a double as JS rounds them: to nearest, a tie to even. */
    private static func integer(_ digits: ArraySlice<UInt16>, bits: Int) -> Double {
        var all: [Bool] = []
        for c in digits {
            let value: Int
            switch c {
            case 0x30...0x39: value = Int(c) - 0x30
            case 0x61...0x66: value = Int(c) - 0x61 + 10
            case 0x41...0x46: value = Int(c) - 0x41 + 10
            default: return .nan
            }
            guard value < 1 << bits else { return .nan }
            for b in stride(from: bits - 1, through: 0, by: -1) { all.append((value >> b) & 1 == 1) }
        }
        guard let first = all.firstIndex(of: true) else { return 0 }
        let used = Array(all[first...])
        var mantissa: UInt64 = 0
        for bit in used.prefix(53) { mantissa = mantissa << 1 | (bit ? 1 : 0) }
        guard used.count > 53 else { return Double(mantissa) }
        if used[53], mantissa & 1 == 1 || used[54...].contains(true) { mantissa += 1 }
        return Double(sign: .plus, exponent: used.count - 53, significand: Double(mantissa))
    }

    /** Math.round: the nearest whole number, a half up (toward +∞), and -0 for what rounds to 0 from below. */
    static func round(_ x: Double) -> Double {
        if !x.isFinite || x == x.rounded(.towardZero) { return x }
        let floor = x.rounded(.down)
        let r = x - floor >= 0.5 ? floor + 1 : floor
        return r == 0 && x < 0 ? -0.0 : r
    }

    /** Math.max of two: NaN wins, and +0 is above -0. */
    static func mathMax(_ a: Double, _ b: Double) -> Double {
        if a.isNaN || b.isNaN { return .nan }
        if a == 0, b == 0 { return a.sign == .minus && b.sign == .minus ? -0.0 : 0.0 }
        return a > b ? a : b
    }

    /** Math.min of two: NaN wins, and -0 is below +0. */
    static func mathMin(_ a: Double, _ b: Double) -> Double {
        if a.isNaN || b.isNaN { return .nan }
        if a == 0, b == 0 { return a.sign == .minus || b.sign == .minus ? -0.0 : 0.0 }
        return a < b ? a : b
    }

    /**
     * Number(x.toFixed(6)). printf's "%.6f" is the exact decimal rounded, but a tie goes to even there and to the
     * larger in toFixed; a tie is x·10⁶ ending in exactly ½, which for a double means x·128 is odd.
     */
    static func fixed6(_ x: Double) -> Double {
        if x.isNaN { return .nan }
        if Swift.abs(x) >= 1e21 { return x }
        let a = Swift.abs(x)
        var text = Array(String(format: "%.6f", a).utf16)
        let scaled = a * 128
        if scaled == scaled.rounded(.towardZero), scaled.truncatingRemainder(dividingBy: 2) == 1 {
            text = Array(String(format: "%.7f", a).utf16.dropLast())
            var i = text.count - 1
            while i >= 0 {
                if text[i] == 0x2E {
                    i -= 1
                    continue
                }
                if text[i] == 0x39 {
                    text[i] = 0x30
                    i -= 1
                } else {
                    text[i] += 1
                    break
                }
            }
            if i < 0 { text.insert(0x31, at: 0) }
        }
        let value = Double(String(decoding: text, as: UTF16.self)) ?? .nan
        return x < 0 ? -value : value
    }

    /** An array index as an object orders its keys by: "0" to "4294967294", written as String(n) would. */
    static func arrayIndex(_ key: JSString) -> UInt64? {
        let u = key.u
        guard !u.isEmpty, u.count <= 10, u.allSatisfy(isDigit), u.count == 1 || u[0] != 0x30 else { return nil }
        var value: UInt64 = 0
        for c in u { value = value * 10 + UInt64(c - 0x30) }
        return value <= 4_294_967_294 ? value : nil
    }

    // MARK: Values

    /** String(value). */
    static func string(_ value: JSAny) -> JSString {
        switch value {
        case .undefined: return "undefined"
        case .null: return "null"
        case .bool(let b): return b ? "true" : "false"
        case .number(let n): return string(n)
        case .string(let s): return s
        case .array(let items): return join(items.map { $0.isNullish ? JSString("") : string($0) }, ",")
        case .object: return "[object Object]"
        }
    }

    /** a === b, for what's compared here: two objects are never the same one. */
    static func same(_ a: JSAny, _ b: JSAny) -> Bool {
        switch (a, b) {
        case (.undefined, .undefined), (.null, .null): return true
        case (.bool(let x), .bool(let y)): return x == y
        case (.number(let x), .number(let y)): return x == y
        case (.string(let x), .string(let y)): return x == y
        default: return false
        }
    }
}

// MARK: JSON, as JSON.parse and JSON.stringify have it

enum JSONText {
    /** JSON.parse, or nil where it would throw. Nested past a depth no script prints is refused. */
    static func parse(_ text: JSString) -> JSAny? {
        var reader = Reader(u: text.u)
        reader.skipSpace()
        guard let value = reader.value(depth: 0) else { return nil }
        reader.skipSpace()
        return reader.i == reader.u.count ? value : nil
    }

    private struct Reader {
        let u: [UInt16]
        var i = 0

        mutating func skipSpace() {
            while i < u.count, u[i] == 0x20 || u[i] == 0x09 || u[i] == 0x0A || u[i] == 0x0D { i += 1 }
        }

        mutating func value(depth: Int) -> JSAny? {
            guard i < u.count, depth < 1000 else { return nil }
            switch u[i] {
            case 0x7B: return object(depth)
            case 0x5B: return array(depth)
            case 0x22: return string().map { .string($0) }
            case 0x74: return word("true", .bool(true))
            case 0x66: return word("false", .bool(false))
            case 0x6E: return word("null", .null)
            default: return number()
            }
        }

        mutating func word(_ word: JSString, _ value: JSAny) -> JSAny? {
            guard JSString(u).starts(with: word, at: i) else { return nil }
            i += word.count
            return value
        }

        mutating func object(_ depth: Int) -> JSAny? {
            i += 1
            var object = JSObject()
            skipSpace()
            if i < u.count, u[i] == 0x7D {
                i += 1
                return .object(object)
            }
            while true {
                skipSpace()
                guard i < u.count, u[i] == 0x22, let key = string() else { return nil }
                skipSpace()
                guard i < u.count, u[i] == 0x3A else { return nil }
                i += 1
                skipSpace()
                guard let value = value(depth: depth + 1) else { return nil }
                object.set(key, value)
                skipSpace()
                guard i < u.count else { return nil }
                if u[i] == 0x2C {
                    i += 1
                    continue
                }
                guard u[i] == 0x7D else { return nil }
                i += 1
                return .object(object)
            }
        }

        mutating func array(_ depth: Int) -> JSAny? {
            i += 1
            var items: [JSAny] = []
            skipSpace()
            if i < u.count, u[i] == 0x5D {
                i += 1
                return .array(items)
            }
            while true {
                skipSpace()
                guard let item = value(depth: depth + 1) else { return nil }
                items.append(item)
                skipSpace()
                guard i < u.count else { return nil }
                if u[i] == 0x2C {
                    i += 1
                    continue
                }
                guard u[i] == 0x5D else { return nil }
                i += 1
                return .array(items)
            }
        }

        mutating func string() -> JSString? {
            i += 1
            var out: [UInt16] = []
            while i < u.count {
                let c = u[i]
                if c == 0x22 {
                    i += 1
                    return JSString(out)
                }
                if c < 0x20 { return nil }
                guard c == 0x5C else {
                    out.append(c)
                    i += 1
                    continue
                }
                guard i + 1 < u.count else { return nil }
                let escaped = u[i + 1]
                i += 2
                switch escaped {
                case 0x22, 0x5C, 0x2F: out.append(escaped)
                case 0x62: out.append(0x08)
                case 0x66: out.append(0x0C)
                case 0x6E: out.append(0x0A)
                case 0x72: out.append(0x0D)
                case 0x74: out.append(0x09)
                case 0x75:
                    guard i + 4 <= u.count else { return nil }
                    var unit: UInt16 = 0
                    for c in u[i..<(i + 4)] {
                        let digit: UInt16
                        switch c {
                        case 0x30...0x39: digit = c - 0x30
                        case 0x61...0x66: digit = c - 0x61 + 10
                        case 0x41...0x46: digit = c - 0x41 + 10
                        default: return nil
                        }
                        unit = unit << 4 | digit
                    }
                    out.append(unit)
                    i += 4
                default:
                    return nil
                }
            }
            return nil
        }

        mutating func number() -> JSAny? {
            let start = i
            if i < u.count, u[i] == 0x2D { i += 1 }
            guard i < u.count, JS.isDigit(u[i]) else { return nil }
            if u[i] == 0x30 { i += 1 } else { while i < u.count, JS.isDigit(u[i]) { i += 1 } }
            if i < u.count, u[i] == 0x2E {
                i += 1
                guard i < u.count, JS.isDigit(u[i]) else { return nil }
                while i < u.count, JS.isDigit(u[i]) { i += 1 }
            }
            if i < u.count, u[i] == 0x65 || u[i] == 0x45 {
                i += 1
                if i < u.count, u[i] == 0x2B || u[i] == 0x2D { i += 1 }
                guard i < u.count, JS.isDigit(u[i]) else { return nil }
                while i < u.count, JS.isDigit(u[i]) { i += 1 }
            }
            return Double(String(decoding: u[start..<i], as: UTF16.self)).map { .number($0) }
        }
    }

    /** JSON.stringify: a key whose value is undefined left out, NaN and the infinities as null, -0 as 0. */
    static func stringify(_ value: JSAny) -> JSString {
        var out: [UInt16] = []
        write(value, &out)
        return JSString(out)
    }

    private static func write(_ value: JSAny, _ out: inout [UInt16]) {
        switch value {
        case .undefined, .null:
            out += Array("null".utf16)
        case .bool(let b):
            out += Array((b ? "true" : "false").utf16)
        case .number(let n):
            out += n.isFinite ? JS.string(n).u : Array("null".utf16)
        case .string(let s):
            quote(s, &out)
        case .array(let items):
            out.append(0x5B)
            for (k, item) in items.enumerated() {
                if k > 0 { out.append(0x2C) }
                write(item, &out)
            }
            out.append(0x5D)
        case .object(let object):
            out.append(0x7B)
            var first = true
            for (key, item) in object.entries {
                if case .undefined = item { continue }
                if !first { out.append(0x2C) }
                first = false
                quote(key, &out)
                out.append(0x3A)
                write(item, &out)
            }
            out.append(0x7D)
        }
    }

    private static func quote(_ s: JSString, _ out: inout [UInt16]) {
        let hex = Array("0123456789abcdef".utf16)
        func escape(_ c: UInt16) {
            out += [0x5C, 0x75, hex[Int(c >> 12)], hex[Int((c >> 8) & 0xF)], hex[Int((c >> 4) & 0xF)], hex[Int(c & 0xF)]]
        }
        let u = s.u
        out.append(0x22)
        for (i, c) in u.enumerated() {
            switch c {
            case 0x22: out += [0x5C, 0x22]
            case 0x5C: out += [0x5C, 0x5C]
            case 0x08: out += [0x5C, 0x62]
            case 0x0C: out += [0x5C, 0x66]
            case 0x0A: out += [0x5C, 0x6E]
            case 0x0D: out += [0x5C, 0x72]
            case 0x09: out += [0x5C, 0x74]
            case 0x00..<0x20: escape(c)
            case 0xD800...0xDBFF:
                if i + 1 < u.count, u[i + 1] >= 0xDC00, u[i + 1] <= 0xDFFF { out.append(c) } else { escape(c) }
            case 0xDC00...0xDFFF:
                if i > 0, u[i - 1] >= 0xD800, u[i - 1] <= 0xDBFF { out.append(c) } else { escape(c) }
            default: out.append(c)
            }
        }
        out.append(0x22)
    }
}

// MARK: A manifest, as the matcher reads it

/**
 * A block's checked manifest (script-manifest.js checkManifest's): on this phone, the one that came inside the box his
 * Mac signed (Sealed.swift). Read as the Mac checked it; anything that isn't shaped like a checked control is left
 * out, so nothing odd is ever run.
 */
struct ScriptManifest {
    struct AimChoice {
        let label: JSString
        let value: JSString
        let said: JSString
        let chip: Bool
        let words: [JSString]
        /** Its value, label and words in lower case, for aimChoice. */
        let lowered: [JSString]
    }

    struct Aim {
        let label: JSString
        let all: JSString
        let choices: [AimChoice]
    }

    struct Choice {
        let label: JSString
        let value: JSString
        let color: JSString?
        let lowValue: JSString
        let lowLabel: JSString
    }

    struct NameAt {
        let at: Double
        let name: JSString
    }

    /** One way of saying a control: its words, its slots as written, and a value it fixes (nil: it fixes none). */
    struct Phrase {
        let say: JSString
        let value: JSAny?
        let tokens: [JSString]
        /** Its words of its own, not slots: of two phrases that fit, the one with more wins. */
        let own: Int

        init(say: JSString, value: JSAny?) {
            self.say = say
            self.value = value
            tokens = ScriptWords.patternWords(say)
            own = tokens.filter { $0.u.first != 0x7B }.count
        }
    }

    struct Control {
        let id: JSString
        let kind: JSString
        let label: JSString
        let args: [JSString]
        let askFirst: Bool
        let done: JSString
        let words: [Phrase]
        let min: Double
        let max: Double
        let step: Double
        let unit: JSString
        let drag: [JSString]
        let names: [NameAt]
        let choices: [Choice]?
        let hint: JSString

        init?(_ raw: JSAny) {
            guard raw.isObject, let id = raw["id"].text, !id.isEmpty, let kind = raw["kind"].text, ScriptWords.kinds.contains(kind),
                  let list = raw["args"].items, !list.isEmpty, list.allSatisfy({ $0.text != nil }) else { return nil }
            self.id = id
            self.kind = kind
            label = raw["label"].text ?? ""
            args = list.compactMap(\.text)
            if case .bool(true) = raw["askFirst"] { askFirst = true } else { askFirst = false }
            done = raw["done"].text ?? ""
            words = (raw["words"].items ?? []).compactMap { (entry: JSAny) -> Phrase? in
                if let say = entry.text { return say.isEmpty ? nil : Phrase(say: say, value: nil) }
                guard case .object(let object) = entry, let say = entry["say"].text, !say.isEmpty else { return nil }
                return Phrase(say: say, value: object["value"])
            }
            if kind == "slider" {
                guard let low = raw["min"].number, let high = raw["max"].number, low.isFinite, high.isFinite, low < high else { return nil }
                min = low
                max = high
                let given = raw["step"].number ?? 1
                step = given.isFinite && given > 0 ? given : 1
            } else {
                min = .nan
                max = .nan
                step = 1
            }
            unit = raw["unit"].text ?? ""
            drag = (raw["drag"].items ?? []).compactMap(\.text)
            names = (raw["names"].items ?? []).compactMap { (entry: JSAny) -> NameAt? in
                guard let at = entry["at"].number, at.isFinite, let name = entry["name"].text, !name.isEmpty else { return nil }
                return NameAt(at: at, name: name)
            }
            if kind == "choices" {
                let list: [Choice] = (raw["choices"].items ?? []).compactMap { (entry: JSAny) -> Choice? in
                    guard let label = entry["label"].text, let value = entry["value"].text else { return nil }
                    return Choice(label: label, value: value, color: entry["color"].text, lowValue: JS.lower(value), lowLabel: JS.lower(label))
                }
                guard !list.isEmpty else { return nil }
                choices = list
            } else {
                choices = nil
            }
            hint = raw["hint"].text ?? ""
        }
    }

    let name: JSString
    let run: JSString
    /** Seconds a step may take: NaN when it doesn't say (30, then, as his server's phone-hands.js has it). */
    let timeout: Double
    let aim: Aim?
    let controls: [Control]
    /** Each name an aim choice goes by (as aimSaid reads it), to the first choice it names. */
    let aimNamed: [JSString: Int]

    init?(_ raw: JSAny) {
        guard raw.isObject, let name = raw["name"].text else { return nil }
        self.name = name
        run = raw["run"].text ?? ""
        timeout = raw["timeout"].number ?? .nan
        if raw["aim"].isObject {
            let given = raw["aim"]
            let choices: [AimChoice] = (given["choices"].items ?? []).compactMap { (entry: JSAny) -> AimChoice? in
                guard let label = entry["label"].text, let value = entry["value"].text else { return nil }
                let words = (entry["words"].items ?? []).compactMap(\.text)
                var chip = true
                if case .bool(false) = entry["chip"] { chip = false }
                return AimChoice(label: label, value: value, said: entry["said"].text ?? "", chip: chip, words: words,
                                 lowered: [JS.lower(value), JS.lower(label)] + words.map(JS.lower))
            }
            aim = Aim(label: given["label"].text ?? "", all: given["all"].text ?? "", choices: choices)
        } else {
            aim = nil
        }
        controls = (raw["controls"].items ?? []).compactMap(Control.init)
        guard !controls.isEmpty else { return nil }
        var named: [JSString: Int] = [:]
        for (index, choice) in (aim?.choices ?? []).enumerated() where !choice.value.isEmpty {
            for each in [choice.label, choice.value] + choice.words {
                let key = ScriptWords.named(each)
                if named[key] == nil { named[key] = index }
            }
        }
        aimNamed = named
    }

    func control(_ id: JSString) -> Control? { controls.first { $0.id == id } }
}

// MARK: The matcher (script-words.js)

enum ScriptWords {
    static let kinds: Set<JSString> = ["button", "slider", "choices", "ask", "text"]

    /** Words that never change what's asked of a script. "All" too: no aim is all of them. */
    private static let filler: Set<JSString> = ["the", "my", "a", "an", "all", "of", "our", "please", "some", "just"]
    private static let leading: [JSString] = ["hey", "ok", "okay", "alright", "all right", "well", "so", "and", "um", "uh", "jester", "please", "can you", "could you",
                                              "would you", "will you", "can i get", "i want", "i'd like", "go ahead and", "let's"]
    private static let trailing: [JSString] = ["please", "thanks", "thank you", "now", "for me", "right now", "jester"]
    /** true: the slider's top; false: its bottom. */
    private static let ends: [JSString: Bool] = ["full": true, "max": true, "maximum": true, "highest": true, "brightest": true,
                                                 "min": false, "minimum": false, "lowest": false, "dimmest": false]
    private static let numberish: [JSString] = ["one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve", "teen",
                                                "twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety", "hundred", "zero"]
    private static let units: [JSString] = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve",
                                            "thirteen", "fourteen", "fifteen", "sixteen", "seventeen", "eighteen", "nineteen"]
    private static let tens: [JSString: Double] = ["twenty": 20, "thirty": 30, "forty": 40, "fifty": 50, "sixty": 60, "seventy": 70, "eighty": 80, "ninety": 90]

    /** What was said, as the matcher reads it: lower case, no punctuation, "%" as "percent", his name and please gone. */
    static func plainWords(_ said: JSString) -> [JSString] {
        var u = JS.lower(said).u.map { $0 == 0x2018 || $0 == 0x2019 ? UInt16(0x27) : $0 }
        u.removeAll { $0 == 0x201C || $0 == 0x201D || $0 == 0x22 }
        // (\d)\s*% → "$1 percent"
        var out: [UInt16] = []
        var i = 0
        while i < u.count {
            if JS.isDigit(u[i]) {
                var j = i + 1
                while j < u.count, JS.isSpace(u[j]) { j += 1 }
                if j < u.count, u[j] == 0x25 {
                    out.append(u[i])
                    out += Array(" percent".utf16)
                    i = j + 1
                    continue
                }
            }
            out.append(u[i])
            i += 1
        }
        u = []
        for c in out {
            if c == 0x25 { u += Array(" percent".utf16) } else { u.append(c) }
        }
        // [.,!?;:()]+ → ' ', then - → ' '
        out = []
        var inRun = false
        for c in u {
            if c == 0x2E || c == 0x2C || c == 0x21 || c == 0x3F || c == 0x3B || c == 0x3A || c == 0x28 || c == 0x29 {
                if !inRun { out.append(0x20) }
                inRun = true
            } else {
                out.append(c == 0x2D ? 0x20 : c)
                inRun = false
            }
        }
        let plain = dropTrailing(dropLeading(JS.trim(JS.collapse(JSString(out)))))
        return JS.split(plain, 0x20).filter { !$0.isEmpty && !filler.contains($0) }
    }

    /** LEADING: "hey", "can you", "go ahead and"…, each with the whitespace after it, as many as there are. */
    private static func dropLeading(_ s: JSString) -> JSString {
        let u = s.u
        var p = 0
        while true {
            var next: Int?
            for word in leading where s.starts(with: word, at: p) {
                var e = p + word.count
                guard e < u.count, JS.isSpace(u[e]) else { continue }
                while e < u.count, JS.isSpace(u[e]) { e += 1 }
                next = e
                break
            }
            guard let next else { break }
            p = next
        }
        return p == 0 ? s : JSString(Array(u[p...]))
    }

    /** TRAILING: the earliest point from which the rest is all " please", " thanks", " right now"… to the end. */
    private static func dropTrailing(_ s: JSString) -> JSString {
        let u = s.u
        let n = u.count
        guard n > 0 else { return s }
        var can = [Bool](repeating: false, count: n + 1)
        for i in stride(from: n - 1, through: 0, by: -1) where JS.isSpace(u[i]) {
            var w = i
            search: while w < n, JS.isSpace(u[w]) {
                w += 1
                for word in trailing where s.starts(with: word, at: w) {
                    let e = w + word.count
                    if e == n || can[e] {
                        can[i] = true
                        break search
                    }
                }
            }
        }
        guard let from = can.firstIndex(of: true), from < n else { return s }
        return JSString(Array(u[0..<from]))
    }

    /** A phrase's tokens: words, and its slots as written ("{aim?}"), marked so plainWords leaves them be. */
    static func patternWords(_ say: JSString) -> [JSString] {
        let marks: [(slot: JSString, mark: JSString)] = [("{aim}", "zzaimzz"), ("{aim?}", "zzaimoptzz"), ("{value}", "zzvaluezz"), ("{value?}", "zzvalueoptzz")]
        var out: [UInt16] = []
        var i = 0
        let u = say.u
        outer: while i < u.count {
            if u[i] == 0x7B {
                for (slot, mark) in marks where say.starts(with: slot, at: i) {
                    out += [0x20] + mark.u + [0x20]
                    i += slot.count
                    continue outer
                }
            }
            out.append(u[i])
            i += 1
        }
        return plainWords(JSString(out)).map { word in marks.first { $0.mark == word }?.slot ?? word }
    }

    /** One and many are the same word here: "the black light" is a "{aim} lights" phrase. */
    static func stem(_ word: JSString) -> JSString {
        let n = word.u.count
        return n > 3 && word.u[n - 1] == 0x73 && word.u[n - 2] != 0x73 ? JSString(Array(word.u[0..<(n - 1)])) : word
    }

    /** Words that name an aim choice, as plainWords would leave them, one or many alike. */
    static func named(_ phrase: JSString) -> JSString { JS.join(plainWords(phrase).map(stem), " ") }

    /** voice-commands.js numberFrom: "thirty five", "35", "a hundred", "100%" → a number, or nil. */
    static func numberFrom(_ text: JSString) -> Double? {
        let spaced = JSString(JS.lower(text).u.map { $0 == 0x25 || $0 == 0x2D ? UInt16(0x20) : $0 })
        let words = JS.split(JS.collapse(JS.trim(spaced)), 0x20).filter { !$0.isEmpty && $0 != "percent" && $0 != "and" }
        if words.count == 1, words[0].u.allSatisfy(JS.isDigit) { return JS.number(words[0]) }
        if words.isEmpty { return nil }
        var total = 0.0
        for word in words {
            if let unit = units.firstIndex(of: word) { total += Double(unit) }
            else if let ten = tens[word] { total += ten }
            else if word == "hundred" { total = (total == 0 ? 1 : total) * 100 }
            else if word == "a" || word == "an" { continue }
            else { return nil }
        }
        return total
    }

    /** A control's value said in so many words: a slider's number (.number) or one of its choices (.string); nil if none. */
    private static func valueSaid(_ control: ScriptManifest.Control, _ words: ArraySlice<JSString>) -> JSAny? {
        let phrase = JS.join(words, " ")
        if control.kind == "slider" {
            if let top = ends[phrase] { return .number(top ? control.max : control.min) }
            var bare = phrase
            if bare.ends(with: "percent") {
                var end = bare.count - 7
                while end > 0, JS.isSpace(bare.u[end - 1]) { end -= 1 }
                bare = bare.slice(0, end)
            }
            guard let number = numberFrom(bare), phrase.u.contains(where: JS.isDigit) || numberish.contains(where: phrase.contains) else { return nil }
            let value = sliderValue(control, .number(number))
            return value.isFinite ? .number(value) : nil
        }
        if control.kind == "choices" {
            if let choice = choiceOf(control, .string(phrase)) { return .string(choice.value) }
            if let choice = choiceOf(control, .string(JS.join(words, ""))) { return .string(choice.value) }
        }
        return nil
    }

    /** The aim choice some words name, or nil. */
    private static func aimSaid(_ manifest: ScriptManifest, _ words: ArraySlice<JSString>) -> ScriptManifest.AimChoice? {
        let phrase = JS.join(words.map(stem), " ")
        guard !phrase.isEmpty, let index = manifest.aimNamed[phrase] else { return nil }
        return manifest.aim?.choices[index]
    }

    private struct Found {
        var aim: JSString?
        var value: JSAny?
    }

    /** Whether `words` are one of a phrase's ways of saying it, and what its slots held. */
    private static func fit(_ manifest: ScriptManifest, _ control: ScriptManifest.Control, _ tokens: [JSString], _ words: [JSString],
                            _ i: Int, _ j: Int, _ found: Found) -> Found? {
        if i == tokens.count { return j == words.count ? found : nil }
        let token = tokens[i]
        if token == "{aim}" || token == "{aim?}" {
            guard manifest.aim != nil else { return token == "{aim?}" ? fit(manifest, control, tokens, words, i + 1, j, found) : nil }
            // The longest name first: "brown main" before "brown".
            var k = Swift.min(words.count, j + 5)
            while k > j {
                if let choice = aimSaid(manifest, words[j..<k]) {
                    var next = found
                    next.aim = choice.value
                    if let rest = fit(manifest, control, tokens, words, i + 1, k, next) { return rest }
                }
                k -= 1
            }
            return token == "{aim?}" ? fit(manifest, control, tokens, words, i + 1, j, found) : nil
        }
        if token == "{value}" || token == "{value?}" {
            var k = Swift.min(words.count, j + 5)
            while k > j {
                if let value = valueSaid(control, words[j..<k]) {
                    var next = found
                    next.value = value
                    if let rest = fit(manifest, control, tokens, words, i + 1, k, next) { return rest }
                }
                k -= 1
            }
            return token == "{value?}" ? fit(manifest, control, tokens, words, i + 1, j, found) : nil
        }
        return j < words.count && stem(words[j]) == stem(token) ? fit(manifest, control, tokens, words, i + 1, j + 1, found) : nil
    }

    /** The control a sentence asks for: its block, its id, the value and aim it was said with, and its phrase's own words. */
    struct Match {
        let script: JSString
        let control: JSString
        let value: JSAny?
        let aim: JSString?
        let words: Int
    }

    /**
     * The control a sentence asks for, among the blocks', or nil. Of several phrases that fit, the one with the most
     * words of its own wins ("set the lights to red" is color's, not brightness's: red isn't a number); of as many,
     * the first.
     */
    static func matchWords(_ said: JSString, _ blocks: [(id: JSString, manifest: ScriptManifest)]) -> Match? {
        let words = plainWords(said)
        if words.isEmpty { return nil }
        var best: Match?
        for (id, manifest) in blocks {
            // Words a "text" control takes (a title, a name) are his model's to hear out, never matched here.
            for control in manifest.controls where control.kind != "text" {
                for entry in control.words {
                    let own = entry.own
                    if own == 0 || (best.map { $0.words >= own } ?? false) { continue }
                    guard let found = fit(manifest, control, entry.tokens, words, 0, 0, Found()) else { continue }
                    var value = found.value
                    if let fixed = entry.value {
                        // A fixed value has to be one the control takes.
                        if control.kind == "slider" {
                            let level = sliderValue(control, fixed)
                            if level.isNaN { continue }
                            value = .number(level)
                        } else if control.kind == "choices", let choice = choiceOf(control, fixed) {
                            value = .string(choice.value)
                        } else {
                            continue
                        }
                    }
                    if control.kind == "slider" || control.kind == "choices", value == nil { continue }
                    best = Match(script: id, control: control.id, value: value, aim: found.aim.flatMap { $0.isEmpty ? nil : $0 }, words: own)
                }
            }
        }
        return best
    }

    /** A scene's name said as asking for it: "goodnight", "good night.", "movie time", "start movie", "the movie scene". */
    static func sceneAsked(_ said: JSString, _ name: JSString) -> Bool {
        let words = JS.join(plainWords(said), " ")
        let scene = JS.join(plainWords(name), " ")
        if scene.isEmpty || words.isEmpty { return false }
        let verbs: [JSString] = ["run", "start", "set", "activate", "do", "play", "put on", "turn on", "switch to", "go to", "use", "make it"]
        var bare = words
        if let verb = verbs.first(where: { words.starts(with: $0 + " ") }) { bare = words.slice(verb.count + 1) }
        let squash = { (text: JSString) in JSString(text.u.filter { !JS.isSpace($0) }) }
        let shapes = [scene, scene + " scene", scene + " mode", scene + " time", scene + " lights"].map(squash)
        let whole = squash(words), short = squash(bare)
        return shapes.contains { whole == $0 || (bare != words && short == $0) }
    }

    /** A scene named as a greeting ("goodnight", "Good morning"): said back as one when it's run. */
    static func greetingOf(_ name: JSString) -> JSString {
        let plain = JS.collapse(JS.lower(JS.trim(name)))
        for word in ["night", "morning", "evening", "afternoon", "bye"] as [JSString] where plain == "good" + word || plain == "good " + word {
            return word == "bye" ? "Goodbye" : "Good " + word
        }
        for words in ["night night", "bye", "see you", "see ya"] as [JSString] where plain == words {
            return JS.upper(words.slice(0, 1)) + words.slice(1)
        }
        return ""
    }

    // MARK: Words that put it at a time (timed-words.js)

    /**
     * Whether words put something at a time: "at 11", "at 5:30 pm", "at noon", "in 20 minutes", "tonight",
     * "tomorrow"; not a level ("at 50", "at 30 percent"); not a goodbye ("see you tomorrow"). Each of TIMED's ten
     * patterns, tried at every place as the JS tries them.
     */
    static func timedWords(_ said: JSString) -> Bool {
        let quoted = said.u.map { $0 == 0x2018 || $0 == 0x2019 ? UInt16(0x27) : $0 }
        var u: [UInt16] = []
        var p = 0
        while p < quoted.count {
            if let end = partingAt(quoted, p) {
                u.append(0x20)
                p = end
            } else {
                u.append(quoted[p])
                p += 1
            }
        }
        for p in 0...u.count where timedAt(u, p) { return true }
        return false
    }

    /** \b, as JS reads it without the u flag: ASCII word characters either side. */
    private static func boundary(_ u: [UInt16], _ i: Int) -> Bool {
        (i > 0 && JS.isWord(u[i - 1])) != (i < u.count && JS.isWord(u[i]))
    }

    /** ASCII words at i, any case (with /i, nothing past ASCII matches an ASCII letter): where they end, or nil. */
    private static func lit(_ u: [UInt16], _ i: Int, _ word: JSString) -> Int? {
        guard i >= 0, i + word.count <= u.count else { return nil }
        for k in 0..<word.count {
            let a = u[i + k], b = word.u[k]
            if a == b { continue }
            guard a < 0x80, JS.canon(a) == JS.canon(b) else { return nil }
        }
        return i + word.count
    }

    /** \s* and then one of these: "50 percent", "five hundred", not a time. */
    private static func followedBy(_ u: [UInt16], _ i: Int, _ words: [JSString]) -> Bool {
        var r = i
        while r < u.count, JS.isSpace(u[r]) { r += 1 }
        return words.contains { lit(u, r, $0) != nil }
    }

    /** ":" [0-5] \d at i. */
    private static func minutes(_ u: [UInt16], _ i: Int) -> Bool {
        i + 2 < u.count && u[i] == 0x3A && u[i + 1] >= 0x30 && u[i + 1] <= 0x35 && JS.isDigit(u[i + 2])
    }

    private static let hourWords: [JSString] = ["one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve"]
    private static let countWords: [JSString] = ["a", "an", "one", "two", "three", "four", "five", "ten", "fifteen", "twenty", "thirty", "forty", "fifty", "sixty", "half a", "half an"]
    private static let unitWords: [JSString] = ["minutes", "minute", "mins", "min", "hours", "hour", "hrs", "hr", "seconds", "second", "secs", "sec"]

    private static func timedAt(_ u: [UInt16], _ p: Int) -> Bool {
        guard boundary(u, p) else { return false }
        if let q = lit(u, p, "at ") {
            // \bat (?:[1-9]|1[0-2])(?::[0-5]\d)?(?![\d:])(?!\s*(?:%|percent|per ?cent))
            var hours: [Int] = []
            if q < u.count, u[q] >= 0x31, u[q] <= 0x39 { hours.append(q + 1) }
            if q + 1 < u.count, u[q] == 0x31, u[q + 1] >= 0x30, u[q + 1] <= 0x32 { hours.append(q + 2) }
            for hour in hours {
                for end in minutes(u, hour) ? [hour + 3, hour] : [hour] {
                    let more = end < u.count && (JS.isDigit(u[end]) || u[end] == 0x3A)
                    if !more, !followedBy(u, end, ["%", "percent", "per cent"]) { return true }
                }
            }
            // \bat (?:[01]?\d|2[0-3]):[0-5]\d\b
            var clock: [Int] = []
            if q + 1 < u.count, u[q] == 0x30 || u[q] == 0x31, JS.isDigit(u[q + 1]) { clock.append(q + 2) }
            if q < u.count, JS.isDigit(u[q]) { clock.append(q + 1) }
            if q + 1 < u.count, u[q] == 0x32, u[q + 1] >= 0x30, u[q + 1] <= 0x33 { clock.append(q + 2) }
            for hour in clock where minutes(u, hour) && boundary(u, hour + 3) { return true }
            // \bat (?:one|…|twelve)\b(?!\s*(?:hundred|percent|%))
            for word in hourWords {
                if let end = lit(u, q, word), boundary(u, end), !followedBy(u, end, ["hundred", "percent", "%"]) { return true }
            }
            // \bat (?:noon|midnight|midday)\b
            for word in ["noon", "midnight", "midday"] as [JSString] {
                if let end = lit(u, q, word), boundary(u, end) { return true }
            }
        }
        if let q = lit(u, p, "in ") {
            // \bin (?:\d+|a|an|…|half an?) (?:minutes?|mins?|hours?|hrs?|seconds?|secs?)\b
            var counts: [Int] = []
            var d = q
            while d < u.count, JS.isDigit(u[d]) { d += 1 }
            if d > q { counts.append(d) }
            for word in countWords { if let end = lit(u, q, word) { counts.append(end) } }
            for count in counts where count < u.count && u[count] == 0x20 {
                for unit in unitWords { if let end = lit(u, count + 1, unit), boundary(u, end) { return true } }
            }
            // \bin \d{1,3}[.!?]*$
            for n in 1...3 {
                guard q + n <= u.count, u[q..<(q + n)].allSatisfy(JS.isDigit) else { break }
                if u[(q + n)...].allSatisfy({ $0 == 0x2E || $0 == 0x21 || $0 == 0x3F }) { return true }
            }
        }
        // \b(?:tonight|tomorrow|this (?:evening|afternoon|morning))\b
        for word in ["tonight", "tomorrow", "this evening", "this afternoon", "this morning"] as [JSString] {
            if let end = lit(u, p, word), boundary(u, end) { return true }
        }
        // \b\d{1,2}(?::\d\d)? ?(?:am|pm|a\.m\.|p\.m\.)
        if p < u.count, JS.isDigit(u[p]) {
            var digits = [p + 1]
            if p + 1 < u.count, JS.isDigit(u[p + 1]) { digits.append(p + 2) }
            for d in digits {
                var times = [d]
                if d + 2 < u.count, u[d] == 0x3A, JS.isDigit(u[d + 1]), JS.isDigit(u[d + 2]) { times.append(d + 3) }
                for t in times {
                    var spaced = [t]
                    if t < u.count, u[t] == 0x20 { spaced.append(t + 1) }
                    for s in spaced where (["am", "pm", "a.m.", "p.m."] as [JSString]).contains(where: { lit(u, s, $0) != nil }) { return true }
                }
            }
        }
        // \bo'?clock\b
        if let o = lit(u, p, "o") {
            if o < u.count, u[o] == 0x27, let end = lit(u, o + 1, "clock"), boundary(u, end) { return true }
            if let end = lit(u, o, "clock"), boundary(u, end) { return true }
        }
        // \bwhen i (?:get|leave|wake)\b
        if let q = lit(u, p, "when i ") {
            for word in ["get", "leave", "wake"] as [JSString] {
                if let end = lit(u, q, word), boundary(u, end) { return true }
            }
        }
        return false
    }

    /**
     * PARTING at p, as the JS finds it (its alternatives in order, " guys" tried with before without): where it ends,
     * or nil. "'til" needs a word character before it for its \b, as in the JS.
     */
    private static func partingAt(_ u: [UInt16], _ p: Int) -> Int? {
        guard boundary(u, p) else { return nil }
        let whens: [JSString] = ["tomorrow", "tonight", "in the morning", "this evening", "this afternoon", "this morning"]
        for verb in ["see", "talk to", "catch", "speak to", "chat with"] as [JSString] {
            guard let a = lit(u, p, verb), a < u.count, u[a] == 0x20 else { continue }
            for you in ["you", "ya"] as [JSString] {
                guard let b = lit(u, a + 1, you) else { continue }
                var afters: [Int] = []
                if let guys = lit(u, b, " guys") { afters.append(guys) }
                afters.append(b)
                for c in afters where c < u.count && u[c] == 0x20 {
                    for when in whens { if let end = lit(u, c + 1, when), boundary(u, end) { return end } }
                }
            }
        }
        for word in ["until", "till", "'til"] as [JSString] {
            if let a = lit(u, p, word), let end = lit(u, a, " tomorrow"), boundary(u, end) { return end }
        }
        return nil
    }

    // MARK: A step's arguments (script-manifest.js)

    /** A choice of a control's, by value or label, any case. */
    static func choiceOf(_ control: ScriptManifest.Control, _ value: JSAny) -> ScriptManifest.Choice? {
        let want = JS.lower(JS.trim(value.isNullish ? "" : JS.string(value)))
        guard !want.isEmpty else { return nil }
        return control.choices?.first { $0.lowValue == want || $0.lowLabel == want }
    }

    /** The aim choice a value names: by value, label or its words, any case; '' and "all" are all of them. */
    static func aimChoice(_ manifest: ScriptManifest, _ value: JSAny) -> ScriptManifest.AimChoice? {
        guard let aim = manifest.aim else { return nil }
        let want = JS.lower(JS.trim(value.isNullish ? "" : JS.string(value)))
        if want.isEmpty || want == "all" || want == "everything" { return aim.choices.first { $0.value.isEmpty } }
        return aim.choices.first { $0.lowered.contains(want) }
    }

    /** script-manifest.js finite: a number, or a string that's one, else NaN. */
    private static func finite(_ value: JSAny) -> Double {
        switch value {
        case .number(let n):
            return n.isFinite ? n : .nan
        case .string(let s):
            guard !JS.trim(s).isEmpty else { return .nan }
            let n = JS.number(s)
            return n.isFinite ? n : .nan
        default:
            return .nan
        }
    }

    /** A slider's value as a number in its range, on its steps, or NaN. */
    static func sliderValue(_ control: ScriptManifest.Control, _ value: JSAny) -> Double {
        var given = value
        if case .string(let s) = value { given = .string(JS.trim(s.ends(with: "%") ? s.slice(0, -1) : s)) }
        let number = finite(given)
        if !number.isFinite || number < control.min || number > control.max { return .nan }
        let stepped = control.min + JS.round((number - control.min) / control.step) * control.step
        return JS.mathMin(control.max, JS.mathMax(control.min, JS.fixed6(stepped)))
    }

    enum TextValue {
        case ok(JSString)
        case failed(JSString)
    }

    /** A "text" control's words as they're given to the script: one argument, spaces made single, nothing unprintable. */
    static func textValue(_ control: ScriptManifest.Control, _ value: JSAny) -> TextValue {
        var words: JSString = ""
        switch value {
        case .string, .number:
            var u: [UInt16] = []
            var inRun = false
            for c in JS.string(value).u {
                if c <= 0x1F || (c >= 0x7F && c <= 0x9F) {
                    if !inRun { u.append(0x20) }
                    inRun = true
                } else {
                    u.append(c)
                    inRun = false
                }
            }
            words = JS.trim(JS.collapse(JSString(u)))
        default:
            break
        }
        if words.isEmpty { return .failed(control.label + " needs words to go with it" + (control.hint.isEmpty ? "" : " (" + JS.lower(control.hint) + ")") + ".") }
        if words.u.first == 0x2D { return .failed(control.label + " can’t start with a dash.") }
        if words.count > 100 { return .failed(control.label + " takes 100 characters at most.") }
        return .ok(words)
    }

    /** A step ready to run: its command line, its control, its value (.string or .number), how the value's said, its aim. */
    struct Built {
        let args: [JSString]
        let control: ScriptManifest.Control
        let value: JSAny
        let name: JSString
        let aim: ScriptManifest.AimChoice?
    }

    enum Step {
        case ok(Built)
        case failed(JSString)
    }

    /**
     * A step's command line, from the manifest alone, or why it can't be run. A step is only ever a control's id, a
     * value and an aim: the arguments are the manifest's own, with {value} and {aim} filled in from what it allows.
     */
    static func stepArgs(_ manifest: ScriptManifest, _ step: JSAny) -> Step {
        let wanted = step["control"]
        guard let control = manifest.controls.first(where: { JS.same(.string($0.id), wanted) }) else {
            return .failed(manifest.name + " has no control called “" + (wanted.isNullish ? "" : JS.string(wanted)).slice(0, 40) + "”.")
        }
        var value: JSAny = .string("")
        var name: JSString = ""
        switch control.kind {
        case "slider":
            let level = sliderValue(control, step["value"])
            guard level.isFinite else {
                return .failed(control.label + " goes from " + JS.string(control.min) + " to " + JS.string(control.max) + control.unit + ".")
            }
            value = .number(level)
            if let named = control.names.last(where: { $0.at <= level }), !named.name.isEmpty { name = named.name } else { name = JS.string(level) + control.unit }
        case "choices":
            guard let choice = choiceOf(control, step["value"]) else {
                return .failed(control.label + " can be " + JS.join((control.choices ?? []).map(\.label), ", ") + ".")
            }
            value = .string(choice.value)
            name = choice.label
        case "text":
            switch textValue(control, step["value"]) {
            case .ok(let words):
                value = .string(words)
                name = words
            case .failed(let why):
                return .failed(why)
            }
        default:
            break
        }
        var aim: ScriptManifest.AimChoice?
        if let given = manifest.aim {
            guard let found = aimChoice(manifest, step["aim"]) else {
                let names = given.choices.filter { !$0.value.isEmpty }.map(\.label).prefix(8)
                return .failed(manifest.name + " has nothing called “" + JS.string(step["aim"]).slice(0, 40) + "”: " + JS.join(names, ", ") + ".")
            }
            aim = found
        }
        // In one pass, what's put in taken as it is: a title's own "{aim}" is only words.
        let filled = JS.string(value)
        let aimValue = aim?.value ?? ""
        var args = control.args.filter { !($0 == "{aim}" && aimValue.isEmpty) }.map { fill($0, value: filled, aim: aimValue) }
        if step["drag"].truthy, control.kind == "slider" { args += control.drag }
        return .ok(Built(args: args, control: control, value: value, name: name, aim: aim))
    }

    /** /\{(value|aim)\}/g filled in. */
    private static func fill(_ arg: JSString, value: JSString, aim: JSString) -> JSString {
        var out: [UInt16] = []
        var i = 0
        while i < arg.count {
            if arg.starts(with: "{value}", at: i) {
                out += value.u
                i += 7
            } else if arg.starts(with: "{aim}", at: i) {
                out += aim.u
                i += 5
            } else {
                out.append(arg.u[i])
                i += 1
            }
        }
        return JSString(out)
    }

    /** What all of a block, or the part an aim picks, is called aloud: "lights", "Bedside lights", "Black". */
    static func aimSaid(_ manifest: ScriptManifest, _ aim: ScriptManifest.AimChoice?) -> JSString {
        if let aim, !aim.value.isEmpty { return aim.said.isEmpty ? aim.label : aim.said }
        if let all = manifest.aim?.all, !all.isEmpty { return all }
        return JS.lower(manifest.name)
    }

    /** "{aim} at {value}%." → "Bedside lights at 30%.", capitalised. */
    static func doneLine(_ manifest: ScriptManifest, _ built: Built) -> JSString {
        let control = built.control
        var template = control.done
        if template.isEmpty {
            if control.kind == "button" { template = "{aim}: " + JS.lower(control.label) + "." }
            else if control.kind != "ask" { template = control.label + " {name}." }
        }
        if template.isEmpty { return "" }
        let slots: [(JSString, JSString)] = [("{aim}", aimSaid(manifest, built.aim)), ("{value}", JS.string(built.value)),
                                             ("{name}", built.name.isEmpty ? JS.string(built.value) : built.name)]
        var out: [UInt16] = []
        var i = 0
        outer: while i < template.count {
            for (slot, said) in slots where template.starts(with: slot, at: i) {
                out += said.u
                i += slot.count
                continue outer
            }
            out.append(template.u[i])
            i += 1
        }
        let line = JS.trim(JS.collapse(JSString(out)))
        return JS.upper(line.slice(0, 1)) + line.slice(1)
    }

    // MARK: What's said after (scripts.js)

    /** How a run ended: its exit code, and what it printed. */
    struct RunResult {
        var code: Double
        var out: JSString
        var err: JSString
    }

    struct Outcome {
        let ok: Bool
        let text: JSString
    }

    struct Line {
        let mark: JSString
        let name: JSString
        let text: JSString
    }

    private static let marks: Set<UInt16> = [0x2713, 0x2714, 0x2717, 0x2718, 0x3F, 0x2192]
    private static let failedMarks: Set<JSString> = ["✗", "✘", "?"]

    /** What a script printed, as marked lines ("✗ Black: no answer"), for "…, but Black didn't answer". */
    static func resultLines(_ out: JSString) -> [Line] {
        JS.split(out, 0x0A).compactMap { markedLine(JS.trim($0)) }
    }

    /**
     * /^([✓✔✗✘?→])\s*([^:]{1,60}?):\s*(.*)$/u on one line. The name runs to the first ":" (it can't hold one); with
     * none before it ("✗ : x"), \s* gives back its last space and that's the name. Up to 60 code points.
     */
    private static func markedLine(_ line: JSString) -> Line? {
        let u = line.u
        guard let first = u.first, marks.contains(first) else { return nil }
        var w = 1
        while w < u.count, JS.isSpace(u[w]) { w += 1 }
        guard let colon = u[w...].firstIndex(of: 0x3A) else { return nil }
        var start = w
        if colon == w {
            guard w > 1 else { return nil }
            start = w - 1
        }
        var points = 0
        var k = start
        while k < colon {
            k += u[k] >= 0xD800 && u[k] <= 0xDBFF && k + 1 < colon && u[k + 1] >= 0xDC00 && u[k + 1] <= 0xDFFF ? 2 : 1
            points += 1
        }
        guard points <= 60 else { return nil }
        var t = colon + 1
        while t < u.count, JS.isSpace(u[t]) { t += 1 }
        guard !u[t...].contains(where: JS.isTerminator) else { return nil }
        return Line(mark: JSString([first]), name: JS.trim(JSString(Array(u[start..<colon]))), text: JS.trim(JSString(Array(u[t...]))))
    }

    /** Node's path.basename, as POSIX has it. */
    private static func basename(_ path: JSString) -> JSString {
        var end = path.count
        while end > 0, path.u[end - 1] == 0x2F { end -= 1 }
        var start = end
        while start > 0, path.u[start - 1] != 0x2F { start -= 1 }
        return path.slice(start, end)
    }

    /**
     * A failed command's reason, in a sentence: its error's first, without the program's name before it ("lights:
     * Couldn't hear any bulbs from …. Check they have power…" → "Couldn't hear any bulbs from ….").
     */
    static func failureLine(name: JSString, run: JSString, _ result: RunResult) -> JSString {
        let lines = JS.split(result.err + "\n" + result.out, 0x0A).map(JS.trim).filter { line in
            !line.isEmpty && !JS.startsCaseless(line, "usage:") && !line.starts(with: "Traceback")
        }
        // The program's name, without its ending: /\.[a-z]+$/i
        var base = basename(run)
        if let dot = base.u.lastIndex(of: 0x2E), dot + 1 < base.count,
           base.u[(dot + 1)...].allSatisfy({ ($0 >= 0x41 && $0 <= 0x5A) || ($0 >= 0x61 && $0 <= 0x7A) }) {
            base = base.slice(0, dot)
        }
        var line = lines.first { item in
            var i = 0
            while i < item.count, JS.isSpace(item.u[i]) { i += 1 }
            return !item.starts(with: "File \"", at: i)
        } ?? ""
        // ^(?:BASE|error)(?::\s*(?:error:)?)\s* with /i
        for prefix in [base, "error"] where JS.startsCaseless(line, prefix) && prefix.count < line.count && line.u[prefix.count] == 0x3A {
            var e = prefix.count + 1
            while e < line.count, JS.isSpace(line.u[e]) { e += 1 }
            if JS.startsCaseless(line, "error:", at: e) {
                e += 6
                while e < line.count, JS.isSpace(line.u[e]) { e += 1 }
            }
            line = line.slice(e)
            break
        }
        // Its first sentence: split(/(?<=[.!?])\s+(?=[A-Z])/)[0]
        let u = line.u
        var cut = u.count
        var q = 1
        while q < u.count {
            if u[q - 1] == 0x2E || u[q - 1] == 0x21 || u[q - 1] == 0x3F, JS.isSpace(u[q]) {
                var r = q
                while r < u.count, JS.isSpace(u[r]) { r += 1 }
                if r < u.count, u[r] >= 0x41, u[r] <= 0x5A {
                    cut = q
                    break
                }
            }
            q += 1
        }
        line = JS.trim(line.slice(0, cut).slice(0, 180))
        if line.isEmpty { return name + " didn’t work" + (result.code == 124 ? ": it took too long" : "") + "." }
        let last = line.u[line.count - 1]
        return last == 0x2E || last == 0x21 || last == 0x3F ? line : line + "."
    }

    /** A script's "what's on", as it printed it (JSON somewhere in it), kept to what's shown; .null when it isn't one. */
    static func stateIn(_ source: JSAny) -> JSAny {
        var raw = source
        if case .string(let s) = source {
            guard let start = s.u.firstIndex(of: 0x7B), let end = s.u.lastIndex(of: 0x7D), end > start,
                  let parsed = JSONText.parse(s.slice(start, end + 1)) else { return .null }
            raw = parsed
        }
        guard case .object(let object) = raw else { return .null }
        var by = JSObject()
        if case .object(let given) = object["by"] ?? .undefined {
            for (key, value) in given.entries.prefix(80) { by.set(JS.lower(key).slice(0, 60), .object(part(value))) }
        }
        var state = part(raw)
        state.set("where", .string(words(raw["where"], 60)))
        state.set("by", .object(by))
        return .object(state)
    }

    private static func words(_ value: JSAny, _ most: Int) -> JSString {
        guard case .string(let s) = value else { return "" }
        return JS.trim(JS.collapse(s)).slice(0, most)
    }

    private static func part(_ value: JSAny) -> JSObject {
        var values = JSObject()
        if case .object(let given) = value["values"] {
            let kept = given.entries.filter { key, item in
                guard key.count >= 1, key.count <= 32, key.u.allSatisfy({ JS.isWord($0) || $0 == 0x2D }) else { return false }
                switch item {
                case .null, .bool, .number, .string: return true
                default: return false
                }
            }
            for (key, item) in kept.prefix(12) {
                if case .string(let s) = item { values.set(key, .string(s.slice(0, 40))) } else { values.set(key, item) }
            }
        }
        return JSObject([("summary", .string(words(value["summary"], 60))), ("say", .string(words(value["say"], 300))), ("values", .object(values))])
    }

    /** The part of what's on that an aim picks: all of it, or `by` that aim. */
    static func stateFor(_ state: JSAny, value: JSString?, label: JSString) -> JSAny {
        guard state.isObject else { return .null }
        guard let value, !value.isEmpty else { return state }
        let by = state["by"]
        let byValue = by[JS.lower(value)]
        if byValue.truthy { return byValue }
        let byLabel = by[JS.lower(label)]
        return byLabel.truthy ? byLabel : .null
    }

    /** What he says after a step ran: its done line and what didn't work, or why it failed; for an "ask", what's on. */
    static func outcomeOf(_ manifest: ScriptManifest, _ built: Built, _ result: RunResult) -> Outcome {
        if result.code != 0 { return Outcome(ok: false, text: failureLine(name: manifest.name, run: manifest.run, result)) }
        if built.control.kind == "ask" {
            let state = stateIn(.string(result.out))
            let part = stateFor(state, value: built.aim?.value, label: built.aim?.label ?? "")
            if let say = part["say"].text, !say.isEmpty { return Outcome(ok: true, text: say) }
            if let summary = part["summary"].text, !summary.isEmpty { return Outcome(ok: true, text: summary) }
            // Printed as words rather than JSON: its first few lines, each with its runs of spaces made one.
            let lines = JS.split(result.out, 0x0A).map { squeeze(JS.trim($0)) }.filter { !$0.isEmpty }.prefix(8)
            let printed = state.isObject ? "" : JS.join(lines, "; ").slice(0, 400)
            return Outcome(ok: true, text: printed.isEmpty ? manifest.name + " said nothing." : printed)
        }
        // A "text" control's run says itself how it went.
        if built.control.kind == "text" {
            let report = stateIn(.string(result.out))
            if let say = report["say"].text, !say.isEmpty { return Outcome(ok: true, text: say) }
            if let summary = report["summary"].text, !summary.isEmpty { return Outcome(ok: true, text: summary) }
        }
        let line = doneLine(manifest, built)
        let done = line.isEmpty ? "Done." : line
        var failed: [JSString] = []
        for item in resultLines(result.out) where failedMarks.contains(item.mark) && !failed.contains(item.name) { failed.append(item.name) }
        if failed.isEmpty { return Outcome(ok: true, text: done) }
        var end = done.count
        while end > 0, done.u[end - 1] == 0x2E || done.u[end - 1] == 0x21 { end -= 1 }
        let names = failed.count == 1 ? failed[0] : JS.join(failed.dropLast(), ", ") + " and " + failed[failed.count - 1]
        return Outcome(ok: true, text: done.slice(0, end) + ", but " + names + " didn’t answer.")
    }

    /** replace(/\s{2,}/g, ' '): a run of two or more spaces made one; one alone kept as it is. */
    private static func squeeze(_ s: JSString) -> JSString {
        var out: [UInt16] = []
        var i = 0
        let u = s.u
        while i < u.count {
            var j = i
            while j < u.count, JS.isSpace(u[j]) { j += 1 }
            if j - i >= 2 {
                out.append(0x20)
                i = j
            } else {
                out.append(u[i])
                i += 1
            }
        }
        return JSString(out)
    }

    /** Several steps' outcomes as one: what failed, else what each said, once each. */
    static func allOutcome(_ outcomes: [Outcome]) -> Outcome {
        let failed = outcomes.filter { !$0.ok }
        var said: [JSString] = []
        for outcome in (failed.isEmpty ? outcomes : failed) where !outcome.text.isEmpty && !said.contains(outcome.text) { said.append(outcome.text) }
        let text = JS.join(said, " ")
        return Outcome(ok: failed.isEmpty, text: text.isEmpty ? "Done." : text)
    }

    /** A scene's steps' outcomes as one: what failed, by the scene's name, else its greeting or "…, done." */
    static func sceneOutcome(_ name: JSString, _ outcomes: [Outcome]) -> Outcome {
        let failed = outcomes.filter { !$0.ok }
        if !failed.isEmpty { return Outcome(ok: false, text: name + ": " + JS.join(failed.map(\.text), " ")) }
        let greeting = greetingOf(name)
        return Outcome(ok: true, text: greeting.isEmpty ? name + ", done." : greeting + ".")
    }
}

// MARK: The scripts as his words see them (scripts.js scriptsView)

/** The blocks and scenes a sentence is matched against, and what asking first and a run's label read of them. */
struct ScriptsView {
    let blocks: [(id: JSString, manifest: ScriptManifest)]
    /** Each {id, name, askFirst, steps}, as his server keeps them. */
    let scenes: [JSAny]

    func block(_ id: JSAny) -> (id: JSString, manifest: ScriptManifest)? {
        let want = id.isNullish ? JSString("") : JS.string(id)
        return blocks.first { $0.id == want }
    }

    func scene(_ id: JSAny) -> JSAny? { scenes.first { JS.same($0["id"], id) } }

    enum Asked {
        /** {scene: id} */
        case scene(JSAny)
        case control(ScriptWords.Match)

        /** As a step: {scene} or {script, control, value?, aim?}. */
        var step: JSAny {
            switch self {
            case .scene(let id):
                return .object(JSObject([("scene", id)]))
            case .control(let found):
                var step = JSObject([("script", .string(found.script)), ("control", .string(found.control))])
                if let value = found.value { step.set("value", value) }
                if let aim = found.aim { step.set("aim", .string(aim)) }
                return .object(step)
            }
        }
    }

    /** What a sentence asks of the scripts, from their words alone: a scene by its name, or a control by a phrase. */
    func match(_ said: JSString) -> Asked? {
        for scene in scenes where ScriptWords.sceneAsked(said, scene["name"].isNullish ? "" : JS.string(scene["name"])) { return .scene(scene["id"]) }
        return ScriptWords.matchWords(said, blocks).map { .control($0) }
    }

    /** Whether any of these steps asks before it's run by voice: a scene that says so, or any control in it that does. */
    func asksFirst(_ steps: [JSAny], depth: Int = 0) -> Bool {
        steps.contains { step in
            if step["scene"].truthy {
                guard let scene = scene(step["scene"]) else { return false }
                if scene["askFirst"].truthy { return true }
                // A scene inside itself would never end in the JS: here it's one that asks.
                return depth >= 8 || asksFirst(scene["steps"].items ?? [], depth: depth + 1)
            }
            return block(step["script"])?.manifest.controls.first { JS.same(.string($0.id), step["control"]) }?.askFirst ?? false
        }
    }

    /** "Lamps: Off", "the Movie scene": what's asked first, in a few words. */
    func label(_ steps: [JSAny]) -> JSString {
        let parts: [JSString] = steps.map { (step: JSAny) -> JSString in
            if step["scene"].truthy {
                let name = scene(step["scene"])?["name"] ?? .undefined
                return "the " + (name.truthy ? JS.string(name) : "scene") + " scene"
            }
            guard let found = block(step["script"]), case .ok(let built) = ScriptWords.stepArgs(found.manifest, step) else { return "" }
            var said = found.manifest.name + ": " + built.control.label
            if !built.name.isEmpty { said = said + " " + built.name }
            if let aim = built.aim, !aim.value.isEmpty { said = said + " (" + aim.label + ")" }
            return said
        }
        return JS.join(parts.filter { !$0.isEmpty }, ", ")
    }
}
