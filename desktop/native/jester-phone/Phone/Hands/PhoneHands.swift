import Foundation

/*
 * What this phone can do itself for his server's steps (the user, 2026-12-18: the device you're talking to acts
 * first, so the projector works from the phone when the Mac's off). His page asks (page.js `hands`, Browser.swift):
 *
 *   state()   {kinds: {kind: [first words]}, seal: the public key his Mac seals settings to, held: {block: version}}
 *   do(...)   one step: {block, kind, args, timeoutMs} in, {code, out, err} out, as the Mac's program would answer
 *   keep(...) a sealed box of a script's settings from his Mac, opened and kept (Sealed.swift)
 *
 * A step is only run for a script whose settings this phone holds, of a kind it knows, with a first word it does
 * (anything else: exit 2, "That needs your Mac."). One step at a time, as rokukit holds one per projector.
 */
final class PhoneHands: @unchecked Sendable {
    static let shared = PhoneHands()

    /** The kinds this app can run, with the first words it answers to (jester/phone-hands `kinds`). */
    static let kinds: [String: [String]] = ["roku-ecp": RokuCommand.verbs]

    /** What's held changed: his page's told (`jester-hands`, Browser.swift), and tells his server again. Called on main. */
    var onChange: (([String: Any]) -> Void)?

    private let transport = URLSessionTransport()
    private let addresses = RokuDefaultsBook()
    private let turns = Turns()

    /** His page's `hands.state()`. */
    func state() -> [String: Any] {
        ["kinds": Self.kinds, "seal": Sealed.shared.publicKey, "held": Sealed.shared.held()]
    }

    /** The settings file a kind reads, among the files its box carried. */
    private static func settings(_ kind: String, _ files: [String: String]) -> [String: Any]? {
        guard kind == "roku-ecp" else { return nil }
        let text = files["roku_config.json"] ?? (files.count == 1 ? files.values.first : nil)
        guard let text else { return nil }
        // roku.py's load_config: a file it can't read is no settings, not an error.
        return ((try? JSONSerialization.jsonObject(with: Data(text.utf8))) as? [String: Any]) ?? [:]
    }

    /** "roku" as the Mac says the script's name in the same place ("Roku took longer than…"). */
    private static func named(_ block: String) -> String {
        block.prefix(1).uppercased() + block.dropFirst()
    }

    /** His page's `hands.do(...)`: one step, answered as {code, out, err}. */
    func run(block: String, kind: String, args: [String], timeoutMs: Double) async -> [String: Any] {
        let started = ProcessInfo.processInfo.systemUptime
        // Answered a moment before his server gives up on it, so what's said is this, not "no answer".
        let seconds = min(300, max(1, (timeoutMs.isFinite ? timeoutMs : 30_000) / 1000))
        let budget = max(0.5, seconds - 1.5)
        func answer(_ outcome: RokuOutcome) -> [String: Any] {
            ["code": outcome.code, "out": outcome.out, "err": outcome.err]
        }
        guard let verbs = Self.kinds[kind] else { return answer(RokuOutcome(code: 2, out: "", err: RokuCommand.needsMac + "\n")) }
        guard let kept = Sealed.shared.kept(block), kept.kind == kind, let config = Self.settings(kind, kept.files) else {
            return answer(RokuOutcome(code: 2, out: "", err: "This phone doesn't have \(Self.named(block))'s settings yet. \(RokuCommand.needsMac)\n"))
        }
        guard let first = args.first, verbs.contains(first), args.count <= 32, args.allSatisfy({ $0.utf8.count <= 8192 }) else {
            return answer(RokuOutcome(code: 2, out: "", err: RokuCommand.needsMac + "\n"))
        }
        await turns.take()
        defer { Task { await turns.give() } }
        let left = budget - (ProcessInfo.processInfo.systemUptime - started)
        let roku = RokuRun(config: config, transport: transport, addresses: addresses)
        // As the Mac's script-runner says a program it stopped: what it printed by then, and why.
        func stopped() -> [String: Any] {
            answer(RokuOutcome(code: 124, out: roku.printed.out,
                               err: "\(roku.printed.err)\n\(Self.named(block)) took longer than \(Int(seconds.rounded())) seconds, so Jester stopped it.".trimmingCharacters(in: .whitespacesAndNewlines)))
        }
        guard left > 0 else { return stopped() }
        let finished: RokuOutcome? = await withTaskGroup(of: RokuOutcome?.self) { group in
            group.addTask { try? await roku.run(args) }
            group.addTask {
                try? await Task.sleep(nanoseconds: UInt64(left * 1_000_000_000))
                return nil
            }
            let first = await group.next() ?? nil
            group.cancelAll()
            return first
        }
        return finished.map(answer) ?? stopped()
    }

    /** His page's `hands.keep(...)`: the box opened and kept; the state after. Throws why it wasn't kept. */
    func keep(block: String, kind: String, version: String, box: String, phone: String) async throws -> [String: Any] {
        guard block.range(of: #"^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$"#, options: .regularExpression) != nil else { throw SealedBox.Refused("That isn't a script's name.") }
        guard Self.kinds[kind] != nil else { throw SealedBox.Refused("This phone doesn't run \(kind) scripts.") }
        guard version.range(of: #"^[0-9a-f]{16}$"#, options: .regularExpression) != nil else { throw SealedBox.Refused("That isn't a version.") }
        guard phone.range(of: #"^[A-Za-z0-9_-]{8,64}$"#, options: .regularExpression) != nil else { throw SealedBox.Refused("The page didn't say which device it is.") }
        let changed = try Sealed.shared.keep(box: box, phone: phone, block: block, kind: kind, version: version)
        let now = state()
        if changed {
            DispatchQueue.main.async { [weak self] in self?.onChange?(now) }
        }
        return now
    }
}

/** One step at a time: the next waits for the one before to finish. */
private actor Turns {
    private var busy = false
    private var waiting: [CheckedContinuation<Void, Never>] = []

    func take() async {
        if !busy {
            busy = true
            return
        }
        await withCheckedContinuation { waiting.append($0) }
    }

    func give() {
        if waiting.isEmpty {
            busy = false
        } else {
            waiting.removeFirst().resume()
        }
    }
}
