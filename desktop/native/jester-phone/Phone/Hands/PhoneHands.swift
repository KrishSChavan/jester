import Foundation

/*
 * What this phone can do itself for his server's steps (the user, 2026-12-18: the device you're talking to acts
 * first, so the projector works from the phone when the Mac's off). His page asks (page.js `hands`, Browser.swift):
 *
 *   state()   {kinds: {kind: [first words]}, seal: the public key his Mac seals settings to, held: {block: version},
 *             apps: {block: [{id, name}]}: each projector's installed apps as last listed here, for his server's
 *             resolveWatch (as the Mac's roku.py gives it them), macs: [the ids of the Macs paired with here]: his
 *             server sends only their boxes, and asks again to pair with a Mac that pinned this phone when this
 *             phone didn't pin it, uses: [the iPhone's own features it can do now] (PhoneUse.swift, his brain's use_phone),
 *             helper: {installed, paired}: the helper app that works any app on this iPhone (Helper/Helper.swift)}
 *   do(...)   one step: {block, kind, args, timeoutMs} in, {code, out, err, retry?} out, as the Mac's program would
 *             answer; retry: this phone can't reach it now (no bulbs heard, Bluetooth off), so his server tries the
 *             next device in the order before taking this answer
 *   keep(...) a sealed box of a script's settings from his Mac, opened and kept if the paired Mac signed it (Sealed.swift)
 *   pair      Pairing.swift, on main: the user's yes and the code, shown by the app itself
 *   scripts   the scenes his server sends (jester/phone-scripts {scenes}): kept on this phone, for when it's down
 *
 * For the phone's own matching with his server down (Phone/Offline), Siri and Control Center (Phone/Intents): each held
 * block's manifest (it came signed in the box, Sealed.swift), its kind, and the scenes. A scene isn't signed (his server
 * sends it), but it only names the blocks' controls, and each still runs by its manifest's own args.
 *
 * The kinds: roku-ecp (RokuPhone.swift, over Wi-Fi) and cync-ble (CyncPhone.swift, the lights over Bluetooth).
 *
 * A step is only run for a script whose settings this phone holds, of a kind it knows, with a first word it does
 * (anything else: exit 2, "That needs your Mac."). One step at a time, as rokukit holds one per projector.
 */
final class PhoneHands: @unchecked Sendable {
    static let shared = PhoneHands()

    /** The kinds this app can run, with the first words it answers to (jester/phone-hands `kinds`). */
    static let kinds: [String: [String]] = ["roku-ecp": RokuCommand.verbs, "cync-ble": CyncCommand.verbs]

    /** What's held changed: his page's told (`jester-hands`, Browser.swift), and tells his server again. Called on main. */
    var onChange: (([String: Any]) -> Void)?

    private let transport = URLSessionTransport()
    private let addresses = RokuDefaultsBook()
    private let turns = Turns()

    /** His page's `hands.state()`. */
    func state() -> [String: Any] {
        let all = Sealed.shared.all()
        let rokus = Set(all.filter { $0.value.kind == "roku-ecp" }.keys)
        let apps = Self.appsSeen().filter { rokus.contains($0.key) }
        return ["kinds": Self.kinds, "seal": Sealed.shared.publicKey, "held": all.mapValues(\.version), "apps": apps,
                "macs": Sealed.shared.pinnedMacs().sorted(), "uses": PhoneUse.uses, "helper": Helper.state()]
    }

    // MARK: What's held, for matching here

    /** Each held block's manifest, by block id: only blocks whose box carried one (a Mac from before this didn't). */
    func manifests() -> [String: [String: Any]] {
        Sealed.shared.all().compactMapValues(\.manifest)
    }

    /** The kind a held block runs as ("roku-ecp", "cync-ble"), if this phone holds it. */
    func kind(of block: String) -> String? {
        Sealed.shared.kept(block)?.kind
    }

    private static let scenesKey = "handsScenes"
    private static let mostScenes = 200
    private static let mostSceneBytes = 256 * 1024

    /** The scenes his server sent last ([{id, name, steps: [{script, control, value?, aim?}], askFirst}, …]). */
    func scenes() -> [[String: Any]] {
        guard let data = UserDefaults.standard.data(forKey: Self.scenesKey),
              let scenes = (try? JSONSerialization.jsonObject(with: data)) as? [[String: Any]] else { return [] }
        return scenes
    }

    /**
     * His page's `hands.scripts({scenes})`: the scenes kept in place of those before (an empty list clears them). Each
     * kept as sent, if it has a name and a list of steps; false when what came isn't a list.
     */
    func keepScenes(_ given: Any?) -> Bool {
        guard let list = given as? [Any] else { return false }
        let scenes = list.prefix(Self.mostScenes).compactMap { $0 as? [String: Any] }.filter { scene in
            guard let name = scene["name"] as? String, !name.trimmingCharacters(in: .whitespaces).isEmpty, scene["steps"] is [Any] else { return false }
            return JSONSerialization.isValidJSONObject(scene)
        }
        // Keys in order, so the same scenes are the same bytes, and only a change tells Siri.
        guard let data = try? JSONSerialization.data(withJSONObject: scenes, options: [.sortedKeys]), data.count <= Self.mostSceneBytes else { return false }
        let before = UserDefaults.standard.data(forKey: Self.scenesKey)
        UserDefaults.standard.set(data, forKey: Self.scenesKey)
        if before != data { DispatchQueue.main.async { Self.tellSiri() } }
        return true
    }

    /** Something his server is told of changed outside a step (a Mac paired): his page tells it again. */
    func changed() {
        let now = state()
        DispatchQueue.main.async { [weak self] in self?.onChange?(now) }
    }

    // MARK: The projectors' apps, as last listed

    private static let appsKey = "handsRokuApps"
    private static let mostApps = 400

    /** {block: [{id, name}]}, kept in UserDefaults (a list of apps is no secret: the Roku tells anyone on the Wi-Fi). */
    private static func appsSeen() -> [String: [[String: String]]] {
        (UserDefaults.standard.dictionary(forKey: appsKey) as? [String: [[String: String]]]) ?? [:]
    }

    /** A run listed the projector's apps: kept for the block, and his server told if they changed. */
    private func remember(apps: [(id: String, name: String)]?, for block: String) {
        guard let apps else { return }
        let listed = apps.filter { !$0.id.isEmpty }.prefix(Self.mostApps).map { ["id": $0.id, "name": String($0.name.prefix(100))] }
        var seen = Self.appsSeen()
        guard seen[block] != Array(listed) else { return }
        seen[block] = Array(listed)
        UserDefaults.standard.set(seen, forKey: Self.appsKey)
        let now = state()
        DispatchQueue.main.async { [weak self] in self?.onChange?(now) }
    }

    /** The settings file a kind reads, among the files its box carried. */
    private static func rokuSettings(_ files: [String: String]) -> [String: Any]? {
        let text = files["roku_config.json"] ?? (files.count == 1 ? files.values.first : nil)
        guard let text else { return nil }
        // roku.py's load_config: a file it can't read is no settings, not an error.
        return ((try? JSONSerialization.jsonObject(with: Data(text.utf8))) as? [String: Any]) ?? [:]
    }

    /** "roku" as the Mac says the script's name in the same place ("Roku took longer than…"). */
    private static func named(_ block: String) -> String {
        block.prefix(1).uppercased() + block.dropFirst()
    }

    /** One step's answer, whichever kind ran it. */
    private struct Did {
        var code: Int
        var out: String
        var err: String
        var retry = false

        var answer: [String: Any] {
            var said: [String: Any] = ["code": code, "out": out, "err": err]
            if retry { said["retry"] = true }
            return said
        }
    }

    /**
     * A step ready to go: running it (given the seconds it has), what it printed so far (if it's stopped), anything to
     * keep after, and whether one stopped by the time limit may be run by another device (it changed nothing yet).
     */
    private struct Job {
        let go: @Sendable (Double) async throws -> Did
        let printed: () -> (out: String, err: String)
        let after: () -> Void
        var stoppedUntouched: () -> Bool = { false }
    }

    /** The step made ready for its kind, with the settings its box carried; nil when they aren't there. */
    private func job(block: String, kind: String, args: [String], files: [String: String]) -> Job? {
        switch kind {
        case "roku-ecp":
            guard let config = Self.rokuSettings(files) else { return nil }
            let roku = RokuRun(config: config, transport: transport, addresses: addresses)
            return Job(go: { _ in
                let outcome = try await roku.run(args)
                return Did(code: outcome.code, out: outcome.out, err: outcome.err)
            }, printed: { (roku.printed.out, roku.printed.err) }, after: { [weak self] in self?.remember(apps: roku.seenApps, for: block) })
        case "cync-ble":
            // lights.py's own file (~/.config/cync-lights/config.json on the Mac), shared as "config.json".
            guard files["config.json"] != nil else { return nil }
            let cync = CyncPhone(files: files)
            return Job(go: { within in
                let outcome = try await cync.run(args, within: within)
                return Did(code: Int(outcome.code), out: outcome.out, err: outcome.err, retry: outcome.retry)
            }, printed: { (cync.printed.out, cync.printed.err) }, after: {},
            // Stopped before any bulb was sent a command (iOS's Bluetooth question still up, the scan or login slow):
            // nothing changed, so the Mac or another phone runs it.
            stoppedUntouched: { !cync.sentCommand })
        default:
            return nil
        }
    }

    /** His page's `hands.do(...)`: one step, answered as {code, out, err, retry?}. */
    func run(block: String, kind: String, args: [String], timeoutMs: Double) async -> [String: Any] {
        let started = ProcessInfo.processInfo.systemUptime
        // Answered a moment before his server gives up on it, so what's said is this, not "no answer".
        let seconds = min(300, max(1, (timeoutMs.isFinite ? timeoutMs : 30_000) / 1000))
        let budget = max(0.5, seconds - 1.5)
        let needsMac = Did(code: 2, out: "", err: RokuCommand.needsMac + "\n")
        guard let verbs = Self.kinds[kind] else { return needsMac.answer }
        guard let kept = Sealed.shared.kept(block), kept.kind == kind,
              let job = job(block: block, kind: kind, args: args, files: kept.files) else {
            return Did(code: 2, out: "", err: "This phone doesn't have \(Self.named(block))'s settings yet. \(RokuCommand.needsMac)\n").answer
        }
        guard let first = args.first, verbs.contains(first), args.count <= 32, args.allSatisfy({ $0.utf8.count <= 8192 }) else {
            return needsMac.answer
        }
        await turns.take()
        defer { Task { await turns.give() } }
        let left = budget - (ProcessInfo.processInfo.systemUptime - started)
        // As the Mac's script-runner says a program it stopped: what it printed by then, and why; with retry when it
        // changed nothing, so another device that can is asked before this is said.
        func stopped() -> [String: Any] {
            let printed = job.printed()
            return Did(code: 124, out: printed.out,
                       err: "\(printed.err)\n\(Self.named(block)) took longer than \(Int(seconds.rounded())) seconds, so Jester stopped it.".trimmingCharacters(in: .whitespacesAndNewlines),
                       retry: job.stoppedUntouched()).answer
        }
        guard left > 0 else { return stopped() }
        let go = job.go
        let finished: Did? = await withTaskGroup(of: Did?.self) { group in
            group.addTask { try? await go(left) }
            group.addTask {
                try? await Task.sleep(nanoseconds: UInt64(left * 1_000_000_000))
                return nil
            }
            let first = await group.next() ?? nil
            group.cancelAll()
            return first
        }
        job.after()
        return finished?.answer ?? stopped()
    }

    /** His page's `hands.keep(...)`: the box checked against the paired Mac, opened and kept; the state after. Throws why it wasn't kept. */
    func keep(block: String, kind: String, version: String, box: String, phone: String, mac: String, sig: String) async throws -> [String: Any] {
        guard block.range(of: #"^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$"#, options: .regularExpression) != nil else { throw SealedBox.Refused("That isn't a script's name.") }
        guard Self.kinds[kind] != nil else { throw SealedBox.Refused("This phone doesn't run \(kind) scripts.") }
        guard version.range(of: #"^[0-9a-f]{16}$"#, options: .regularExpression) != nil else { throw SealedBox.Refused("That isn't a version.") }
        guard phone.range(of: #"^[A-Za-z0-9_-]{8,64}$"#, options: .regularExpression) != nil else { throw SealedBox.Refused("The page didn't say which device it is.") }
        let changed = try Sealed.shared.keep(box: box, phone: phone, block: block, kind: kind, version: version, mac: mac, sig: sig)
        let now = state()
        if changed {
            DispatchQueue.main.async { [weak self] in
                self?.onChange?(now)
                Self.tellSiri()
            }
        }
        return now
    }

    /**
     * Siri's phrases that name a control ("Run Lights: On with Jester", Phone/Intents) told the controls held now: a box
     * kept with other controls in its manifest, or other scenes, changes what Siri and Shortcuts offer.
     */
    private static func tellSiri() {
        JesterShortcuts.updateAppShortcutParameters()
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
