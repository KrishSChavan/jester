import CryptoKit
import Foundation
import UIKit

/*
 * His voice, made on this phone (the user, 2026-12-08: "can't we just send the output to a device and the device
 * creates and speaks the voice?"). His server makes it in about half the time it takes to say, plus most of a second
 * for each piece, so a long sentence after a short one wasn't ready when that one ended: a pause after a comma or a
 * full stop. This phone makes it the way his Mac does: Kokoro (George, the same voice) through sherpa-onnx, here
 * through its C interface (Frameworks/, fetched by scripts/phone.mjs).
 *
 * The voice is 350 MB, too much for the app itself: it's fetched once, on Wi-Fi, from the same place his Mac fetches
 * it (sherpa-onnx's tts-models release), checked against its SHA-256, and only what's needed is unpacked (the model,
 * its voices, tokens, the two English pronunciation lists and espeak-ng-data: 380 MB).
 *
 * Measured once it's here: a piece's making time over its characters and eleven more (speaker.js START_CHARS), on two
 * threads and on four, the faster kept. Only quicker than READY_MS is it offered to his server (`ready`): his server
 * makes about 36 ms a character's worth, and a phone near that is better left to it.
 *
 * Its sound goes back to his page, which plays it as it plays his server's (web/shim.js): one way of playing, and the
 * page's mic hears around it as it always has.
 */
@MainActor
final class VoiceMaker: NSObject, ObservableObject {
    static let shared = VoiceMaker()

    enum Stage: Equatable {
        case none, waiting, fetching, unpacking, here, failed
    }

    @Published private(set) var stage: Stage = .none
    /** How much of the voice has come, 0 to 1, while it's fetched. */
    @Published private(set) var progress: Double = 0
    /** Told to his page (`jester-voice`): whether it's here and quick enough, and words for his server's log. */
    var onChange: (([String: Any]) -> Void)?

    nonisolated static let archive = URL(string: "https://github.com/k2-fsa/sherpa-onnx/releases/download/tts-models/kokoro-multi-lang-v1_0.tar.bz2")!
    nonisolated static let archiveSize: Int64 = 349_886_476
    nonisolated static let archiveSHA = "60703707bc05ccd48d60e1eb723f38b07d6e474795a0b6a588d7220400e0f7a4"
    nonisolated static let folder = "kokoro-multi-lang-v1_0"
    /**
     * Quicker than this a character's worth (and START_CHARS more a piece), and it's offered to his server, which
     * makes about 36. His iPhone 14 Pro measured 24.0 on four threads and 27.0 on two (2026-12-08): a third quicker
     * than his server, and no sound to send down besides, so worth it; the speaker cuts its pieces by its own timing.
     */
    nonisolated static let READY_MS = 30.0
    nonisolated static let START_CHARS = 11.0

    /** Where it's kept: in the app's own Application Support, never backed up (it's fetched again just as well). */
    nonisolated static var home: URL {
        let base = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
        return base.appendingPathComponent("Voice", isDirectory: true)
    }
    nonisolated static var modelDir: URL { home.appendingPathComponent(folder, isDirectory: true) }
    nonisolated static var archiveFile: URL { home.appendingPathComponent("kokoro.tar.bz2") }
    nonisolated static var resumeFile: URL { home.appendingPathComponent("kokoro.resume") }

    nonisolated static var fetched: Bool {
        let dir = modelDir
        return ["model.onnx", "voices.bin", "tokens.txt", "lexicon-gb-en.txt", "lexicon-us-en.txt", "espeak-ng-data/phontab"].allSatisfy {
            FileManager.default.fileExists(atPath: dir.appendingPathComponent($0).path)
        }
    }

    /** How quickly it was measured to make sound here, and on how many threads: kept, so it's measured once. */
    private var makeMs: Double? {
        get { UserDefaults.standard.object(forKey: "voiceMakeMs") as? Double }
        set { UserDefaults.standard.set(newValue, forKey: "voiceMakeMs") }
    }
    private var threads: Int {
        get {
            let kept = UserDefaults.standard.integer(forKey: "voiceThreads")
            return kept > 0 ? kept : 2
        }
        set { UserDefaults.standard.set(newValue, forKey: "voiceThreads") }
    }

    var ready: Bool { stage == .here && (makeMs ?? .infinity) <= Self.READY_MS }
    var pageState: [String: Any] { ["ready": ready, "fetched": stage == .here] }

    private let engine = VoiceEngine()
    private var session: URLSession?
    private var task: URLSessionDownloadTask?

    private override init() {
        super.init()
        NotificationCenter.default.addObserver(self, selector: #selector(cameForward), name: UIApplication.didBecomeActiveNotification, object: nil)
        NotificationCenter.default.addObserver(self, selector: #selector(wentAway), name: UIApplication.didEnterBackgroundNotification, object: nil)
        NotificationCenter.default.addObserver(self, selector: #selector(wentAway), name: UIApplication.didReceiveMemoryWarningNotification, object: nil)
    }

    /** As the app opens: his voice loaded if it's here (and measured, the first time), fetched if it isn't. */
    func start() {
        if Self.fetched {
            stage = .here
            told()
            if makeMs == nil { measure() } else if ready { engine.load(threads: threads) }
        } else {
            fetch()
        }
    }

    @objc private func cameForward() {
        if stage == .here, ready { engine.load(threads: threads) }
        else if stage == .failed || stage == .none { start() }
    }

    /** Put away, or short of memory: the gigabyte it holds is given back. It's loaded again as he comes back. */
    @objc private func wentAway() {
        engine.unload()
    }

    private func told(_ said: String? = nil) {
        var state = pageState
        if let said { state["said"] = said }
        onChange?(state)
    }

    // MARK: Making it

    /** One piece: a WAV in base64 and how long it lasts, or nil (not loaded: it's loaded meanwhile, and his server makes this one). */
    func make(text: String, voice: String, tight: Bool, speed: Double, done: @escaping ([String: Any]?) -> Void) {
        guard ready else { return done(nil) }
        let chosen = VoiceEngine.Voice.named(voice)
        engine.make(text: text, voice: chosen, tight: tight, speed: speed, threads: threads) { sound in
            DispatchQueue.main.async {
                guard let sound else { return done(nil) }
                done(["bytes": sound.wav.base64EncodedString(), "seconds": sound.seconds, "tookMs": sound.tookMs])
            }
        }
    }

    func warm(voice: String) {
        if ready { engine.load(threads: threads, accent: VoiceEngine.Voice.named(voice).accent) }
    }

    /**
     * How quickly it makes sound here, the first time it's here: on two threads, then four (an iPhone has two fast
     * cores and four slower ones), the quicker kept. Said to his server's log through his page.
     */
    private func measure() {
        engine.measure(threadsToTry: [2, 4]) { results in
            DispatchQueue.main.async {
                guard let best = results.min(by: { $0.ms < $1.ms }) else {
                    self.told("this phone couldn’t load his voice to measure it")
                    return
                }
                self.makeMs = best.ms
                self.threads = best.threads
                let all = results.map { String(format: "%.1f ms on %d threads", $0.ms, $0.threads) }.joined(separator: ", ")
                let verdict = self.ready ? "made here from now on" : String(format: "slower than %.0f ms, so his server makes it", Self.READY_MS)
                if self.ready { self.engine.load(threads: best.threads) }
                self.told("this phone makes his voice in \(all) a character’s worth: \(verdict)")
            }
        }
    }

    // MARK: Fetching it

    private func fetch() {
        guard task == nil else { return }
        let free = (try? URL(fileURLWithPath: NSHomeDirectory()).resourceValues(forKeys: [.volumeAvailableCapacityForImportantUsageKey]).volumeAvailableCapacityForImportantUsage) ?? Int64.max
        if free < 1_000_000_000 {
            stage = .failed
            told("this phone hasn’t the 1 GB free to fetch his voice into")
            return
        }
        try? FileManager.default.createDirectory(at: Self.home, withIntermediateDirectories: true)
        var home = Self.home
        var keep = URLResourceValues()
        keep.isExcludedFromBackup = true
        try? home.setResourceValues(keep)

        // Fetched once before and checked: only the unpacking was left.
        if FileManager.default.fileExists(atPath: Self.archiveFile.path) {
            unpack()
            return
        }
        let config = URLSessionConfiguration.default
        // On Wi-Fi: not on cellular or Low Data Mode, and it waits for Wi-Fi rather than failing.
        config.allowsExpensiveNetworkAccess = false
        config.allowsConstrainedNetworkAccess = false
        config.waitsForConnectivity = true
        config.timeoutIntervalForResource = 6 * 3600
        let session = URLSession(configuration: config, delegate: self, delegateQueue: .main)
        self.session = session
        let source = ProcessInfo.processInfo.environment["JESTER_VOICE_ARCHIVE"].flatMap(URL.init(string:)) ?? Self.archive
        if let resume = try? Data(contentsOf: Self.resumeFile) {
            task = session.downloadTask(withResumeData: resume)
            try? FileManager.default.removeItem(at: Self.resumeFile)
        } else {
            task = session.downloadTask(with: source)
        }
        stage = .waiting
        task?.resume()
    }

    private func fetchFailed(_ why: String, resume: Data?) {
        task = nil
        session?.finishTasksAndInvalidate()
        session = nil
        if let resume { try? resume.write(to: Self.resumeFile) }
        stage = .failed
        told("this phone couldn’t fetch his voice: \(why)")
    }

    private func unpack() {
        stage = .unpacking
        let archive = Self.archiveFile
        DispatchQueue.global(qos: .utility).async {
            let result = Result { try VoiceArchive.check(archive, size: VoiceMaker.archiveSize, sha256: VoiceMaker.archiveSHA) }
                .flatMap { Result { try VoiceArchive.unpack(archive, into: VoiceMaker.home, folder: VoiceMaker.folder) } }
            DispatchQueue.main.async {
                switch result {
                case .success:
                    try? FileManager.default.removeItem(at: archive)
                    self.stage = .here
                    self.told("this phone has his voice now")
                    self.measure()
                case .failure(let error):
                    // A bad copy is fetched again next time, not unpacked again.
                    try? FileManager.default.removeItem(at: archive)
                    self.stage = .failed
                    self.told("this phone couldn’t unpack his voice: \(error.localizedDescription)")
                }
            }
        }
    }
}

extension VoiceMaker: URLSessionDownloadDelegate {
    nonisolated func urlSession(_ session: URLSession, taskIsWaitingForConnectivity task: URLSessionTask) {
        MainActor.assumeIsolated { self.stage = .waiting }
    }

    nonisolated func urlSession(_ session: URLSession, downloadTask: URLSessionDownloadTask, didWriteData bytesWritten: Int64, totalBytesWritten: Int64, totalBytesExpectedToWrite: Int64) {
        let whole = totalBytesExpectedToWrite > 0 ? totalBytesExpectedToWrite : VoiceMaker.archiveSize
        let part = Double(totalBytesWritten) / Double(whole)
        MainActor.assumeIsolated {
            self.stage = .fetching
            // Only a whole percent more is worth redrawing.
            if part - self.progress >= 0.01 || part >= 1 { self.progress = part }
        }
    }

    nonisolated func urlSession(_ session: URLSession, downloadTask: URLSessionDownloadTask, didFinishDownloadingTo location: URL) {
        // The file's gone once this returns: moved first.
        let target = VoiceMaker.archiveFile
        try? FileManager.default.removeItem(at: target)
        let moved = (try? FileManager.default.moveItem(at: location, to: target)) != nil
        let status = (downloadTask.response as? HTTPURLResponse)?.statusCode ?? 200
        MainActor.assumeIsolated {
            self.task = nil
            self.session?.finishTasksAndInvalidate()
            self.session = nil
            if !moved || status >= 400 {
                try? FileManager.default.removeItem(at: target)
                self.stage = .failed
                self.told("this phone couldn’t fetch his voice: \(moved ? "the answer was \(status)" : "it couldn’t be kept")")
                return
            }
            self.unpack()
        }
    }

    nonisolated func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        guard let error else { return }
        let resume = (error as NSError).userInfo[NSURLSessionDownloadTaskResumeData] as? Data
        MainActor.assumeIsolated { self.fetchFailed(error.localizedDescription, resume: resume) }
    }
}

/**
 * Kokoro itself, on a queue of its own: one piece at a time, as on the Mac (voice/service.js). Loaded with one
 * accent's pronunciation list; another's loads it afresh.
 */
final class VoiceEngine: @unchecked Sendable {
    struct Voice {
        let sid: Int32
        let accent: String
        /** voice/voices.js VOICES: the one his server's Settings names. */
        static func named(_ id: String) -> Voice {
            let all: [String: Voice] = [
                "george": Voice(sid: 26, accent: "gb"), "lewis": Voice(sid: 27, accent: "gb"), "fable": Voice(sid: 25, accent: "gb"),
                "daniel": Voice(sid: 24, accent: "gb"), "emma": Voice(sid: 21, accent: "gb"), "michael": Voice(sid: 16, accent: "us"),
                "fenrir": Voice(sid: 14, accent: "us"), "puck": Voice(sid: 18, accent: "us"), "heart": Voice(sid: 3, accent: "us"),
                "bella": Voice(sid: 2, accent: "us")
            ]
            return all[id] ?? all["george"]!
        }
    }

    struct Sound {
        let wav: Data
        let seconds: Double
        let tookMs: Double
    }

    private let queue = DispatchQueue(label: "jester.voice", qos: .userInitiated)
    private var tts: OpaquePointer?
    private var loadedAccent = ""
    private var loadedThreads = 0

    /** Quieter than this is quiet; what's kept of it before a piece, and after one that runs on (voices.js). */
    private static let QUIET: Float = 0.01
    private static let LEAD_S = 0.015
    private static let TIGHT_TAIL_S = 0.03

    func load(threads: Int, accent: String = "gb") {
        queue.async { _ = self.loaded(threads: threads, accent: accent) }
    }

    func unload() {
        queue.async { self.free() }
    }

    func make(text: String, voice: Voice, tight: Bool, speed: Double, threads: Int, done: @escaping (Sound?) -> Void) {
        queue.async {
            // Not loaded (just come back, or another accent): loaded now for the next, and his server makes this one.
            guard self.tts != nil, self.loadedAccent == voice.accent else {
                done(nil)
                _ = self.loaded(threads: threads, accent: voice.accent)
                return
            }
            done(self.generate(text, sid: voice.sid, speed: speed, tight: tight))
        }
    }

    /** Each thread count's time for a character's worth (START_CHARS more a piece), after a first piece to warm it. */
    func measure(threadsToTry: [Int], done: @escaping ([(threads: Int, ms: Double)]) -> Void) {
        queue.async {
            var results: [(threads: Int, ms: Double)] = []
            let lines = ["It’s a cold, clear night in State College, and you’ve got a full day tomorrow.", "Your next meeting is at three, with Sam from design."]
            for count in threadsToTry {
                self.free()
                guard self.loaded(threads: count, accent: "gb") else { continue }
                _ = self.generate("Hello there.", sid: 26, speed: 1, tight: false)
                var took = 0.0
                var chars = 0.0
                for line in lines {
                    guard let sound = self.generate(line, sid: 26, speed: 1, tight: false) else { continue }
                    took += sound.tookMs
                    chars += Double(line.count) + VoiceMaker.START_CHARS
                }
                if chars > 0 { results.append((count, took / chars)) }
            }
            self.free()
            done(results)
        }
    }

    // On the queue only, from here.

    private func free() {
        if let tts { SherpaOnnxDestroyOfflineTts(tts) }
        tts = nil
        loadedAccent = ""
        loadedThreads = 0
    }

    private func loaded(threads: Int, accent: String) -> Bool {
        if tts != nil, loadedAccent == accent, loadedThreads == threads { return true }
        free()
        let dir = VoiceMaker.modelDir
        guard VoiceMaker.fetched else { return false }
        let path = { (name: String) in strdup(dir.appendingPathComponent(name).path) }
        let strings = [path("model.onnx"), path("voices.bin"), path("tokens.txt"), path("espeak-ng-data"), path(accent == "us" ? "lexicon-us-en.txt" : "lexicon-gb-en.txt"), strdup("cpu")]
        defer { strings.forEach { Foundation.free($0) } }
        var config = SherpaOnnxOfflineTtsConfig()
        config.model.kokoro.model = UnsafePointer(strings[0])
        config.model.kokoro.voices = UnsafePointer(strings[1])
        config.model.kokoro.tokens = UnsafePointer(strings[2])
        config.model.kokoro.data_dir = UnsafePointer(strings[3])
        config.model.kokoro.lexicon = UnsafePointer(strings[4])
        config.model.kokoro.length_scale = 1
        config.model.num_threads = Int32(threads)
        config.model.provider = UnsafePointer(strings[5])
        config.model.debug = 0
        config.max_num_sentences = 1
        tts = SherpaOnnxCreateOfflineTts(&config)
        guard tts != nil else { return false }
        loadedAccent = accent
        loadedThreads = threads
        return true
    }

    private func generate(_ text: String, sid: Int32, speed: Double, tight: Bool) -> Sound? {
        guard let tts, !text.isEmpty else { return nil }
        let started = Date()
        guard let audio = SherpaOnnxOfflineTtsGenerate(tts, text, sid, Float(speed > 0 ? speed : 1)) else { return nil }
        defer { SherpaOnnxDestroyOfflineTtsGeneratedAudio(audio) }
        let count = Int(audio.pointee.n)
        let rate = Int(audio.pointee.sample_rate)
        guard count > 0, rate > 0, let samples = audio.pointee.samples else { return nil }
        let all = UnsafeBufferPointer(start: samples, count: count)
        let (from, to) = Self.trimmed(all, rate: rate, tight: tight)
        let wav = Self.wav(all[from..<to], rate: rate)
        return Sound(wav: wav, seconds: Double(to - from) / Double(rate), tookMs: Date().timeIntervalSince(started) * 1000)
    }

    /** The samples without the quiet before them, and, `tight`, without most of the quiet after (voices.js trimmed). */
    static func trimmed(_ samples: UnsafeBufferPointer<Float>, rate: Int, tight: Bool) -> (Int, Int) {
        var from = 0
        while from < samples.count && abs(samples[from]) < QUIET { from += 1 }
        if from == samples.count { return (0, samples.count) }
        from = max(0, from - Int((LEAD_S * Double(rate)).rounded()))
        var to = samples.count
        if tight {
            while to > from && abs(samples[to - 1]) < QUIET { to -= 1 }
            to = min(samples.count, to + Int((TIGHT_TAIL_S * Double(rate)).rounded()))
        }
        return (from, to)
    }

    /** 16-bit mono WAV (voices.js wav). */
    static func wav(_ samples: Slice<UnsafeBufferPointer<Float>>, rate: Int) -> Data {
        var data = Data(capacity: 44 + samples.count * 2)
        func u32(_ value: Int) { var v = UInt32(value).littleEndian; data.append(Data(bytes: &v, count: 4)) }
        func u16(_ value: Int) { var v = UInt16(value).littleEndian; data.append(Data(bytes: &v, count: 2)) }
        data.append(contentsOf: Array("RIFF".utf8)); u32(36 + samples.count * 2)
        data.append(contentsOf: Array("WAVEfmt ".utf8)); u32(16); u16(1); u16(1); u32(rate); u32(rate * 2); u16(2); u16(16)
        data.append(contentsOf: Array("data".utf8)); u32(samples.count * 2)
        var pcm = [Int16](repeating: 0, count: samples.count)
        for (index, sample) in samples.enumerated() { pcm[index] = Int16((max(-1, min(1, sample)) * 32767).rounded()) }
        pcm.withUnsafeBytes { data.append(contentsOf: $0) }
        return data
    }
}

/** His voice's archive: checked, then only what's needed unpacked from it (bzip2, then tar, as it's read). */
enum VoiceArchive {
    struct Problem: LocalizedError {
        let errorDescription: String?
        init(_ words: String) { errorDescription = words }
    }

    static func check(_ file: URL, size: Int64, sha256: String) throws {
        let handle = try FileHandle(forReadingFrom: file)
        defer { try? handle.close() }
        var hash = SHA256()
        var total: Int64 = 0
        while let chunk = try handle.read(upToCount: 4 << 20), !chunk.isEmpty {
            hash.update(data: chunk)
            total += Int64(chunk.count)
        }
        guard total == size else { throw Problem("it was \(total) bytes, not \(size)") }
        let got = hash.finalize().map { String(format: "%02x", $0) }.joined()
        guard got == sha256 else { throw Problem("it isn’t the voice it should be (its SHA-256 differs)") }
    }

    /** What's kept of the archive's folder: the model, its voices and tokens, the English lists, espeak-ng-data. */
    static func wanted(_ inside: String) -> Bool {
        ["model.onnx", "voices.bin", "tokens.txt", "lexicon-gb-en.txt", "lexicon-us-en.txt", "LICENSE"].contains(inside) || inside.hasPrefix("espeak-ng-data/")
    }

    /** Unpacked beside where it goes, and moved there whole: a half-unpacked voice is never taken for one that's here. */
    static func unpack(_ file: URL, into home: URL, folder: String) throws {
        let fm = FileManager.default
        let part = home.appendingPathComponent("\(folder).part", isDirectory: true)
        try? fm.removeItem(at: part)
        try fm.createDirectory(at: part, withIntermediateDirectories: true)
        let reader = try Bzip2Reader(file)
        defer { reader.close() }
        var longName: String?
        while true {
            let header = try reader.read(512)
            if header.count < 512 || header.allSatisfy({ $0 == 0 }) { break }
            let size = Int(octal(header[124..<136]))
            let kind = header[156]
            var name = longName ?? (string(header[345..<500]).isEmpty ? string(header[0..<100]) : "\(string(header[345..<500]))/\(string(header[0..<100]))")
            longName = nil
            let padded = (size + 511) / 512 * 512
            if kind == UInt8(ascii: "L") {
                longName = string(try reader.read(padded)[0..<size])
                continue
            }
            if name.hasPrefix("./") { name.removeFirst(2) }
            let prefix = "\(folder)/"
            let inside = name.hasPrefix(prefix) ? String(name.dropFirst(prefix.count)) : ""
            let isFile = kind == 0 || kind == UInt8(ascii: "0")
            guard isFile, !inside.isEmpty, wanted(inside), !inside.split(separator: "/").contains("..") else {
                try reader.skip(padded)
                continue
            }
            let target = part.appendingPathComponent(inside)
            try fm.createDirectory(at: target.deletingLastPathComponent(), withIntermediateDirectories: true)
            fm.createFile(atPath: target.path, contents: nil)
            let out = try FileHandle(forWritingTo: target)
            var left = size
            while left > 0 {
                let chunk = try reader.read(min(left, 1 << 20))
                if chunk.isEmpty { throw Problem("it ended part-way through \(inside)") }
                try out.write(contentsOf: chunk)
                left -= chunk.count
            }
            try out.close()
            try reader.skip(padded - size)
        }
        let done = home.appendingPathComponent(folder, isDirectory: true)
        guard fm.fileExists(atPath: part.appendingPathComponent("model.onnx").path) else { throw Problem("it had no model in it") }
        try? fm.removeItem(at: done)
        try fm.moveItem(at: part, to: done)
    }

    private static func string(_ bytes: Data) -> String {
        let end = bytes.firstIndex(of: 0) ?? bytes.endIndex
        return String(decoding: bytes[bytes.startIndex..<end], as: UTF8.self)
    }

    private static func octal(_ bytes: Data) -> Int64 {
        var value: Int64 = 0
        for byte in bytes where byte >= UInt8(ascii: "0") && byte <= UInt8(ascii: "7") { value = value * 8 + Int64(byte - UInt8(ascii: "0")) }
        return value
    }
}

/** A .bz2 read as it's decompressed, one stream after another (pbzip2 writes several). */
final class Bzip2Reader {
    private let file: UnsafeMutablePointer<FILE>
    private var bz: UnsafeMutableRawPointer?
    private var buffer = Data()
    private var ended = false

    init(_ url: URL) throws {
        guard let file = fopen(url.path, "rb") else { throw VoiceArchive.Problem("it couldn’t be opened") }
        self.file = file
        try open(unused: nil)
    }

    private func open(unused: Data?) throws {
        var error: Int32 = 0
        if let unused, !unused.isEmpty {
            bz = unused.withUnsafeBytes { BZ2_bzReadOpen(&error, file, 0, 0, UnsafeMutableRawPointer(mutating: $0.baseAddress), Int32(unused.count)) }
        } else {
            bz = BZ2_bzReadOpen(&error, file, 0, 0, nil, 0)
        }
        guard error == BZ_OK, bz != nil else { throw VoiceArchive.Problem("it isn’t bzip2 (\(error))") }
    }

    /** Up to `count` bytes, fewer only at the end. */
    func read(_ count: Int) throws -> Data {
        while buffer.count < count && !ended { try fill() }
        let taken = buffer.prefix(count)
        buffer.removeFirst(taken.count)
        return Data(taken)
    }

    func skip(_ count: Int) throws {
        var left = count
        while left > 0 {
            let chunk = try read(min(left, 1 << 20))
            if chunk.isEmpty { return }
            left -= chunk.count
        }
    }

    private func fill() throws {
        var error: Int32 = 0
        var chunk = [UInt8](repeating: 0, count: 1 << 20)
        let got = BZ2_bzRead(&error, bz, &chunk, Int32(chunk.count))
        if got > 0 { buffer.append(contentsOf: chunk[0..<Int(got)]) }
        if error == BZ_STREAM_END {
            // Another stream may follow: what was read past this one's end starts it.
            var unusedPointer: UnsafeMutableRawPointer?
            var unusedCount: Int32 = 0
            BZ2_bzReadGetUnused(&error, bz, &unusedPointer, &unusedCount)
            let unused = unusedPointer.map { Data(bytes: $0, count: Int(unusedCount)) } ?? Data()
            BZ2_bzReadClose(&error, bz)
            bz = nil
            if unused.isEmpty && feof(file) != 0 {
                ended = true
                return
            }
            if unused.isEmpty {
                // Nothing left over, but more of the file: is it another stream, or only the end?
                let next = fgetc(file)
                if next == EOF { ended = true; return }
                ungetc(next, file)
            }
            try open(unused: unused)
        } else if error != BZ_OK {
            throw VoiceArchive.Problem("it couldn’t be decompressed (\(error))")
        }
    }

    func close() {
        var error: Int32 = 0
        if let bz { BZ2_bzReadClose(&error, bz) }
        bz = nil
        fclose(file)
    }
}
