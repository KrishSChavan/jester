/*
 * The phone's lights.py (Phone/Hands/CyncLogic.swift), checked without an iPhone or bulbs, against what the user's
 * lights.py itself says: tools/cync-vectors.py runs lights.py (read-only, with a made-up setup and made-up bulbs in
 * place of Bluetooth) and writes every answer down; this checks the Swift gives the same, byte for byte.
 *
 *   cd desktop/native/jester-phone
 *   "/Users/krishchavan/bluetooth lights/.venv/bin/python" -I tools/cync-vectors.py > build/cync-vectors.json
 *   swiftc -parse-as-library Phone/Hands/CyncLogic.swift tools/cync-logic-check.swift -o build/cync-logic-check
 *   build/cync-logic-check build/cync-vectors.json
 *
 * Whole command lines run through CyncRun against made-up bulbs that answer as the vector script's do (same login,
 * same reports, same crypto), so finding, logging in, sending, confirming and what's printed are all compared.
 * Exit 0 with every vector matched; else each mismatch, and exit 1.
 */
import Foundation

private var passed: [String: Int] = [:]
private var failures: [String] = []
private let tally = NSLock()

private func check<T: Equatable>(_ group: String, _ what: @autoclosure () -> String, _ got: T, _ want: T) {
    tally.lock()
    defer { tally.unlock() }
    if got == want {
        passed[group, default: 0] += 1
    } else {
        failures.append("[\(group)] \(what())\n    got:  \(got)\n    want: \(want)")
    }
}

private func hex(_ bytes: [UInt8]) -> String { CyncCrypto.hex(bytes) }
private func bytes(_ any: Any?) -> [UInt8] { CyncCrypto.bytes(any as? String ?? "") }
private func dict(_ any: Any?) -> [String: Any] { any as? [String: Any] ?? [:] }
private func list(_ any: Any?) -> [Any] { any as? [Any] ?? [] }
private func int(_ any: Any?) -> Int { (any as? NSNumber)?.intValue ?? 0 }
private func bool(_ any: Any?) -> Bool { (any as? NSNumber)?.boolValue ?? false }
private func string(_ any: Any?) -> String? { any as? String }

private func state(_ any: Any?) -> CyncState? {
    let s = list(any)
    guard s.count == 4 else { return nil }
    return CyncState(online: bool(s[0]), level: int(s[1]), rgb: bool(s[2]), color: int(s[3]))
}

// MARK: Made-up bulbs (as tools/cync-vectors.py's FakeScanner / FakeClient)

private final class Node {
    let node: Int
    var online: Bool, level: Int, rgb: Bool, color: Int, prev: Int?
    let deaf: Bool, silent: Bool

    init(_ d: [String: Any]) {
        node = int(d["node"]); online = bool(d["online"]); level = int(d["level"]); rgb = bool(d["rgb"]); color = int(d["color"])
        prev = d["prev"].map(int); deaf = bool(d["deaf"]); silent = bool(d["silent"])
    }

    /** change() in the vector script. */
    func take(_ opcode: Int, _ params: [UInt8]) {
        if opcode == Cync.opPower {
            if params[0] != 0 {
                level = level != 0 ? level : (prev ?? 100)
            } else {
                if level != 0 { prev = level }
                level = 0
            }
        } else if opcode == Cync.opBrightness {
            level = Int(params[0] & 0x7F)
            prev = level
        } else if opcode == Cync.opColor && params[0] == 0x05 {
            rgb = false
            color = Int(params[1])
        } else if opcode == Cync.opColor && params[0] == 0x04 {
            rgb = true
            color = Int(params[1] >> 5) << 5 | Int(params[2] >> 5) << 2 | Int(params[3] >> 6)
        }
    }
}

private final class Mesh {
    let name: String, key: String
    let nodes: [Node]
    init(_ d: [String: Any]) {
        name = string(d["name"]) ?? ""
        key = string(d["key"]) ?? ""
        nodes = list(d["nodes"]).map { Node(dict($0)) }
    }
}

private final class FakeRadio: CyncRadio, @unchecked Sendable {
    let adverts: [[String: Any]]
    let meshes: [Mesh]
    let on: Bool
    let lock = NSLock()

    init(_ run: [String: Any]) {
        adverts = list(run["adverts"]).map(dict)
        meshes = list(run["meshes"]).map { Mesh(dict($0)) }
        on = string(run["radio"]) != "off"
    }

    func scan(_ heard: @escaping @Sendable (CyncAdvert) -> Void) async throws {
        guard on else { throw CyncRadioDown.off }
        for advert in adverts {
            heard(CyncAdvert(id: string(advert["id"]) ?? "", rssi: int(advert["rssi"]), localName: string(advert["name"]), blob: bytes(advert["blob"])))
        }
    }

    func stopScan() async {}

    func connect(_ id: String, timeout: Double, dropped: @escaping @Sendable () -> Void) async throws -> CyncConnection {
        let advert = adverts.first { string($0["id"]) == id }!
        let how = string(advert["connect"]) ?? "ok"
        if how == "timeout" { throw CyncBleError.timeout }
        if how.hasPrefix("fail:") { throw CyncBleError(text: String(how.dropFirst(5))) }
        return FakeBulb(advert, meshes[int(advert["mesh"])], lock)
    }
}

private final class FakeBulb: CyncConnection, @unchecked Sendable {
    let advert: [String: Any]
    let mesh: Mesh
    let mac4: [UInt8]
    let lock: NSLock
    var handler: (@Sendable ([UInt8]) -> Void)?
    var sk: [UInt8] = []
    var reply: [UInt8] = []
    var counter = 0

    init(_ advert: [String: Any], _ mesh: Mesh, _ lock: NSLock) {
        self.advert = advert
        self.mesh = mesh
        self.mac4 = bytes(advert["mac4"])
        self.lock = lock
    }

    func write(_ characteristic: String, _ data: [UInt8]) async throws {
        let (sent, handler) = lock.withLock { answer(characteristic, data) }
        // As the vector script's bulbs: reports arrive before the write returns.
        for raw in sent { handler?(raw) }
    }

    private func answer(_ characteristic: String, _ data: [UInt8]) -> ([[UInt8]], (@Sendable ([UInt8]) -> Void)?) {
        var sent: [[UInt8]] = []
        if characteristic == Cync.loginChar {
            switch string(advert["login"]) ?? "ok" {
            case "refuse": reply = [0x0E] + [UInt8](repeating: 0, count: 16)
            case "garbage": reply = [0x0D, 0x01, 0x02]
            default:
                let bulbNonce = Array(UInt8(0xA0)..<UInt8(0xA8))
                sk = CyncCrypto.sessionKey(mesh.name, mesh.key, ours: Array(data[1..<9]), bulb: bulbNonce)
                reply = [0x0D] + bulbNonce + [UInt8](repeating: 0, count: 8)
            }
        } else if characteristic == Cync.statusChar {
            if data == [0x01] { sent = report(mesh.nodes.filter { !$0.silent }) }
        } else if characteristic == Cync.commandChar {
            sent = command(data)
        }
        return (sent, handler)
    }

    func read(_ characteristic: String) async throws -> [UInt8] {
        lock.withLock { reply }
    }

    func notify(_ characteristic: String, _ handler: @escaping @Sendable ([UInt8]) -> Void) async throws {
        lock.withLock { self.handler = handler }
        if bool(advert["noCCCD"]) { throw CyncBleError(text: "fake: no descriptor to subscribe with") }
    }

    func disconnect() async {}

    private func command(_ packet: [UInt8]) -> [[UInt8]] {
        var p = packet
        let stream = CyncCrypto.aes(sk, [0x00] + mac4 + [0x01] + Array(p[0..<3]) + [UInt8](repeating: 0, count: 7))
        for i in 0..<15 { p[5 + i] ^= stream[i] }
        let dest = Int(p[5]) | Int(p[6]) << 8, opcode = Int(p[7]), params = Array(p[10..<20])
        if opcode == Cync.opStatus { return report(mesh.nodes.filter { !$0.silent }) }
        var told: [Node] = []
        for node in mesh.nodes where (dest == Cync.broadcast || dest == node.node) && !node.silent {
            if node.online && !node.deaf { node.take(opcode, params) }
            if !node.deaf { told.append(node) }
        }
        return report(told)
    }

    private func report(_ nodes: [Node]) -> [[UInt8]] {
        var out: [[UInt8]] = []
        for start in stride(from: 0, to: nodes.count, by: 2) {
            var plain = [UInt8](repeating: 0, count: 20)
            counter += 1
            plain[0] = UInt8(counter & 0xFF)
            plain[1] = UInt8(counter >> 8 & 0xFF)
            plain[7] = UInt8(Cync.opStatus)
            plain[8] = 0x11
            plain[9] = 0x02
            for (slot, node) in zip([10, 14], nodes[start..<min(start + 2, nodes.count)]) {
                plain[slot] = UInt8(node.node)
                plain[slot + 1] = node.online ? 1 : 0
                plain[slot + 2] = UInt8(node.level | (node.rgb ? 0x80 : 0))
                plain[slot + 3] = UInt8(node.color)
            }
            let stream = CyncCrypto.aes(sk, [0x00] + Array(mac4.prefix(3)) + Array(plain[0..<5]) + [UInt8](repeating: 0, count: 7))
            for j in 7..<20 { plain[j] ^= stream[j - 7] }
            out.append(plain)
        }
        return out
    }
}

// MARK: The checks

private func checkCrypto(_ c: [String: Any]) {
    for v in list(c["aes"]).map(dict) {
        check("crypto", "aes \(v)", hex(CyncCrypto.aes(bytes(v["key"]), bytes(v["block"]))), string(v["out"])!)
    }
    for v in list(c["meshSecret"]).map(dict) {
        check("crypto", "mesh secret \(v)", hex(CyncCrypto.meshSecret(string(v["name"])!, string(v["key"])!)), string(v["out"])!)
    }
    for v in list(c["login"]).map(dict) {
        check("crypto", "login \(v)", hex(CyncCrypto.loginRequest(string(v["name"])!, string(v["key"])!, nonce: bytes(v["nonce"]))), string(v["out"])!)
    }
    for v in list(c["session"]).map(dict) {
        check("crypto", "session \(v)", hex(CyncCrypto.sessionKey(string(v["name"])!, string(v["key"])!, ours: bytes(v["ours"]), bulb: bytes(v["bulb"]))), string(v["out"])!)
    }
    for v in list(c["encrypt"]).map(dict) {
        let got = CyncCrypto.encryptCommand(bytes(v["sk"]), mac4: bytes(v["mac4"]), seq: int(v["seq"]), dest: int(v["dest"]), opcode: int(v["opcode"]), params: bytes(v["params"]))
        check("crypto", "encrypt \(v)", hex(got), string(v["out"])!)
    }
    for v in list(c["decrypt"]).map(dict) {
        check("crypto", "decrypt \(v)", hex(CyncCrypto.decryptNotification(bytes(v["sk"]), mac4: bytes(v["mac4"]), data: bytes(v["data"]))), string(v["out"])!)
        if let decodes = v["decodes"] as? NSNumber {
            check("crypto", "decodes \(v)", CyncCrypto.decodes(bytes(v["sk"]), mac4: bytes(v["mac4"]), raw: bytes(v["data"])), decodes.boolValue)
        }
    }
}

private func ref(_ targets: [CyncTarget]) -> [[String]] { targets.map { [$0.home.name, $0.light.name] } }

private func checkPure(_ p: [String: Any], _ homes: [CyncHome]) {
    let lights = homes.flatMap(\.lights)
    let byName = Dictionary(lights.map { ($0.name, $0) }, uniquingKeysWith: { a, _ in a })

    for v in list(p["kinds"]).map(dict) {
        let light = CyncLight(name: "x", node: 1, mac: "0", type: (v["type"] as? NSNumber)?.intValue)
        check("pure", "kind \(v)", light.kind, string(v["kind"])!)
        check("pure", "can \(v)", [Cync.dimmable, Cync.whiteTemp, Cync.rgb].map(light.can), list(v["can"]).map(bool))
    }
    for v in list(p["states"]).map(dict) {
        let s = state(v["state"])!
        check("pure", "on \(v)", s.on, bool(v["on"]))
        check("pure", "describe \(v)", s.describe, string(v["describe"])!)
    }
    for v in list(p["warmth"]).map(dict) { check("pure", "warmth \(v)", CyncWords.warmth(int(v["value"])), string(v["out"])!) }
    for v in list(p["colorName"]).map(dict) { check("pure", "color_name \(v)", CyncWords.colorName(int(v["packed"])), string(v["out"])!) }
    for v in list(p["names"]).map(dict) { check("pure", "_names \(v)", CyncPy.names(list(v["names"]).compactMap(string)), string(v["out"])!) }

    for v in list(p["recognise"]).map(dict) {
        let advert = CyncAdvert(id: "dev", rssi: int(v["rssi"]), localName: string(v["name"]), blob: bytes(v["blob"]))
        let bulb = CyncBulb.recognise(homes[int(v["home"])], advert)
        let got = bulb.map { b -> [String] in [b.light?.name ?? "-", b.mac4.map(hex) ?? "-", b.label, b.advertisedName, hex(b.blob)] }
        let want = (v["out"] as? [String: Any]).map { o -> [String] in
            [string(o["light"]) ?? "-", string(o["mac4"]) ?? "-", string(o["label"])!, string(o["advertised"])!, string(o["blob"])!]
        }
        check("pure", "recognise \(v)", got, want)
    }
    for v in list(p["rank"]).map(dict) {
        let bulbs = list(v["bulbs"]).map(dict).map { b in
            CyncBulb(id: string(b["id"])!, rssi: int(b["rssi"]), advertisedName: "", blob: [], light: bool(b["known"]) ? lights[0] : nil,
                     mac4: bool(b["known"]) ? [1, 2, 3, 4] : nil)
        }
        check("pure", "rank \(v)", CyncBulb.ranked(bulbs).map(\.id), list(v["out"]).compactMap(string))
    }
    for v in list(p["pick"]).map(dict) {
        let got = CyncBulb.pickMac4(sk: bytes(v["sk"]), raws: list(v["raws"]).map(bytes), known: string(v["known"]).map(CyncCrypto.bytes), blob: bytes(v["blob"]))
        check("pure", "_pick_mac4 \(v)", got.map(hex), string(v["out"]))
    }
    for v in list(p["select"]).map(dict) {
        let words = list(v["words"]).compactMap(string)
        let got: String
        do { got = "\(ref(try CyncSelect.select(homes, words)))" } catch let e as CyncUserError { got = e.message } catch { got = "\(error)" }
        let want = (v["out"] as? [String: Any]).flatMap { string($0["error"]) } ?? "\(list(v["out"]).map { list($0).compactMap(string) })"
        check("pure", "select \(words)", got, want)
    }
    let features = ["dimmable": Cync.dimmable, "white": Cync.whiteTemp, "rgb": Cync.rgb]
    for v in list(p["capable"]).map(dict) {
        let words = list(v["words"]).compactMap(string)
        let printed = CyncPrinted()
        let got: String
        do {
            got = "\(ref(try CyncSelect.capable(try CyncSelect.select(homes, words), features[string(v["feature"])!]!, string(v["what"])!, printed)))"
        } catch let e as CyncUserError { got = e.message } catch { got = "\(error)" }
        let want = (v["out"] as? [String: Any]).flatMap { string($0["error"]) } ?? "\(list(v["out"]).map { list($0).compactMap(string) })"
        check("pure", "capable \(words) \(v["feature"]!)", got, want)
        check("pure", "capable printed \(words) \(v["feature"]!)", printed.out, string(v["printed"])!)
    }
    let samples = list(p["sampleStates"]).compactMap(state)
    for v in list(p["changes"]).map(dict) {
        let change: CyncChange
        switch string(v["kind"])! {
        case "power": change = .power(bool(v["value"]))
        case "brightness": change = .brightness(int(v["value"]))
        case "white": change = .white(int(v["value"]))
        default: change = .color(list(v["value"]).map(int))
        }
        check("pure", "packets \(v)", change.packets.map { "\($0.0):\(hex($0.1))" }, list(v["packets"]).map { "\(int(list($0)[0])):\(string(list($0)[1])!)" })
        check("pure", "label \(v)", change.label, string(v["label"])!)
        check("pure", "wanted \(v)", samples.map(change.wanted), list(v["wanted"]).map(bool))
    }
    for v in list(p["percent"]).map(dict) {
        let got: String
        switch CyncArgs.percent(string(v["text"])!) { case .success(let n): got = "\(n)"; case .failure(let f): got = f.text }
        check("pure", "_percent \(v["text"]!)", got, string(v["error"]) ?? "\(int(v["out"]))")
    }
    for v in list(p["color"]).map(dict) {
        let got: String
        switch CyncArgs.color(string(v["text"])!) { case .success(let n): got = "\(n)"; case .failure(let f): got = f.text }
        check("pure", "_color \(v["text"]!)", got, string(v["error"]) ?? "\(list(v["out"]).map(int))")
    }
    for v in list(p["summarize"]).map(dict) {
        let entries = list(v["entries"]).map { e -> (CyncLight, CyncState?) in (byName[string(list(e)[0])!]!, state(list(e)[1])) }
        check("pure", "summarize \(v["entries"]!)", CyncWords.summarize(entries, string(v["subject"])!).text, string(v["out"])!)
    }
    for v in list(p["report"]).map(dict) {
        var seen: [ObjectIdentifier: [Int: CyncState]] = [:]
        for (index, states) in dict(v["seen"]) {
            var byNode: [Int: CyncState] = [:]
            for (node, s) in dict(states) { byNode[Int(node)!] = state(s) }
            seen[ObjectIdentifier(homes[Int(index)!])] = byNode
        }
        check("pure", "state_report \(v["seen"]!)", CyncWords.stateReport(homes, seen).text, string(v["out"])!)
    }
    for v in list(p["load"]).map(dict) {
        let got: String
        do {
            got = "\(try CyncConfig.load(string(v["text"]), path: "{path}").map { h in [h.name, h.meshName, h.meshKey, "\(h.lights.map { [$0.name, "\($0.node)", $0.mac, $0.type.map(String.init) ?? "nil"] })", "\(h.rooms.map { "\($0.0)=\($0.1)" })"] })"
        } catch let e as CyncUserError { got = e.message } catch { got = "\(error)" }
        let want = string(v["error"]) ?? "\(list(v["out"]).map(dict).map { h in [string(h["name"])!, string(h["mesh"])!, string(h["key"])!, "\(list(h["lights"]).map { l in list(l) }.map { [string($0[0])!, "\(int($0[1]))", string($0[2])!, ($0[3] as? NSNumber).map { "\($0.intValue)" } ?? "nil"] })", "\(list(h["rooms"]).map { r in "\(string(list(r)[0])!)=\(list(list(r)[1]).map(int))" })"] })"
        check("pure", "load_homes \(string(v["text"])!.prefix(60))", got, want)
    }
    let printed = CyncPrinted()
    CyncWords.list(homes, printed)
    check("pure", "list_lights", printed.out, string(p["list"])!)
}

private func checkArgv(_ cases: [Any]) {
    for v in cases.map(dict) {
        let argv = list(v["argv"]).compactMap(string)
        let got: String
        switch CyncArgs.parse(argv) {
        case .needsMac: got = "needsMac"
        case .error(let err): got = "exit 2: \(err)"
        case .ok(let p): got = "\(p.command) which=\(p.which) quick=\(p.quick) json=\(p.json) number=\(p.number.map(String.init) ?? "-") rgb=\(p.rgb.map { "\($0)" } ?? "-")"
        }
        let want: String
        if string(v["out"]) == "needsMac" {
            want = "needsMac"
        } else {
            let o = dict(v["out"])
            if let err = string(o["err"]) {
                want = "exit \(int(o["code"])): \(err)"
            } else {
                want = "\(string(o["command"])!) which=\(list(o["which"]).compactMap(string)) quick=\(bool(o["quick"])) json=\(bool(o["json"])) number=\(o["number"].map { "\(int($0))" } ?? "-") rgb=\(o["rgb"].map { "\(list($0).map(int))" } ?? "-")"
            }
        }
        check("argv", "argv \(argv)", got, want)
    }
}

private func checkRuns(_ runs: [Any]) async {
    await withTaskGroup(of: Void.self) { group in
        for v in runs.map(dict) {
            group.addTask {
                let radio = FakeRadio(v)
                var timing = CyncTiming()
                timing.scanTimeout = (v["scanTimeout"] as? NSNumber)?.doubleValue ?? 8
                let run = CyncRun(files: ["config.json": string(v["config"])!], radio: radio, device: .iPhone, timing: timing)
                let argv = list(v["argv"]).compactMap(string)
                let outcome = (try? await run.run(argv)) ?? CyncOutcome(code: -1, out: "", err: "stopped", retry: false)
                let o = dict(v["out"])
                var want = CyncOutcome(code: Int32(int(o["code"])), out: string(o["out"])!, err: string(o["err"])!, retry: bool(o["retry"]))
                if string(v["radio"]) == "off" {
                    // Worded for the phone on purpose (lights.py says to allow the terminal app), and another device is asked.
                    want = CyncOutcome(code: 1, out: "", err: "lights: Bluetooth is off on this iPhone.\n", retry: true)
                }
                check("runs", "\(string(v["title"])!): lights \(argv.joined(separator: " "))", outcome, want)
            }
        }
    }
}

@main
struct CyncLogicCheck {
    static func main() async {
        let path = CommandLine.arguments.dropFirst().first ?? "build/cync-vectors.json"
        guard let data = FileManager.default.contents(atPath: path),
              let vectors = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else {
            FileHandle.standardError.write(Data("cync-logic-check: can't read vectors at \(path)\n".utf8))
            exit(2)
        }
        let homes = try! CyncConfig.load(string(vectors["config"]), path: "config.json")
        checkCrypto(dict(vectors["crypto"]))
        checkPure(dict(vectors["pure"]), homes)
        checkArgv(list(vectors["argv"]))
        // The outcome of a command the phone can't run is fixed: exit 2, "That needs your Mac."
        let run = CyncRun(files: [:], radio: FakeRadio([:]))
        for argv in [["setup"], ["scan"], ["serve", "--idle", "60"], ["on", "--help"], []] {
            let outcome = try? await run.run(argv)
            check("argv", "needs the Mac: \(argv)", outcome, CyncOutcome(code: 2, out: "", err: "That needs your Mac.\n", retry: false))
        }
        await checkRuns(list(vectors["runs"]))

        let total = passed.values.reduce(0, +)
        let counts = passed.keys.sorted().map { "\($0) \(passed[$0]!)" }.joined(separator: ", ")
        if failures.isEmpty {
            print("cync-logic-check: all \(total) vectors match lights.py (\(counts))")
            exit(0)
        }
        for failure in failures { print("FAIL " + failure) }
        print("cync-logic-check: \(failures.count) failed, \(total) passed (\(counts))")
        exit(1)
    }
}
