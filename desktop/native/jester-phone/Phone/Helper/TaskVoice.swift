import AVFoundation
import Foundation

/*
 * What a task says on the phone: his server's `say`, the countdown's warning, and the last words as it ends. In his
 * voice made on this phone (VoiceMaker, Kokoro) when it's here and quick enough, else in iOS's own British voice. One
 * line at a time, in order, in the task's audio session (TaskEar's, which it leaves as it is). The ear is deaf while
 * a line plays, so nothing said here is taken for the user's "stop". A question's line says when it's over, so its
 * answer is listened for only after it (PhoneTask, Hearing.swift).
 */
@MainActor
final class TaskVoice: NSObject, AVAudioPlayerDelegate, AVSpeechSynthesizerDelegate {
    weak var ear: TaskEar?

    private let synthesizer = AVSpeechSynthesizer()
    private var player: AVAudioPlayer?
    private var queue: [Line] = []
    private var current: Line?

    private final class Line {
        let text: String
        var started = false
        var finished = false
        var startWaiters: [CheckedContinuation<Void, Never>] = []
        var finishWaiters: [CheckedContinuation<Void, Never>] = []
        var playing: ObjectIdentifier?
        var guardTimer: Task<Void, Never>?
        /** Told once it's over, with the ear listening again: true when it was said through, false when cut or dropped. */
        var over: ((Bool) -> Void)?

        init(text: String) {
            self.text = text
        }
    }

    override init() {
        super.init()
        synthesizer.delegate = self
    }

    /**
     * Said, after whatever's being said: returns once it's begun (or couldn't), within `seconds`. `then`: told once it's
     * over (on main, the ear's deaf tail just begun), true when it was said through, false when it was cut or dropped.
     */
    func say(_ text: String, within seconds: TimeInterval = 4, then over: ((Bool) -> Void)? = nil) async {
        guard let line = enqueue(text) else {
            over?(false)
            return
        }
        line.over = over
        await wait(line, finished: false, within: seconds)
    }

    /** Said, after whatever's being said: returns once it's over (or couldn't be said), within `seconds`. */
    func sayAndWait(_ text: String, within seconds: TimeInterval = 20) async {
        guard let line = enqueue(text) else { return }
        await wait(line, finished: true, within: seconds)
    }

    /** Quiet now: what's playing stopped, and what's waiting dropped. */
    func stop() {
        let all = queue + (current.map { [$0] } ?? [])
        queue = []
        player?.stop()
        player = nil
        if synthesizer.isSpeaking { synthesizer.stopSpeaking(at: .immediate) }
        for line in all { done(line, said: false) }
    }

    /** Whatever's being said, and waiting to be, let finish for up to `seconds`; then quiet. */
    func quiet(within seconds: TimeInterval) async {
        if let last = queue.last ?? current { await wait(last, finished: true, within: seconds) }
        stop()
    }

    // MARK: The queue

    private func enqueue(_ text: String) -> Line? {
        let words = String(text.trimmingCharacters(in: .whitespacesAndNewlines).prefix(600))
        guard !words.isEmpty else { return nil }
        let line = Line(text: words)
        queue.append(line)
        next()
        return line
    }

    private func wait(_ line: Line, finished: Bool, within seconds: TimeInterval) async {
        if finished ? line.finished : (line.started || line.finished) { return }
        let timer = Task { [weak self] in
            try? await Task.sleep(nanoseconds: UInt64(max(0.1, seconds) * 1_000_000_000))
            guard !Task.isCancelled else { return }
            self?.release(line)
        }
        await withCheckedContinuation { (waiting: CheckedContinuation<Void, Never>) in
            if finished { line.finishWaiters.append(waiting) } else { line.startWaiters.append(waiting) }
        }
        timer.cancel()
    }

    /** Whoever waits on it no longer does (their time's up); it plays on. */
    private func release(_ line: Line) {
        let waiting = line.startWaiters + line.finishWaiters
        line.startWaiters = []
        line.finishWaiters = []
        for waiter in waiting { waiter.resume() }
    }

    private func next() {
        guard current == nil, !queue.isEmpty else { return }
        let line = queue.removeFirst()
        current = line
        ear?.deaf(true)
        // Whatever happens to its sound, it's over by this long after: a lost delegate call can't hold the queue.
        let longest = Double(line.text.count) * 0.12 + 6
        line.guardTimer = Task { [weak self, weak line] in
            try? await Task.sleep(nanoseconds: UInt64(longest * 1_000_000_000))
            guard !Task.isCancelled, let line else { return }
            self?.done(line)
        }
        guard VoiceMaker.shared.ready else { return plainly(line) }
        VoiceMaker.shared.make(text: line.text, voice: OfflineVoice.voiceName, tight: false, speed: 1) { [weak self] made in
            guard let self, self.current === line, !line.finished else { return }
            if let bytes = made?["bytes"] as? String, let wav = Data(base64Encoded: bytes), self.play(wav, line) { return }
            self.plainly(line)
        }
    }

    private func play(_ wav: Data, _ line: Line) -> Bool {
        guard let player = try? AVAudioPlayer(data: wav) else { return false }
        player.delegate = self
        self.player = player
        line.playing = ObjectIdentifier(player)
        guard player.play() else {
            self.player = nil
            return false
        }
        begun(line)
        return true
    }

    private func plainly(_ line: Line) {
        let utterance = AVSpeechUtterance(string: line.text)
        utterance.voice = AVSpeechSynthesisVoice(language: "en-GB")
        line.playing = ObjectIdentifier(utterance)
        synthesizer.speak(utterance)
        begun(line)
    }

    private func begun(_ line: Line) {
        line.started = true
        let waiting = line.startWaiters
        line.startWaiters = []
        for waiter in waiting { waiter.resume() }
    }

    /** Over: played to its end (or its guard ran out: taken as said), or `said: false`, cut or dropped. */
    private func done(_ line: Line, said: Bool = true) {
        guard !line.finished else { return }
        line.finished = true
        line.started = true
        line.guardTimer?.cancel()
        release(line)
        let over = line.over
        line.over = nil
        if current === line {
            current = nil
            player = nil
            ear?.deaf(false)
            over?(said)
            next()
        } else {
            queue.removeAll { $0 === line }
            over?(false)
        }
    }

    private func ended(_ id: ObjectIdentifier) {
        guard let line = current, line.playing == id else { return }
        done(line)
    }

    nonisolated func audioPlayerDidFinishPlaying(_ player: AVAudioPlayer, successfully flag: Bool) {
        let id = ObjectIdentifier(player)
        Task { @MainActor [weak self] in self?.ended(id) }
    }

    nonisolated func audioPlayerDecodeErrorDidOccur(_ player: AVAudioPlayer, error: Error?) {
        let id = ObjectIdentifier(player)
        Task { @MainActor [weak self] in self?.ended(id) }
    }

    nonisolated func speechSynthesizer(_ synthesizer: AVSpeechSynthesizer, didFinish utterance: AVSpeechUtterance) {
        let id = ObjectIdentifier(utterance)
        Task { @MainActor [weak self] in self?.ended(id) }
    }

    nonisolated func speechSynthesizer(_ synthesizer: AVSpeechSynthesizer, didCancel utterance: AVSpeechUtterance) {
        let id = ObjectIdentifier(utterance)
        Task { @MainActor [weak self] in self?.ended(id) }
    }
}
