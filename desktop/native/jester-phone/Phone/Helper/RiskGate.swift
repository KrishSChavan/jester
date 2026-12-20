// Modified for Jester (2026): from Stardive Core/AgentLoop (Apache-2.0); the StardiveProtocol import is dropped, as
// everything here is one module in Jester's iPhone app. Jester's additions: a tap at a spot no listed element covers is
// flagged where something commits, a sideways swipe across a list row is flagged, and typed text with a control
// character is caught (`hasControlCharacters`). Otherwise as Stardive wrote it.

/// The deterministic check, outside the model, for actions that send, post, pay, buy or delete.
/// The loop runs a cancellable countdown before any action this gate flags, whether or not the
/// model asked for one with `confirm`.
///
/// Taps are judged by every listed element under the point touched (the centre of the element
/// for `tap`), because a tap on the price text inside a "Pay" button presses the button. An
/// element's label and identifier are split into words, so "sendButton" and "Place Order" match
/// and "Posts" or "Payments" do not. Three kinds of element are never flagged, and a tap aimed
/// at one is never risky: keys (the keyboard's and Calculator's "Delete" erase a character),
/// text fields (tapping "Reply" or "Message" only focuses it) and switches. A label longer than
/// `longestControlName` words is content, such as a mail preview that happens to say "confirm",
/// and only its identifier is checked.
///
/// `enter` has no target element, and whether Return sends depends on the app. It is flagged
/// when the observed screen looks like a place where Return commits something: a control named
/// for sending or paying is visible (including a keyboard Return key that reads "Send"), or a
/// text field is named like a message box ("Message", "iMessage", "Reply", "Add a comment").
/// A text field's label is read whatever its length, because a phone client may append the
/// field's contents to its name ("Message (the draft so far)").
/// A search field on a screen with none of those is not flagged, so ordinary searches run
/// without a countdown. Where Return only adds a line (iMessage) the countdown is a false alarm
/// that costs three seconds; that is the side this gate errs on.
///
/// Jester (the review, 2026-12-20): a `tap_at` that lands on no listed element is flagged on such
/// a screen too, as it may be a Send the element tree doesn't list. A swipe left or right whose
/// path (the middle row, over 60% of the width) crosses a list cell is flagged: a full swipe
/// there deletes or archives in Mail, Notes, Reminders and Messages.
enum RiskGate {
    /// What is about to happen, when `action` needs a countdown; nil when it does not.
    static func risk(of action: Action, in observation: Observation) -> String? {
        switch action {
        case .tap, .tapPoint:
            guard let target = observation.target(of: action) else {
                // Jester: nothing listed there, so nothing to judge it by; where something commits, it could be Send.
                if case .tapPoint = action, commitsOnReturn(observation) { return "Tap an unmarked spot" }
                return nil
            }
            guard !isNeverRisky(target),
                  let point = observation.point(of: action),
                  let risky = observation.elements(atX: point.x, y: point.y).first(where: { element in
                      !isNeverRisky(element)
                          && names(of: element).contains { mentions($0, committing) || mentions($0, deleting) }
                  })
            else { return nil }
            return "Tap \(risky.label.isEmpty ? risky.identifier : risky.label)"
        case .enter:
            return commitsOnReturn(observation) ? "Send with the Return key" : nil
        case .swipe(let direction):
            // Jester: a full swipe across a list row deletes or archives it in many apps.
            guard direction == .left || direction == .right, !observation.cellsCrossed(by: direction).isEmpty else { return nil }
            return "Swipe \(direction.rawValue) across a list row"
        default:
            return nil
        }
    }

    static let longestControlName = 6

    /// Words and phrases that name sending, posting, paying or buying.
    private static let committing: [[String]] = [
        ["send"], ["resend"], ["post"], ["repost"], ["reply"], ["tweet"], ["retweet"], ["publish"], ["submit"],
        ["pay"], ["buy"], ["purchase"], ["subscribe"], ["donate"], ["checkout"], ["transfer"], ["confirm"],
        ["place", "order"], ["order", "now"], ["complete", "order"],
    ]

    /// Words that name destroying something.
    private static let deleting: [[String]] = [["delete"], ["remove"], ["erase"], ["trash"]]

    /// Words in a text field's name that mark it as a message or comment box.
    private static let messaging: [[String]] = [
        ["message"], ["imessage"], ["reply"], ["comment"], ["chat"], ["send"], ["post"], ["tweet"],
    ]

    private static func isNeverRisky(_ element: ScreenElement) -> Bool {
        element.isKey || element.isTextInput || element.isToggle
    }

    private static func commitsOnReturn(_ observation: Observation) -> Bool {
        observation.elements.contains { element in
            let vocabulary = element.isTextInput ? messaging : committing
            return !element.isToggle && names(of: element).contains { mentions($0, vocabulary) }
        }
    }

    /// The word lists that name an element: its label, unless that is long enough to be
    /// content and the element is not a text field, and its identifier.
    private static func names(of element: ScreenElement) -> [[String]] {
        let label = words(in: element.label)
        let labelIsAName = label.count <= longestControlName || element.isTextInput
        return [labelIsAName ? label : [], words(in: element.identifier)]
    }

    /// Whether `words` contains one of `phrases` as consecutive whole words.
    private static func mentions(_ words: [String], _ phrases: [[String]]) -> Bool {
        phrases.contains { phrase in
            guard words.count >= phrase.count else { return false }
            return (0...(words.count - phrase.count)).contains { Array(words[$0..<($0 + phrase.count)]) == phrase }
        }
    }

    /// Jester: whether typed text holds a control character: a line break, a tab, any other C0 or
    /// C1 code, or a Unicode line or paragraph separator. The runner types through a virtual
    /// hardware keyboard, where "\n" is the Return key: typed, it could send what Return sends,
    /// with no countdown. Return is `enter`, which this gate judges.
    static func hasControlCharacters(_ text: String) -> Bool {
        text.unicodeScalars.contains { scalar in
            switch scalar.properties.generalCategory {
            case .control, .lineSeparator, .paragraphSeparator: true
            default: false
            }
        }
    }

    /// Lower-case words of a label or identifier, split at punctuation, spaces and camel-case
    /// humps: "sendButton" gives ["send", "button"].
    static func words(in text: String) -> [String] {
        var words: [String] = []
        var current = ""
        var previousWasLowercase = false
        for character in text {
            let isWordCharacter = character.isLetter || character.isNumber
            if !current.isEmpty, !isWordCharacter || (character.isUppercase && previousWasLowercase) {
                words.append(current)
                current = ""
            }
            if isWordCharacter { current += character.lowercased() }
            previousWasLowercase = character.isLowercase
        }
        if !current.isEmpty { words.append(current) }
        return words
    }
}
