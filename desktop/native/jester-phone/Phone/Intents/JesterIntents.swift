import AppIntents
import Foundation

/*
 * Jester from Siri and Shortcuts (the user, 2026-12-18). "Ask Jester" opens the app listening; "Tell Jester" takes the
 * words; "Turn on the lights with Jester" does just that. On an iPhone with an Action button, any of them can be put on
 * it from Settings: nothing else is needed for that.
 *
 * All of them open the app (openAppWhenRun): listening is his page's, and the lights' Bluetooth is only the app's in
 * front. What's said back is the intent's dialog, which Siri speaks.
 */

/**
 * "Ask Jester": the app forward, listening, as a tap on his orb does. Nothing's said over it when it works (his page's
 * mic is open); when his page isn't connected to his server, Siri says so, and where he can still talk to Jester.
 */
struct AskJesterIntent: AppIntent {
    static var title: LocalizedStringResource = "Ask Jester"
    static var description = IntentDescription("Opens Jester, listening, as a tap on his orb does.")
    static var openAppWhenRun: Bool = true

    init() {}

    @MainActor
    func perform() async throws -> some IntentResult {
        guard await AppSide.listen() else { throw AppSide.Unreachable() }
        return .result()
    }
}

/**
 * "Tell Jester …": the words, done by this phone itself when they're one of his scripts' phrases it can run (its own
 * matcher over the scripts it holds, OfflineJester: works with his server down, and says what it did); otherwise sent
 * to his page as if typed, for his server to answer there, once his page is there connected to it. With his server
 * out of reach, Siri says so plainly: "Okay" only ever means the words reached his page.
 *
 * Words that put it at a time ("in 10 minutes", "at 7") go to his page: only his server keeps something for later.
 * With it out of reach, the phone's matcher says it can't do that now. A script that asks first gets its yes, and Face
 * ID, in the app (OfflineJester); and the phone must be unlocked for any of it, as it can run a script.
 */
struct TellJesterIntent: AppIntent {
    static var title: LocalizedStringResource = "Tell Jester"
    static var description = IntentDescription("Says something to Jester: one of your scripts' phrases is done by this iPhone, anything else is sent to Jester as if typed.")
    static var openAppWhenRun: Bool = true
    static var authenticationPolicy: IntentAuthenticationPolicy = .requiresAuthentication

    @Parameter(title: "Words", description: "What to tell Jester.", requestValueDialog: "What should I tell Jester?")
    var text: String

    static var parameterSummary: some ParameterSummary {
        Summary("Tell Jester \(\.$text)")
    }

    init() {}
    init(text: String) {
        self.text = text
    }

    /** As much as his typed box takes, and no more. */
    private static let longest = 2000

    /** Said when his server's out of reach and the words are none the phone can do itself. */
    private static let notHere = "Jester’s server can’t be reached right now, and that isn’t one of the things this iPhone can do by itself."
    /** Said for timed words with his server out of reach, if the phone's matcher gave no words of its own. */
    private static let notNow = "I can only do that while your server’s up: it’s the one that keeps things for later."

    @MainActor
    func perform() async throws -> some IntentResult & ProvidesDialog {
        let said = String(text.trimmingCharacters(in: .whitespacesAndNewlines).prefix(Self.longest))
        guard !said.isEmpty else { throw $text.needsValueError("What should I tell Jester?") }
        await AppSide.forward()
        // His server's own test (timed-words.js), ported exactly and checked against it (tools/script-words-check.swift).
        let timed = ScriptWords.timedWords(JSString(said))
        if !timed {
            let answer = await OfflineJester.shared.handle(said, locked: AppSide.fromOutside)
            if answer.matched {
                NSLog("phone use: Siri's words were a script phrase: %@", answer.ok ? "done" : "not done")
                return .result(dialog: "\(answer.said)")
            }
        }
        if await AppSide.say(said) { return .result(dialog: "Okay, I’ve told Jester.") }
        guard timed else { return .result(dialog: "\(Self.notHere)") }
        // Put at a time, with his server out of reach: the phone's matcher says what it can and can't do now.
        let answer = await OfflineJester.shared.handle(said, locked: AppSide.fromOutside)
        let line = answer.said.trimmingCharacters(in: .whitespacesAndNewlines)
        return .result(dialog: "\(line.isEmpty ? Self.notNow : line)")
    }
}

/**
 * "Turn on the lights with Jester": the lights this phone holds, all of them. The phone must be unlocked for it, as for
 * any script run from outside the app.
 */
struct LightsOnIntent: AppIntent {
    static var title: LocalizedStringResource = "Turn On the Lights"
    static var description = IntentDescription("Turns on your lights from this iPhone, with Jester's lights script.")
    static var openAppWhenRun: Bool = true
    static var authenticationPolicy: IntentAuthenticationPolicy = .requiresAuthentication

    init() {}

    @MainActor
    func perform() async throws -> some IntentResult & ProvidesDialog {
        let said = await AppSide.lights(on: true)
        return .result(dialog: "\(said)")
    }
}

/** "Turn off the lights with Jester", unlocked too. */
struct LightsOffIntent: AppIntent {
    static var title: LocalizedStringResource = "Turn Off the Lights"
    static var description = IntentDescription("Turns off your lights from this iPhone, with Jester's lights script.")
    static var openAppWhenRun: Bool = true
    static var authenticationPolicy: IntentAuthenticationPolicy = .requiresAuthentication

    init() {}

    @MainActor
    func perform() async throws -> some IntentResult & ProvidesDialog {
        let said = await AppSide.lights(on: false)
        return .result(dialog: "\(said)")
    }
}
