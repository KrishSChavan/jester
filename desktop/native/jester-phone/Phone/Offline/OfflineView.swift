import AVFoundation
import Speech
import SwiftUI

/*
 * "Talk to Jester here" (the user, 2026-12-18): with his server out of reach his page can't hear or answer, but this
 * phone still holds his scripts, sealed by his Mac, and runs them itself. This screen is the app's own, not his page's:
 * a box to type in, a mic that hears on the phone itself, and each script's controls to tap, all through OfflineJester.
 * What comes back is shown, and said in his voice when the phone has it (VoiceMaker), else in iOS's.
 *
 * Hearing stays on the phone (requiresOnDeviceRecognition): with no server there may be no network either, and his
 * words aren't sent anywhere to be heard. A phone that can't hear on its own says so, and the box is still there.
 *
 * Speech Recognition and the mic are asked for when the mic is first tapped, not before. The audio session is set for
 * hearing, then for speaking, and put back as it was after (OfflineAudio), as his page left it.
 */
struct OfflineView: View {
    let close: () -> Void
    let retry: () -> Void

    @StateObject private var ear = OfflineEar()
    @StateObject private var voice = OfflineVoice()
    @State private var typed = ""
    @State private var shown = ""
    @State private var working = false
    @State private var blocks: [OfflineBlock] = []
    @FocusState private var typing: Bool

    var body: some View {
        ZStack {
            Look.ink.ignoresSafeArea()
            ScrollView {
                VStack(alignment: .leading, spacing: 16) {
                    header
                    answer
                    box
                    if !ear.note.isEmpty {
                        Text(ear.note).font(.footnote).foregroundStyle(.secondary)
                    }
                    if blocks.isEmpty {
                        Text(OfflineJester.noScripts)
                            .font(.subheadline)
                            .foregroundStyle(.secondary)
                            .padding(16)
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .background(RoundedRectangle(cornerRadius: 20, style: .continuous).fill(Color(white: 0.11)))
                    } else {
                        ForEach(blocks) { block in
                            BlockCard(block: block, busy: working,
                                      run: { item, level in perform { await OfflineJester.shared.run(item.control, value: level, locked: false) } },
                                      choose: { item, choice in perform { await OfflineJester.shared.run(item.control, choice: choice.value, locked: false) } })
                        }
                    }
                    Button(action: tryAgain) {
                        Text("Try his server again").frame(maxWidth: .infinity)
                    }
                    .buttonStyle(.borderedProminent)
                    .foregroundStyle(.black)
                    .padding(.top, 4)
                }
                .padding(20)
                .frame(maxWidth: 560)
                .frame(maxWidth: .infinity)
            }
            .scrollDismissesKeyboard(.interactively)
        }
        .tint(Look.lilac)
        .preferredColorScheme(.dark)
        .onAppear {
            blocks = OfflineJester.shared.screen()
            // His voice loaded now, if it's here, so the first answer isn't the one that waits for it.
            VoiceMaker.shared.warm(voice: OfflineVoice.voiceName)
        }
        .onDisappear {
            ear.stop()
            voice.close()
        }
        .onChange(of: ear.heard) { _, heard in
            if ear.listening { typed = heard }
        }
    }

    private var header: some View {
        HStack(alignment: .firstTextBaseline, spacing: 12) {
            VStack(alignment: .leading, spacing: 6) {
                Text("Jester on this iPhone").font(.title2.weight(.semibold))
                Text("His server can’t be reached, so this iPhone does what it can by itself: your scripts’ phrases, and their controls below.")
                    .font(.subheadline)
                    .foregroundStyle(.secondary)
            }
            Spacer(minLength: 0)
            Button("Done", action: close).buttonStyle(.bordered)
        }
    }

    private var answer: some View {
        HStack(alignment: .top, spacing: 12) {
            if working {
                ProgressView()
            }
            Text(working ? "Working on it…" : shown.isEmpty ? "Say or type one of your scripts’ phrases, as you would to Jester." : shown)
                .font(working || shown.isEmpty ? .body : .title3)
                .foregroundStyle(working || shown.isEmpty ? .secondary : .primary)
                .frame(maxWidth: .infinity, alignment: .leading)
                .textSelection(.enabled)
            if voice.speaking {
                Button(action: voice.stop) {
                    Image(systemName: "speaker.slash.fill")
                }
                .accessibilityLabel("Stop speaking")
            }
        }
        .padding(16)
        .background(RoundedRectangle(cornerRadius: 20, style: .continuous).fill(Color(white: 0.11)))
    }

    private var box: some View {
        HStack(spacing: 10) {
            TextField(ear.listening ? "Listening…" : "Type to Jester", text: $typed)
                .focused($typing)
                .submitLabel(.send)
                .onSubmit { send(typed) }
                .padding(12)
                .background(RoundedRectangle(cornerRadius: 12, style: .continuous).fill(Color.white.opacity(0.08)))
                .disabled(ear.listening)
            if !ear.listening, !typed.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                Button { send(typed) } label: {
                    Image(systemName: "arrow.up.circle.fill").font(.title)
                }
                .accessibilityLabel("Send")
                .disabled(working)
            }
            Button(action: listen) {
                Image(systemName: ear.listening ? "stop.fill" : "mic.fill")
                    .font(.title3)
                    .foregroundStyle(.black)
                    .frame(width: 48, height: 48)
                    .background(Circle().fill(Look.lilac))
            }
            .accessibilityLabel(ear.listening ? "Stop listening" : "Talk")
            .disabled(working)
        }
    }

    private func send(_ words: String) {
        let text = words.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty, !working else { return }
        typed = ""
        perform { await OfflineJester.shared.handle(text, locked: false) }
    }

    /** The mic: listening, or (tapped again) done listening, and what was heard sent. */
    private func listen() {
        voice.stop()
        typing = false
        ear.toggle { heard in send(heard) }
    }

    /** One thing at a time: run, then shown and said. */
    private func perform(_ work: @escaping () async -> OfflineAnswer) {
        guard !working else { return }
        working = true
        typing = false
        voice.stop()
        // This screen's own voice, held here: closed before the answer comes, it says nothing.
        let voice = self.voice
        Task {
            let answer = await work()
            working = false
            shown = answer.said
            voice.say(answer.said)
        }
    }

    private func tryAgain() {
        ear.stop()
        voice.close()
        close()
        retry()
    }
}

/** One script's controls: its buttons and menus of choices, then its sliders, each with Set. */
private struct BlockCard: View {
    let block: OfflineBlock
    let busy: Bool
    let run: (OfflineItem, Double?) -> Void
    let choose: (OfflineItem, OfflineChoice) -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text(block.name).font(.headline)
            let taps = block.items.filter { $0.control.kind != "slider" }
            if !taps.isEmpty {
                LazyVGrid(columns: [GridItem(.adaptive(minimum: 130), spacing: 8)], alignment: .leading, spacing: 8) {
                    ForEach(taps) { item in
                        if item.control.kind == "choices" {
                            Menu {
                                ForEach(item.choices) { choice in
                                    Button(choice.label) { choose(item, choice) }
                                }
                            } label: {
                                Label(item.title, systemImage: "chevron.up.chevron.down").frame(maxWidth: .infinity)
                            }
                            .menuStyle(.button)
                            .buttonStyle(.bordered)
                        } else {
                            Button { run(item, nil) } label: {
                                Text(item.title).frame(maxWidth: .infinity)
                            }
                            .buttonStyle(.bordered)
                        }
                    }
                }
            }
            ForEach(block.items.filter { $0.control.kind == "slider" }) { item in
                SliderRow(item: item) { level in run(item, level) }
            }
        }
        .disabled(busy)
        .padding(16)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(RoundedRectangle(cornerRadius: 20, style: .continuous).fill(Color(white: 0.11)))
    }
}

/** A slider and its Set: nothing's run while it's dragged, only when Set is tapped. */
private struct SliderRow: View {
    let item: OfflineItem
    let set: (Double) -> Void
    @State private var level: Double?

    private var low: Double { item.control.min ?? 0 }
    private var high: Double { item.control.max ?? 100 }
    /** Where it starts: halfway, on one of its steps. */
    private var value: Double { level ?? low + ((high - low) / 2 / item.step).rounded() * item.step }

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack {
                Text(item.title)
                Spacer()
                Text(JS.string(JS.fixed6(value)).string + item.unit)
                    .monospacedDigit()
                    .foregroundStyle(.secondary)
            }
            HStack(spacing: 12) {
                Slider(value: Binding(get: { value }, set: { level = $0 }), in: low...high, step: item.step)
                    .accessibilityLabel(item.title)
                Button("Set") { set(value) }.buttonStyle(.bordered)
            }
        }
    }
}

// MARK: Hearing

/**
 * Hearing on this phone: Apple's speech recognition, on the phone only, fed from the mic. It stops by itself a moment
 * after he stops talking, after a few seconds of nothing at all, or when the mic's tapped again; what was heard is then
 * handed on, once.
 */
@MainActor
final class OfflineEar: ObservableObject {
    @Published private(set) var listening = false
    /** What's been heard so far, as it's heard. */
    @Published private(set) var heard = ""
    /** Why it isn't hearing, when that's worth saying; else "". */
    @Published private(set) var note = ""

    private let engine = AVAudioEngine()
    private var recognizer: SFSpeechRecognizer?
    private var request: SFSpeechAudioBufferRecognitionRequest?
    private var task: SFSpeechRecognitionTask?
    private var watch: Task<Void, Never>?
    private var done: ((String) -> Void)?
    private var started = Date()
    private var lastHeard = Date()
    /** Which listening this is: what comes late from an earlier one is let go. */
    private var turn = 0
    private var starting = false

    /** Quiet this long after words, and he's done. */
    private static let quietAfter: TimeInterval = 1.2
    /** Nothing at all for this long, and nobody's talking. */
    private static let nothingFor: TimeInterval = 6
    /** One sentence, and no longer than this. */
    private static let longest: TimeInterval = 15

    func toggle(done: @escaping (String) -> Void) {
        if listening {
            finish()
        } else if !starting {
            Task { await start(done: done) }
        }
    }

    private func start(done: @escaping (String) -> Void) async {
        starting = true
        defer { starting = false }
        note = ""
        // A question iOS puts up can outlast the screen: stopped meanwhile (stop()), the mic isn't started after all.
        let asked = turn
        let speech = await Self.speechAllowed()
        guard turn == asked else { return }
        guard speech else {
            note = "Jester can’t hear you here without Speech Recognition. Turn it on for Jester in Settings, or type instead."
            return
        }
        let mic = await Self.micAllowed()
        guard turn == asked else { return }
        guard mic else {
            note = "Jester can’t hear you here without the microphone. Turn it on for Jester in Settings, or type instead."
            return
        }
        guard let recognizer = Self.onDevice() else {
            note = "On-device hearing isn’t available on this iPhone, so type instead."
            return
        }
        guard recognizer.isAvailable else {
            note = "Hearing isn’t available on this iPhone right now, so type instead."
            return
        }
        guard OfflineAudio.shared.take("ear", .playAndRecord, mode: .default, options: [.defaultToSpeaker, .duckOthers]) else {
            note = "The microphone couldn’t be started, so type instead."
            return
        }
        let request = SFSpeechAudioBufferRecognitionRequest()
        request.requiresOnDeviceRecognition = true
        request.shouldReportPartialResults = true
        let input = engine.inputNode
        let format = input.outputFormat(forBus: 0)
        guard format.sampleRate > 0, format.channelCount > 0 else {
            OfflineAudio.shared.release("ear")
            note = "The microphone couldn’t be started, so type instead."
            return
        }
        input.removeTap(onBus: 0)
        input.installTap(onBus: 0, bufferSize: 1024, format: format, block: Self.feed(request))
        engine.prepare()
        do {
            try engine.start()
        } catch {
            input.removeTap(onBus: 0)
            OfflineAudio.shared.release("ear")
            note = "The microphone couldn’t be started, so type instead."
            NSLog("phone offline: the mic couldn't start: %@", error.localizedDescription)
            return
        }
        turn += 1
        let mine = turn
        self.recognizer = recognizer
        self.request = request
        self.done = done
        heard = ""
        started = Date()
        lastHeard = started
        listening = true
        task = recognizer.recognitionTask(with: request) { [weak self] result, error in
            let text = result?.bestTranscription.formattedString
            let final = result?.isFinal ?? false
            let failed = error != nil
            Task { @MainActor in self?.got(text, final: final, failed: failed, turn: mine) }
        }
        watch = Task { [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(nanoseconds: 250_000_000)
                guard let self, self.turn == mine, self.listening else { return }
                let now = Date()
                let quiet = !self.heard.isEmpty && now.timeIntervalSince(self.lastHeard) > Self.quietAfter
                let nothing = self.heard.isEmpty && now.timeIntervalSince(self.started) > Self.nothingFor
                if quiet || nothing || now.timeIntervalSince(self.started) > Self.longest {
                    self.finish()
                    return
                }
            }
        }
    }

    private func got(_ text: String?, final: Bool, failed: Bool, turn mine: Int) {
        guard turn == mine else { return }
        if let text, !text.isEmpty, text != heard {
            heard = text
            lastHeard = Date()
        }
        if final || failed {
            finish()
            deliver(mine)
        }
    }

    /** Done listening: the mic let go, and its last words waited for, a moment at most, before they're handed on. */
    func finish() {
        guard listening else { return }
        listening = false
        watch?.cancel()
        engine.stop()
        engine.inputNode.removeTap(onBus: 0)
        request?.endAudio()
        let mine = turn
        Task { [weak self] in
            try? await Task.sleep(nanoseconds: 1_000_000_000)
            self?.deliver(mine)
        }
    }

    private func deliver(_ mine: Int) {
        guard turn == mine, !listening, let done else { return }
        self.done = nil
        task?.cancel()
        task = nil
        request = nil
        recognizer = nil
        OfflineAudio.shared.release("ear")
        let text = heard.trimmingCharacters(in: .whitespacesAndNewlines)
        if text.isEmpty {
            note = "I didn’t hear anything. Tap the mic and talk, or type instead."
        } else {
            done(text)
        }
    }

    /** Let go at once, with nothing handed on: the screen went away. */
    func stop() {
        turn += 1
        done = nil
        watch?.cancel()
        if listening {
            listening = false
            engine.stop()
            engine.inputNode.removeTap(onBus: 0)
        }
        request?.endAudio()
        task?.cancel()
        task = nil
        request = nil
        recognizer = nil
        OfflineAudio.shared.release("ear")
    }

    /** A recognizer that hears on this phone itself: in the phone's own language if it can, else American English. */
    private static func onDevice() -> SFSpeechRecognizer? {
        for locale in [Locale.current, Locale(identifier: "en-US")] {
            if let recognizer = SFSpeechRecognizer(locale: locale), recognizer.supportsOnDeviceRecognition { return recognizer }
        }
        return nil
    }

    /** The mic's sound handed to the recognizer, on the audio thread: nothing of the screen's is touched there. */
    private nonisolated static func feed(_ request: SFSpeechAudioBufferRecognitionRequest) -> AVAudioNodeTapBlock {
        { buffer, _ in request.append(buffer) }
    }

    /** Speech Recognition, asked for the first time it's needed. */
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

    /** The mic: already the app's, for his page, unless it was never asked or was turned off. */
    private nonisolated static func micAllowed() async -> Bool {
        switch AVAudioApplication.shared.recordPermission {
        case .granted: return true
        case .undetermined: return await AVAudioApplication.requestRecordPermission()
        default: return false
        }
    }
}

// MARK: Speaking

/**
 * What's shown, said aloud: in his voice made on this phone (VoiceMaker, Kokoro) when it's here and quick enough, else in
 * iOS's own British voice, so something's always said. One line at a time: a new one stops the last.
 */
@MainActor
final class OfflineVoice: NSObject, ObservableObject, AVAudioPlayerDelegate, AVSpeechSynthesizerDelegate {
    /** His voice as his server names it (voice/voices.js): the default, as this phone can't ask which one he chose. */
    static let voiceName = "george"

    @Published private(set) var speaking = false
    private var player: AVAudioPlayer?
    private let synthesizer = AVSpeechSynthesizer()
    /** The player or utterance saying the line now: what ends late from one stopped is let go. */
    private var playing: ObjectIdentifier?
    private var turn = 0
    /** Its screen went away: an answer that comes after isn't said. */
    private var closed = false

    override init() {
        super.init()
        synthesizer.delegate = self
    }

    func say(_ text: String) {
        stop()
        let words = String(text.trimmingCharacters(in: .whitespacesAndNewlines).prefix(600))
        guard !words.isEmpty, !closed else { return }
        let mine = turn
        speaking = true
        guard VoiceMaker.shared.ready else { return plainly(words, turn: mine) }
        VoiceMaker.shared.make(text: words, voice: Self.voiceName, tight: false, speed: 1) { [weak self] made in
            guard let self, self.turn == mine else { return }
            if let bytes = made?["bytes"] as? String, let wav = Data(base64Encoded: bytes), self.play(wav) { return }
            self.plainly(words, turn: mine)
        }
    }

    /** His voice's WAV, played here (his page isn't there to play it). */
    private func play(_ wav: Data) -> Bool {
        guard OfflineAudio.shared.take("voice", .playback, mode: .spokenAudio, options: [.duckOthers]) else { return false }
        guard let player = try? AVAudioPlayer(data: wav) else {
            OfflineAudio.shared.release("voice")
            return false
        }
        player.delegate = self
        self.player = player
        playing = ObjectIdentifier(player)
        guard player.play() else {
            self.player = nil
            playing = nil
            OfflineAudio.shared.release("voice")
            return false
        }
        return true
    }

    private func plainly(_ words: String, turn mine: Int) {
        guard turn == mine else { return }
        guard OfflineAudio.shared.take("voice", .playback, mode: .spokenAudio, options: [.duckOthers]) else {
            speaking = false
            return
        }
        let utterance = AVSpeechUtterance(string: words)
        utterance.voice = AVSpeechSynthesisVoice(language: "en-GB")
        playing = ObjectIdentifier(utterance)
        synthesizer.speak(utterance)
    }

    /** Quiet for good: its screen went away. */
    func close() {
        closed = true
        stop()
    }

    func stop() {
        turn += 1
        playing = nil
        player?.stop()
        player = nil
        if synthesizer.isSpeaking { synthesizer.stopSpeaking(at: .immediate) }
        speaking = false
        OfflineAudio.shared.release("voice")
    }

    private func ended(_ id: ObjectIdentifier) {
        guard playing == id else { return }
        playing = nil
        player = nil
        speaking = false
        OfflineAudio.shared.release("voice")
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

// MARK: The audio session

/**
 * The app's audio session, set for hearing or for speaking here, and put back as it was once neither is: his page
 * (WebKit) set it up for its own mic and sound, and finds it as it left it. Other apps' sound, lowered meanwhile, is
 * let back up.
 */
@MainActor
final class OfflineAudio {
    static let shared = OfflineAudio()

    private var saved: (category: AVAudioSession.Category, mode: AVAudioSession.Mode, options: AVAudioSession.CategoryOptions)?
    private var holders: Set<String> = []

    private init() {}

    func take(_ holder: String, _ category: AVAudioSession.Category, mode: AVAudioSession.Mode, options: AVAudioSession.CategoryOptions) -> Bool {
        let session = AVAudioSession.sharedInstance()
        if saved == nil { saved = (session.category, session.mode, session.categoryOptions) }
        do {
            try session.setCategory(category, mode: mode, options: options)
            try session.setActive(true)
            holders.insert(holder)
            return true
        } catch {
            NSLog("phone offline: the audio session couldn't be set for the %@: %@", holder, error.localizedDescription)
            if holders.isEmpty { giveBack() }
            return false
        }
    }

    func release(_ holder: String) {
        guard holders.remove(holder) != nil, holders.isEmpty else { return }
        giveBack()
    }

    private func giveBack() {
        guard let saved else { return }
        self.saved = nil
        let session = AVAudioSession.sharedInstance()
        do {
            try session.setActive(false, options: .notifyOthersOnDeactivation)
        } catch {
            NSLog("phone offline: the audio session couldn't be let go: %@", error.localizedDescription)
        }
        try? session.setCategory(saved.category, mode: saved.mode, options: saved.options)
    }
}
