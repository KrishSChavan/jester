import AVFoundation
import Foundation
import Speech

/*
 * The phone's mic during a task (the user's choice, 2026-12-20): kept on, so the app keeps running while the helper
 * works other apps (the `audio` background mode), and so "stop" can be said at any time.
 *
 * It hears on this phone only (on-device SFSpeechRecognizer, never Apple's servers), and only these: "stop" or
 * "cancel" (a countdown cancelled, else the task stopped), "no" during a countdown (cancelled), and "yes" or "no" as
 * the answer to a question the task asked through this phone. Each must be said on its own, or with "Jester",
 * "please", "okay" and the like around it: "don't stop" is nothing. While an open question waits (PhoneTask sets
 * `wantsWords`, for 30 seconds after its line) the whole of what's said is handed over too, as its answer. What's
 * taken, and what's sent, is Hearing.swift's to say. Nothing else heard leaves the ear, or is kept.
 *
 * Started with the app in front (iOS doesn't let an app start the mic from the background), and kept going until the
 * task's over. Its own speech (TaskVoice: "Tapping Send in 3 seconds. Say stop to cancel.") isn't listened to: the
 * ear is deaf while it plays and a moment after, and starts a fresh transcript then (what the old one heard after is
 * dropped too). A countdown's 3 seconds begin only once it's listening again (`hearing`).
 *
 * His page's mic (WebKit's) is muted for as long as this has the mic (Browser.swift taskHoldsMic), so the two never
 * capture at once and his page never hears the "stop" meant for the task; it's unmuted when the task ends.
 *
 * The audio session: play-and-record, mixed with other apps' sound (so the music or video the helper opens isn't
 * interrupted, and doesn't interrupt this), out of the speaker. Set back as it was once the task is over. Without the
 * mic (not allowed) the session is still set, for the task's voice, but nothing keeps the app awake in the background.
 */
@MainActor
final class TaskEar {
    typealias Word = TaskWord

    /** Something heard (on main): a word on its own, or, while an open question waits, all that was said. */
    var onHeard: ((Utterance) -> Void)?
    /** Whether the mic is running: what keeps the app awake in the background. */
    private(set) var listening = false
    /**
     * An open question waits: the whole of what's said is handed over, judged once it's over, so "stop" isn't taken
     * as it starts ("Stop and Shop" is an answer) and a pause for thought doesn't end it.
     */
    private(set) var wantsWords = false
    /** A countdown under way: "no" stops it the moment it's heard, as "stop" and "cancel" do. */
    var counting = false
    /** The answers a question expects: hints for hearing them. */
    private var hints: [String] = []

    private let engine = AVAudioEngine()
    private let feed = Feed()
    private var recognizer: SFSpeechRecognizer?
    private var request: SFSpeechAudioBufferRecognitionRequest?
    private var recognition: SFSpeechRecognitionTask?
    private var started = false
    /** Stopped for good (the task's over): a start still to come does nothing. */
    private var closed = false
    private var saved: (category: AVAudioSession.Category, mode: AVAudioSession.Mode, options: AVAudioSession.CategoryOptions)?
    private var observers: [NSObjectProtocol] = []
    private var watch: Task<Void, Never>?
    /** Which transcript this is: results from one let go come late, and are dropped. */
    private var turn = 0
    private var heardText = ""
    private var heardAt = Date()
    /** When what's heard in this transcript began. */
    private var began = Date()
    private var requestAt = Date()
    private var retryAt = Date.distantPast
    /** Its own voice playing (TaskVoice), and until when it's still not listened to after. */
    private var speaking = 0
    private var deafUntil = Date.distantPast
    private var freshAfterDeaf = false

    /** Quiet this long after words, and a yes or no is taken as said. */
    private static let utteranceEnd: TimeInterval = 0.9
    /** And an open question's answer. */
    private static let answerEnd: TimeInterval = 1.4
    /** A transcript is let go and a fresh one begun this often. */
    private static let longest: TimeInterval = 50
    /** Not listened to this long after its own voice. */
    static let deafAfter: TimeInterval = 0.8

    // MARK: Starting and stopping

    /** Started with the app in front: the session set, the mic running, hearing begun. False when the mic isn't. */
    @discardableResult
    func start() async -> Bool {
        guard !started, !closed else { return listening }
        started = true
        let mic = await Self.micAllowed()
        let speech = await Self.speechAllowed()
        guard started, !closed else { return false }
        takeSession()
        guard mic else {
            NSLog("phone task: no mic for the task (not allowed): the app may be suspended in the background")
            return false
        }
        if speech, let found = Self.onDevice() {
            recognizer = found
        } else {
            NSLog("phone task: no on-device hearing for the task (%@): Stop works from the lock screen only", speech ? "unavailable" : "not allowed")
        }
        guard startEngine() else { return false }
        listen()
        observe()
        watch = Task { [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(nanoseconds: 250_000_000)
                guard let self, self.started else { return }
                self.tick()
            }
        }
        return true
    }

    /** All let go: the mic, hearing, and the session as it was. */
    func stop() {
        closed = true
        guard started else { return }
        started = false
        watch?.cancel()
        watch = nil
        for observer in observers { NotificationCenter.default.removeObserver(observer) }
        observers = []
        endRecognition()
        if listening {
            engine.stop()
            engine.inputNode.removeTap(onBus: 0)
            listening = false
        }
        recognizer = nil
        giveBackSession()
    }

    /** Its own voice starting (true) or done (false): not listened to meanwhile, and a moment after. */
    func deaf(_ on: Bool) {
        if on {
            speaking += 1
        } else {
            speaking = max(0, speaking - 1)
            deafUntil = Date().addingTimeInterval(Self.deafAfter)
        }
        freshAfterDeaf = true
    }

    private var isDeaf: Bool { speaking > 0 || Date() < deafUntil }

    /** What's wanted now: an open question's answer, with its expected answers as hints, or (false) words only. */
    func expect(words: Bool, hints: [String]) {
        wantsWords = words
        self.hints = Array(hints.prefix(4))
    }

    /** Whether it's hearing the user now: the mic and hearing running, its own voice over, a fresh transcript begun. */
    private var hearsNow: Bool { started && listening && recognizer != nil && recognition != nil && !isDeaf && !freshAfterDeaf }

    /**
     * Whether it's hearing the user, waiting up to `seconds` for its own voice's deaf tail to pass and a fresh transcript
     * to begin. False at once when it can't hear at all (no mic, or no hearing on this phone).
     */
    func hearing(within seconds: TimeInterval) async -> Bool {
        let until = Date().addingTimeInterval(seconds)
        while !hearsNow {
            guard started, listening, recognizer != nil, Date() < until, !Task.isCancelled else { return false }
            freshen()
            if hearsNow { break }
            try? await Task.sleep(nanoseconds: 50_000_000)
        }
        return true
    }

    // MARK: The session

    private func takeSession() {
        let session = AVAudioSession.sharedInstance()
        if saved == nil { saved = (session.category, session.mode, session.categoryOptions) }
        do {
            try session.setCategory(.playAndRecord, mode: .default, options: [.mixWithOthers, .defaultToSpeaker, .allowBluetoothA2DP])
            try session.setActive(true)
        } catch {
            NSLog("phone task: the audio session couldn't be set (%d)", (error as NSError).code)
        }
    }

    private func giveBackSession() {
        guard let saved else { return }
        self.saved = nil
        let session = AVAudioSession.sharedInstance()
        try? session.setActive(false, options: .notifyOthersOnDeactivation)
        try? session.setCategory(saved.category, mode: saved.mode, options: saved.options)
    }

    // MARK: The mic

    private func startEngine() -> Bool {
        let input = engine.inputNode
        let format = input.outputFormat(forBus: 0)
        guard format.sampleRate > 0, format.channelCount > 0 else {
            NSLog("phone task: the mic has no input now")
            return false
        }
        input.removeTap(onBus: 0)
        input.installTap(onBus: 0, bufferSize: 1024, format: format, block: Self.tap(feed))
        engine.prepare()
        do {
            try engine.start()
            listening = true
            return true
        } catch {
            input.removeTap(onBus: 0)
            listening = false
            NSLog("phone task: the mic couldn't start (%d)", (error as NSError).code)
            return false
        }
    }

    /** The engine again after iOS stopped it (a call, a route or category change, his page's audio). */
    private func restartEngine(_ why: String) {
        guard started else { return }
        if engine.isRunning { engine.stop() }
        takeSession()
        if startEngine() {
            NSLog("phone task: the mic restarted after %@", why)
            listen()
        } else {
            NSLog("phone task: the mic couldn't restart after %@", why)
        }
    }

    private func observe() {
        let center = NotificationCenter.default
        observers.append(center.addObserver(forName: AVAudioSession.interruptionNotification, object: nil, queue: .main) { [weak self] note in
            let ended = (note.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt) == AVAudioSession.InterruptionType.ended.rawValue
            MainActor.assumeIsolated {
                if ended { self?.restartEngine("an interruption") }
            }
        })
        observers.append(center.addObserver(forName: .AVAudioEngineConfigurationChange, object: engine, queue: .main) { [weak self] _ in
            MainActor.assumeIsolated { self?.restartEngine("a configuration change") }
        })
        observers.append(center.addObserver(forName: AVAudioSession.mediaServicesWereResetNotification, object: nil, queue: .main) { [weak self] _ in
            MainActor.assumeIsolated { self?.restartEngine("a media reset") }
        })
        observers.append(center.addObserver(forName: AVAudioSession.routeChangeNotification, object: nil, queue: .main) { [weak self] note in
            let reason = (note.userInfo?[AVAudioSessionRouteChangeReasonKey] as? UInt) ?? 0
            MainActor.assumeIsolated {
                // Someone else (his page's WebKit) set the category: this task's is put back.
                guard reason == AVAudioSession.RouteChangeReason.categoryChange.rawValue,
                      AVAudioSession.sharedInstance().category != .playAndRecord else { return }
                self?.restartEngine("a category change")
            }
        })
    }

    // MARK: Hearing

    /** A fresh transcript, fed from the mic from now on. */
    private func listen() {
        endRecognition()
        guard let recognizer, listening else { return }
        guard recognizer.isAvailable else {
            retryAt = Date().addingTimeInterval(5)
            return
        }
        let request = SFSpeechAudioBufferRecognitionRequest()
        request.requiresOnDeviceRecognition = true
        request.shouldReportPartialResults = true
        request.taskHint = wantsWords ? .dictation : .confirmation
        request.contextualStrings = ["stop", "cancel", "yes", "no"] + hints
        request.addsPunctuation = false
        turn += 1
        let mine = turn
        heardText = ""
        heardAt = Date()
        requestAt = Date()
        self.request = request
        feed.set(request)
        recognition = recognizer.recognitionTask(with: request) { [weak self] result, error in
            let text = result?.bestTranscription.formattedString ?? ""
            let final = (result?.isFinal ?? false) || error != nil
            Task { @MainActor in self?.got(text, final: final, turn: mine) }
        }
    }

    private func endRecognition() {
        feed.set(nil)
        request?.endAudio()
        recognition?.cancel()
        recognition = nil
        request = nil
    }

    private func got(_ text: String, final: Bool, turn mine: Int) {
        guard mine == turn, started else { return }
        // Its own voice, or what this transcript heard while it played (a fresh one's due): never listened to.
        if isDeaf || freshAfterDeaf { return }
        if !text.isEmpty, text != heardText {
            if heardText.isEmpty { began = Date() }
            heardText = text
            heardAt = Date()
            // "stop" and "cancel" (and "no" in a countdown) at once, as they're heard: a countdown is only 3 seconds.
            // Not while an open question's answer is heard: that's judged whole.
            if !wantsWords, let word = TaskWord.heard(in: text, only: counting ? [.stop, .cancel, .no] : [.stop, .cancel]) {
                return fire(word)
            }
        }
        if final {
            if !heardText.isEmpty { return utteranceOver() }
            // One that ends as it starts (hearing unavailable now) is tried again in a while, not at once.
            let quick = Date().timeIntervalSince(requestAt) < 1
            endRecognition()
            if quick { retryAt = Date().addingTimeInterval(5) } else { listen() }
        }
    }

    /** Its own voice over: what the transcript holds is that, so it's begun again. */
    private func freshen() {
        guard freshAfterDeaf, !isDeaf, listening, recognizer != nil else { return }
        freshAfterDeaf = false
        listen()
    }

    /** Four times a second: a yes or no once he's stopped talking, a fresh transcript when it's due. */
    private func tick() {
        if listening, !engine.isRunning {
            restartEngine("the engine stopping")
            return
        }
        guard recognizer != nil, listening else { return }
        if isDeaf { return }
        if freshAfterDeaf { return freshen() }
        if !heardText.isEmpty, Date().timeIntervalSince(heardAt) >= (wantsWords ? Self.answerEnd : Self.utteranceEnd) {
            return utteranceOver()
        }
        if recognition == nil {
            if Date() >= retryAt { listen() }
        } else if Date().timeIntervalSince(requestAt) >= Self.longest {
            listen()
        }
    }

    /** A word heard as it's said: handed over at once, and a fresh transcript begun. */
    private func fire(_ word: TaskWord) {
        let at = began
        listen()
        onHeard?(Utterance(word: word, text: "", began: at))
    }

    /** Quiet after words: what was said handed over if it's a word, or, while an open question waits, whatever it was. */
    private func utteranceOver() {
        let text = heardText
        let at = began
        listen()
        let word = TaskWord.heard(in: text)
        guard word != nil || wantsWords else { return }
        onHeard?(Utterance(word: word, text: wantsWords ? String(text.prefix(1000)) : "", began: at))
    }

    /** The mic's sound handed to whichever transcript is current, on the audio thread. */
    private nonisolated static func tap(_ feed: Feed) -> AVAudioNodeTapBlock {
        { buffer, _ in feed.append(buffer) }
    }

    /** A recognizer that hears on this phone itself: in the phone's language if it can, else American English. */
    private static func onDevice() -> SFSpeechRecognizer? {
        for locale in [Locale.current, Locale(identifier: "en-US")] {
            if let recognizer = SFSpeechRecognizer(locale: locale), recognizer.supportsOnDeviceRecognition { return recognizer }
        }
        return nil
    }

    private nonisolated static func speechAllowed() async -> Bool {
        switch SFSpeechRecognizer.authorizationStatus() {
        case .authorized:
            return true
        case .notDetermined:
            return await withCheckedContinuation { (answer: CheckedContinuation<Bool, Never>) in
                SFSpeechRecognizer.requestAuthorization { status in answer.resume(returning: status == .authorized) }
            }
        default:
            return false
        }
    }

    private nonisolated static func micAllowed() async -> Bool {
        switch AVAudioApplication.shared.recordPermission {
        case .granted: return true
        case .undetermined: return await AVAudioApplication.requestRecordPermission()
        default: return false
        }
    }
}

/** The transcript the mic feeds now, swapped on main and read on the audio thread. */
private final class Feed: @unchecked Sendable {
    private let lock = NSLock()
    private var request: SFSpeechAudioBufferRecognitionRequest?

    func set(_ request: SFSpeechAudioBufferRecognitionRequest?) {
        lock.withLock { self.request = request }
    }

    func append(_ buffer: AVAudioPCMBuffer) {
        lock.withLock { request }?.append(buffer)
    }
}
