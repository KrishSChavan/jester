import Foundation

/*
 * The user's Roku program (~/roku projector: roku.py and rokukit/), the parts that are only thinking: no projector, no
 * network, no UIKit. The phone's roku.py (RokuPhone.swift) stands on these, and tools/roku-logic-check.swift runs them
 * with plain `swift`, so what the phone says can be checked against what roku.py says without an iPhone.
 *
 * Everything here mirrors a Python function by name (in the comment above it), with its wording kept word for word:
 * his server turns roku.py's exit code, stdout and stderr into what he says (scripts.js outcomeOf), so the phone has
 * to answer as the Mac's roku.py would, or he'd say it differently depending on which one ran it.
 */

// MARK: JSON as Python's json.dumps writes it

/**
 * A JSON value whose keys keep their order, written as `json.dumps(value, ensure_ascii=False)` writes it: ", " and
 * ": " between things, only quotes, backslashes and control characters escaped. roku.py's `--jester` reports are read
 * by his server as JSON, so the order doesn't change what's meant; it's kept so the phone's stdout is byte for byte
 * the Mac's, and a check can compare them.
 */
indirect enum PyJSON {
    case null
    case bool(Bool)
    case int(Int)
    case string(String)
    case array([PyJSON])
    case object([(String, PyJSON)])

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

// MARK: Python's string ways

enum Py {
    /** str.isspace: Unicode's white space, and the four separators Python also splits on. */
    static func isSpace(_ scalar: Unicode.Scalar) -> Bool {
        scalar.properties.isWhitespace || (0x1C...0x1F).contains(scalar.value)
    }

    /** `" ".join(text.split())`, as scalars (Python counts and cuts by code point). */
    static func words(_ text: String) -> [Unicode.Scalar] {
        var out: [Unicode.Scalar] = []
        var gap = false
        for scalar in text.unicodeScalars {
            if isSpace(scalar) {
                gap = !out.isEmpty
                continue
            }
            if gap {
                out.append(" ")
                gap = false
            }
            out.append(scalar)
        }
        return out
    }

    static func string(_ scalars: some Sequence<Unicode.Scalar>) -> String {
        var view = String.UnicodeScalarView()
        view.append(contentsOf: scalars)
        return String(view)
    }

    static func collapse(_ text: String) -> String {
        string(words(text))
    }

    static func strip(_ text: String) -> String {
        let scalars = Array(text.unicodeScalars)
        guard let first = scalars.firstIndex(where: { !isSpace($0) }), let last = scalars.lastIndex(where: { !isSpace($0) }) else { return "" }
        return string(scalars[first...last])
    }

    private static func rstrip(_ scalars: ArraySlice<Unicode.Scalar>, _ drop: (Unicode.Scalar) -> Bool) -> ArraySlice<Unicode.Scalar> {
        var end = scalars.endIndex
        while end > scalars.startIndex, drop(scalars[end - 1]) { end -= 1 }
        return scalars[scalars.startIndex..<end]
    }

    /** jester._clip / results._clip: spaces made single, then at most `most`, cut with "…". */
    static func clip(_ text: String, _ most: Int) -> String {
        let scalars = words(text)
        if scalars.count <= most { return string(scalars) }
        return string(rstrip(scalars[0..<max(0, most - 1)], isSpace)) + "…"
    }

    /**
     * observe.fit: at most `most`, whole sentences when one ends past halfway, else cut at a word with "…". A
     * sentence ends at . ! or ? followed by spaces and a capital, a quote or a bracket (SENTENCE_END), seen only
     * within the first most + 2 characters, as Python's finditer over that slice sees it.
     */
    static func fit(_ text: String, _ most: Int) -> String {
        let scalars = words(text)
        if scalars.count <= most { return string(scalars) }
        let slice = Array(scalars.prefix(most + 2))
        var ends: [Int] = []
        for at in slice.indices where ".!?".unicodeScalars.contains(slice[at]) {
            var next = at + 1
            while next < slice.count, isSpace(slice[next]) { next += 1 }
            guard next > at + 1, next < slice.count else { continue }
            let starts = slice[next]
            if ("A"..."Z").contains(starts) || starts == "\"" || starts == "“" || starts == "(" {
                if at + 1 <= most { ends.append(at + 1) }
            }
        }
        if let last = ends.last, last > most / 2 { return string(scalars[0..<last]) }
        let room = scalars[0..<max(0, most - 1)]
        let space = room.lastIndex(of: " ")
        let kept = (space.map { $0 > 0 } ?? false) ? room[0..<space!] : room
        return string(rstrip(kept) { ",;:".unicodeScalars.contains($0) }) + "…"
    }

    /** apps.norm: lower case, only a-z and 0-9 kept. */
    static func norm(_ text: String) -> String {
        string(text.lowercased().unicodeScalars.filter { ("a"..."z").contains($0) || ("0"..."9").contains($0) })
    }

    /** str.isdigit for what argparse hands over (ASCII digits; anything else isn't a number to roku.py either). */
    static func isDigits(_ text: String) -> Bool {
        !text.isEmpty && text.unicodeScalars.allSatisfy { ("0"..."9").contains($0) }
    }

    /** urllib.parse.quote(text, safe=safe): UTF-8, percent-encoded but letters, digits, "_.-~" and `safe`. */
    static func quote(_ text: String, safe: String = "/") -> String {
        var out = ""
        for byte in Array(text.utf8) {
            let scalar = Unicode.Scalar(byte)
            let plain = ("a"..."z").contains(scalar) || ("A"..."Z").contains(scalar) || ("0"..."9").contains(scalar) || "_.-~".unicodeScalars.contains(scalar) || safe.unicodeScalars.contains(scalar)
            if plain && byte < 0x80 {
                out.unicodeScalars.append(scalar)
            } else {
                out += String(format: "%%%02X", byte)
            }
        }
        return out
    }

    /** urllib.parse.quote_plus: as quote with nothing extra safe, a space as "+". */
    static func quotePlus(_ text: String) -> String {
        text.split(separator: " ", omittingEmptySubsequences: false).map { quote(String($0), safe: "") }.joined(separator: "+")
    }

    /** urllib.parse.urlencode over pairs in order. */
    static func urlencode(_ pairs: [(String, String)]) -> String {
        pairs.map { quotePlus($0.0) + "=" + quotePlus($0.1) }.joined(separator: "&")
    }

    static func unquote(_ text: String) -> String {
        text.removingPercentEncoding ?? text
    }

    /** A Python regex (the ones copied here are also ICU's) matching the whole of `text` (re.fullmatch). */
    static func fullMatch(_ pattern: String, _ text: String, ignoreCase: Bool = false) -> Bool {
        guard let regex = try? NSRegularExpression(pattern: "^(?:" + pattern + ")$", options: ignoreCase ? [.caseInsensitive] : []) else { return false }
        return regex.firstMatch(in: text, range: NSRange(text.startIndex..., in: text)) != nil
    }

    static func sub(_ pattern: String, _ text: String, ignoreCase: Bool = true) -> String {
        guard let regex = try? NSRegularExpression(pattern: pattern, options: ignoreCase ? [.caseInsensitive] : []) else { return text }
        return regex.stringByReplacingMatches(in: text, range: NSRange(text.startIndex..., in: text), withTemplate: "")
    }
}

// MARK: difflib

/** Python's difflib, the part roku.py uses: get_close_matches with SequenceMatcher's ratio (no junk; short strings). */
enum Difflib {
    static func ratio(_ a: String, _ b: String) -> Double {
        let a = Array(a.unicodeScalars), b = Array(b.unicodeScalars)
        let total = a.count + b.count
        guard total > 0 else { return 1.0 }
        var b2j: [Unicode.Scalar: [Int]] = [:]
        for (j, scalar) in b.enumerated() { b2j[scalar, default: []].append(j) }
        func longest(_ alo: Int, _ ahi: Int, _ blo: Int, _ bhi: Int) -> (Int, Int, Int) {
            var besti = alo, bestj = blo, bestsize = 0
            var j2len: [Int: Int] = [:]
            for i in alo..<ahi {
                var next: [Int: Int] = [:]
                for j in b2j[a[i]] ?? [] {
                    if j < blo { continue }
                    if j >= bhi { break }
                    let k = (j2len[j - 1] ?? 0) + 1
                    next[j] = k
                    if k > bestsize { (besti, bestj, bestsize) = (i - k + 1, j - k + 1, k) }
                }
                j2len = next
            }
            while besti > alo, bestj > blo, a[besti - 1] == b[bestj - 1] { (besti, bestj, bestsize) = (besti - 1, bestj - 1, bestsize + 1) }
            while besti + bestsize < ahi, bestj + bestsize < bhi, a[besti + bestsize] == b[bestj + bestsize] { bestsize += 1 }
            return (besti, bestj, bestsize)
        }
        var matched = 0
        var queue = [(0, a.count, 0, b.count)]
        while let (alo, ahi, blo, bhi) = queue.popLast() {
            let (i, j, k) = longest(alo, ahi, blo, bhi)
            guard k > 0 else { continue }
            matched += k
            if alo < i, blo < j { queue.append((alo, i, blo, j)) }
            if i + k < ahi, j + k < bhi { queue.append((i + k, ahi, j + k, bhi)) }
        }
        return 2.0 * Double(matched) / Double(total)
    }

    /** get_close_matches(word, possibilities, n, cutoff): best score first, ties to the later string (heapq.nlargest). */
    static func closeMatches(_ word: String, _ possibilities: [String], n: Int = 1, cutoff: Double) -> [String] {
        var scored: [(Double, String)] = []
        for x in possibilities {
            let score = ratio(x, word)
            if score >= cutoff { scored.append((score, x)) }
        }
        scored.sort { $0.0 != $1.0 ? $0.0 > $1.0 : $0.1 > $1.1 }
        return scored.prefix(n).map(\.1)
    }
}

// MARK: Apps (rokukit/apps.py)

enum RokuApps {
    /** APP_CATALOG: (app id, display name, aliases). */
    static let catalog: [(id: String, name: String, aliases: [String])] = [
        ("12", "Netflix", ["netflix"]),
        ("837", "YouTube", ["youtube", "yt"]),
        ("2285", "Hulu", ["hulu"]),
        ("13", "Prime Video", ["prime", "primevideo", "amazon", "amazonprime", "amazonprimevideo"]),
        ("291097", "Disney+", ["disney", "disneyplus"]),
        ("61322", "Max", ["max", "hbo", "hbomax"]),
        ("551012", "Apple TV", ["appletv", "apple", "appletvplus"]),
        ("31440", "Paramount+", ["paramount", "paramountplus"]),
        ("593099", "Peacock", ["peacock", "peacocktv"]),
        ("151908", "The Roku Channel", ["rokuchannel", "roku"]),
        ("22297", "Spotify", ["spotify"]),
        ("28", "Pandora", ["pandora"]),
        ("13535", "Plex", ["plex"]),
        ("41468", "Tubi", ["tubi"]),
        ("74519", "Pluto TV", ["pluto", "plutotv"]),
        ("195316", "YouTube TV", ["youtubetv", "yttv"]),
        ("46041", "Sling TV", ["sling", "slingtv"]),
        ("34376", "ESPN", ["espn"]),
        ("2595", "Crunchyroll", ["crunchyroll"]),
        ("43465", "Fubo", ["fubo", "fubotv"]),
        ("196460", "Philo", ["philo"]),
        ("13842", "Fandango at Home (Vudu)", ["vudu", "fandango", "fandangoathome"])
    ]

    enum Resolved: Equatable {
        case app(id: String, name: String)
        /** "Give an app name or ID." */
        case noName
        /** UnknownApp: nothing called that. */
        case unknown
    }

    /**
     * roku.py resolve_app (and apps.resolve_app, the same steps): an ID as it is; then the user's shortcuts, the
     * installed apps by exact name, the catalog, installed apps by start, then by part, catalog aliases by start, and
     * last a near miss (difflib, 0.8) on any name known.
     */
    static func resolve(_ query: String, shortcuts: [(name: String, id: String)], installed: [(id: String, name: String)]) -> Resolved {
        let q = Py.strip(query)
        if Py.fullMatch(#"\d+|dev|tvinput\.[\w.]+"#, q) {
            return .app(id: q, name: catalog.first { $0.id == q }?.name ?? "app \(q)")
        }
        let n = Py.norm(q)
        if n.isEmpty { return .noName }
        for shortcut in shortcuts where Py.norm(shortcut.name) == n { return .app(id: shortcut.id, name: "\(shortcut.name) (app \(shortcut.id))") }
        for app in installed where Py.norm(app.name) == n { return .app(id: app.id, name: app.name) }
        for app in catalog where app.aliases.contains(n) || Py.norm(app.name) == n { return .app(id: app.id, name: app.name) }
        for app in installed where Py.norm(app.name).hasPrefix(n) { return .app(id: app.id, name: app.name) }
        for app in installed where Py.norm(app.name).contains(n) { return .app(id: app.id, name: app.name) }
        for app in catalog where app.aliases.contains(where: { $0.hasPrefix(n) }) { return .app(id: app.id, name: app.name) }
        var known: [String: (String, String)] = [:]
        var order: [String] = []
        func add(_ key: String, _ value: (String, String)) {
            if known[key] == nil {
                known[key] = value
                order.append(key)
            }
        }
        for shortcut in shortcuts { add(Py.norm(shortcut.name), (shortcut.id, "\(shortcut.name) (app \(shortcut.id))")) }
        for app in installed { add(Py.norm(app.name), (app.id, app.name)) }
        for app in catalog {
            for key in [Py.norm(app.name)] + app.aliases { add(key, (app.id, app.name)) }
        }
        if let close = Difflib.closeMatches(n, order, n: 1, cutoff: 0.8).first, let hit = known[close] {
            return .app(id: hit.0, name: hit.1)
        }
        return .unknown
    }

    /** roku.py UnknownApp's words. */
    static func unknownMessage(_ query: String) -> String {
        "Couldn't find an app called '\(query)' on the projector.\nIf it's installed, open it once with the remote, then run:  roku.py save \(Py.norm(query))\nOr launch it by numeric ID (see: roku.py apps)."
    }
}

// MARK: Providers (rokukit/content/providers.py)

struct RokuProvider {
    let key: String
    let appId: String
    let name: String
    let aliases: [String]
    /** What a valid content ID looks like (Python's regex; ICU reads it the same). */
    let idRegex: String
    let notes: String

    func validId(_ id: String) -> Bool {
        Py.fullMatch(idRegex, id)
    }
}

enum RokuProviders {
    static let uuid = "[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}"

    /** PROVIDERS, in their order (the "Known:" list says them in it). */
    static let all: [RokuProvider] = [
        RokuProvider(key: "netflix", appId: "12", name: "Netflix", aliases: ["netflix"], idRegex: #"\d{5,10}"#,
                     notes: "Title IDs for movies and shows (mediaType series resumes the show); episode IDs from /watch/<id>."),
        RokuProvider(key: "disney", appId: "291097", name: "Disney+", aliases: ["disney", "disneyplus"], idRegex: uuid,
                     notes: "The UUID from /browse/entity-<uuid> or /play/<uuid>. The 12-character legacy IDs (/movies/<slug>/<id>) do NOT work on Roku. Series-level IDs may open the series page instead of playing."),
        RokuProvider(key: "hulu", appId: "2285", name: "Hulu", aliases: ["hulu"], idRegex: "(?:[a-z0-9-]+-)?" + uuid,
                     notes: "UUIDs from hulu.com/movie|series|watch URLs."),
        RokuProvider(key: "prime", appId: "13", name: "Prime Video", aliases: ["prime", "primevideo", "amazon", "amazonprime", "amazonprimevideo"],
                     idRegex: #"B[0-9A-Z]{9}|amzn1\.dv\.gti\.[0-9a-fA-F-]{36}"#,
                     notes: "ASIN (B0...) or GTI (amzn1.dv.gti.<uuid>). Retail /dp/ ASINs are not videos. A series ASIN starts S1E1."),
        RokuProvider(key: "max", appId: "61322", name: "Max", aliases: ["max", "hbo", "hbomax"], idRegex: uuid,
                     notes: "Video (feature/episode) UUIDs only; show-page UUIDs fail ('This video is not available'). Wikidata's HBO Max IDs are show-level, so they aren't used."),
        RokuProvider(key: "peacock", appId: "593099", name: "Peacock", aliases: ["peacock", "peacocktv"], idRegex: uuid,
                     notes: "pvid UUIDs from peacocktv.com/watch/asset URLs; not verified on a device."),
        RokuProvider(key: "paramount", appId: "31440", name: "Paramount+", aliases: ["paramount", "paramountplus"], idRegex: "[A-Za-z0-9_]{32}",
                     notes: "32-character video IDs from /video/<id>/ URLs."),
        RokuProvider(key: "youtube", appId: "837", name: "YouTube", aliases: ["youtube", "yt"], idRegex: "[-_0-9A-Za-z]{11}",
                     notes: "11-character video IDs. Searching YouTube needs a YouTube Data API key (youtube_api_key) or the in-app search."),
        RokuProvider(key: "appletv", appId: "551012", name: "Apple TV", aliases: ["appletv", "apple", "appletvplus"],
                     idRegex: #"https://tv\.apple\.com/\S+|umc\.cmc\.[a-z0-9]+"#,
                     notes: "Bare umc.cmc IDs open the app's home screen; Roku's own catalog passes the full tv.apple.com URL, which is used here but is unverified on a device."),
        RokuProvider(key: "spotify", appId: "22297", name: "Spotify", aliases: ["spotify"],
                     idRegex: "spotify:(?:track|album|artist|playlist|show|episode):[0-9A-Za-z]{22}",
                     notes: "Spotify URIs. Playlists are documented (mediaType playlist); tracks work without mediaType; others unverified."),
        RokuProvider(key: "rokuchannel", appId: "151908", name: "The Roku Channel", aliases: ["rokuchannel", "roku"], idRegex: #"[0-9a-f]{32}(?:-\d+)?"#,
                     notes: "32-hex Roku content IDs."),
        RokuProvider(key: "tubi", appId: "41468", name: "Tubi", aliases: ["tubi"], idRegex: #"\d{3,10}"#,
                     notes: "Numeric IDs from tubitv.com/movies/<id> or /series/<id>; free with ads, no sign-in needed."),
        RokuProvider(key: "plex", appId: "13535", name: "Plex", aliases: ["plex"], idRegex: "vod:/library/metadata/[0-9a-f]{24}|[0-9a-f]{24}",
                     notes: "Free Plex catalog only (not personal servers); unverified on a device.")
    ]

    static func byKey(_ key: String?) -> RokuProvider? {
        all.first { $0.key == key }
    }

    static func byAppId(_ id: String?) -> RokuProvider? {
        all.first { $0.appId == id }
    }

    /** providers.provider: by app id, key, alias or name, then an alias it starts (3 letters or more); nil = NotFound. */
    static func find(_ nameOrId: String?) -> RokuProvider? {
        let q = Py.strip(nameOrId ?? "")
        if let hit = byAppId(q) { return hit }
        let n = Py.norm(q)
        if let hit = byKey(n) { return hit }
        if let hit = all.first(where: { $0.aliases.contains(n) || Py.norm($0.name) == n }) { return hit }
        return all.first { provider in provider.aliases.contains { $0.hasPrefix(n) } && n.count >= 3 }
    }

    static func unknownMessage(_ nameOrId: String?) -> String {
        "Unknown streaming provider '\(Py.strip(nameOrId ?? ""))'. Known: \(all.map(\.name).joined(separator: ", "))."
    }

    /** launch_params' refusal of an ID that isn't the provider's shape (InvalidInput bad_content_id). */
    static func badIdMessage(_ provider: RokuProvider, _ id: String) -> String {
        "'\(id)' doesn't look like a \(provider.name) content ID (\(provider.idRegex)). \(provider.notes)"
    }
}

// MARK: What was said (rokukit/words.py)

enum RokuWords {
    struct Named: Equatable {
        /** The provider key, when titles can be looked up in it (nil: an app only known by name, Pluto TV). */
        let provider: String?
        let name: String
        let appId: String
    }

    static let placeTail = #"(?:^|\s+)(?:on|in|to)\s+(?:the\s+|my\s+)?(?:projector|roku|tv|television|screen|big screen)\s*$"#
    static let appTail = #"^(.*\S)\s+(?:on|in)\s+(\S.*?)(?:\s+app)?\s*$"#
    static let profileWords = #"(?:'s|’s|s')?\s+profile\s*$|^(?:the|my)\s+"#

    static func providerNamed(_ text: String) -> RokuProvider? {
        let n = Py.norm(text)
        if n.isEmpty { return nil }
        for key in [n, Py.norm(Py.sub(#"^the\s+"#, Py.strip(text)))] {
            if let hit = RokuProviders.all.first(where: { key == $0.key || $0.aliases.contains(key) || key == Py.norm($0.name) }) { return hit }
        }
        return nil
    }

    static func appNamed(_ text: String) -> (id: String, name: String)? {
        let n = Py.norm(text)
        if n.isEmpty { return nil }
        return RokuApps.catalog.first { n == Py.norm($0.name) || $0.aliases.contains(n) }.map { ($0.id, $0.name) }
    }

    static func stripPlace(_ words: String) -> String {
        var words = Py.collapse(words)
        while true {
            let cut = Py.strip(Py.sub(placeTail, words))
            if cut == words { return words }
            words = cut
        }
    }

    /** split_app: "Modern Family on Hulu" is ("Modern Family", Hulu); words that don't end with an app come back whole. */
    static func splitApp(_ words: String) -> (String, Named?) {
        let words = stripPlace(words)
        guard let regex = try? NSRegularExpression(pattern: appTail, options: [.caseInsensitive]),
              let match = regex.firstMatch(in: words, range: NSRange(words.startIndex..., in: words)),
              let restRange = Range(match.range(at: 1), in: words), let tailRange = Range(match.range(at: 2), in: words)
        else { return (words, nil) }
        let rest = stripPlace(Py.strip(String(words[restRange])))
        let tail = Py.strip(String(words[tailRange]))
        if let provider = providerNamed(tail) { return (rest, Named(provider: provider.key, name: provider.name, appId: provider.appId)) }
        if let known = appNamed(tail) { return (rest, Named(provider: nil, name: known.name, appId: known.id)) }
        return (words, nil)
    }

    /** profile_name: "Alex's profile" / "the Alex profile" is "Alex". */
    static func profileName(_ words: String) -> String {
        var name = Py.collapse(words)
        for _ in 0..<3 {
            let cut = Py.strip(Py.sub(profileWords, name))
            if cut == name { break }
            name = cut
        }
        return name
    }
}

// MARK: Profiles (rokukit/profiles.py)

enum RokuProfiles {
    struct Entry: Equatable {
        var order: [String]
        var layout: String
        var count: Int?
    }

    static let layouts = ["row": ("Left", "Right"), "column": ("Up", "Down")]
    static let mostProfiles = 6
    static let pressGap = 0.3

    private static func text(_ value: Any) -> String {
        if let value = value as? String { return value }
        if let value = value as? NSNumber { return value.stringValue }
        return String(describing: value)
    }

    /** A JSON number as Python sees it: an int (True is 1), else nil (a float, or not a number). */
    private static func int(_ value: Any?) -> Int? {
        guard let number = value as? NSNumber else { return nil }
        if CFGetTypeID(number) == CFBooleanGetTypeID() { return number.boolValue ? 1 : 0 }
        return CFNumberIsFloatType(number) ? nil : number.intValue
    }

    /** saved: every app's profiles by norm(app key). A plain list is a row. */
    static func saved(_ config: [String: Any]) -> [String: Entry] {
        var out: [String: Entry] = [:]
        for (key, raw) in (config["profiles"] as? [String: Any]) ?? [:] {
            var entry: [String: Any]
            if let list = raw as? [Any] { entry = ["order": list] } else if let dict = raw as? [String: Any] { entry = dict } else { continue }
            let order = ((entry["order"] as? [Any]) ?? []).map { Py.strip(text($0)) }.filter { !$0.isEmpty }
            if order.isEmpty { continue }
            let layout = (entry["layout"] as? String).flatMap { layouts[$0] != nil ? $0 : nil } ?? "row"
            out[Py.norm(key)] = Entry(order: order, layout: layout, count: int(entry["count"]))
        }
        return out
    }

    /** for_app: the saved profiles for an app, by any of its keys (provider key, name, id). */
    static func forApp(_ config: [String: Any], _ keys: [String?]) -> (String, Entry)? {
        let table = saved(config)
        for key in keys {
            guard let key, !key.isEmpty, let entry = table[Py.norm(key)] else { continue }
            return (Py.norm(key), entry)
        }
        return nil
    }

    /** match: which saved profile the words name: exact, a unique start, then a close spelling (0.75). */
    static func match(_ order: [String], _ said: String) -> Int? {
        let want = Py.norm(said)
        if want.isEmpty { return nil }
        let keys = order.map(Py.norm)
        if let at = keys.firstIndex(of: want) { return at }
        let starts = keys.indices.filter { keys[$0].hasPrefix(want) || want.hasPrefix(keys[$0]) }
        if starts.count == 1 { return starts[0] }
        guard let close = Difflib.closeMatches(want, keys, n: 1, cutoff: 0.75).first else { return nil }
        return keys.firstIndex(of: close)
    }

    /** plan: back to the first profile as many times as the list could be long, forward to the one, then Select. */
    static func plan(_ entry: Entry, _ index: Int) -> [String] {
        let (back, forward) = layouts[entry.layout] ?? ("Left", "Right")
        let length = (entry.count ?? 0) > 0 ? entry.count! : max(entry.order.count, mostProfiles)
        return Array(repeating: back, count: max(length - 1, 0)) + Array(repeating: forward, count: index) + ["Select"]
    }

    /** describe_presses: ['Up', 'Up', 'Select'] is "Up ×2, then Select". */
    static func describePresses(_ keys: [String]) -> String {
        var runs: [(String, Int)] = []
        for key in keys {
            if let last = runs.last, last.0 == key { runs[runs.count - 1].1 += 1 } else { runs.append((key, 1)) }
        }
        let parts = runs.map { $0.1 > 1 ? "\($0.0) ×\($0.1)" : $0.0 }
        guard let last = parts.last else { return "" }
        return parts.dropLast().joined(separator: ", ") + (parts.count > 1 ? ", then " : "") + last
    }

    static func ordinal(_ n: Int) -> String {
        [1: "first", 2: "second", 3: "third", 4: "fourth", 5: "fifth", 6: "sixth", 7: "seventh"][n] ?? "#\(n)"
    }
}

// MARK: Keys (rokukit/keys.py, roku.py INPUTS)

enum RokuKeys {
    /** KEYS, in their order (an unknown key's message lists them so). */
    static let keys = ["Home", "Back", "Select", "Up", "Down", "Left", "Right", "Play", "Rev", "Fwd", "InstantReplay", "Info", "Backspace", "Search", "Enter",
                       "VolumeUp", "VolumeDown", "VolumeMute", "PowerOff", "PowerOn", "Power", "ChannelUp", "ChannelDown", "InputTuner", "InputHDMI1",
                       "InputHDMI2", "InputHDMI3", "InputHDMI4", "InputAV1", "FindRemote"]

    static let aliases: [String: String] = [
        "home": "Home", "back": "Back", "ok": "Select", "select": "Select", "enter": "Enter",
        "up": "Up", "down": "Down", "left": "Left", "right": "Right",
        "play": "Play", "pause": "Play", "playpause": "Play", "resume": "Play",
        "rev": "Rev", "rewind": "Rev", "rw": "Rev", "fwd": "Fwd", "ff": "Fwd", "fastforward": "Fwd", "forward": "Fwd",
        "replay": "InstantReplay", "instantreplay": "InstantReplay",
        "info": "Info", "options": "Info", "star": "Info", "*": "Info", "asterisk": "Info",
        "backspace": "Backspace", "delete": "Backspace", "search": "Search",
        "volumeup": "VolumeUp", "volup": "VolumeUp", "volumedown": "VolumeDown", "voldown": "VolumeDown",
        "mute": "VolumeMute", "volumemute": "VolumeMute", "unmute": "VolumeMute",
        "poweroff": "PowerOff", "poweron": "PowerOn", "power": "Power",
        "channelup": "ChannelUp", "chup": "ChannelUp", "channeldown": "ChannelDown", "chdown": "ChannelDown",
        "tuner": "InputTuner", "hdmi1": "InputHDMI1", "hdmi2": "InputHDMI2", "hdmi3": "InputHDMI3",
        "hdmi4": "InputHDMI4", "av": "InputAV1", "findremote": "FindRemote"
    ]

    /** Keys that change power or input: roku_press_key won't send them unless told it may. */
    static let sensitive: Set<String> = ["PowerOff", "Power", "InputTuner", "InputHDMI1", "InputHDMI2", "InputHDMI3", "InputHDMI4", "InputAV1"]

    enum Canonical: Equatable {
        case key(String)
        case invalid(String)
    }

    /** canonical_key: 'ok' is 'Select', 'lit:a' is 'Lit_a'; else InvalidInput's words. */
    static func canonical(_ name: String) -> Canonical {
        let raw = Py.strip(name)
        if raw.isEmpty { return .invalid("Give a key name.") }
        let scalars = Array(raw.unicodeScalars)
        if scalars.count > 4 {
            let head = Py.string(scalars[0..<4]).lowercased()
            let rest = Py.string(scalars[4...])
            if head == "lit_" { return .key("Lit_" + Py.quote(Py.unquote(rest), safe: "")) }
            if head == "lit:" { return .key("Lit_" + Py.quote(rest, safe: "")) }
        }
        if keys.contains(raw) { return .key(raw) }
        if let hit = keys.first(where: { $0.lowercased() == raw.lowercased() }) { return .key(hit) }
        let squeezed = String(raw.lowercased().filter { $0.isLetter || $0.isNumber || $0 == "*" })
        if let alias = aliases[squeezed] { return .key(alias) }
        return .invalid("Unknown key '\(raw)'. Known keys: \(keys.joined(separator: ", ")) (or Lit_<character>).")
    }

    /** roku.py INPUTS: source name to (ECP key, launchable input ID tried when the key is refused). */
    static let inputs: [(name: String, key: String, launch: String)] = [
        ("hdmi1", "InputHDMI1", "tvinput.hdmi1"), ("hdmi2", "InputHDMI2", "tvinput.hdmi2"), ("hdmi3", "InputHDMI3", "tvinput.hdmi3"),
        ("hdmi4", "InputHDMI4", "tvinput.hdmi4"), ("av", "InputAV1", "tvinput.cvbs"), ("tuner", "InputTuner", "tvinput.dtv")
    ]
    static let inputAliases = ["hdmi": "hdmi1", "antenna": "tuner", "livetv": "tuner", "tv": "tuner", "composite": "av"]

    /** cmd_input's reading of the source: its INPUTS entry, or the words for one it doesn't know. */
    static func input(_ source: String) -> Result<(name: String, key: String, launch: String), RokuSaid> {
        var name = Py.norm(source)
        name = inputAliases[name] ?? name
        if let hit = inputs.first(where: { $0.name == name }) { return .success(hit) }
        return .failure(RokuSaid("Unknown input '\(source)'. Choose from: \(inputs.map(\.name).joined(separator: ", "))"))
    }
}

/** Words roku.py would end on: "Error: <message>" (and the hint under it, for rokukit's own errors). */
struct RokuSaid: Error, Equatable {
    var message: String
    var hint: String?
    /** As a rokukit result (results.py Status and the error's code): roku.py's own errors are "error". */
    var status: String
    var code: String

    init(_ message: String, hint: String? = nil, status: String = "error", code: String = "error") {
        self.message = message
        self.hint = hint
        self.status = status
        self.code = code
    }

    /** ConnectionFailed (or DeviceTimeout): what find_roku takes as "not found" rather than an error. */
    var unreachable: Bool { code == "connection_failed" || code == "device_timeout" }

    /**
     * show_result's Failed, for a tool's error as roku.py prints it: the result's say (the message on one line, at most
     * 300 characters), and the hint under it when it isn't already in it.
     */
    var asToolFailure: RokuSaid {
        RokuSaid(Py.clip(message.replacingOccurrences(of: "\n", with: " "), 300), hint: hint, status: status, code: code)
    }

    /** main(): the message, and the hint on a line of its own when it isn't in the message already. */
    var stderr: String {
        var text = message
        if let hint, !hint.isEmpty, !text.contains(hint) { text += "\n" + hint }
        return "Error: \(text)\n"
    }
}

// MARK: Volume (roku.py cmd_vol, set_volume)

enum RokuVolume {
    enum Action: Equatable {
        case up(Int), down(Int), mute, set(Int), bad
    }

    struct Press: Equatable {
        let key: String
        let times: Int
        /** Seconds between this key's presses (none before the first). */
        let gap: Double
    }

    /** The words after `vol`: up/+ [N], down/- [N], mute/unmute, a number, else what roku.py calls bad use. */
    static func action(_ words: [String]) -> Action {
        let words = words.map { $0.lowercased() }
        guard let first = words.first else { return .bad }
        let count = words.count > 1 && Py.isDigits(words[1]) ? Int(words[1]) ?? Int.max : 1
        switch first {
        case "up", "+": return .up(count)
        case "down", "-": return .down(count)
        case "mute", "unmute": return .mute
        default: return Py.isDigits(first) ? .set(Int(first) ?? Int.max) : .bad
        }
    }

    static let badUse = "Use: vol up [N] | vol down [N] | vol mute | vol <0-100>"
    static let outOfRange = "Volume must be 0-100."

    /**
     * set_volume's plan: with the volume known, the difference in one direction; not known, down 100 then up to the
     * level. `before` is printed first (and flushed), `after` once the presses are done.
     */
    static func plan(level: Int, current: Int?) -> (presses: [Press], before: String?, after: String) {
        if let current {
            let delta = level - current
            return ([Press(key: delta > 0 ? "VolumeUp" : "VolumeDown", times: abs(delta), gap: 0.05)], nil, "Volume \(current) -> \(level).")
        }
        return ([Press(key: "VolumeDown", times: 100, gap: 0.03), Press(key: "VolumeUp", times: level, gap: 0.05)],
                "Setting volume to ~\(level) (lowering to 0 first, takes a few seconds)...", "Done.")
    }
}

// MARK: What roku.py is asked (its argparse, for what the phone can do)

/**
 * The command lines the phone runs: what jester.json's controls pass (and `watch` with the title already found by
 * his server, `--resolved`). Anything else is the Mac's: reading the screen, diagnose, other flags.
 */
enum RokuCommand: Equatable {
    case on, off, power, mute
    case vol([String])
    case input(String)
    case launch(app: String, contentId: String?, mediaType: String?, search: Bool)
    case watch(words: String, jester: Bool, resolved: String)
    case profile(name: String, jester: Bool, wait: Double)
    case playback(action: String, speed: Int)
    case press(key: String, count: Int)
    case status

    /** The first words the phone answers to (jester/phone-hands `kinds`). */
    static let verbs = ["on", "off", "power", "vol", "mute", "input", "launch", "watch", "profile", "playback", "press", "status"]

    /** What the phone says to anything else, with exit 2 (argparse's own code for a command line it won't take). */
    static let needsMac = "That needs your Mac."

    /** split_device: --device X / --device=X taken out wherever it is before "--" (Jester adds --device={aim}). */
    static func withoutDevice(_ argv: [String]) -> [String] {
        var out: [String] = []
        var at = 0
        while at < argv.count {
            let arg = argv[at]
            if arg == "--" {
                out += argv[at...]
                break
            }
            if arg == "--device", at + 1 < argv.count {
                at += 2
                continue
            }
            if arg.hasPrefix("--device=") {
                at += 1
                continue
            }
            out.append(arg)
            at += 1
        }
        return out
    }

    private static func negativeNumber(_ arg: String) -> Bool {
        arg.count > 1 && arg.hasPrefix("-") && Double(arg.dropFirst()) != nil
    }

    /**
     * The command line read as roku.py's argparse would, for the commands above. nil: the phone doesn't do it
     * (another command, a flag it doesn't take, or what argparse itself would refuse).
     */
    static func parse(_ argv: [String]) -> RokuCommand? {
        let argv = withoutDevice(argv)
        guard let verb = argv.first else { return nil }
        var positionals: [String] = []
        var flags: Set<String> = []
        var values: [String: String] = [:]
        let takesValue: Set<String>
        let takesFlag: Set<String>
        switch verb {
        case "launch", "open": (takesValue, takesFlag) = (["--content-id", "--media-type"], ["--no-search"])
        case "watch": (takesValue, takesFlag) = (["--resolved"], ["--jester"])
        case "profile": (takesValue, takesFlag) = (["--wait"], ["--jester"])
        case "playback": (takesValue, takesFlag) = (["--speed"], [])
        case "status", "now": (takesValue, takesFlag) = ([], ["--json"])
        default: (takesValue, takesFlag) = ([], [])
        }
        var at = 1
        var onlyPositionals = false
        while at < argv.count {
            let arg = argv[at]
            at += 1
            if onlyPositionals || !arg.hasPrefix("-") || arg == "-" || negativeNumber(arg) {
                positionals.append(arg)
                continue
            }
            if arg == "--" {
                onlyPositionals = true
                continue
            }
            let parts = arg.split(separator: "=", maxSplits: 1).map(String.init)
            let name = parts[0]
            if takesFlag.contains(name), parts.count == 1 {
                flags.insert(name)
            } else if takesValue.contains(name) {
                if parts.count == 2 {
                    values[name] = parts[1]
                } else if at < argv.count, !argv[at].hasPrefix("-") || negativeNumber(argv[at]) {
                    values[name] = argv[at]
                    at += 1
                } else {
                    return nil
                }
            } else {
                return nil
            }
        }
        switch verb {
        case "on", "off", "power", "mute":
            guard positionals.isEmpty else { return nil }
            return ["on": .on, "off": .off, "power": .power, "mute": .mute][verb]
        case "vol", "volume":
            return positionals.isEmpty ? nil : .vol(positionals)
        case "input":
            return positionals.count == 1 ? .input(positionals[0]) : nil
        case "launch", "open":
            guard !positionals.isEmpty else { return nil }
            return .launch(app: positionals.joined(separator: " "), contentId: values["--content-id"], mediaType: values["--media-type"], search: !flags.contains("--no-search"))
        case "watch":
            guard let resolved = values["--resolved"] else { return nil }
            return .watch(words: positionals.joined(separator: " "), jester: flags.contains("--jester"), resolved: resolved)
        case "profile":
            guard !positionals.isEmpty else { return nil }
            var wait = 6.0
            if let given = values["--wait"] {
                guard let seconds = Double(given), seconds.isFinite else { return nil }
                wait = seconds
            }
            return .profile(name: positionals.joined(separator: " "), jester: flags.contains("--jester"), wait: wait)
        case "playback":
            guard positionals.count == 1 else { return nil }
            var speed = 1
            if let given = values["--speed"] {
                guard let number = Int(given), [1, 2, 3].contains(number) else { return nil }
                speed = number
            }
            return .playback(action: positionals[0], speed: speed)
        case "press":
            guard positionals.count == 1 || positionals.count == 2 else { return nil }
            var count = 1
            if positionals.count == 2 {
                guard let number = Int(Py.strip(positionals[1])) else { return nil }
                count = number
            }
            return .press(key: positionals[0], count: count)
        case "status", "now":
            return flags.contains("--json") && positionals.isEmpty ? .status : nil
        default:
            return nil
        }
    }

    /** roku.py PLAYBACK_ACTIONS: what `playback` says to roku_playback_control. */
    static let playbackActions: [(String, String)] = [("pause", "pause"), ("resume", "play"), ("play", "play"), ("toggle", "toggle"),
                                                      ("rewind", "rewind"), ("rew", "rewind"), ("fast-forward", "fast_forward"), ("ff", "fast_forward"),
                                                      ("forward", "fast_forward"), ("replay", "instant_replay"), ("normal", "stop_trick_play")]

    static func playbackAction(_ said: String) -> String? {
        playbackActions.first { $0.0 == said.lowercased() }?.1
    }

    static var playbackUse: String {
        "Use one of: \(playbackActions.map(\.0).joined(separator: ", "))"
    }
}

// MARK: What's on (rokukit/observe.py, jester.status_state)

enum RokuState {
    static let powerModes = ["PowerOn": "on", "DisplayOff": "standby (screen off)", "Ready": "standby", "Headless": "standby", "Suspend": "suspended"]

    /** observe.fmt_ms: 7:22, or 1:07:22 past an hour. */
    static func fmtMs(_ ms: Int) -> String {
        let s = ms / 1000
        return s >= 3600 ? String(format: "%d:%02d:%02d", s / 3600, s / 60 % 60, s % 60) : String(format: "%d:%02d", s / 60, s % 60)
    }

    struct App: Equatable {
        var id: String?
        var name: String
        var isHome: Bool
        var screensaver: Bool = false
    }

    /** observe.playback, the parts used: the player's state and where it is. */
    struct Playback: Equatable {
        var state: String?
        var positionMs: Int?
        var durationMs: Int?

        var position: String? { positionMs.map(RokuState.fmtMs) }
        var duration: String? { durationMs.flatMap { $0 != 0 ? RokuState.fmtMs($0) : nil } }
    }

    /** activity: playing, paused, buffering (mid-stream only) or idle; nil when the player couldn't be read. */
    static func activity(_ play: Playback?) -> String? {
        guard let play else { return nil }
        switch play.state {
        case "play": return "playing"
        case "pause": return "paused"
        case "buffer" where (play.positionMs ?? 0) > 0: return "buffering"
        default: return "idle"
        }
    }

    static func whereIn(_ play: Playback) -> String {
        if let position = play.position, let duration = play.duration { return "\(position) of \(duration)" }
        return play.position.map { "\($0) in" } ?? ""
    }

    static func playbackPhrase(_ play: Playback?) -> String {
        switch activity(play) {
        case "playing":
            let at = whereIn(play!)
            return ", playing" + (at.isEmpty ? "" : " \(at)")
        case "paused":
            let at = whereIn(play!)
            return ", paused at \(at.isEmpty ? "?" : at)"
        case "buffering": return ", buffering at \(play!.position ?? "None")"
        case "idle": return ", nothing playing"
        default: return ""
        }
    }

    /** observe.device_status, as far as status --json reads it. */
    struct Facts: Equatable {
        /** The projector's name (Device.describe: its own name, else "Roku"). */
        var name: String
        var powerMode: String
        var app: App
        /** nil when the player couldn't be read, or the projector is off. */
        var playback: Playback?
        /** /query/audio-device: nil when it couldn't be read. */
        var volume: Int?
        var muted: Bool?
        var audioRead: Bool
        var ecpMode: String?
        /** Developer mode on with the sideloaded app in front: the only way a store app's screen is seen without a camera. */
        var developerEnabled: Bool

        var screenOn: Bool { powerMode == "PowerOn" }
        var power: String { powerModes[powerMode] ?? (powerMode.isEmpty ? "unknown" : powerMode) }
        var screenVisible: Bool { app.id == "dev" && developerEnabled }
        /** A screensaver is up (active-app's <screensaver>). */
        var screensaver: Bool { app.screensaver }
    }

    static func unseenNote(_ app: App, _ play: Playback?, visible: Bool) -> String {
        if visible || app.isHome || app.id == nil { return "" }
        let name = app.name.isEmpty ? "the app" : app.name
        switch activity(play) {
        case nil: return "I can't see \(name)'s screen or read its playback on this projector."
        case "idle": return "I can't see \(name)'s own menus on this projector."
        default: return ""
        }
    }

    /** status_sentence: short (a summary) or long (what he says). */
    static func sentence(_ facts: Facts, long: Bool) -> String {
        let name = facts.name.isEmpty ? "The projector" : facts.name
        if !facts.screenOn { return "\(name) is in \(facts.power)." }
        let app = facts.app
        let play = facts.playback
        var line = "\(name) is on " + (app.isHome ? "at the home screen" : "in \(app.name)")
        if !long {
            for extra in [app.isHome ? "" : playbackPhrase(play), facts.screensaver ? ", screensaver on" : ""] where !extra.isEmpty {
                if (line + extra).unicodeScalars.count < 60 { line += extra }
            }
            return line + "."
        }
        let act = activity(play)
        if act == "idle" && !app.isHome {
            line += ", and nothing is playing"
        } else if ["playing", "paused", "buffering"].contains(act) {
            line += playbackPhrase(play)
        }
        if facts.screensaver { line += ", screensaver on" }
        if let volume = facts.volume { line += ", volume \(volume)" + (facts.muted == true ? " (muted)" : "") }
        let note = unseenNote(app, play, visible: facts.screenVisible)
        return line + (note.isEmpty ? "." : "; \(note)")
    }

    /** jester._value: strings kept to 40 characters. */
    static func value(_ value: PyJSON) -> PyJSON {
        if case .string(let text) = value { return .string(Py.clip(text, 40)) }
        return value
    }

    /** jester.status_state: what `status --json` prints, as his manifest's stateIn reads it. */
    static func state(_ facts: Facts) -> PyJSON {
        let on = facts.screenOn
        let app = facts.app
        let act = on ? activity(facts.playback) : nil
        let moving = ["playing", "paused", "buffering"].contains(act)
        let playbackValue = ["playing": "play", "paused": "pause", "buffering": "buffer", "idle": "none"]
        let values: [(String, PyJSON?)] = [
            ("power", .string(on ? "on" : "standby")),
            ("app", on ? .string(app.name) : nil),
            ("app_id", on ? app.id.map(PyJSON.string) : nil),
            ("playback", on ? act.flatMap { playbackValue[$0] }.map(PyJSON.string) : nil),
            ("position", moving ? facts.playback?.position.map(PyJSON.string) : nil),
            ("duration", moving ? facts.playback?.duration.map(PyJSON.string) : nil),
            ("volume", facts.volume.map(PyJSON.int)),
            ("muted", facts.muted.map(PyJSON.bool)),
            ("screensaver", on ? .bool(facts.screensaver) : nil),
            ("control_mode", facts.ecpMode.map(PyJSON.string)),
            ("screen_visible", on && app.id != nil ? .bool(facts.screenVisible) : nil)
        ]
        return .object([
            ("summary", .string(Py.fit(sentence(facts, long: false), 60))),
            ("say", .string(Py.fit(sentence(facts, long: true), 300))),
            ("where", .string(Py.clip(facts.name.isEmpty ? "Roku" : facts.name, 60))),
            ("values", .object(values.compactMap { key, v in v.map { (key, value($0)) } }))
        ])
    }

    /** jester.report: what a text control prints: {summary <= 60, say <= 300, values} (the first 12, set ones only). */
    static func report(say: String, summary: String, values: [(String, PyJSON?)]) -> PyJSON {
        .object([
            ("summary", .string(Py.fit(summary, 60))),
            ("say", .string(Py.fit(say, 300))),
            ("values", .object(values.prefix(12).compactMap { key, v in v.map { (key, value($0)) } }))
        ])
    }
}

// MARK: Playing a title (rokukit/jester.py watch_report)

/** roku_play_content's result, the parts watch_report reads. */
struct RokuPlayResult: Equatable {
    var status: String
    var summary: String = ""
    var say: String = ""
    /** data.provider / data.provider_name. */
    var provider: String?
    var providerName: String?
    /** data.chosen: the option launched. */
    var chosenProvider: String?
    var chosenProviderName: String?
    var chosenTitle: String?
    /** data.search_plan was given (the app opened for searching inside it). */
    var searchPlan = false
    /** data.options' provider names (rent/buy only, or apps not installed). */
    var options: [String?] = []
    /** data has sources_failed (the lookups were tried). */
    var sourcesFailed = false
    var warnings: [String] = []
    var errorCode: String?
    var errorMessage: String?

    /** results.error_result: a rokukit error as a result (summary its first line; say all of it). */
    static func failed(_ status: String, code: String, message: String) -> RokuPlayResult {
        let first = message.components(separatedBy: "\n").first ?? message
        return RokuPlayResult(status: status, summary: Py.clip(first, 120), say: Py.clip(message.replacingOccurrences(of: "\n", with: " "), 300), errorCode: code, errorMessage: message)
    }
}

enum RokuWatch {
    /**
     * watch_report: (exit code, the JSON to print, a line for stderr). Playing is only "playing" when the player said
     * so; every other way the command itself finished is a report with exit 0; an unreachable projector, a refused
     * key or a bug is exit 1 with one line.
     */
    static func report(_ result: RokuPlayResult, title: String, canPickProfile: Bool) -> (Int, PyJSON?, String?) {
        let st = result.status
        let app = result.providerName ?? result.chosenProviderName ?? RokuProviders.byKey(result.provider)?.name ?? RokuProviders.byKey(result.chosenProvider)?.name ?? "the app"
        let t = !title.isEmpty ? title : (result.chosenTitle.flatMap { $0.isEmpty ? nil : $0 } ?? "it")
        let warnings = result.warnings.joined(separator: " ")
        let common: [(String, PyJSON?)] = [("status", .string(st)), ("app", app != "the app" ? .string(app) : nil)]
        func told(_ say: String, _ summary: String, playing: Bool) -> (Int, PyJSON?, String?) {
            (0, RokuState.report(say: say, summary: summary, values: [("playing", .bool(playing))] + common), nil)
        }
        if st == "verified" {
            var say = "\(app) is playing now, so \(t) should be on."
            if warnings.contains("already playing") { say += " \(app) was already playing something before, so I can't be sure it switched." }
            return told(say, "Playing \(t) on \(app)", playing: true)
        }
        if st == "executed" {
            var say = "I sent \(app) to \(t), but nothing is playing yet. \(app) may be on the show's page or asking who's watching; I can't see \(app)'s screen on this projector."
            if canPickProfile { say += " If it's asking who's watching, I can pick a profile." }
            return told(say, "Sent \(t) to \(app); not playing yet", playing: false)
        }
        if st == "partial" && result.searchPlan {
            return told("I couldn't find a direct link to \(t) on \(app), so I only opened \(app); nothing is playing. It would need searching inside \(app), which I can't see on this projector.",
                        "No link to \(t); opened \(app)", playing: false)
        }
        if st == "needs_user" {
            let place = result.options.isEmpty ? app : (result.options[0] ?? "None")
            return told("\(t) is only available to rent or buy on \(place), so I didn't play it.", "\(t): rent or buy only", playing: false)
        }
        if st == "not_found" && result.errorCode != "unknown_provider" {
            let say: String
            if result.errorCode == "app_not_installed" {
                say = "\(app) isn't installed on the projector, so I couldn't play \(t)."
            } else if !result.options.isEmpty {
                say = "\(t) is on \(result.options[0] ?? "None"), which isn't installed on the projector."
            } else if app != "the app" {
                say = "I couldn't find \(t) on \(app)."
            } else {
                say = "I couldn't find \(t) on any app the projector has."
            }
            return told(say, "Couldn't find \(t)", playing: false)
        }
        if st == "unavailable" && result.errorMessage == nil && result.errorCode == nil && result.sourcesFailed {
            return (1, nil, "I couldn't look \(t) up right now: the title lookup didn't answer.")
        }
        let message = [result.errorMessage, result.summary, result.say].compactMap { $0 }.first { !$0.isEmpty } ?? ""
        let line = Py.collapse(message)
        return (1, nil, line.isEmpty ? "Playing \(t) didn't work." : line)
    }

    /**
     * What his server found for the words (`--resolved`): {provider, app_id, content_id, media_type, title, year?,
     * source}, or {none: true, provider?} when nothing was found ({unavailable: true} too when the lookups didn't
     * answer, rather than found nothing).
     */
    struct Resolved: Equatable {
        var none = false
        var unavailable = false
        var provider: String?
        var appId: String?
        var contentId: String?
        var mediaType: String?
        var title: String?
        /** Which Wikidata item it came from, and whether its title is the one asked for (or it was kept from before). */
        var item: Int?
        var matches = false
        /**
         * The others his server found, best first. It can't see the projector, so the pick's made here as roku.py
         * makes it (content_tools.py play_content): the best of those whose app is installed, and with no app named,
         * the app already open when it has the same title (_prefer_open_app).
         */
        var alternatives: [Resolved] = []

        /** The ones to choose from, best first: this, then the others. */
        var choices: [Resolved] { none ? [] : [self] + alternatives }

        /** _prefer_open_app's "same": its title is the one asked for, it's from the same item, or it was kept from before. */
        func same(as best: Resolved) -> Bool {
            matches || (item != nil && item == best.item)
        }

        static func parse(_ text: String) -> Resolved? {
            guard let data = text.data(using: .utf8), let raw = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else { return nil }
            return parse(raw, nested: false)
        }

        private static func parse(_ raw: [String: Any], nested: Bool) -> Resolved? {
            func string(_ key: String) -> String? {
                guard let value = raw[key] as? String, !value.isEmpty else { return nil }
                return value
            }
            var out = Resolved()
            out.none = raw["none"] as? Bool == true
            out.unavailable = raw["unavailable"] as? Bool == true
            out.provider = string("provider")
            out.appId = string("app_id")
            out.contentId = string("content_id")
            out.mediaType = string("media_type")
            out.title = string("title")
            out.item = raw["item"] as? Int
            out.matches = raw["matches"] as? Bool == true
            // His server leaves the provider "" when only the app's id was found: the id says which.
            if out.provider == nil, let appId = out.appId { out.provider = RokuProviders.byAppId(appId)?.key }
            if !out.none && (out.provider == nil || out.contentId == nil) { return nil }
            if nested && out.none { return nil }
            // One that can't be read is left out, not the whole answer: the best is still there to play.
            if !nested, !out.none, let others = raw["alternatives"] as? [[String: Any]] {
                out.alternatives = others.prefix(5).compactMap { parse($0, nested: true) }
            }
            return out
        }
    }
}
