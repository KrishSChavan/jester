import CoreBluetooth
import Foundation
#if canImport(UIKit)
import UIKit
#endif

/*
 * The phone's lights.py: the user's Cync Bluetooth lights (~/bluetooth lights) driven from the iPhone itself, so
 * "lights off" works when the Mac is asleep or away (the user, 2026-12-18: Cync stays Bluetooth-only, the phone
 * drives the bulbs). His server hands the phone the same command line it would hand lights.py (jester.json's args),
 * and the phone answers {code, out, err} as lights.py would have, plus `retry` when another device may do better.
 *
 * The thinking is CyncLogic.swift's (checked against lights.py by tools/cync-logic-check.swift); this file is only
 * the radio: CoreBluetooth in place of bleak, doing what bleak does for lights.py on a Mac:
 *   - scan with no service filter and no duplicates option (bleak's default), each advertisement's manufacturer data
 *     handed over whole, company id included, and its local name: Apple hides MAC addresses on iOS as on macOS, and
 *     lights.py already finds each bulb by the MAC bytes it advertises, so a bulb's id here is CoreBluetooth's UUID;
 *   - connect, then find every service and characteristic (as bleak does before it returns from connect);
 *   - every write with response (lights.py always passes response=True); reads of the login characteristic; status
 *     notifications subscribed with setNotifyValue, whose refusal (newer Cync bulbs lack the descriptor) is let pass,
 *     as the reports still arrive;
 *   - 20-byte packets, which fit the smallest ATT MTU, so the MTU is left to iOS (CoreBluetooth has no call to set it);
 *   - let go of the bulb at the end of every command, so the Mac's `lights serve` or the Cync app can use it.
 * Bluetooth off or not allowed, and no bulbs heard (lights.py's OutOfRange), answer with retry: his server then asks
 * the Mac or another phone before using this answer.
 *
 * In the background iOS hands a scan with no service filter no advertisements at all (the bulbs advertise no service
 * to filter on: lights.py knows them by their manufacturer data), so `bluetooth-central` doesn't help it. A command
 * asked while Jester is in the background is refused at once, and one that found nothing after Jester went there says
 * so, both with retry, rather than blaming the bulbs' power or range.
 *
 * Compiles for macOS too (CoreBluetooth is the same there), so tools/cync-mac-probe.swift can be built from these files.
 */

/** The phone's lights.py for one command line, made from the files his Mac sealed for this script ("config.json"). */
final class CyncPhone: @unchecked Sendable {
    private let runner: CyncRun
    private let bluetooth: CyncBluetooth

    /** What it printed so far: what's answered if the run is stopped partway (PhoneHands' time limit). */
    var printed: CyncPrinted { runner.printed }

    /**
     * Whether this run sent a bulb anything that could change it (a write to the command characteristic): a run stopped
     * by the time limit before then changed nothing, so another device may run it instead (PhoneHands).
     */
    var sentCommand: Bool { bluetooth.sentCommand }

    /** What's said when the app was in the background, where it can't hear the bulbs (see the top of this file). */
    static let inBackground = "lights: Jester can't reach the lights while it's in the background on this iPhone. Open Jester and try again.\n"

    convenience init(files: [String: String]) {
        self.init(files: files, bluetooth: .shared)
    }

    init(files: [String: String], bluetooth: CyncBluetooth, configPath: String = "~/.config/cync-lights/config.json") {
        #if os(iOS)
        let device = CyncDevice.iPhone
        #else
        let device = CyncDevice.mac
        #endif
        self.bluetooth = bluetooth
        self.runner = CyncRun(files: files, radio: bluetooth, device: device, configPath: configPath)
    }

    /**
     * Runs the command line: {code, out, err, retry} as lights.py would end. Throws only CancellationError (the time
     * ran out); the bulbs are let go either way. One run at a time (PhoneHands takes turns). `within`: the seconds the
     * run has (PhoneHands' budget), so waiting on iOS's Bluetooth question leaves time for the command, or gives up in
     * time for another device to run it.
     */
    func run(_ argv: [String], within: Double? = nil) async throws -> CyncOutcome {
        bluetooth.begin(deadline: within.map { ProcessInfo.processInfo.systemUptime + $0 })
        #if canImport(UIKit)
        let away = CyncForeground()
        defer { away.stop() }
        if await away.inBackground() {
            return CyncOutcome(code: 1, out: "", err: Self.inBackground, retry: true)
        }
        #endif
        let outcome: CyncOutcome
        do {
            outcome = try await runner.run(argv)
            await bluetooth.letGo()
        } catch {
            await bluetooth.letGo()
            throw error
        }
        #if canImport(UIKit)
        // Nothing heard after Jester went to the background: that's why, not the bulbs.
        if outcome.retry, away.wentAway {
            return CyncOutcome(code: 1, out: "", err: Self.inBackground, retry: true)
        }
        #endif
        return outcome
    }
}

#if canImport(UIKit)
/** Whether the app is, or went, in the background during a run (iOS gives a filterless scan nothing there). */
final class CyncForeground: @unchecked Sendable {
    private let lock = NSLock()
    private var away = false
    private var observer: NSObjectProtocol?

    init() {
        observer = NotificationCenter.default.addObserver(forName: UIApplication.didEnterBackgroundNotification, object: nil, queue: nil) { [weak self] _ in
            guard let self else { return }
            self.lock.withLock { self.away = true }
        }
    }

    var wentAway: Bool { lock.withLock { away } }

    /** In the background now (and so it went there). */
    func inBackground() async -> Bool {
        let state = await MainActor.run { UIApplication.shared.applicationState }
        if state == .background { lock.withLock { away = true } }
        return wentAway
    }

    func stop() {
        if let observer { NotificationCenter.default.removeObserver(observer) }
        observer = nil
    }
}
#endif

// MARK: Waiting for CoreBluetooth

/** One answer CoreBluetooth will give through its delegate: waited for with a time limit, and given up when the task is cancelled. */
final class CyncPending<T>: @unchecked Sendable {
    private let lock = NSLock()
    private var waiter: CheckedContinuation<T, Error>?
    private var outcome: Result<T, Error>?

    /** The first answer counts; later ones are dropped. */
    func finish(_ result: Result<T, Error>) {
        let woken: CheckedContinuation<T, Error>? = lock.withLock {
            guard outcome == nil else { return nil }
            outcome = result
            let woken = waiter
            waiter = nil
            return woken
        }
        woken?.resume(with: result)
    }

    private func register(_ waiter: CheckedContinuation<T, Error>) {
        let ready: Result<T, Error>? = lock.withLock {
            if let outcome { return outcome }
            self.waiter = waiter
            return nil
        }
        if let ready { waiter.resume(with: ready) }
    }

    func wait(_ timeout: Double, late: Error) async throws -> T {
        let timer = Task { [weak self] in
            try? await Task.sleep(nanoseconds: UInt64(max(0, timeout) * 1_000_000_000))
            if !Task.isCancelled { self?.finish(.failure(late)) }
        }
        defer { timer.cancel() }
        return try await withTaskCancellationHandler {
            try await withCheckedThrowingContinuation { (waiter: CheckedContinuation<T, Error>) in register(waiter) }
        } onCancel: {
            finish(.failure(CancellationError()))
        }
    }
}

// MARK: The radio

/**
 * CoreBluetooth as lights.py's bleak. One central for the app, made the first time a light command needs Bluetooth
 * (which is when iOS asks the user, with PhoneInfo.plist's NSBluetoothAlwaysUsageDescription). All its state is kept
 * on its own queue, where CoreBluetooth calls back.
 */
final class CyncBluetooth: NSObject, CyncRadio, CBCentralManagerDelegate, @unchecked Sendable {
    static let shared = CyncBluetooth()

    private let queue = DispatchQueue(label: "com.jester.cync-bluetooth")
    private var central: CBCentralManager?
    private var stateWaiters: [CyncPending<CBManagerState>] = []
    private var heard: (@Sendable (CyncAdvert) -> Void)?
    private var seen: [UUID: CBPeripheral] = [:]
    private var links: [UUID: CyncBluetoothLink] = [:]
    private var connecting: [UUID: CyncPending<Void>] = [:]

    /** How long iOS may take to say whether Bluetooth is on (longer the first time: the user is answering its question). */
    private static let readyWait = 30.0
    /**
     * Of a run's time, what's kept for after Bluetooth is ready: the scan (SCAN_TIMEOUT 8 s), connecting, logging in and
     * the bulbs' confirmation. The wait for iOS ends this long before the run must, so a question left unanswered
     * ends as "not ready" (another device runs it) rather than as the time limit.
     */
    private static let afterReady = 15.0
    /** This run's end (systemUptime), if it has one; and whether it sent a bulb a command. On the queue. */
    private var deadline: Double?
    private var sent = false

    /** A run begins: its end, and nothing sent yet. */
    func begin(deadline: Double?) {
        queue.sync {
            self.deadline = deadline
            sent = false
        }
    }

    /** Whether this run wrote to a bulb's command characteristic. */
    var sentCommand: Bool { queue.sync { sent } }

    /** Bluetooth on and allowed, or why not. */
    private func ready() async throws {
        switch CBManager.authorization {
        case .denied, .restricted: throw CyncRadioDown.unauthorized
        default: break
        }
        let pending = CyncPending<CBManagerState>()
        queue.sync {
            if central == nil {
                central = CBCentralManager(delegate: self, queue: queue, options: [CBCentralManagerOptionShowPowerAlertKey: false])
            }
            let state = central!.state
            if state == .unknown || state == .resetting {
                stateWaiters.append(pending)
            } else {
                pending.finish(.success(state))
            }
        }
        let wait: Double = queue.sync {
            guard let deadline else { return Self.readyWait }
            return min(Self.readyWait, max(1, deadline - ProcessInfo.processInfo.systemUptime - Self.afterReady))
        }
        let state = (try? await pending.wait(wait, late: CyncRadioDown.notReady)) ?? .unknown
        try Task.checkCancellation()
        switch state {
        case .poweredOn: return
        case .poweredOff: throw CyncRadioDown.off
        case .unauthorized: throw CyncRadioDown.unauthorized
        case .unsupported: throw CyncRadioDown.unsupported
        default: throw CyncRadioDown.notReady
        }
    }

    func centralManagerDidUpdateState(_ central: CBCentralManager) {
        let state = central.state
        if state == .unknown || state == .resetting { return }
        let waiting = stateWaiters
        stateWaiters = []
        for pending in waiting { pending.finish(.success(state)) }
        if state != .poweredOn {
            // Bluetooth went off (or was taken away) mid-command: whatever was waiting on a bulb ends now.
            for link in links.values { link.ended(CyncBleError(text: "Bluetooth was turned off")) }
            for pending in connecting.values { pending.finish(.failure(CyncRadioDown.off)) }
        }
    }

    // MARK: Scanning (bleak's BleakScanner)

    func scan(_ heard: @escaping @Sendable (CyncAdvert) -> Void) async throws {
        try await ready()
        queue.sync {
            self.heard = heard
            central?.scanForPeripherals(withServices: nil, options: nil)
        }
    }

    func stopScan() async {
        queue.sync {
            if central?.isScanning == true { central?.stopScan() }
            heard = nil
        }
    }

    func centralManager(_ central: CBCentralManager, didDiscover peripheral: CBPeripheral, advertisementData: [String: Any], rssi RSSI: NSNumber) {
        seen[peripheral.identifier] = peripheral
        let blob = (advertisementData[CBAdvertisementDataManufacturerDataKey] as? Data).map { [UInt8]($0) } ?? []
        let name = advertisementData[CBAdvertisementDataLocalNameKey] as? String
        heard?(CyncAdvert(id: peripheral.identifier.uuidString, rssi: RSSI.intValue, localName: name, blob: blob))
    }

    // MARK: Connecting (bleak's BleakClient)

    func connect(_ id: String, timeout: Double, dropped: @escaping @Sendable () -> Void) async throws -> CyncConnection {
        try await ready()
        let started = ProcessInfo.processInfo.systemUptime
        let pending = CyncPending<Void>()
        let link: CyncBluetoothLink? = queue.sync {
            guard let uuid = UUID(uuidString: id),
                  let peripheral = seen[uuid] ?? central?.retrievePeripherals(withIdentifiers: [uuid]).first, let central else { return nil }
            let link = CyncBluetoothLink(peripheral: peripheral, central: central, queue: queue, dropped: dropped) { [weak self] in
                // On the queue already (the link's write runs there).
                self?.sent = true
            }
            peripheral.delegate = link
            links[uuid] = link
            connecting[uuid] = pending
            central.connect(peripheral, options: nil)
            return link
        }
        guard let link else { throw CyncBleError(text: "Device with address \(id) was not found.") }
        do {
            try await pending.wait(timeout, late: CyncBleError.timeout)
            try await link.discover(max(1, timeout - (ProcessInfo.processInfo.systemUptime - started)))
        } catch {
            queue.sync {
                connecting[link.peripheral.identifier] = nil
                link.ended(error)
                central?.cancelPeripheralConnection(link.peripheral)
            }
            throw error
        }
        return link
    }

    func centralManager(_ central: CBCentralManager, didConnect peripheral: CBPeripheral) {
        connecting.removeValue(forKey: peripheral.identifier)?.finish(.success(()))
    }

    func centralManager(_ central: CBCentralManager, didFailToConnect peripheral: CBPeripheral, error: Error?) {
        let problem = CyncBleError(text: error?.localizedDescription ?? "couldn't connect")
        connecting.removeValue(forKey: peripheral.identifier)?.finish(.failure(problem))
        links.removeValue(forKey: peripheral.identifier)?.ended(problem)
    }

    func centralManager(_ central: CBCentralManager, didDisconnectPeripheral peripheral: CBPeripheral, error: Error?) {
        let problem = CyncBleError(text: error?.localizedDescription ?? "disconnected")
        connecting.removeValue(forKey: peripheral.identifier)?.finish(.failure(problem))
        links.removeValue(forKey: peripheral.identifier)?.ended(problem)
    }

    /** The end of a command: stop listening and let go of every bulb, so the Mac's `serve` or the Cync app can use them. */
    func letGo() async {
        let ending: [CyncBluetoothLink] = queue.sync {
            if central?.isScanning == true { central?.stopScan() }
            heard = nil
            seen = [:]
            return Array(links.values)
        }
        for link in ending { await link.disconnect() }
    }
}

/** One connected bulb, as bleak's client: write with response, read, subscribe; its delegate calls come on the radio's queue. */
final class CyncBluetoothLink: NSObject, CyncConnection, CBPeripheralDelegate, @unchecked Sendable {
    let peripheral: CBPeripheral
    private let central: CBCentralManager
    private let queue: DispatchQueue
    private let dropped: @Sendable () -> Void
    /** A command went to the bulb (called on the queue). */
    private let commanded: () -> Void
    private var characteristics: [String: CBCharacteristic] = [:]
    private var servicesLeft = 0
    private var discovering: CyncPending<Void>?
    private var writes: [String: CyncPending<Void>] = [:]
    private var reads: [String: CyncPending<[UInt8]>] = [:]
    private var subscribing: [String: CyncPending<Void>] = [:]
    private var handlers: [String: @Sendable ([UInt8]) -> Void] = [:]
    private var leaving: CyncPending<Void>?
    private var gone: Error?

    /** bleak has no limit on a write or read; a bulb that never answers ends here instead of at Jester's time limit. */
    private static let answerWait = 10.0

    init(peripheral: CBPeripheral, central: CBCentralManager, queue: DispatchQueue, dropped: @escaping @Sendable () -> Void, commanded: @escaping () -> Void = {}) {
        self.peripheral = peripheral
        self.central = central
        self.queue = queue
        self.dropped = dropped
        self.commanded = commanded
    }

    private static func key(_ uuid: CBUUID) -> String { uuid.uuidString.uppercased() }

    /** The bulb let go (or Bluetooth went away): everything waiting on it ends with why. Called on the queue. */
    func ended(_ why: Error) {
        let first = gone == nil
        gone = why
        discovering?.finish(.failure(why))
        for pending in writes.values { pending.finish(.failure(why)) }
        for pending in reads.values { pending.finish(.failure(why)) }
        for pending in subscribing.values { pending.finish(.failure(why)) }
        writes = [:]
        reads = [:]
        subscribing = [:]
        leaving?.finish(.success(()))
        if first { dropped() }
    }

    // MARK: Services, as bleak finds them all before connect returns

    func discover(_ timeout: Double) async throws {
        let pending = CyncPending<Void>()
        queue.sync {
            discovering = pending
            peripheral.discoverServices(nil)
        }
        try await pending.wait(timeout, late: CyncBleError.timeout)
    }

    func peripheral(_ peripheral: CBPeripheral, didDiscoverServices error: Error?) {
        if let error {
            discovering?.finish(.failure(CyncBleError(text: error.localizedDescription)))
            return
        }
        let services = peripheral.services ?? []
        servicesLeft = services.count
        if services.isEmpty { discovering?.finish(.success(())) }
        for service in services { peripheral.discoverCharacteristics(nil, for: service) }
    }

    func peripheral(_ peripheral: CBPeripheral, didDiscoverCharacteristicsFor service: CBService, error: Error?) {
        for characteristic in service.characteristics ?? [] { characteristics[Self.key(characteristic.uuid)] = characteristic }
        servicesLeft -= 1
        if servicesLeft <= 0 { discovering?.finish(.success(())) }
    }

    // MARK: What lights.py asks of a bulb

    /** The characteristic, or bleak's BleakCharacteristicNotFoundError wording. Called on the queue. */
    private func characteristic(_ uuid: String) throws -> CBCharacteristic {
        if let gone { throw gone }
        guard let found = characteristics[uuid.uppercased()] else { throw CyncBleError(text: "Characteristic \(uuid.lowercased()) was not found!") }
        return found
    }

    func write(_ uuid: String, _ data: [UInt8]) async throws {
        let pending = CyncPending<Void>()
        try queue.sync {
            let found = try characteristic(uuid)
            writes[uuid.uppercased()] = pending
            if uuid.uppercased() == Cync.commandChar.uppercased() { commanded() }
            peripheral.writeValue(Data(data), for: found, type: .withResponse)
        }
        try await pending.wait(Self.answerWait, late: CyncBleError.timeout)
    }

    func read(_ uuid: String) async throws -> [UInt8] {
        let pending = CyncPending<[UInt8]>()
        try queue.sync {
            let found = try characteristic(uuid)
            reads[uuid.uppercased()] = pending
            peripheral.readValue(for: found)
        }
        return try await pending.wait(Self.answerWait, late: CyncBleError.timeout)
    }

    func notify(_ uuid: String, _ handler: @escaping @Sendable ([UInt8]) -> Void) async throws {
        let pending = CyncPending<Void>()
        try queue.sync {
            let found = try characteristic(uuid)
            // Kept even if subscribing is refused: the bulbs' reports still come (lights.py _login).
            handlers[uuid.uppercased()] = handler
            subscribing[uuid.uppercased()] = pending
            peripheral.setNotifyValue(true, for: found)
        }
        try await pending.wait(Self.answerWait, late: CyncBleError.timeout)
    }

    func disconnect() async {
        let pending = CyncPending<Void>()
        let waiting: Bool = queue.sync {
            guard gone == nil else { return false }
            leaving = pending
            central.cancelPeripheralConnection(peripheral)
            return true
        }
        if waiting { _ = try? await pending.wait(2, late: CyncBleError.timeout) }
    }

    func peripheral(_ peripheral: CBPeripheral, didWriteValueFor characteristic: CBCharacteristic, error: Error?) {
        let pending = writes.removeValue(forKey: Self.key(characteristic.uuid))
        pending?.finish(error.map { .failure(CyncBleError(text: $0.localizedDescription)) } ?? .success(()))
    }

    func peripheral(_ peripheral: CBPeripheral, didUpdateValueFor characteristic: CBCharacteristic, error: Error?) {
        let key = Self.key(characteristic.uuid)
        let value = characteristic.value.map { [UInt8]($0) } ?? []
        if let pending = reads.removeValue(forKey: key) {
            pending.finish(error.map { .failure(CyncBleError(text: $0.localizedDescription)) } ?? .success(value))
        } else if error == nil, let handler = handlers[key] {
            handler(value)
        }
    }

    func peripheral(_ peripheral: CBPeripheral, didUpdateNotificationStateFor characteristic: CBCharacteristic, error: Error?) {
        let pending = subscribing.removeValue(forKey: Self.key(characteristic.uuid))
        pending?.finish(error.map { .failure(CyncBleError(text: $0.localizedDescription)) } ?? .success(()))
    }
}
