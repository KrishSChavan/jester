/*
 * The phone's roku.py (Phone/Hands), checked without an iPhone: its thinking against what the user's rokukit says
 * (the expected values below were printed by rokukit itself, 2026-12-18), whole command lines against a made-up
 * projector (expected output: what roku.py printed against the same made-up projector), and the sealed box against
 * one sealed by Node's crypto as his Mac seals it.
 *
 *   cd desktop/native/jester-phone
 *   swiftc -parse-as-library Phone/Hands/RokuLogic.swift Phone/Hands/RokuPhone.swift Phone/Hands/Sealed.swift \
 *     tools/roku-logic-check.swift -o build/roku-logic-check && build/roku-logic-check
 *
 * Exit 0 with every check passed; else each failure, and exit 1.
 */
import CryptoKit
import Foundation

private var passed = 0
private var failures: [String] = []

private func check<T: Equatable>(_ what: String, _ got: T, _ want: T) {
    if got == want {
        passed += 1
    } else {
        failures.append("\(what)\n    got:  \(got)\n    want: \(want)")
    }
}

// MARK: A made-up projector

/** What the made-up projector is doing; changed by what it's sent, as a Roku would. */
private struct Projector {
    var info = ["user-device-name": "Roku Projector", "power-mode": "PowerOn", "is-tv": "true", "ecp-setting-mode": "enabled", "serial-number": "X1", "software-version": "15.0"]
    var apps = [("12", "Netflix"), ("837", "YouTube"), ("2285", "Hulu")]
    var active: String? = "2285"
    var media: (state: String, position: Int?, duration: Int?) = ("close", nil, nil)
    var volume: Int? = 20
    var blockedKeys: Set<String> = []
    var blocked: [String] = []
    var playOnLaunch = false
}

private final class FakeTransport: EcpTransport, @unchecked Sendable {
    var projector: Projector
    let address: String
    var sent: [String] = []

    init(_ projector: Projector, address: String = "127.0.0.1:18060") {
        self.projector = projector
        self.address = address
    }

    func send(_ method: String, _ address: String, _ path: String, timeout: TimeInterval) async throws -> (Int, Data) {
        guard address == self.address else { throw EcpFailure.refused }
        sent.append("\(method) \(path)")
        func xml(_ text: String) -> (Int, Data) { (200, Data(text.utf8)) }
        let bare = path.components(separatedBy: "?")[0]
        if projector.blocked.contains(where: { bare.hasPrefix($0) }) { return (403, Data()) }
        let parts = bare.split(separator: "/").map(String.init)
        if method == "GET" {
            switch bare {
            case "/query/device-info": return xml("<device-info>" + projector.info.map { "<\($0.key)>\($0.value)</\($0.key)>" }.joined() + "</device-info>")
            case "/query/active-app":
                guard let id = projector.active else { return xml("<active-app><app>Roku</app></active-app>") }
                let name = projector.apps.first { $0.0 == id }?.1 ?? id
                return xml("<active-app><app id=\"\(id)\" type=\"appl\" version=\"1.0\">\(name)</app></active-app>")
            case "/query/apps": return xml("<apps>" + projector.apps.map { "<app id=\"\($0.0)\" type=\"appl\">\($0.1)</app>" }.joined() + "</apps>")
            case "/query/media-player":
                let m = projector.media
                return xml("<player error=\"false\" state=\"\(m.state)\">" + (m.position.map { "<position>\($0) ms</position>" } ?? "") + (m.duration.map { "<duration>\($0) ms</duration>" } ?? "") + "</player>")
            case "/query/audio-device":
                guard let volume = projector.volume else { return (404, Data()) }
                return xml("<audio-device><global><volume>\(volume)</volume><muted>false</muted></global></audio-device>")
            default: return (404, Data())
            }
        }
        switch parts.first {
        case "keypress":
            let key = parts[1].removingPercentEncoding ?? parts[1]
            if projector.blockedKeys.contains(key) { return (403, Data()) }
            switch key {
            case "PowerOn": projector.info["power-mode"] = "PowerOn"
            case "PowerOff": projector.info["power-mode"] = "Ready"
            case "VolumeUp": projector.volume = projector.volume.map { min(100, $0 + 1) }
            case "VolumeDown": projector.volume = projector.volume.map { max(0, $0 - 1) }
            case "Play": projector.media.state = ["play": "pause", "pause": "play"][projector.media.state] ?? projector.media.state
            default: break
            }
            return (200, Data())
        case "launch":
            if parts[1].hasPrefix("tvinput.") { return (200, Data()) }
            guard projector.apps.contains(where: { $0.0 == parts[1] }) else { return (404, Data()) }
            projector.active = parts[1]
            if projector.playOnLaunch { projector.media = ("play", 5000, 1_300_000) }
            return (200, Data())
        case "install", "search": return (200, Data())
        default: return (404, Data())
        }
    }
}

private final class Book: RokuAddressBook {
    var kept: [String: String] = [:]
    func address(serial: String) -> String? { kept[serial] }
    func keep(serial: String, address: String) { kept[serial] = address }
}

/** A clock that moves only when the run sleeps: a 15-second wait takes no time. */
private final class Clock: @unchecked Sendable {
    var at = 1000.0
}

private let config: [String: Any] = ["ip": "127.0.0.1:18060", "serial": "X1", "profiles": ["hulu": ["order": ["Alex", "Sam", "Jo"], "layout": "column"]]]

private func run(_ argv: [String], _ projector: Projector = Projector(), config: [String: Any] = config, scan: @escaping (String) async -> String? = { _ in nil }) async -> (RokuOutcome, FakeTransport, Book) {
    let transport = FakeTransport(projector)
    let clock = Clock()
    let book = Book()
    let roku = RokuRun(config: config, transport: transport, addresses: book, scan: scan, now: { clock.at }, sleep: { clock.at += $0 })
    let outcome = (try? await roku.run(argv)) ?? RokuOutcome(code: -1, out: "", err: "stopped")
    return (outcome, transport, book)
}

private func same(_ what: String, _ argv: [String], _ projector: Projector = Projector(), code: Int, out: String, err: String = "", config: [String: Any] = config) async {
    let (got, _, _) = await run(argv, projector, config: config)
    check("\(what): \(argv.joined(separator: " "))", got, RokuOutcome(code: code, out: out, err: err))
}

@main
struct RokuLogicCheck {
    static func main() async {
        thinking()
        await commandLines()
        box()
        print("\(passed) checks passed, \(failures.count) failed")
        for failure in failures { print("FAILED: \(failure)") }
        exit(failures.isEmpty ? 0 : 1)
    }

    // MARK: The thinking, against rokukit's own answers

    static func thinking() {
        check("ratio", [("netflix", "netflx"), ("disneyplus", "disnyplus"), ("abcd", "bcda"), ("alex", "alx"), ("youtubetv", "youtube")].map { Difflib.ratio($0.0, $0.1) },
              [0.9230769230769231, 0.9473684210526315, 0.75, 0.8571428571428571, 0.875])
        check("close matches", Difflib.closeMatches("netflx", ["netflix", "netflixx", "hulu"], cutoff: 0.8), ["netflix"])
        check("close matches, ties to the later string", Difflib.closeMatches("ab", ["ba", "ab2", "xab"], n: 3, cutoff: 0.5), ["xab", "ab2", "ba"])

        let installed = [(id: "12", name: "Netflix"), (id: "99", name: "My Weird App")]
        let resolved = ["netflix", "Crunchy", "weird", "prime video", "12", "tvinput.hdmi1", "netflx", "disny plus", "appl"].map {
            RokuApps.resolve($0, shortcuts: [(name: "crunchy", id: "2595")], installed: installed)
        }
        check("app resolution", resolved, [.app(id: "12", name: "Netflix"), .app(id: "2595", name: "crunchy (app 2595)"), .app(id: "99", name: "My Weird App"),
                                           .app(id: "13", name: "Prime Video"), .app(id: "12", name: "Netflix"), .app(id: "tvinput.hdmi1", name: "app tvinput.hdmi1"),
                                           .app(id: "12", name: "Netflix"), .app(id: "291097", name: "Disney+"), .app(id: "551012", name: "Apple TV")])
        check("no app name", RokuApps.resolve("  !! ", shortcuts: [], installed: []), .noName)
        check("unknown app", RokuApps.resolve("xyzzyq", shortcuts: [], installed: []), .unknown)

        let split = ["Modern Family on Hulu", "Murder on the Orient Express", "Lost in Space on the projector", "Shame on You", "The Office on Disney Plus app",
                     "Pluto Show on Pluto TV", "on the projector"].map(RokuWords.splitApp)
        check("split app: titles", split.map(\.0), ["Modern Family", "Murder on the Orient Express", "Lost in Space", "Shame on You", "The Office", "Pluto Show", ""])
        check("split app: apps", split.map(\.1), [RokuWords.Named(provider: "hulu", name: "Hulu", appId: "2285"), nil, nil, nil,
                                                  RokuWords.Named(provider: "disney", name: "Disney+", appId: "291097"),
                                                  RokuWords.Named(provider: nil, name: "Pluto TV", appId: "74519"), nil])
        check("profile names", ["Alex's profile", "the Alex profile", "my Sam", "Jo"].map(RokuWords.profileName), ["Alex", "Alex", "Sam", "Jo"])
        check("profile match", ["alex", "sa", "sam", "jo", "alx", "zed", "samanth"].map { RokuProfiles.match(["Alex", "Sam", "Samantha", "Jo"], $0) }, [0, 1, 1, 3, 0, nil, 2])
        check("profile plan, column", RokuProfiles.plan(.init(order: ["A", "B", "C"], layout: "column", count: nil), 2), ["Up", "Up", "Up", "Up", "Up", "Down", "Down", "Select"])
        check("profile plan, counted row", RokuProfiles.plan(.init(order: ["A", "B"], layout: "row", count: 3), 1), ["Left", "Left", "Right", "Select"])
        check("presses described", RokuProfiles.describePresses(Array(repeating: "Up", count: 5) + ["Down", "Down", "Select"]), "Up ×5, Down ×2, then Select")
        check("profiles from config", RokuProfiles.saved(["profiles": ["Hulu": ["Alex", " ", "Sam"], "netflix": ["order": ["Jo"], "layout": "column", "count": 4]]]),
              ["hulu": .init(order: ["Alex", "Sam"], layout: "row", count: nil), "netflix": .init(order: ["Jo"], layout: "column", count: 4)])

        check("fit", [("Roku Projector is on in Hulu, playing 7:22 of 28:17, screensaver on, and more words here.", 60),
                      ("One sentence here. Another One follows here and is long enough to cut.", 40), ("short", 10), ("aaaa bbbb cccc dddd, eeee", 18)].map { Py.fit($0.0, $0.1) },
              ["Roku Projector is on in Hulu, playing 7:22 of 28:17…", "One sentence here. Another One follows…", "short", "aaaa bbbb cccc…"])
        check("clip", Py.clip("a  b   " + String(repeating: "x", count: 50), 20), "a b xxxxxxxxxxxxxxx…")
        check("keys", ["ok", "Lit_a", "lit:é", "VOLUMEUP", "fast forward", "*"].map(RokuKeys.canonical),
              [.key("Select"), .key("Lit_a"), .key("Lit_%C3%A9"), .key("VolumeUp"), .key("Fwd"), .key("Info")])
        check("unknown key", RokuKeys.canonical("bogus"), .invalid("Unknown key 'bogus'. Known keys: Home, Back, Select, Up, Down, Left, Right, Play, Rev, Fwd, InstantReplay, Info, Backspace, Search, Enter, VolumeUp, VolumeDown, VolumeMute, PowerOff, PowerOn, Power, ChannelUp, ChannelDown, InputTuner, InputHDMI1, InputHDMI2, InputHDMI3, InputHDMI4, InputAV1, FindRemote (or Lit_<character>)."))

        check("volume words", [["up", "3"], ["DOWN"], ["mute"], ["30"], ["abc"], ["+", "x"]].map(RokuVolume.action), [.up(3), .down(1), .mute, .set(30), .bad, .up(1)])
        let known = RokuVolume.plan(level: 30, current: 20)
        check("volume known", known.presses, [.init(key: "VolumeUp", times: 10, gap: 0.05)])
        check("volume known, said", known.after, "Volume 20 -> 30.")
        let unknown = RokuVolume.plan(level: 7, current: nil)
        check("volume unknown", unknown.presses, [.init(key: "VolumeDown", times: 100, gap: 0.03), .init(key: "VolumeUp", times: 7, gap: 0.05)])
        check("volume unknown, said", [unknown.before ?? "", unknown.after], ["Setting volume to ~7 (lowering to 0 first, takes a few seconds)...", "Done."])

        check("argv", [["on"], ["vol", "30", "--device=projector"], ["input", "hdmi1"], ["launch", "prime", "video"], ["press", "down", "3"], ["playback", "rewind", "--speed", "2"],
                       ["profile", "Alex", "--jester"], ["status", "--json"], ["watch", "Dune", "--jester", "--resolved", "{}"]].map(RokuCommand.parse),
              [.on, .vol(["30"]), .input("hdmi1"), .launch(app: "prime video", contentId: nil, mediaType: nil, search: true), .press(key: "down", count: 3),
               .playback(action: "rewind", speed: 2), .profile(name: "Alex", jester: true, wait: 6), .status, .watch(words: "Dune", jester: true, resolved: "{}")])
        check("argv the Mac's", [["observe", "--jester"], ["diagnose", "--jester", "--offline"], ["status"], ["watch", "Dune", "--jester"], ["on", "now"],
                                 ["press", "ok", "--verify"], ["playback", "pause", "--speed", "4"], ["--ip", "1.2.3.4", "on"], []].map(RokuCommand.parse),
              [RokuCommand?](repeating: nil, count: 9))

        var executed = RokuPlayResult(status: "executed")
        (executed.provider, executed.providerName, executed.chosenProvider, executed.chosenTitle) = ("hulu", "Hulu", "hulu", "Modern Family")
        check("watch report, sent", RokuWatch.report(executed, title: "Modern Family", canPickProfile: true).1?.text,
              #"{"summary": "Sent Modern Family to Hulu; not playing yet", "say": "I sent Hulu to Modern Family, but nothing is playing yet. Hulu may be on the show's page or asking who's watching; I can't see Hulu's screen on this projector. If it's asking who's watching, I can pick a profile.", "values": {"playing": false, "status": "executed", "app": "Hulu"}}"#)
        var verified = RokuPlayResult(status: "verified", warnings: ["Hulu was already playing before; x"])
        (verified.provider, verified.providerName) = ("hulu", "Hulu")
        check("watch report, playing", RokuWatch.report(verified, title: "", canPickProfile: false).1?.text,
              #"{"summary": "Playing it on Hulu", "say": "Hulu is playing now, so it should be on. Hulu was already playing something before, so I can't be sure it switched.", "values": {"playing": true, "status": "verified", "app": "Hulu"}}"#)
        check("watch report, elsewhere", RokuWatch.report(RokuPlayResult(status: "not_found", options: ["Max"]), title: "Dune", canPickProfile: false).1?.text,
              #"{"summary": "Couldn't find Dune", "say": "Dune is on Max, which isn't installed on the projector.", "values": {"playing": false, "status": "not_found"}}"#)
        let lookup = RokuWatch.report(RokuPlayResult(status: "unavailable", sourcesFailed: true), title: "Dune", canPickProfile: false)
        check("watch report, lookup down", [String(lookup.0), lookup.2 ?? ""], ["1", "I couldn't look Dune up right now: the title lookup didn't answer."])
        let refused = RokuWatch.report(RokuPlayResult(status: "restricted", summary: "Opening apps was refused", errorCode: "blocked", errorMessage: "Opening apps was refused:\n  the  setting"),
                                       title: "Dune", canPickProfile: false)
        check("watch report, refused", [String(refused.0), refused.2 ?? ""], ["1", "Opening apps was refused: the setting"])
        check("report JSON as Python writes it", RokuState.report(say: "He said \"hi\"\n\ttab é", summary: "s", values: [("app", .string(String(repeating: "x", count: 50))), ("n", nil), ("ok", .bool(true))]).text,
              #"{"summary": "s", "say": "He said \"hi\" tab é", "values": {"app": "xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx…", "ok": true}}"#)
        check("JSON escapes", PyJSON.string("a\u{1}b\u{7f}\\").text, "\"a\\u0001b\u{7f}\\\\\"")
        check("resolved, found", RokuWatch.Resolved.parse(#"{"provider":"hulu","app_id":"2285","content_id":"x","media_type":"series","title":"T","source":"wikidata"}"#)?.contentId, "x")
        check("resolved, nothing", RokuWatch.Resolved.parse(#"{"none":true,"provider":"hulu"}"#), RokuWatch.Resolved(none: true, provider: "hulu"))
        check("resolved, not one", RokuWatch.Resolved.parse(#"{"title":"T"}"#), nil)
        check("resolved, provider by app id", RokuWatch.Resolved.parse(#"{"provider":"","app_id":"12","content_id":"81234","media_type":"","title":"T","source":"x"}"#)?.provider, "netflix")
        check("local addresses", ["192.168.1.5", "10.0.0.2:8060", "172.20.1.1", "100.64.3.3", "8.8.8.8", "172.32.0.1", "roku.local"].map(RokuWiFi.isLocal),
              [true, true, true, true, false, false, true])
        // What's checked is what's asked: a host that only looks like a .local name, or an address with more in it, isn't one.
        check("not plain addresses", ["router#.local", "nas/x.local", "nas?.local", "10.0.0.2:80:1", "10.0.0.2:", "roku.local:http", "user@10.0.0.2", ""].map(RokuWiFi.isLocal),
              [false, false, false, false, false, false, false, false])
        check("port 8060 unless one's given", [RokuWiFi.hostPort("10.0.0.2")?.port, RokuWiFi.hostPort("roku.local:8061")?.port, RokuWiFi.hostPort("10.0.0.2:0")?.port], [8060, 8061, nil])
        let both = RokuWatch.Resolved.parse(#"{"provider":"netflix","app_id":"12","content_id":"81234","title":"T","source":"wikidata","item":0,"alternatives":[{"provider":"hulu","app_id":"2285","content_id":"x","title":"T","source":"wikidata","item":0,"matches":true},{"none":true},{"title":"no id"}]}"#)
        check("resolved, with the others found", [both?.choices.map { $0.provider ?? "" }.joined(separator: ","), both.map { String($0.alternatives[0].same(as: $0)) }], ["netflix,hulu", "true"])
    }

    // MARK: Whole command lines (what roku.py printed against the same made-up projector)

    static func commandLines() async {
        await same("status", ["status", "--json"], code: 0,
                   out: #"{"summary": "Roku Projector is on in Hulu, nothing playing.", "say": "Roku Projector is on in Hulu, and nothing is playing, volume 20; I can't see Hulu's own menus on this projector.", "where": "Roku Projector", "values": {"power": "on", "app": "Hulu", "app_id": "2285", "playback": "none", "volume": 20, "muted": false, "screensaver": false, "control_mode": "enabled", "screen_visible": false}}"# + "\n")
        await same("volume", ["vol", "30"], code: 0, out: "Volume 20 -> 30.\n")
        var keyRefused = Projector()
        keyRefused.blockedKeys = ["InputHDMI1"]
        await same("input by launch when the key's refused", ["input", "hdmi1"], keyRefused, code: 0, out: "Switched to HDMI1.\n")
        await same("an app not installed", ["launch", "disney"], code: 1, out: "", err: "Error: Disney+ isn't installed on the projector, so its Channel Store page is on screen to add it.\n")
        await same("a power key pressed", ["press", "power"], code: 1, out: "",
                   err: "Error: 'Power' changes power or input; call roku_power / roku_switch_input, or pass allow_power_and_input: true if the user asked for it.\n")
        var playing = Projector()
        playing.media = ("play", 60000, 1_300_000)
        await same("pause", ["playback", "pause"], playing, code: 0, out: "Now pause at 1:00.\n")
        await same("profile", ["profile", "Alex", "--jester", "--wait", "1"], code: 0,
                   out: #"{"summary": "Pressed to pick Alex in Hulu; unconfirmed", "say": "I pressed Up ×5, then Select in Hulu to pick Alex, the first profile. I can't see Hulu's screen on this projector, so I can't confirm it picked Alex, or that the profile screen was up.", "values": {"app": "Hulu", "profile": "Alex", "playing": false}}"# + "\n")
        await same("not answering", ["off"], code: 1, out: "",
                   err: "Error: Couldn't find the projector on the network. Is it plugged in and on the same Wi-Fi as this computer? (Try: roku.py discover, or roku.py on to wake it.)\n",
                   config: ["ip": "127.0.0.1:18061"])
        var launches = Projector()
        launches.active = "12"
        launches.playOnLaunch = true
        let found = #"{"provider":"hulu","app_id":"2285","content_id":"2c4f1a5e-6b7d-4e8f-9a0b-1c2d3e4f5a6b","media_type":"movie","title":"Modern Family","source":"wikidata"}"#
        await same("watch, found by his server", ["watch", "Modern Family", "--jester", "--resolved", found], launches, code: 0,
                   out: #"{"summary": "Playing Modern Family on Hulu", "say": "Hulu is playing now, so Modern Family should be on.", "values": {"playing": true, "status": "verified", "app": "Hulu"}}"# + "\n")

        // Of what his server found, the best the projector has (play_content's installed filter): Max isn't installed.
        let maxFirst = #"{"provider":"max","app_id":"61322","content_id":"2c4f1a5e-6b7d-4e8f-9a0b-1c2d3e4f5a6b","title":"Modern Family","source":"wikidata","item":0,"matches":true,"alternatives":["# + String(found.dropLast()) + #","item":0,"matches":true}]}"#
        await same("watch, the best on an app not installed, the next on Hulu", ["watch", "Modern Family", "--jester", "--resolved", maxFirst], launches, code: 0,
                   out: #"{"summary": "Playing Modern Family on Hulu", "say": "Hulu is playing now, so Modern Family should be on.", "values": {"playing": true, "status": "verified", "app": "Hulu"}}"# + "\n")
        // With no app named, the one already open wins when it has the same title (_prefer_open_app).
        var onHulu = Projector()
        onHulu.playOnLaunch = true
        let netflixFirst = #"{"provider":"netflix","app_id":"12","content_id":"81234","title":"Modern Family","source":"wikidata","item":0,"matches":true,"alternatives":["# + String(found.dropLast()) + #","item":0,"matches":true}]}"#
        let (_, openSent, _) = await run(["watch", "Modern Family", "--jester", "--resolved", netflixFirst], onHulu)
        check("watch, the app already open preferred", openSent.sent.filter { $0.hasPrefix("POST /launch/") }.map { String($0.prefix(18)) }, ["POST /launch/2285?"])
        let (_, otherSent, _) = await run(["watch", "Modern Family on Netflix", "--jester", "--resolved", netflixFirst.replacingOccurrences(of: #","alternatives":["# + String(found.dropLast()) + #","item":0,"matches":true}]"#, with: "")], onHulu)
        check("watch, an app named isn't swapped for the open one", otherSent.sent.filter { $0.hasPrefix("POST /launch/") }.map { String($0.prefix(16)) }, ["POST /launch/12?"])

        // Where the phone differs from roku.py, on purpose.
        await same("the Mac's", ["observe", "--jester"], code: 2, out: "", err: "That needs your Mac.\n")
        await same("watch without his server's answer", ["watch", "Dune", "--jester"], code: 2, out: "", err: "That needs your Mac.\n")
        await same("on, not answering (no Wake-on-LAN here)", ["on"], code: 1, out: "",
                   err: "Error: That needs your Mac: the projector isn't answering, and only the Mac can wake it from deep standby (Wake-on-LAN). On the projector, turn on Settings > System > Power > Fast TV start so it stays reachable in standby.\n",
                   config: ["ip": "127.0.0.1:18061", "mac": "aa:bb:cc:dd:ee:ff"])
        let nothing = #"{"none":true,"provider":"hulu"}"#
        await same("watch, nothing found, app named: opened to search in", ["watch", "Dune on Hulu", "--jester", "--resolved", nothing], code: 0,
                   out: #"{"summary": "No link to Dune; opened Hulu", "say": "I couldn't find a direct link to Dune on Hulu, so I only opened Hulu; nothing is playing. It would need searching inside Hulu, which I can't see on this projector.", "values": {"playing": false, "status": "partial", "app": "Hulu"}}"# + "\n")
        await same("watch, nothing found anywhere", ["watch", "Dune", "--jester", "--resolved", #"{"none":true}"#], code: 0,
                   out: #"{"summary": "Couldn't find Dune", "say": "I couldn't find Dune on any app the projector has.", "values": {"playing": false, "status": "not_found"}}"# + "\n")
        await same("watch, found on an app not installed", ["watch", "Dune", "--jester", "--resolved", #"{"provider":"max","app_id":"61322","content_id":"2c4f1a5e-6b7d-4e8f-9a0b-1c2d3e4f5a6b","title":"Dune"}"#],
                   code: 0, out: #"{"summary": "Couldn't find Dune", "say": "Dune is on Max, which isn't installed on the projector.", "values": {"playing": false, "status": "not_found"}}"# + "\n")

        // Moved: the saved address doesn't answer, the serial's found on the Wi-Fi, and the new address kept.
        let (moved, transport, book) = await run(["mute"], config: ["ip": "127.0.0.1:18061", "serial": "X1"], scan: { $0 == "X1" ? "127.0.0.1:18060" : nil })
        check("found again by serial", moved, RokuOutcome(code: 0, out: "Toggled mute.\n", err: ""))
        check("new address kept", book.kept, ["X1": "127.0.0.1:18060"])
        check("mute sent there", transport.sent.last, "POST /keypress/VolumeMute")
    }

    // MARK: The sealed box (made by Node's crypto as his Mac makes it)

    static func box() {
        let vector = (phonePriv: "Hx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8=",
                      phonePub: "BGv4XV/oRZixDKYZnsCczX013NcZX90dx3N6DGcAbvJRuVLyXuwd7tH8oZGDiZBGY1fTFK37fpdguNmvyPOala0=",
                      phone: "AbCdEf12_-xy", block: "roku", kind: "roku-ecp", version: "056690411cdba746",
                      box: "BAyQHUI8gxyoXifHPCY7oTJyG7nXqExPA4CypnVv1gEzHIhwI03sh4UEwXQUT6SxS2amUWkWBtgXPlW9N+OBVp4BAgMEBQYHCAkKCwztB//uWtGvi8GdeNSpDGVB5TsAPQrJ+N6jQWyZaKGDSZuWhtFTOqFr/3H1ihnUvwhfLZIMa8RKvNHUX57wcegKqiUC5JJBRI5RXBRTLWd4m4fVwy+ZpII6sGGN7IMuMphoWCX9+8B9xInCSGzQ9fX27NSsD9cpxr6fhNj2Hmf7eXaKIEhJFTK21/xjV68N1V+MyBVA/3lNDGzg+A==")
        guard let raw = Data(base64Encoded: vector.phonePriv), let key = try? P256.KeyAgreement.PrivateKey(rawRepresentation: raw) else {
            return check("phone key", false, true)
        }
        check("public key as sent in phone-hands", key.publicKey.x963Representation.base64EncodedString(), vector.phonePub)
        func open(phone: String = vector.phone, block: String = vector.block, kind: String = vector.kind, version: String = vector.version, box: String = vector.box) -> String {
            do {
                return try SealedBox.open(box, key: key, phone: phone, block: block, kind: kind, version: version).files["roku_config.json"] ?? "no file"
            } catch {
                return "refused: \(error)"
            }
        }
        check("box opened", open(), "{\"ip\": \"192.168.1.50\", \"serial\": \"X1\"}\n")
        check("box for another phone", open(phone: "AbCdEf12_-xz").hasPrefix("refused"), true)
        check("box for another script", open(block: "lights").hasPrefix("refused"), true)
        check("box of another kind", open(kind: "cync-ble").hasPrefix("refused"), true)
        check("box with another version", open(version: "0000000000000000").hasPrefix("refused"), true)
        var bytes = Data(base64Encoded: vector.box)!
        bytes[100] ^= 1
        check("box changed on the way", open(box: bytes.base64EncodedString()).hasPrefix("refused"), true)
        check("not a box", open(box: "bm90IGEgYm94").hasPrefix("refused"), true)
        check("version of", SealedBox.version(of: Data("{}".utf8)), "44136fa355b3678a")
    }
}
