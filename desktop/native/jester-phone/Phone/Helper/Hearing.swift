import Foundation

/*
 * What a phone task's ear (TaskEar) hears, and what of it leaves this phone as the contract's `said` (the review fixes,
 * 2026-12-20). The rules are here, apart from the mic, so they can be tested off the phone:
 *
 *   stop, cancel   a countdown under way cancelled, else the task stopped (sent as `said: 'stop'`, no number). Always.
 *   no             during a countdown: the countdown cancelled, here (nothing's sent). "yes" then is nothing.
 *   yes, no        the answer to a yes-or-no question his server asked through this phone (`say` with `ask`), sent with
 *                  that number: only once its line has been said (and the ear's deaf tail after it), for 30 seconds,
 *                  never during a countdown, and once.
 *   words          the answer to an open question (`say` with `ask` and `open`): the next whole thing said, at most 200
 *                  characters, sent as `said: 'answer'` with its number, under the same rules. The one time words
 *                  other than these leave the phone. They're never logged.
 *
 * Anything else heard is dropped where it's heard.
 */

/** A word the ear listens for on its own. */
enum TaskWord: String, Sendable {
    case stop, cancel, yes, no

    private static let stops: Set<String> = ["stop"]
    private static let cancels: Set<String> = ["cancel"]
    private static let yeses: Set<String> = ["yes", "yeah", "yep", "yup"]
    private static let noes: Set<String> = ["no", "nope", "nah"]
    private static let around: Set<String> = ["jester", "please", "ok", "okay", "now", "it", "that", "hey", "oh", "um", "uh"]
    private static let mostWords = 4

    /**
     * The word said, if what's heard is only that (with "Jester", "please", "okay" and the like around it): "don't stop"
     * is nothing. `only`: the words wanted now; any other is nothing.
     */
    static func heard(in text: String, only wanted: Set<TaskWord>? = nil) -> TaskWord? {
        let words = text.lowercased().split { !$0.isLetter }.map(String.init)
        guard !words.isEmpty, words.count <= mostWords,
              words.allSatisfy({ stops.contains($0) || cancels.contains($0) || yeses.contains($0) || noes.contains($0) || around.contains($0) })
        else { return nil }
        let found: TaskWord?
        if words.contains(where: stops.contains) {
            found = .stop
        } else if words.contains(where: cancels.contains) {
            found = .cancel
        } else {
            let yes = words.contains(where: yeses.contains)
            let no = words.contains(where: noes.contains)
            found = yes == no ? nil : yes ? .yes : .no
        }
        guard let found, wanted?.contains(found) ?? true else { return nil }
        return found
    }
}

/** One thing heard: the word it was, if it was one; its words, only while an open question waits; when it began. */
struct Utterance: Sendable {
    let word: TaskWord?
    let text: String
    let began: Date
}

/** A question his server asked through this phone (`say` with `ask`). */
struct PhoneQuestion: Equatable, Sendable {
    let ask: Int
    /** Answered in the user's own words, not yes or no. */
    let open: Bool
    /** The answers his server expects, if it said (at most 4): hints for the ear. */
    let options: [String]
    /** From when an answer's taken: once its line's been said and the ear listens again. Nil while it's being said. */
    var from: Date?

    init(ask: Int, open: Bool, options: [String] = [], from: Date? = nil) {
        self.ask = ask
        self.open = open
        self.options = options
        self.from = from
    }
}

/** What's done with something heard. */
enum HeardOutcome: Equatable {
    case cancelCountdown
    case stopTask
    /** Sent to his server: `said` ('yes', 'no' or 'answer'), the question's number, and an open answer's words. */
    case send(said: String, ask: Int, text: String?)
    /** Dropped here, and why (for the log: never the words). */
    case ignore(String)
}

/** Whether what's heard is taken, and as what. */
struct HeardGate {
    /** How long after its line an answer's taken. */
    static let window: TimeInterval = 30
    static let mostAnswer = 200

    private(set) var question: PhoneQuestion?
    /** A countdown under way. */
    private(set) var counting = false
    /** When the last countdown ended: nothing begun before then answers a question. */
    private(set) var countdownEnded: Date?

    /** A question's line about to be said: its answer isn't taken until it has been. */
    mutating func asked(_ asked: PhoneQuestion) {
        var waiting = asked
        waiting.from = nil
        question = waiting
    }

    /** Its line said: answers are taken from `from`. The question, or nil if it's no longer the one waiting. */
    @discardableResult
    mutating func said(ask: Int, from: Date) -> PhoneQuestion? {
        guard var waiting = question, waiting.ask == ask else { return nil }
        waiting.from = from
        question = waiting
        return waiting
    }

    mutating func close() {
        question = nil
    }

    /** A countdown begins: any question's over (his server's moved on to a step). */
    mutating func countdownBegan() {
        counting = true
        question = nil
    }

    mutating func countdownOver(at: Date) {
        counting = false
        countdownEnded = at
    }

    mutating func take(_ heard: Utterance, now: Date) -> HeardOutcome {
        if heard.word == .stop || heard.word == .cancel { return counting ? .cancelCountdown : .stopTask }
        if counting { return heard.word == .no ? .cancelCountdown : .ignore("during a countdown") }
        guard let waiting = question else { return .ignore("no question open") }
        guard let from = waiting.from else { return .ignore("its question is still being said") }
        if let ended = countdownEnded, heard.began <= ended { return .ignore("begun during a countdown") }
        guard heard.began >= from else { return .ignore("begun before its question was said") }
        guard heard.began <= from.addingTimeInterval(Self.window), now >= heard.began else {
            question = nil
            return .ignore("too late")
        }
        if waiting.open {
            let words = Self.clean(heard.text.isEmpty ? heard.word?.rawValue ?? "" : heard.text)
            guard !words.isEmpty else { return .ignore("nothing said") }
            question = nil
            return .send(said: "answer", ask: waiting.ask, text: words)
        }
        guard let word = heard.word, word == .yes || word == .no else { return .ignore("not yes or no") }
        question = nil
        return .send(said: word.rawValue, ask: waiting.ask, text: nil)
    }

    /** An answer's words on one line, with no control characters, at most 200 characters. */
    static func clean(_ text: String) -> String {
        let plain = String(String.UnicodeScalarView(text.unicodeScalars.map { scalar in
            switch scalar.properties.generalCategory {
            case .control, .format, .lineSeparator, .paragraphSeparator: " "
            default: scalar
            }
        }))
        let one = plain.split(whereSeparator: \.isWhitespace).joined(separator: " ")
        return String(one.prefix(mostAnswer))
    }
}
