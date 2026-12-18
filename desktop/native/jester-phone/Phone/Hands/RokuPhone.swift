import Darwin
import Foundation

/*
 * The phone's roku.py: the user's Roku program (~/roku projector) as his server runs it on the Mac, imitated here so
 * the projector works from the iPhone when the Mac isn't on. His server hands the phone the same command line it
 * would hand roku.py (jester.json's args), and the phone answers {code, out, err} as roku.py would have: the same
 * exit code, the same lines on stdout and stderr. So his server's step logic (scripts.js) tells the outcome in the
 * same words whichever ran it.
 *
 * What it does (RokuCommand): on, off, power, vol, mute, input, launch, watch (with the title already found by his
 * server: `--resolved`), profile, playback, press, status --json. Reading the screen and diagnose stay the Mac's, as
 * does anything else: exit 2, "That needs your Mac."
 *
 * Where the phone differs, because it can't do what the Mac does:
 *   - no Wake-on-LAN (an iPhone can't send one): `on` with the projector not answering says to turn on Fast TV start;
 *   - no SSDP: when the saved address doesn't answer, the phone's own Wi-Fi /24 is asked, port 8060, for the saved
 *     serial, and a new address is kept in the app's own state (the shared roku_config.json is the Mac's, read-only).
 *
 * Only Foundation here (no UIKit), so tools/roku-logic-check.swift can run it against a made-up projector.
 */

// MARK: Talking to the projector

/** How a request didn't get an answer. */
enum EcpFailure: Error, Equatable {
    case refused, hostUnreachable, networkUnreachable, timeout
    case other(String)

    /** Certainly never received: a key or launch may be sent again (ecp.py _refused). */
    var neverArrived: Bool {
        [.refused, .hostUnreachable, .networkUnreachable].contains(self)
    }

    /** As urllib's error reads in roku.py's own messages ("[Errno 61] Connection refused"). */
    var legacyReason: String {
        switch self {
        case .refused: return "[Errno 61] Connection refused"
        case .hostUnreachable: return "[Errno 65] No route to host"
        case .networkUnreachable: return "[Errno 51] Network is unreachable"
        case .timeout: return "timed out"
        case .other(let why): return why
        }
    }

    /** As an OSError's strerror reads in rokukit's messages. */
    var reason: String {
        switch self {
        case .refused: return "Connection refused"
        case .hostUnreachable: return "No route to host"
        case .networkUnreachable: return "Network is unreachable"
        case .timeout: return "timed out"
        case .other(let why): return why
        }
    }
}

/** One HTTP request to a projector: (status, body), or an EcpFailure (or CancellationError when the run's stopped). */
protocol EcpTransport: Sendable {
    func send(_ method: String, _ address: String, _ path: String, timeout: TimeInterval) async throws -> (Int, Data)
}

/** ECP over the phone's Wi-Fi: plain HTTP to port 8060 (ATS lets it through: NSAllowsLocalNetworking). */
final class URLSessionTransport: EcpTransport, @unchecked Sendable {
    private let session: URLSession

    init() {
        let config = URLSessionConfiguration.ephemeral
        config.requestCachePolicy = .reloadIgnoringLocalCacheData
        config.urlCache = nil
        config.httpCookieStorage = nil
        config.waitsForConnectivity = false
        config.httpMaximumConnectionsPerHost = 4
        session = URLSession(configuration: config)
    }

    func send(_ method: String, _ address: String, _ path: String, timeout: TimeInterval) async throws -> (Int, Data) {
        // Only a plain host (letters, digits, dots, dashes) and port make the URL: "router#.local" isn't one, so it
        // can't pass as a .local name while the request goes to "router" (RokuWiFi.hostPort).
        guard let (host, port) = RokuWiFi.hostPort(address), let url = URL(string: "http://\(host):\(port)" + path) else { throw EcpFailure.other("not an address: \(address)") }
        var request = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: timeout)
        request.httpMethod = method
        if method == "POST" { request.httpBody = Data() }
        do {
            let (data, response) = try await session.data(for: request)
            return ((response as? HTTPURLResponse)?.statusCode ?? 0, data)
        } catch let error as URLError {
            if Task.isCancelled || error.code == .cancelled { throw CancellationError() }
            switch error.code {
            case .timedOut: throw EcpFailure.timeout
            case .cannotConnectToHost: throw EcpFailure.refused
            case .notConnectedToInternet, .networkConnectionLost, .dataNotAllowed, .internationalRoamingOff: throw EcpFailure.networkUnreachable
            case .cannotFindHost, .dnsLookupFailed: throw EcpFailure.hostUnreachable
            default: throw EcpFailure.other(error.localizedDescription)
            }
        }
    }
}

// MARK: The projector's XML

/** An element of ECP's XML: its name, attributes, own text and children (as ElementTree reads what roku.py uses). */
final class EcpXML {
    let name: String
    let attributes: [String: String]
    var text = ""
    var children: [EcpXML] = []

    init(name: String, attributes: [String: String]) {
        self.name = name
        self.attributes = attributes
    }

    func first(_ name: String) -> EcpXML? { children.first { $0.name == name } }
    func all(_ name: String) -> [EcpXML] { children.filter { $0.name == name } }
    func text(_ name: String) -> String? { first(name).map(\.text) }
    var stripped: String { Py.strip(text) }

    static func parse(_ data: Data) -> EcpXML? {
        let reader = Reader()
        let parser = XMLParser(data: data)
        parser.delegate = reader
        guard parser.parse(), let root = reader.root else { return nil }
        return root
    }

    private final class Reader: NSObject, XMLParserDelegate {
        var root: EcpXML?
        var open: [EcpXML] = []

        func parser(_ parser: XMLParser, didStartElement name: String, namespaceURI: String?, qualifiedName: String?, attributes: [String: String] = [:]) {
            let element = EcpXML(name: name, attributes: attributes)
            if let parent = open.last { parent.children.append(element) } else if root == nil { root = element }
            open.append(element)
        }

        func parser(_ parser: XMLParser, foundCharacters string: String) {
            open.last?.text += string
        }

        func parser(_ parser: XMLParser, didEndElement name: String, namespaceURI: String?, qualifiedName: String?) {
            _ = open.popLast()
        }
    }
}

// MARK: What roku.py printed

/** stdout and stderr so far: what's answered if the run is stopped partway, as Node's execFile keeps them. */
final class RokuPrinted: @unchecked Sendable {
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

struct RokuOutcome: Equatable {
    var code: Int
    var out: String
    var err: String
}

/** Where a projector found again by its serial is, kept by the phone (roku_config.json is the Mac's). */
protocol RokuAddressBook: AnyObject {
    func address(serial: String) -> String?
    func keep(serial: String, address: String)
}

/** The app's address book: UserDefaults, a projector's serial to the address it last answered at. */
final class RokuDefaultsBook: RokuAddressBook {
    private static let key = "handsRokuAddresses"

    func address(serial: String) -> String? {
        (UserDefaults.standard.dictionary(forKey: Self.key) as? [String: String])?[serial]
    }

    func keep(serial: String, address: String) {
        var book = (UserDefaults.standard.dictionary(forKey: Self.key) as? [String: String]) ?? [:]
        book[serial] = address
        UserDefaults.standard.set(book, forKey: Self.key)
    }
}

// MARK: The phone's Wi-Fi

enum RokuWiFi {
    /** A dotted IPv4 address (with or without :port) as a number, or nil. */
    static func ipv4(_ text: String) -> UInt32? {
        let host = text.split(separator: ":").first.map(String.init) ?? text
        let parts = host.split(separator: ".", omittingEmptySubsequences: false)
        guard parts.count == 4 else { return nil }
        var value: UInt32 = 0
        for part in parts {
            guard let byte = UInt8(part) else { return nil }
            value = value << 8 | UInt32(byte)
        }
        return value
    }

    static func dotted(_ value: UInt32) -> String {
        "\(value >> 24 & 255).\(value >> 16 & 255).\(value >> 8 & 255).\(value & 255)"
    }

    /**
     * An address as roku_config.json and rokukit keep it, "host" or "host:port" (port 8060 when none), or nil when it's
     * anything else: the host only letters, digits, dots and dashes, so what's checked is what's asked.
     */
    static func hostPort(_ address: String) -> (host: String, port: Int)? {
        let parts = address.split(separator: ":", omittingEmptySubsequences: false).map(String.init)
        guard parts.count <= 2, let host = parts.first, !host.isEmpty, host.count <= 253,
              host.allSatisfy({ $0.isASCII && ($0.isLetter || $0.isNumber || $0 == "." || $0 == "-") }),
              !host.hasPrefix("."), !host.hasPrefix("-") else { return nil }
        guard parts.count == 2 else { return (host, 8060) }
        guard let port = Int(parts[1]), (1...65535).contains(port), parts[1].allSatisfy(\.isNumber) else { return nil }
        return (host, port)
    }

    /** netutil.is_local_address, for what the phone sees: private, loopback, link-local and CGNAT IPv4, and .local names. */
    static func isLocal(_ address: String) -> Bool {
        guard let host = hostPort(address)?.host.lowercased() else { return false }
        if host.hasSuffix(".local") || host == "localhost" { return true }
        guard let ip = ipv4(host) else { return false }
        let ranges: [(UInt32, UInt32)] = [(0x0A00_0000, 8), (0xAC10_0000, 12), (0xC0A8_0000, 16), (0x7F00_0000, 8), (0xA9FE_0000, 16), (0x6440_0000, 10)]
        return ranges.contains { base, bits in ip >> (32 - bits) == base >> (32 - bits) }
    }

    /** The phone's own address on its Wi-Fi (en0), else on any other private network it's on; nil with none. */
    static func ownAddress() -> UInt32? {
        var head: UnsafeMutablePointer<ifaddrs>?
        guard getifaddrs(&head) == 0, let first = head else { return nil }
        defer { freeifaddrs(head) }
        var found: [(String, UInt32)] = []
        for item in sequence(first: first, next: { $0.pointee.ifa_next }) {
            let flags = Int32(item.pointee.ifa_flags)
            guard flags & IFF_UP != 0, flags & IFF_LOOPBACK == 0, let address = item.pointee.ifa_addr, address.pointee.sa_family == UInt8(AF_INET) else { continue }
            let ip = address.withMemoryRebound(to: sockaddr_in.self, capacity: 1) { UInt32(bigEndian: $0.pointee.sin_addr.s_addr) }
            let name = String(cString: item.pointee.ifa_name)
            if isLocal(dotted(ip)) { found.append((name, ip)) }
        }
        return (found.first { $0.0 == "en0" } ?? found.first)?.1
    }

    /**
     * The projector with this serial on the phone's /24, asked on port 8060 (query/device-info), a few dozen at a time
     * with a short wait each: SSDP's multicast isn't the phone's to send without Apple's say-so, and plain requests to
     * the Wi-Fi it's on need only Local Network permission. nil when none answers with it.
     */
    static func find(serial: String, transport: EcpTransport, around own: UInt32? = ownAddress()) async -> String? {
        guard let own else { return nil }
        let base = own & 0xFFFF_FF00
        let hosts = (1...254).map { base | UInt32($0) }.filter { $0 != own }
        return await withTaskGroup(of: String?.self) { group in
            var next = hosts.makeIterator()
            func ask(_ ip: UInt32) {
                group.addTask {
                    let address = dotted(ip)
                    guard let (status, body) = try? await transport.send("GET", address, "/query/device-info", timeout: 0.8), status == 200,
                          let info = EcpXML.parse(body), Py.strip(info.text("serial-number") ?? "") == serial else { return nil }
                    return address
                }
            }
            for _ in 0..<32 { if let ip = next.next() { ask(ip) } }
            while let answer = await group.next() {
                if let answer {
                    group.cancelAll()
                    return answer
                }
                if let ip = next.next() { ask(ip) }
            }
            return nil
        }
    }
}

// MARK: The run

/** One projector, as rokukit's Device: its address, and its device-info once read. */
final class RokuDevice {
    let key: String
    var address: String
    var name: String?
    var info: [String: String] = [:]

    init(key: String, address: String, name: String?) {
        self.key = key
        self.address = address
        self.name = name
    }

    var host: String { address.split(separator: ":").first.map(String.init) ?? address }
    var isTV: Bool { info["is-tv"] == "true" }
    /** describe()'s name: its own, else the saved one, else "Roku". */
    var shownName: String { name ?? "Roku" }
}

/**
 * One command line, run as roku.py would run it. Made per run with the block's roku_config.json; `transport`,
 * `addresses`, `scan`, `now` and `sleep` are the world it acts on (the real ones in the app, made-up ones in the check).
 */
final class RokuRun: @unchecked Sendable {
    let config: [String: Any]
    let transport: EcpTransport
    let addresses: RokuAddressBook
    let scan: (String) async -> String?
    let now: () -> Double
    let sleeper: (Double) async throws -> Void
    let printed = RokuPrinted()
    private var lastRequest = -Double.infinity
    private let seenLock = NSLock()
    private var seen: [(id: String, name: String)]?

    /**
     * The projector's installed apps, if this run listed them (/query/apps): PhoneHands keeps the last list, and his
     * server gets it in jester/phone-hands for resolveWatch's `installed`, as the Mac's roku.py gives it there.
     */
    var seenApps: [(id: String, name: String)]? {
        seenLock.lock()
        defer { seenLock.unlock() }
        return seen
    }

    fileprivate func saw(_ apps: [(id: String, name: String)]) -> [(id: String, name: String)] {
        seenLock.lock()
        defer { seenLock.unlock() }
        seen = apps
        return apps
    }

    init(config: [String: Any], transport: EcpTransport, addresses: RokuAddressBook, scan: ((String) async -> String?)? = nil,
         now: @escaping () -> Double = { ProcessInfo.processInfo.systemUptime },
         sleep: @escaping (Double) async throws -> Void = { try await Task.sleep(nanoseconds: UInt64(max(0, $0) * 1_000_000_000)) }) {
        self.config = config
        self.transport = transport
        self.addresses = addresses
        self.scan = scan ?? { serial in await RokuWiFi.find(serial: serial, transport: transport) }
        self.now = now
        self.sleeper = sleep
    }

    func sleep(_ seconds: Double) async throws {
        try Task.checkCancellation()
        try await sleeper(seconds)
    }

    private static let blockedHint = "Fix it once with the remote:\n  Settings > System > Advanced system settings > Control by mobile apps\n  > Network access > Enabled"

    /** results.Blocked / roku.py Blocked: a 403 from the projector's "Control by mobile apps" setting. */
    static func blocked(_ what: String, legacy: Bool) -> RokuSaid {
        RokuSaid("\(what) was refused: the projector's 'Control by mobile apps' setting is too strict.\n" + blockedHint,
                 hint: legacy ? nil : blockedHint, status: "restricted", code: "blocked_by_ecp_setting")
    }

    /**
     * Runs the command line: {code, out, err} as roku.py would end. Throws only CancellationError (the time ran out):
     * what was printed by then is in `printed`.
     */
    func run(_ argv: [String]) async throws -> RokuOutcome {
        guard let command = RokuCommand.parse(argv) else { return RokuOutcome(code: 2, out: "", err: RokuCommand.needsMac + "\n") }
        if case .watch(_, _, let resolved) = command, RokuWatch.Resolved.parse(resolved) == nil {
            return RokuOutcome(code: 2, out: "", err: RokuCommand.needsMac + "\n")
        }
        do {
            try await perform(command)
            return RokuOutcome(code: 0, out: printed.out, err: printed.err)
        } catch let said as RokuSaid {
            printed.error(said.stderr)
            return RokuOutcome(code: 1, out: printed.out, err: printed.err)
        } catch is CancellationError {
            throw CancellationError()
        } catch {
            printed.error("Error: \(error)\n")
            return RokuOutcome(code: 1, out: printed.out, err: printed.err)
        }
    }

    private func perform(_ command: RokuCommand) async throws {
        switch command {
        case .on: try await on()
        case .off:
            try await legacyConnect().keypress("PowerOff")
            printed.print("Turning the projector off.")
        case .power:
            try await legacyConnect().keypress("Power")
            printed.print("Toggled power.")
        case .mute:
            try await legacyConnect().keypress("VolumeMute")
            printed.print("Toggled mute.")
        case .vol(let words): try await volume(words)
        case .input(let source): try await input(source)
        case .launch(let app, let contentId, let mediaType, let search):
            let roku = try await legacyConnect()
            var params: [(String, String)] = []
            if let contentId, !contentId.isEmpty { params.append(("contentId", contentId)) }
            if let mediaType, !mediaType.isEmpty { params.append(("mediaType", mediaType)) }
            printed.print(try await openApp(roku, app, params: params, search: search))
        case .status: try await status()
        case .press(let key, let count): try await press(key, count)
        case .playback(let action, let speed): try await playback(action, speed)
        case .profile(let name, let jester, let wait): try await profile(name, jester: jester, wait: wait)
        case .watch(let words, let jester, let resolved): try await watch(words, jester: jester, resolved: RokuWatch.Resolved.parse(resolved)!)
        }
    }

    // MARK: Finding it (rokukit DeviceManager.get)

    private func string(_ value: Any?) -> String? {
        if let value = value as? String, !value.isEmpty { return value }
        if let value = value as? NSNumber { return value.stringValue }
        return nil
    }

    /** config.known_devices plus default_device_key: the projector asked for, by its key, with its saved entry. */
    private func savedProjector() -> (key: String, ip: String, name: String?, authorized: Bool)? {
        var devices: [String: [String: Any]] = [:]
        for (key, entry) in (config["devices"] as? [String: Any]) ?? [:] {
            if let entry = entry as? [String: Any] { devices[key] = entry }
        }
        if let ip = string(config["ip"]) {
            let key = string(config["serial"]) ?? "ip:\(ip)"
            var entry = devices[key] ?? [:]
            if entry["ip"] == nil { entry["ip"] = ip }
            if entry["authorized"] == nil { entry["authorized"] = true }
            devices[key] = entry
        }
        let key = string(config["default_device"]) ?? string(config["serial"]) ?? string(config["ip"]).map { "ip:\($0)" }
        guard let key, let entry = devices[key], let ip = string(entry["ip"]) else { return nil }
        return (key, ip, string(entry["name"]), (entry["authorized"] as? Bool) != false)
    }

    /** The projector to act on, answering; else rokukit's error for why not. */
    func device() async throws -> RokuDevice {
        try Task.checkCancellation()
        guard let saved = savedProjector() else {
            throw RokuSaid("Couldn't find the projector on the network. Is it plugged in and on the same Wi-Fi as this computer? (Try: roku.py discover, or roku.py on to wake it.)",
                           status: "unavailable", code: "connection_failed")
        }
        if !saved.authorized { throw RokuSaid("\(saved.name ?? saved.key) isn't authorised for control.", status: "restricted", code: "device_not_authorized") }
        let serial = saved.key.hasPrefix("ip:") ? nil : saved.key
        let address = serial.flatMap { addresses.address(serial: $0) } ?? saved.ip
        guard RokuWiFi.isLocal(address) else {
            throw RokuSaid("\(address) isn't a local-network address. This module only controls Rokus on your own network.",
                           hint: "Set \"allow_non_private_ips\": true in roku_config.json only if you really mean to.", status: "restricted", code: "device_not_authorized")
        }
        let device = RokuDevice(key: saved.key, address: address, name: saved.name)
        if await kit(device).isUp() {
            _ = try? await info(device)
            return device
        }
        if let serial, let moved = await scan(serial), moved != address {
            device.address = moved
            if (try? await info(device)) != nil {
                addresses.keep(serial: serial, address: moved)
                return device
            }
            device.address = address
        }
        throw RokuSaid("\(saved.name ?? "The projector") isn't answering at \(address).",
                       hint: "Is it plugged in and on the same Wi-Fi? If it's in deep standby, roku_power with state 'on' sends Wake-on-LAN.",
                       status: "unavailable", code: "connection_failed")
    }

    /** Device.info(refresh=True): device-info read again, and its name kept. */
    @discardableResult
    func info(_ device: RokuDevice) async throws -> [String: String] {
        let info = try await kit(device).deviceInfo()
        device.info = info
        if let named = [info["user-device-name"], info["friendly-device-name"]].compactMap({ $0 }).first(where: { !$0.isEmpty }) { device.name = named }
        return info
    }

    /** roku.py connect(): rokukit's device, as roku.py's own Roku; "Couldn't find the projector" when it isn't answering. */
    private func legacyConnect() async throws -> LegacyRoku {
        if let roku = try await findRoku() { return roku }
        throw RokuSaid("Couldn't find the projector on the network. Is it plugged in and on the same Wi-Fi as this computer? (Try: roku.py discover, or roku.py on to wake it.)")
    }

    /** roku.py find_roku: nil when it isn't answering (other errors stand). */
    private func findRoku() async throws -> LegacyRoku? {
        do {
            return LegacyRoku(run: self, address: try await device().address)
        } catch let said as RokuSaid where said.unreachable {
            return nil
        }
    }

    fileprivate func kit(_ device: RokuDevice) -> KitEcp {
        KitEcp(run: self, address: device.address)
    }

    /** rokukit's rate limit: 35 ms between requests to the projector. */
    fileprivate func paced() async throws {
        let wait = lastRequest + 0.035 - now()
        if wait > 0 { try await sleep(wait) }
        lastRequest = now()
    }

    /** common.wait_until: `check` until it gives something (its errors are nothing yet) or the time's up. */
    func waitUntil<T>(_ timeout: Double, every interval: Double, _ check: () async throws -> T?) async throws -> T? {
        let deadline = now() + timeout
        while true {
            var value: T?
            do {
                value = try await check()
            } catch is CancellationError {
                throw CancellationError()
            } catch {
                value = nil
            }
            if let value { return value }
            if now() >= deadline { return nil }
            try await sleep(interval)
        }
    }

    // MARK: on, vol, input, launch (roku.py's own commands)

    private func on() async throws {
        guard let roku = try await findRoku() else {
            // Said as "That needs your Mac" (RokuCommand.needsMac): his server then has the Mac run it, which wakes it
            // with Wake-on-LAN as roku.py does (phone-hands.js NEEDS_MAC); with no Mac, these words are what's said.
            throw RokuSaid("That needs your Mac: the projector isn't answering, and only the Mac can wake it from deep standby (Wake-on-LAN). On the projector, turn on Settings > System > Power > Fast TV start so it stays reachable in standby.")
        }
        if try await roku.deviceInfo()["power-mode"] == "PowerOn" {
            printed.print("Projector is already on.")
            return
        }
        try await roku.keypress("PowerOn")
        printed.print("Turning the projector on.")
    }

    private func volume(_ words: [String]) async throws {
        let roku = try await legacyConnect()
        switch RokuVolume.action(words) {
        case .up(let count):
            try await roku.press("VolumeUp", count)
            printed.print("Volume up \(count).")
        case .down(let count):
            try await roku.press("VolumeDown", count)
            printed.print("Volume down \(count).")
        case .mute:
            try await roku.keypress("VolumeMute")
            printed.print("Toggled mute.")
        case .set(let level):
            guard (0...100).contains(level) else { throw RokuSaid(RokuVolume.outOfRange) }
            let plan = RokuVolume.plan(level: level, current: try await roku.volume())
            if let before = plan.before { printed.print(before) }
            for step in plan.presses { try await roku.press(step.key, step.times, gap: step.gap) }
            printed.print(plan.after)
        case .bad:
            throw RokuSaid(RokuVolume.badUse)
        }
    }

    private func input(_ source: String) async throws {
        let input = try RokuKeys.input(source).get()
        let shown = input.name.uppercased()
        let roku = try await legacyConnect()
        do {
            try await roku.keypress(input.key)
        } catch let said as RokuSaid where said.code == "blocked_by_ecp_setting" {
            do {
                try await roku.launch(input.launch)
            } catch let again as RokuSaid where again.code == "blocked_by_ecp_setting" {
                throw Self.blocked("Switching to \(shown)", legacy: true)
            } catch is RokuSaid {
                throw RokuSaid("This projector doesn't seem to have a \(shown) input.")
            }
        }
        printed.print("Switched to \(shown).")
    }

    private var shortcuts: [(name: String, id: String)] {
        ((config["apps"] as? [String: Any]) ?? [:]).compactMap { name, id in string(id).map { (name, $0) } }.sorted { $0.name < $1.name }
    }

    /** roku.py open_app: found, opened, and seen to come up; a line saying so, or the error. */
    private func openApp(_ roku: LegacyRoku, _ query: String, params: [(String, String)], search: Bool) async throws -> String {
        let installed = (try? await roku.apps()) ?? []
        switch RokuApps.resolve(query, shortcuts: shortcuts, installed: installed) {
        case .noName:
            throw RokuSaid("Give an app name or ID.")
        case .unknown:
            if search, await roku.searchForApp(query) {
                throw RokuSaid("Couldn't find an app called '\(query)' on the projector, so a Roku search for it is on screen.")
            }
            throw RokuSaid(RokuApps.unknownMessage(Py.strip(query)))
        case .app(let id, let name):
            do {
                try await roku.launch(id, params)
            } catch let said as RokuSaid where said.code == "app_not_installed" {
                if await roku.openStorePage(id) { throw RokuSaid("\(name) isn't installed on the projector, so its Channel Store page is on screen to add it.") }
                throw RokuSaid("\(name) isn't installed on the projector.")
            }
            switch try await roku.waitForApp(id, timeout: 10) {
            case false: throw RokuSaid("\(name) didn't open on the projector (it may need to be turned on).")
            case nil: return "Asked the projector to open \(name) (couldn't confirm it opened)."
            case true: return "Opened \(name)."
            }
        }
    }

    // MARK: status --json (jester.status_state)

    private func status() async throws {
        let device = try await device()
        let ecp = kit(device)
        let info = try await self.info(device)
        let app = try await ecp.activeApp()
        var facts = RokuState.Facts(name: device.shownName, powerMode: info["power-mode"] ?? "", app: app, playback: nil, volume: nil, muted: nil,
                                    audioRead: false, ecpMode: info["ecp-setting-mode"], developerEnabled: info["developer-enabled"] == "true")
        if facts.screenOn { facts.playback = try? await ecp.mediaPlayer() }
        if let audio = try? await ecp.audioDevice() {
            facts.audioRead = true
            facts.volume = audio.volume
            facts.muted = audio.muted
        }
        printed.print(RokuState.state(facts).text)
    }

    // MARK: press, playback (rokukit tools, as roku.py's show_result prints them)

    private func press(_ name: String, _ times: Int) async throws {
        if name.isEmpty { throw RokuSaid("'key' is too short.", status: "invalid_input", code: "invalid_input").asToolFailure }
        if times < 1 { throw RokuSaid("'times' must be at least 1.", status: "invalid_input", code: "invalid_input").asToolFailure }
        if times > 20 { throw RokuSaid("'times' must be at most 20.", status: "invalid_input", code: "invalid_input").asToolFailure }
        do {
            let ecp = kit(try await device())
            let key: String
            switch RokuKeys.canonical(name) {
            case .key(let found): key = found
            case .invalid(let why): throw RokuSaid(why, status: "invalid_input", code: "invalid_input")
            }
            if RokuKeys.sensitive.contains(key) {
                throw RokuSaid("'\(key)' changes power or input; call roku_power / roku_switch_input, or pass allow_power_and_input: true if the user asked for it.",
                               status: "needs_user", code: "sensitive_key")
            }
            for at in 0..<times {
                if at > 0 { try await sleep(0.15) }
                try await ecp.keypress(key)
            }
            printed.print("Pressed \(key)" + (times > 1 ? " \(times) times" : "") + ".")
        } catch let said as RokuSaid {
            throw said.asToolFailure
        }
    }

    private func playback(_ said: String, _ speed: Int) async throws {
        guard let action = RokuCommand.playbackAction(said) else { throw RokuSaid(RokuCommand.playbackUse) }
        let summary: String
        let worked: Bool
        do {
            let ecp = kit(try await device())
            let before = try? await ecp.mediaPlayer()
            let state = before?.state
            var want: String?
            var done: String?
            switch action {
            case "play", "pause":
                if (action == "pause" && state == "pause") || (action == "play" && state == "play") {
                    done = "Already \(action == "pause" ? "paused" : "playing")."
                } else {
                    try await ecp.keypress("Play")
                    want = action == "pause" ? "pause" : "play"
                }
            case "toggle":
                try await ecp.keypress("Play")
                want = ["play": "pause", "pause": "play"][state ?? ""]
            case "fast_forward", "rewind":
                for at in 0..<speed {
                    if at > 0 { try await sleep(0.25) }
                    try await ecp.keypress(action == "fast_forward" ? "Fwd" : "Rev")
                }
            case "instant_replay":
                try await ecp.keypress("InstantReplay")
            default:
                try await ecp.keypress("Play")
                want = "play"
            }
            if let done {
                summary = done
                worked = true
            } else {
                try await sleep(0.8)
                if let after = try? await ecp.mediaPlayer() {
                    if let want {
                        summary = "Now \(after.state ?? "None")" + (after.position.map { " at \($0)" } ?? "") + "."
                        worked = after.state == want
                    } else {
                        let words = action.replacingOccurrences(of: "_", with: " ")
                        summary = words.prefix(1).uppercased() + words.dropFirst().lowercased() + " sent; position \(after.position ?? "None")."
                        worked = true
                    }
                } else {
                    summary = "Sent \(action)."
                    worked = true
                }
            }
        } catch let said as RokuSaid {
            throw said.asToolFailure
        }
        if !worked { throw RokuSaid(Py.clip(summary, 300)) }
        printed.print(Py.clip(summary, 300))
    }

    // MARK: profile (roku.py cmd_profile)

    private func profile(_ said: String, jester: Bool, wait: Double) async throws {
        let (words, named) = RokuWords.splitApp(said)
        let name = RokuWords.profileName(words)
        if name.isEmpty { throw RokuSaid("Say whose profile to pick.") }
        let device = try await device()
        let ecp = kit(device)
        if try await info(device)["power-mode"] != "PowerOn" {
            throw RokuSaid("The projector is off, so there's no profile screen to pick from; I didn't press anything.")
        }
        let app = try await ecp.activeApp()
        guard !app.isHome, let appId = app.id else {
            throw RokuSaid("No app is open on the projector, so there's no profile screen to pick from; I didn't press anything.")
        }
        let appName = app.name.isEmpty ? "the app" : app.name
        if let named, named.appId != appId { throw RokuSaid("\(named.name) isn't open on the projector (\(appName) is), so I didn't press anything.") }
        let provider = RokuProviders.byAppId(appId)
        guard let (_, entry) = RokuProfiles.forApp(config, [provider?.key, appName, appId]) else {
            throw RokuSaid("I don't know the order of \(appName)'s profiles yet, so I didn't press anything. Save it once: roku.py profiles \(provider?.key ?? Py.norm(appName)) NAME1 NAME2 ... --layout column (or row).")
        }
        guard let index = RokuProfiles.match(entry.order, name) else {
            throw RokuSaid("\(appName)'s saved profiles are \(entry.order.joined(separator: ", ")); none of them is \(name), so I didn't press anything.")
        }
        let picked = entry.order[index]
        let before = try? await ecp.mediaPlayer()
        if let act = RokuState.activity(before), ["playing", "paused", "buffering"].contains(act) {
            throw RokuSaid("\(appName) is in its player (\(act)), so its profile screen isn't up; I didn't press anything.")
        }
        let keys = RokuProfiles.plan(entry, index)
        for (at, key) in keys.enumerated() {
            if at > 0 { try await sleep(RokuProfiles.pressGap) }
            try await ecp.keypress(key)
        }
        var started = false
        let deadline = now() + max(0, wait)
        while now() < deadline, !started {
            try await sleep(1.0)
            do {
                started = RokuState.activity(try await ecp.mediaPlayer()) == "playing"
            } catch is RokuSaid {
                break
            }
        }
        var say = "I pressed \(RokuProfiles.describePresses(keys)) in \(appName) to pick \(picked), the \(RokuProfiles.ordinal(index + 1)) profile."
        if started {
            say += " \(appName) started playing right after, so it got past the profile screen, though I can't see which profile it took."
        } else {
            say += " I can't see \(appName)'s screen on this projector, so I can't confirm it picked \(picked), or that the profile screen was up."
        }
        if jester {
            printed.print(RokuState.report(say: say, summary: "Pressed to pick \(picked) in \(appName); unconfirmed",
                                           values: [("app", .string(appName)), ("profile", .string(picked)), ("playing", .bool(started))]).text)
        } else {
            printed.print(say)
        }
    }

    // MARK: watch --resolved (roku.py cmd_watch with roku_play_content, the title found by his server)

    private func watch(_ said: String, jester: Bool, resolved: RokuWatch.Resolved) async throws {
        let (title, named) = RokuWords.splitApp(said)
        if let named, named.provider == nil {
            throw RokuSaid("I can't look titles up inside \(named.name), only open it (roku.py launch \(Py.norm(named.name))).")
        }
        if jester && title.isEmpty { throw RokuSaid("Play needs the name of a show or movie.") }
        let result = try await play(title: title, named: named?.provider, resolved: resolved)
        if jester {
            let canPick = RokuProfiles.forApp(config, [result.provider ?? result.chosenProvider]) != nil
            let (code, report, line) = RokuWatch.report(result, title: title, canPickProfile: canPick)
            if let report { printed.print(report.text) }
            if code != 0 { throw RokuSaid(line ?? "") }
            return
        }
        guard ["verified", "executed", "accepted"].contains(result.status) else {
            throw RokuSaid(result.say.isEmpty ? result.summary : result.say)
        }
        printed.print(result.say.isEmpty ? result.summary : result.say)
        for warning in result.warnings { printed.print("  note: \(warning)") }
    }

    /** roku_play_content with the candidate his server found (or found nothing): what the tool's result would be. */
    private func play(title: String, named: String?, resolved: RokuWatch.Resolved) async throws -> RokuPlayResult {
        do {
            let device = try await device()
            let ecp = kit(device)
            let installed = (try? await ecp.apps()).map { Set($0.map(\.id)) }
            if resolved.none {
                guard let asked = resolved.provider ?? named else {
                    var result = RokuPlayResult(status: resolved.unavailable ? "unavailable" : "not_found")
                    result.summary = Py.clip("Couldn't find a direct link for '\(title)'.", 120)
                    result.say = "I couldn't find where that streams from the lookup sources. Ask which app has it, then call roku_play_content again with provider so I can search inside that app."
                    result.sourcesFailed = true
                    return result
                }
                guard let provider = RokuProviders.find(asked) else { throw RokuSaid(RokuProviders.unknownMessage(asked), status: "not_found", code: "unknown_provider") }
                return try await searchInside(device, provider, title, installed: installed)
            }
            // play_content: of what was found (best first), those whose app the projector has; with none, it's on an
            // app that isn't installed, or for an app named, searched for inside it.
            let found = resolved.choices.filter { RokuProviders.find($0.provider) != nil }
            let usable = found.filter { choice in installed.map { $0.contains(RokuProviders.find(choice.provider)!.appId) } ?? true }
            guard var chosen = usable.first else {
                if let named {
                    guard let wanted = RokuProviders.find(named) else { throw RokuSaid(RokuProviders.unknownMessage(named), status: "not_found", code: "unknown_provider") }
                    return try await searchInside(device, wanted, title, installed: installed)
                }
                guard let first = found.first, let provider = RokuProviders.find(first.provider) else {
                    throw RokuSaid(RokuProviders.unknownMessage(resolved.provider), status: "not_found", code: "unknown_provider")
                }
                var result = RokuPlayResult(status: "not_found")
                result.summary = Py.clip("'\(title)' is on \(provider.name), which isn't installed.", 120)
                result.say = result.summary
                result.options = found.prefix(5).compactMap { RokuProviders.find($0.provider)?.name }
                return result
            }
            if named == nil { chosen = await preferOpenApp(device, usable, best: chosen) }
            guard let provider = RokuProviders.find(chosen.provider) else {
                throw RokuSaid(RokuProviders.unknownMessage(chosen.provider), status: "not_found", code: "unknown_provider")
            }
            var result = try await launch(device, provider, chosen.contentId ?? "", chosen.mediaType, label: chosen.title ?? (title.isEmpty ? nil : title))
            result.chosenProvider = provider.key
            result.chosenTitle = chosen.title
            return result
        } catch let said as RokuSaid {
            return RokuPlayResult.failed(said.status, code: said.code, message: said.message)
        }
    }

    /**
     * content_tools._prefer_open_app: with no app named, the app already open on the projector wins when it has the
     * same title ("open Hulu, then go to Modern Family" means Hulu's, though Wikidata lists Disney+ too); else the best.
     * Only when the projector's on, and anything it can't say leaves the best.
     */
    private func preferOpenApp(_ device: RokuDevice, _ usable: [RokuWatch.Resolved], best: RokuWatch.Resolved) async -> RokuWatch.Resolved {
        guard (try? await info(device)["power-mode"]) == "PowerOn", let open = try? await kit(device).activeApp().id, !open.isEmpty else { return best }
        let bestApp = RokuProviders.find(best.provider)?.appId
        if open == bestApp { return best }
        return usable.first { RokuProviders.find($0.provider)?.appId == open && $0.same(as: best) } ?? best
    }

    /** content_tools._search_fallback ("open_app"): no direct link, so the app's opened for searching inside it. */
    private func searchInside(_ device: RokuDevice, _ provider: RokuProvider, _ query: String, installed: Set<String>?) async throws -> RokuPlayResult {
        if let installed, !installed.contains(provider.appId) {
            throw RokuSaid("\(provider.name) isn't installed on the projector.", status: "not_found", code: "app_not_installed")
        }
        let ecp = kit(device)
        try await ecp.launch(provider.appId, [])
        let opened = try await waitUntil(15, every: 0.5) { try await ecp.activeApp().id == provider.appId ? true : nil } ?? false
        let why = "No direct link for '\(query)' on \(provider.name)"
        var result = RokuPlayResult(status: opened ? "partial" : "unverified")
        result.provider = provider.key
        result.searchPlan = true
        result.summary = Py.clip(why + (opened ? "; \(provider.name) is open, search in the app next." : ", and \(provider.name) didn't come up."), 120)
        result.say = opened ? Py.clip("I couldn't find a direct link, so I opened \(provider.name). Next: open its Search, type '\(query)', pick the result (steps in fallbacks).", 300) : result.summary
        return result
    }

    /** content_tools._launch: the deep link sent, the app seen to come up, and playback watched for. */
    private func launch(_ device: RokuDevice, _ provider: RokuProvider, _ contentId: String, _ mediaType: String?, label: String?) async throws -> RokuPlayResult {
        guard !contentId.isEmpty else { throw RokuSaid("A content ID is needed.", status: "invalid_input", code: "invalid_input") }
        guard provider.validId(contentId) else { throw RokuSaid(RokuProviders.badIdMessage(provider, contentId), status: "invalid_input", code: "bad_content_id") }
        let ecp = kit(device)
        var params = [("contentId", contentId)]
        if let mediaType { params.append(("mediaType", mediaType)) }
        var result = RokuPlayResult(status: "executed")
        result.provider = provider.key
        result.providerName = provider.name
        if device.isTV, let mode = try await info(device)["power-mode"], !mode.isEmpty, mode != "PowerOn" {
            try await ecp.keypress("PowerOn")
            _ = try await waitUntil(12, every: 1.0) { try await info(device)["power-mode"] == "PowerOn" ? true : nil }
        }
        let beforeApp = try await ecp.activeApp()
        let wasOpen = beforeApp.id == provider.appId
        let beforePlay = wasOpen ? try? await ecp.mediaPlayer() : nil
        try await ecp.launch(provider.appId, params)
        let opened = try await waitUntil(15, every: 0.5) { try await ecp.activeApp().id == provider.appId ? true : nil } ?? false
        if !opened {
            let now = try await ecp.activeApp()
            result.status = "unverified"
            result.summary = Py.clip("\(provider.name) didn't come up (the active app is \(now.name)).", 120)
            result.say = result.summary
            return result
        }
        if wasOpen { result.warnings.append("\(provider.name) was already open; the deep link was sent to it.") }
        var readable: Bool?
        let hit = try await waitUntil(12, every: 1.0) { () async throws -> RokuState.Playback? in
            let play = try await ecp.mediaPlayer()
            readable = true
            return play.state == "play" ? play : nil
        }
        if readable == nil { result.warnings.append("The playback state couldn't be read on this device.") }
        if hit != nil {
            if beforePlay?.state == "play" { result.warnings.append("\(provider.name) was already playing before; the playback state can't tell which title it is.") }
            result.status = "verified"
            result.summary = Py.clip("Playing in \(provider.name)" + (label.map { ": \($0)" } ?? "") + ".", 120)
            result.say = Py.clip("\(provider.name) is playing" + (label.map { " \($0)" } ?? "") + ". (Roku confirms playback, not the title itself.)", 300)
            return result
        }
        let summary = "\(provider.name) opened" + (label.map { " for \($0)" } ?? "") + "; playback hasn't started."
        result.summary = Py.clip(summary, 120)
        result.say = Py.clip("\(summary) The app may show a profile picker or the title's page first. A link \(provider.name) doesn't recognise opens its home screen instead, which can't be told apart without seeing the screen.", 300)
        return result
    }
}

// MARK: rokukit's EcpClient

/** ecp.py EcpClient: reads retried twice on connection trouble; keys and launches only when they never arrived. */
struct KitEcp {
    let run: RokuRun
    let address: String

    var host: String { address.split(separator: ":").first.map(String.init) ?? address }

    func request(_ method: String, _ path: String, timeout: Double = 5, retries: Int = 2) async throws -> (Int, Data) {
        var delay = 0.25
        var last = EcpFailure.other("")
        tries: for attempt in 0...retries {
            try Task.checkCancellation()
            try await run.paced()
            do {
                return try await run.transport.send(method, address, path, timeout: timeout)
            } catch let failure as EcpFailure {
                last = failure
                if method != "GET" && (failure == .timeout || !failure.neverArrived) { break tries }
            }
            if attempt < retries {
                try await run.sleep(delay)
                delay *= 2
            }
        }
        if last == .timeout {
            throw RokuSaid("The Roku at \(host) didn't answer in time (\(method) \(path.components(separatedBy: "?")[0])).",
                           hint: "It may be asleep, off, or on another network.", status: "unavailable", code: "device_timeout")
        }
        throw RokuSaid("Can't reach the Roku at \(host) (\(last.reason))",
                       hint: "Check it's on and on the same network; roku_discover_devices finds it again if its address changed.",
                       status: "unavailable", code: "connection_failed")
    }

    func isUp(timeout: Double = 1.5) async -> Bool {
        (try? await request("GET", "/query/device-info", timeout: timeout, retries: 0).0) == 200
    }

    func xml(_ path: String, _ what: String? = nil) async throws -> EcpXML {
        let (status, body) = try await request("GET", path)
        if status == 403 { throw RokuRun.blocked(what ?? path, legacy: false) }
        if status == 200 || status == 202, let root = EcpXML.parse(body), Py.strip(root.text("status") ?? "").uppercased() == "FAILED" {
            let failed = Py.strip(root.text("error") ?? "FAILED")
            throw RokuSaid("\(what ?? path) isn't available: the Roku said '\(failed.isEmpty ? "FAILED" : failed)'.",
                           hint: "Enable developer mode on the Roku (remote: Home x3, Up x2, Right, Left, Right, Left, Right) if you want this; commercial apps may still hide their UI.",
                           status: "unsupported", code: failed.lowercased().contains("develop") ? "developer_mode_required" : "query_failed")
        }
        if status == 404 { throw RokuSaid("\(what ?? path) isn't supported by this Roku (HTTP 404).", status: "not_found", code: "not_found") }
        if status != 200 { throw RokuSaid("GET \(path) failed (HTTP \(status))") }
        guard let root = EcpXML.parse(body) else { throw RokuSaid("The Roku sent unreadable XML for \(path).") }
        return root
    }

    func deviceInfo() async throws -> [String: String] {
        var out: [String: String] = [:]
        for element in try await xml("/query/device-info").children { out[element.name] = element.stripped }
        return out
    }

    func activeApp() async throws -> RokuState.App {
        let root = try await xml("/query/active-app")
        var app = RokuState.App(id: nil, name: "Home screen", isHome: true)
        if let element = root.first("app") {
            if let id = element.attributes["id"], !id.isEmpty {
                app = RokuState.App(id: id, name: element.stripped, isHome: false)
            } else if !element.stripped.isEmpty {
                app.name = element.stripped
            }
        }
        app.screensaver = root.first("screensaver") != nil
        return app
    }

    func apps() async throws -> [(id: String, name: String)] {
        run.saw(try await xml("/query/apps", "Listing installed apps").all("app").map { ($0.attributes["id"] ?? "", $0.stripped) })
    }

    func mediaPlayer() async throws -> RokuState.Playback {
        let root = try await xml("/query/media-player", "Reading playback state")
        func ms(_ name: String) -> Int? {
            let digits = String((root.text(name) ?? "").filter(\.isASCII).filter(\.isNumber))
            return digits.isEmpty ? nil : Int(digits)
        }
        return RokuState.Playback(state: root.attributes["state"], positionMs: ms("position"), durationMs: ms("duration"))
    }

    func audioDevice() async throws -> (volume: Int?, muted: Bool?) {
        guard let global = try await xml("/query/audio-device", "Reading volume").first("global") else { return (nil, nil) }
        let volume = Py.strip(global.text("volume") ?? "")
        let muted = Py.strip(global.text("muted") ?? "").lowercased()
        return (Py.isDigits(volume) ? Int(volume) : nil, muted.isEmpty ? nil : muted == "true")
    }

    private func action(_ path: String, _ what: String, params: [(String, String)] = []) async throws -> Int {
        let full = params.isEmpty ? path : path + "?" + Py.urlencode(params)
        let (status, _) = try await request("POST", full)
        if status == 403 { throw RokuRun.blocked(what, legacy: false) }
        return status
    }

    func keypress(_ key: String) async throws {
        let quoted = key.contains("%") ? key : Py.quote(key, safe: "_.-")
        let status = try await action("/keypress/\(quoted)", "Key '\(Py.unquote(key))'")
        if status == 400 { throw RokuSaid("The Roku doesn't recognise the key '\(key)'.", status: "invalid_input", code: "unknown_key") }
        if status >= 300 { throw RokuSaid("Key '\(key)' failed (HTTP \(status))") }
    }

    func launch(_ appId: String, _ params: [(String, String)]) async throws {
        let status = try await action("/launch/\(Py.quote(appId, safe: "."))", "Opening apps", params: params)
        if status == 404 { throw RokuSaid("App \(appId) isn't installed on the projector (or the ID is wrong).", status: "not_found", code: "app_not_installed") }
        if status >= 300 { throw RokuSaid("Launching \(appId) failed (HTTP \(status))") }
    }
}

// MARK: roku.py's own Roku class

/** roku.py Roku: one try, five seconds, its own words when the projector can't be reached. */
struct LegacyRoku {
    let run: RokuRun
    let address: String

    func request(_ method: String, _ path: String, timeout: Double = 5) async throws -> (Int, Data) {
        try Task.checkCancellation()
        do {
            return try await run.transport.send(method, address, path, timeout: timeout)
        } catch let failure as EcpFailure {
            throw RokuSaid("Can't reach the Roku at \(address) (\(failure.legacyReason))")
        }
    }

    func query(_ path: String, _ what: String? = nil) async throws -> EcpXML {
        let (status, body) = try await request("GET", path)
        if status == 403 { throw RokuRun.blocked(what ?? path, legacy: true) }
        if status != 200 { throw RokuSaid("GET \(path) failed (HTTP \(status))") }
        guard let root = EcpXML.parse(body) else { throw RokuSaid("The Roku sent unreadable XML for \(path).") }
        return root
    }

    func post(_ path: String, _ what: String? = nil) async throws -> Int {
        let (status, _) = try await request("POST", path)
        if status == 403 { throw RokuRun.blocked(what ?? path, legacy: true) }
        return status
    }

    func deviceInfo() async throws -> [String: String] {
        var out: [String: String] = [:]
        for element in try await query("/query/device-info").children { out[element.name] = element.stripped }
        return out
    }

    func activeApp() async throws -> String? {
        guard let app = try await query("/query/active-app").first("app"), let id = app.attributes["id"], !id.isEmpty else { return nil }
        return id
    }

    func apps() async throws -> [(id: String, name: String)] {
        run.saw(try await query("/query/apps", "Listing installed apps").all("app").map { ($0.attributes["id"] ?? "", $0.stripped) })
    }

    /** Current volume via query/audio-device (Roku OS 15.3+), else nil. */
    func volume() async throws -> Int? {
        do {
            let text = Py.strip(try await query("/query/audio-device").first("global")?.text("volume") ?? "")
            return Py.isDigits(text) ? Int(text) : nil
        } catch is RokuSaid {
            return nil
        }
    }

    func keypress(_ key: String) async throws {
        let status = try await post("/keypress/\(key)", "Key '\(Py.unquote(key))'")
        if status == 400 { throw RokuSaid("The Roku doesn't recognise the key '\(key)'.") }
        if status >= 300 { throw RokuSaid("Key '\(key)' failed (HTTP \(status))") }
    }

    func press(_ key: String, _ times: Int, gap: Double = 0.12) async throws {
        for at in 0..<max(0, times) {
            if at > 0 { try await run.sleep(gap) }
            try await keypress(key)
        }
    }

    func launch(_ appId: String, _ params: [(String, String)] = []) async throws {
        var path = "/launch/\(Py.quote(appId, safe: "."))"
        if !params.isEmpty { path += "?" + Py.urlencode(params) }
        let status = try await post(path, "Opening apps")
        if status == 404 { throw RokuSaid("App \(appId) isn't installed on the projector (or the ID is wrong).", status: "not_found", code: "app_not_installed") }
        if status >= 300 { throw RokuSaid("Launching \(appId) failed (HTTP \(status))") }
    }

    /** Roku's own search put up for an app name nobody knows. */
    func searchForApp(_ query: String) async -> Bool {
        ((try? await post("/search/browse?" + Py.urlencode([("keyword", query), ("type", "channel")]), "Searching")) ?? 999) < 300
    }

    /** The Channel Store page of an app that isn't installed (nothing is installed by this). */
    func openStorePage(_ appId: String) async -> Bool {
        guard Py.isDigits(appId) else { return false }
        return ((try? await post("/install/\(appId)", "Opening the Channel Store")) ?? 999) < 300
    }

    /** wait_for_app: true once it's in front, false when the time's up, nil when the front app can't be read. */
    func waitForApp(_ appId: String, timeout: Double) async throws -> Bool? {
        let deadline = run.now() + timeout
        while true {
            let current: String?
            do {
                current = try await activeApp()
            } catch is RokuSaid {
                return nil
            }
            if current == appId { return true }
            if run.now() >= deadline { return false }
            try await run.sleep(0.5)
        }
    }
}
