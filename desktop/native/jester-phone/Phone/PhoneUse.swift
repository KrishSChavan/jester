import AVFoundation
import Contacts
import EventKit
import MediaPlayer
import MessageUI
import UIKit

/*
 * The iPhone's own features, done for his brain (the user, 2026-12-18: "flashlight + brightness; open apps + run
 * Shortcuts; contacts + text/call drafts; music + Apple Reminders/Calendar"). His brain's `use_phone` tool goes to his
 * server, which sends it to the phone being talked to (jester/phone-use); web/shim.js hands it to page.js
 * `hands.use({op, args, timeoutMs})`, and Browser.swift `hands-use` to `run` here. The answer is {ok, text, data?}:
 * `text` in plain words, as he'd say it ("Flashlight on.", "Opened Spotify.", "I couldn't find Hulu on this iPhone."),
 * for his brain to put in its own words; `data` what was found, when something was looked up.
 *
 *   flashlight   level 0–100 (0 off; left out, on)                    AVCaptureDevice's torch
 *   brightness   level 0–100 (left out: how bright it is now)          the screen's own brightness, while the app's open
 *   open_app     name                                                  a table of apps' URL schemes (`apps`)
 *   shortcut     name, text? (its input)                               shortcuts://run-shortcut, once he says yes here
 *   contact      name → their numbers and emails                       Contacts
 *   text_draft   to, text                                              Apple's message sheet, filled in
 *   call_draft   to                                                    tel:, so iOS asks "Call …?"
 *   music        action play|pause|next|previous|now, or name          the Music app (systemMusicPlayer), his library
 *   reminder     action add (text, at?, list?) or list (at?, list?)    Apple Reminders (EventKit)
 *   event        action add (text, at, until?, list?) or list (at?)    Apple Calendar (EventKit)
 *
 * `at` and `until` as his server sends them ("2026-12-19 17:00", "2026-12-19" for a day; ISO 8601 or plain words
 * work too). These are Apple's Reminders and Calendar, never Jester's own reminders (his server's set_task).
 *
 * Nothing here sends or calls by itself: a text is Apple's own sheet, and the user's own Send tap is the yes (his page
 * is his server's, so a "yes" from it is never taken for one); a call is iOS's own "Call …?"; a Shortcut, which can do
 * anything it was made to, runs only once he's said yes to the app's own question. Each permission (Contacts,
 * Reminders, Calendars, the music library) is asked the first time it's wanted, with the app in front, as his page is.
 * And what's read of his (contacts, Reminders, Calendar) is shown over his screen as it's read, and only so much of it
 * is read in ten minutes (mayRead): a server that's been taken over gets no quiet way to read it all.
 *
 * What the app can do now (`uses`, in PhoneHands.state) leaves out what this iPhone can't: no flashlight, no Messages,
 * a feature turned off by Screen Time. A permission said no to stays listed, so he can say how to allow it.
 */
@MainActor
final class PhoneUse: NSObject {
    static let shared = PhoneUse()

    /** Every op, as his server's tool has them (desktop/src/main/phone-uses.js PHONE_USES). */
    nonisolated static let ops = ["flashlight", "brightness", "open_app", "shortcut", "contact", "text_draft", "call_draft", "music", "reminder", "event"]

    /** The ops this iPhone can do now (jester/phone-hands `uses`): readable from any thread, as PhoneHands.state is. */
    nonisolated static var uses: [String] { canNow.ops }
    private nonisolated static let canNow = UsesNow()

    /**
     * How long his server waits for each op's answer (phone-uses.js USE_MS), when the page doesn't say: a draft waits on
     * the user's Send or Cancel, and a first use on iOS's permission question.
     */
    private static let waits: [String: Double] = ["flashlight": 15_000, "brightness": 15_000, "open_app": 20_000, "shortcut": 30_000, "contact": 60_000,
                                                  "text_draft": 180_000, "call_draft": 90_000, "music": 60_000, "reminder": 60_000, "event": 60_000]

    /** What a sheet is shown over: his page's controller (Browser.swift sets it). */
    weak var over: UIViewController?

    private var store = EKEventStore()
    private let contacts = CNContactStore()
    /** The message sheet up now, if one is: its delegate is kept here until it's closed. */
    private var sheet: MessageSheet?

    /** One answer: {ok, text, data?}. */
    struct Answer {
        let ok: Bool
        let text: String
        var data: [String: Any]?

        var json: [String: Any] {
            var out: [String: Any] = ["ok": ok, "text": text]
            if let data { out["data"] = data }
            return out
        }
    }

    // MARK: What this iPhone can do

    /**
     * What can be done now, worked out again: at launch, coming back to the app (a switch in Settings may have changed),
     * and after each permission question. His server's told when it changed (PhoneHands.changed).
     */
    func refresh() {
        var can: [String] = []
        if AVCaptureDevice.default(for: .video)?.hasTorch == true { can.append("flashlight") }
        can += ["brightness", "open_app", "shortcut"]
        if CNContactStore.authorizationStatus(for: .contacts) != .restricted { can.append("contact") }
        if MFMessageComposeViewController.canSendText() { can.append("text_draft") }
        if UIDevice.current.userInterfaceIdiom == .phone { can.append("call_draft") }
        // Play, pause and skip work the Music app with or without his library; only a name needs it.
        can.append("music")
        if EKEventStore.authorizationStatus(for: .reminder) != .restricted { can.append("reminder") }
        if EKEventStore.authorizationStatus(for: .event) != .restricted { can.append("event") }
        if Self.canNow.set(can) { PhoneHands.shared.changed() }
    }

    // MARK: One op

    /** His page's `hands.use({op, args, timeoutMs})`: {ok, text, data?}. */
    func run(op: String, args: [String: Any], timeoutMs: Double? = nil) async -> [String: Any] {
        // Answered a moment before his server stops waiting, so what's said is this, not "no answer". Counted from
        // here: a contacts lookup, or iOS's permission question, comes out of the same time his server is waiting.
        let given = timeoutMs.flatMap { $0.isFinite && $0 > 0 ? $0 : nil }
        let deadline = Date().addingTimeInterval(max(1, min(given ?? Self.waits[op] ?? 30_000, 600_000) / 1000 - 2))
        let answer: Answer
        if !Self.ops.contains(op) {
            answer = Answer(ok: false, text: "Jester’s iPhone app doesn’t know how to do that yet.")
        } else if UIApplication.shared.applicationState == .background {
            answer = Answer(ok: false, text: "Jester’s app has to be open on the iPhone for that.")
        } else {
            switch op {
            case "flashlight": answer = flashlight(args)
            case "brightness": answer = brightness(args)
            case "open_app": answer = openApp(args)
            case "shortcut": answer = await shortcut(args, until: deadline)
            case "contact": answer = await contact(args)
            case "text_draft": answer = await textDraft(args, until: deadline)
            case "call_draft": answer = await callDraft(args)
            case "music": answer = await music(args)
            case "reminder": answer = await reminder(args)
            default: answer = await event(args)
            }
        }
        // Never what was looked up or written: only what was done, and whether it was.
        NSLog("phone use: %@ %@", op, answer.ok ? "done" : "not done")
        return answer.json
    }

    // MARK: Flashlight and brightness

    private func flashlight(_ args: [String: Any]) -> Answer {
        var level = Self.level(args)
        if level == nil, "\(Self.words(args, "action")) \(Self.words(args, "text"))".lowercased().contains("off") { level = 0 }
        let want = level ?? 100
        guard let torch = AVCaptureDevice.default(for: .video), torch.hasTorch else {
            return Answer(ok: false, text: "This iPhone has no flashlight Jester can use.")
        }
        guard torch.isTorchAvailable else {
            return Answer(ok: false, text: "The flashlight can’t be used right now: the camera may be in use, or the iPhone is too warm.")
        }
        do {
            try torch.lockForConfiguration()
            defer { torch.unlockForConfiguration() }
            if want <= 0 {
                torch.torchMode = .off
            } else {
                try torch.setTorchModeOn(level: min(AVCaptureDevice.maxAvailableTorchLevel, max(0.01, Float(want / 100))))
            }
        } catch {
            return Answer(ok: false, text: "The flashlight wouldn’t change (\(error.localizedDescription)).")
        }
        let shown = Int(want.rounded())
        let text = shown <= 0 ? "Flashlight off." : shown >= 100 ? "Flashlight on." : "Flashlight on at \(shown)%."
        return Answer(ok: true, text: text, data: ["level": shown])
    }

    private func brightness(_ args: [String: Any]) -> Answer {
        guard let screen = over?.view.window?.windowScene?.screen ?? UIApplication.shared.connectedScenes.compactMap({ $0 as? UIWindowScene }).first?.screen else {
            return Answer(ok: false, text: "Jester’s app has to be on the screen for that.")
        }
        guard let level = Self.level(args) else {
            let now = Int((screen.brightness * 100).rounded())
            return Answer(ok: true, text: "The iPhone’s screen is at \(now)% brightness.", data: ["level": now])
        }
        screen.brightness = CGFloat(level / 100)
        let shown = Int(level.rounded())
        // An app's brightness lasts only while it's in front: iOS puts his own back once he leaves Jester.
        return Answer(ok: true, text: "Screen brightness is at \(shown)% while Jester’s app is open; iOS puts your own back when you leave it.",
                      data: ["level": shown, "whileOpen": true])
    }

    // MARK: Apps and Shortcuts

    /** An app Jester can open: the name he says, its URL, and what he may call it (squashed: lowercase letters and digits). */
    struct App: Sendable {
        let name: String
        let url: String
        let called: [String]
    }

    /**
     * The apps whose way in is well known (their URL schemes, each in PhoneInfo.plist LSApplicationQueriesSchemes so iOS
     * says whether it's installed). Others (Camera, Clock, Safari, Phone, FaceTime…) have none an app may use.
     */
    nonisolated static let apps: [App] = [
        App(name: "Spotify", url: "spotify://", called: ["spotify"]),
        App(name: "YouTube", url: "youtube://", called: ["youtube"]),
        App(name: "YouTube Music", url: "youtubemusic://", called: ["youtubemusic", "ytmusic"]),
        App(name: "Maps", url: "maps://", called: ["maps", "applemaps"]),
        App(name: "Google Maps", url: "comgooglemaps://", called: ["googlemaps"]),
        App(name: "Waze", url: "waze://", called: ["waze"]),
        App(name: "Music", url: "music://", called: ["music", "applemusic"]),
        App(name: "Podcasts", url: "podcasts://", called: ["podcasts", "applepodcasts"]),
        App(name: "Messages", url: "sms:", called: ["messages", "imessage", "texts", "textmessages"]),
        App(name: "Mail", url: "message://", called: ["mail", "applemail"]),
        App(name: "Photos", url: "photos-redirect://", called: ["photos", "applephotos"]),
        App(name: "Calendar", url: "calshow://", called: ["calendar", "applecalendar"]),
        App(name: "Reminders", url: "x-apple-reminderkit://", called: ["reminders", "applereminders"]),
        App(name: "Notes", url: "mobilenotes://", called: ["notes", "applenotes"]),
        App(name: "Shortcuts", url: "shortcuts://", called: ["shortcuts"]),
        App(name: "the App Store", url: "itms-apps://", called: ["appstore"]),
        App(name: "Books", url: "ibooks://", called: ["books", "applebooks"]),
        App(name: "Chrome", url: "googlechrome://", called: ["chrome", "googlechrome"]),
        App(name: "Gmail", url: "googlegmail://", called: ["gmail"]),
        App(name: "Google Drive", url: "googledrive://", called: ["googledrive", "drive"]),
        App(name: "Instagram", url: "instagram://", called: ["instagram", "insta"]),
        App(name: "Facebook", url: "fb://", called: ["facebook"]),
        App(name: "Messenger", url: "fb-messenger://", called: ["messenger", "facebookmessenger"]),
        App(name: "WhatsApp", url: "whatsapp://", called: ["whatsapp"]),
        App(name: "TikTok", url: "snssdk1233://", called: ["tiktok"]),
        App(name: "Snapchat", url: "snapchat://", called: ["snapchat", "snap"]),
        App(name: "X", url: "twitter://", called: ["x", "twitter"]),
        App(name: "Reddit", url: "reddit://", called: ["reddit"]),
        App(name: "Pinterest", url: "pinterest://", called: ["pinterest"]),
        App(name: "LinkedIn", url: "linkedin://", called: ["linkedin"]),
        App(name: "Telegram", url: "tg://", called: ["telegram"]),
        App(name: "Netflix", url: "nflx://", called: ["netflix"]),
        App(name: "Hulu", url: "hulu://", called: ["hulu"]),
        App(name: "Disney+", url: "disneyplus://", called: ["disneyplus", "disney"]),
        App(name: "Twitch", url: "twitch://", called: ["twitch"]),
        App(name: "Uber", url: "uber://", called: ["uber"]),
        App(name: "Lyft", url: "lyft://", called: ["lyft"]),
        App(name: "Venmo", url: "venmo://", called: ["venmo"]),
        App(name: "Slack", url: "slack://", called: ["slack"]),
        App(name: "Discord", url: "discord://", called: ["discord"]),
        App(name: "Zoom", url: "zoomus://", called: ["zoom"]),
        App(name: "Teams", url: "msteams://", called: ["teams", "microsoftteams"]),
        App(name: "Outlook", url: "ms-outlook://", called: ["outlook", "microsoftoutlook"]),
        App(name: "Canvas", url: "canvas-courses://", called: ["canvas", "canvasstudent"]),
        App(name: "Shazam", url: "shazam://", called: ["shazam"]),
        App(name: "SoundCloud", url: "soundcloud://", called: ["soundcloud"])
    ]

    /** Apple's apps iOS gives no way in to: said so plainly, rather than "I don't know it". */
    private static let closed = ["camera", "clock", "safari", "phone", "facetime", "wallet", "health", "weather", "calculator", "files", "findmy", "appletv", "tv", "fitness", "watch", "translate", "voicememos", "compass", "measure", "magnifier", "freeform", "journal", "passwords", "home"]

    /** A name as he says it, squashed: lowercase letters and digits only ("Disney+" → "disneyplus", "the YouTube app" → "youtube"). */
    nonisolated static func squashed(_ name: String) -> String {
        var said = name.folding(options: [.caseInsensitive, .diacriticInsensitive], locale: nil).replacingOccurrences(of: "+", with: " plus")
        for lead in ["the ", "my "] where said.hasPrefix(lead) { said.removeFirst(lead.count) }
        if said.hasSuffix(" app") { said.removeLast(4) }
        return String(said.unicodeScalars.filter { CharacterSet.alphanumerics.contains($0) }.map(Character.init))
    }

    /** The app he named, if it's one in the table. */
    nonisolated static func app(named name: String) -> App? {
        let wanted = squashed(name)
        guard !wanted.isEmpty else { return nil }
        return apps.first { $0.called.contains(wanted) }
    }

    private func openApp(_ args: [String: Any]) -> Answer {
        let name = Self.words(args, "name", most: 80)
        guard !name.isEmpty else { return Answer(ok: false, text: "Which app?") }
        if ["settings", "jestersettings", "iphonesettings"].contains(Self.squashed(name)), let url = URL(string: UIApplication.openSettingsURLString) {
            openSoon(url)
            return Answer(ok: true, text: "Opened Settings, at Jester’s page (iOS lets an app open only its own).", data: ["app": "Settings"])
        }
        guard let app = Self.app(named: name), let url = URL(string: app.url) else {
            if Self.closed.contains(Self.squashed(name)) {
                return Answer(ok: false, text: "iOS doesn’t let another app open \(name), so you’ll need to open it yourself.")
            }
            return Answer(ok: false, text: "I don’t know a way to open “\(name)” from Jester’s app on this iPhone.")
        }
        guard UIApplication.shared.canOpenURL(url) else {
            return Answer(ok: false, text: "I couldn’t find \(app.name) on this iPhone.")
        }
        openSoon(url)
        return Answer(ok: true, text: "Opened \(app.name).", data: ["app": app.name])
    }

    /**
     * One of his Shortcuts, run once he's said yes on the iPhone itself: a Shortcut does whatever it was made to (send a
     * message, post, pay), and the one asking is his server, so its say-so isn't his. The app asks "Run your “X”
     * shortcut?" (Run, Always run “X”, Cancel); "Always" is kept here, on the phone, so that one runs without asking
     * from then on. No answer by the time his server stops waiting is a no.
     */
    private func shortcut(_ args: [String: Any], until deadline: Date) async -> Answer {
        // On one line, as shown: what he's asked about is exactly what's run.
        let name = Self.oneLine(Self.words(args, "name", most: 200))
        let input = Self.words(args, "text", most: 4000)
        guard !name.isEmpty else { return Answer(ok: false, text: "Which Shortcut?") }
        var link = "shortcuts://run-shortcut?name=\(Self.encoded(name))"
        if !input.isEmpty { link += "&input=text&text=\(Self.encoded(input))" }
        guard let url = URL(string: link), let app = URL(string: "shortcuts://"), UIApplication.shared.canOpenURL(app) else {
            return Answer(ok: false, text: "The Shortcuts app isn’t on this iPhone.")
        }
        if !Self.alwaysRun.contains(name) {
            switch await askToRun(name, input: input, until: deadline) {
            case .run:
                break
            case .always:
                Self.runAlways(name)
            case .not(let why):
                NSLog("phone use: a Shortcut wasn't run (not said yes to on the iPhone)")
                return Answer(ok: false, text: why, data: ["shortcut": name, "state": "not run"])
            }
        }
        openSoon(url)
        return Answer(ok: true, text: "Shortcuts is opening to run “\(name)”. If there’s no Shortcut by that name, Shortcuts will say so.", data: ["shortcut": name])
    }

    /** What he said to "Run your “X” shortcut?". */
    private enum RunSaid {
        case run
        case always
        case not(String)
    }

    /** The Shortcuts he said to always run (the question's "Always run"), by name, kept on this iPhone. */
    private static let alwaysKey = "shortcutsAlwaysRun"
    private static let mostAlways = 50

    private static var alwaysRun: [String] {
        UserDefaults.standard.stringArray(forKey: alwaysKey) ?? []
    }

    private static func runAlways(_ name: String) {
        let kept = alwaysRun.filter { $0 != name } + [name]
        UserDefaults.standard.set(Array(kept.suffix(mostAlways)), forKey: alwaysKey)
    }

    /** "Run your “X” shortcut?", asked over his page by the app itself; answered with his tap, or a no once time's up. */
    private func askToRun(_ name: String, input: String, until deadline: Date) async -> RunSaid {
        if let why = readyToShow() { return .not(why) }
        guard let over, deadline.timeIntervalSinceNow > 1 else {
            return .not("There wasn’t time to ask you on the iPhone whether to run your “\(name)” Shortcut, so it didn’t run.")
        }
        let given = input.count > 120 ? "\(input.prefix(120))…" : input
        let with = given.isEmpty ? "" : " with “\(Self.oneLine(given))”"
        let alert = UIAlertController(
            title: "Run your “\(name)” shortcut?",
            message: "Jester is asking to run it on this iPhone\(with). A shortcut does whatever it was made to, like sending a message or paying.",
            preferredStyle: .alert)
        return await withCheckedContinuation { (asked: CheckedContinuation<RunSaid, Never>) in
            let once = Once(asked)
            alert.addAction(UIAlertAction(title: "Run", style: .default) { _ in
                MainActor.assumeIsolated { once.finish(.run) }
            })
            alert.addAction(UIAlertAction(title: "Always run “\(name.count > 30 ? "\(name.prefix(30))…" : name)”", style: .default) { _ in
                MainActor.assumeIsolated { once.finish(.always) }
            })
            alert.addAction(UIAlertAction(title: "Cancel", style: .cancel) { _ in
                MainActor.assumeIsolated { once.finish(.not("You chose not to run your “\(name)” Shortcut on the iPhone, so it didn’t run.")) }
            })
            over.present(alert, animated: true)
            Task { @MainActor [weak alert] in
                let left = deadline.timeIntervalSinceNow
                if left > 0 { try? await Task.sleep(nanoseconds: UInt64(left * 1_000_000_000)) }
                guard !once.finished else { return }
                once.finish(.not("No one answered the iPhone’s question whether to run your “\(name)” Shortcut, so it didn’t run."))
                alert?.dismiss(animated: true)
            }
        }
    }

    /** Text on one line: control and format characters (a line break, a hidden right-to-left mark) to spaces, runs of spaces to one. */
    nonisolated static func oneLine(_ text: String) -> String {
        text.components(separatedBy: .controlCharacters).joined(separator: " ").split(whereSeparator: \.isWhitespace).joined(separator: " ")
    }

    /** A query value, every character but letters, digits and -._~ escaped (a + or & in a name stays in it). */
    nonisolated static func encoded(_ value: String) -> String {
        value.addingPercentEncoding(withAllowedCharacters: CharacterSet(charactersIn: "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-._~")) ?? ""
    }

    /**
     * Another app opened a moment after the answer's given: once it's in front, this app's page is put away and its
     * connection may go with it, so the answer goes to his server first. (canOpenURL already said it's there.)
     */
    private func openSoon(_ url: URL) {
        Task { @MainActor in
            try? await Task.sleep(nanoseconds: 600_000_000)
            let opened = await UIApplication.shared.open(url, options: [:])
            if !opened { NSLog("phone use: iOS didn't open the app or Shortcut") }
        }
    }

    // MARK: Contacts

    /** How well a contact's name fits the name asked for: all of it, whole words of it, or only part of a word. */
    enum Fit: Int, Sendable {
        case whole
        case words
        case part
    }

    /** One of his contacts, as found: a name fit to say, their numbers and emails, and how well the name fit. */
    struct Person: Sendable {
        struct Way: Sendable {
            let label: String
            let value: String
            let raw: String
        }

        let name: String
        let phones: [Way]
        let emails: [Way]
        let fit: Fit

        var json: [String: Any] {
            ["name": name, "phones": phones.map { ["label": $0.label, "number": $0.value] }, "emails": emails.map { ["label": $0.label, "email": $0.value] }]
        }

        /** A mobile number first (texts go to it, and it's the one people mean), then the rest as listed. */
        var bestPhone: Way? {
            phones.first { [CNLabelPhoneNumberMobile, CNLabelPhoneNumberiPhone].contains($0.raw) } ?? phones.first { $0.raw == CNLabelPhoneNumberMain } ?? phones.first
        }
    }

    /**
     * His contacts whose names match (Contacts' own name match: first, last, nickname, company), only the best fits: a
     * name that's all of what was asked ("Mom"), else those with each word asked as a whole word ("John" in "John
     * Smith"), and only when there are none of those, those it's part of ("Jo" in "John"). So "Mom" never brings back
     * "Momo" too, and a lookup reads no more of his contacts than it has to.
     */
    nonisolated static func lookUp(_ name: String) -> [Person] {
        let keys: [CNKeyDescriptor] = [CNContactFormatter.descriptorForRequiredKeys(for: .fullName), CNContactNicknameKey as CNKeyDescriptor,
                                       CNContactOrganizationNameKey as CNKeyDescriptor, CNContactPhoneNumbersKey as CNKeyDescriptor,
                                       CNContactEmailAddressesKey as CNKeyDescriptor]
        guard let found = try? CNContactStore().unifiedContacts(matching: CNContact.predicateForContacts(matchingName: name), keysToFetch: keys) else { return [] }
        let wanted = folded(name)
        let asked = Set(wordsIn(wanted))
        let label = { (raw: String?) -> String in
            guard let raw, !raw.isEmpty else { return "phone" }
            return CNLabeledValue<NSString>.localizedString(forLabel: raw)
        }
        let people = found.prefix(100).map { contact -> Person in
            let full = CNContactFormatter.string(from: contact, style: .fullName) ?? ""
            let shown = [full, contact.nickname, contact.organizationName].first { !$0.isEmpty } ?? name
            let names = [full, contact.nickname, contact.organizationName].filter { !$0.isEmpty }
            let fit: Fit
            if names.contains(where: { folded($0) == wanted }) {
                fit = .whole
            } else if !asked.isEmpty, names.contains(where: { Set(wordsIn(folded($0))).isSuperset(of: asked) }) {
                fit = .words
            } else {
                fit = .part
            }
            return Person(name: shown,
                          phones: contact.phoneNumbers.map { Person.Way(label: label($0.label), value: $0.value.stringValue, raw: $0.label ?? "") },
                          emails: contact.emailAddresses.map { Person.Way(label: $0.label.map { CNLabeledValue<NSString>.localizedString(forLabel: $0) } ?? "email", value: $0.value as String, raw: $0.label ?? "") },
                          fit: fit)
        }
        guard let best = people.map(\.fit.rawValue).min() else { return [] }
        return people.filter { $0.fit.rawValue == best }
    }

    nonisolated static func folded(_ text: String) -> String {
        text.folding(options: [.caseInsensitive, .diacriticInsensitive], locale: nil).trimmingCharacters(in: .whitespacesAndNewlines)
    }

    /** The words in a name: runs of letters and digits ("O'Brien" → "o", "brien", as Contacts splits it too). */
    nonisolated static func wordsIn(_ text: String) -> [String] {
        text.split(whereSeparator: { !$0.isLetter && !$0.isNumber }).map(String.init)
    }

    /** Fewer letters than this is no one's name: a lookup by one letter would list half his contacts. */
    nonisolated static let fewestLetters = 2

    /** Whether a name asked for has enough letters to look up. */
    nonisolated static func lookable(_ name: String) -> Bool {
        name.filter(\.isLetter).count >= fewestLetters
    }

    private func contact(_ args: [String: Any]) async -> Answer {
        let name = Self.words(args, "name", most: 120)
        guard !name.isEmpty else { return Answer(ok: false, text: "Who should I look up?") }
        guard Self.lookable(name) else { return Answer(ok: false, text: "“\(name)” is too short to look up: say at least two letters of their name.") }
        if let refused = await contactsAllowed() { return Answer(ok: false, text: refused) }
        if let refused = mayRead(.contacts, note: "Jester read your contacts for “\(Self.clipped(name, 40))”") { return Answer(ok: false, text: refused) }
        let people = await Task.detached { Self.lookUp(name) }.value
        guard !people.isEmpty else { return Answer(ok: false, text: "I couldn’t find \(name) in the iPhone’s contacts.") }
        let shown = Array(people.prefix(5))
        let lines = shown.map { person -> String in
            let ways = person.phones.map { "\($0.label) \($0.value)" } + person.emails.map { "\($0.label) email \($0.value)" }
            return ways.isEmpty ? "\(person.name): no number or email" : "\(person.name): \(ways.joined(separator: ", "))"
        }
        let text = shown.count == 1 ? lines[0] + "." : "\(people.count > 5 ? "More than 5" : String(shown.count)) contacts match: \(lines.joined(separator: "; "))."
        return Answer(ok: true, text: text, data: ["people": shown.map(\.json)])
    }

    /** nil when his contacts may be read (asked now, the first time); else why not, in plain words. */
    private func contactsAllowed() async -> String? {
        switch CNContactStore.authorizationStatus(for: .contacts) {
        case .notDetermined:
            let granted = (try? await contacts.requestAccess(for: .contacts)) ?? false
            refresh()
            return granted ? nil : Self.refused("your contacts", "Contacts")
        case .denied:
            return Self.refused("your contacts", "Contacts")
        case .restricted:
            return "Contacts are restricted on this iPhone (Screen Time or a profile)."
        default:
            // Allowed: all of them, or (iOS 18) only those he chose.
            return nil
        }
    }

    private static func refused(_ what: String, _ setting: String) -> String {
        "Jester isn’t allowed to use \(what). You can allow it in Settings, under Jester › \(setting)."
    }

    // MARK: Reads, shown and counted

    /** What's read of his: each kind counted on its own. */
    private enum Reading: String {
        case contacts
        case reminders = "Reminders"
        case calendar
    }

    /** When each kind was read, over the last while (newest last). */
    private var readsAt: [Reading: [Date]] = [:]
    /** At most this many reads of one kind… */
    private static let mostReads = 12
    /** …in this long. */
    private static let readsOver: TimeInterval = 10 * 60

    /**
     * One read of something private on this iPhone (his contacts, Reminders, Calendar), shown as it happens and counted.
     * It's his server that asks, while his page is open, and a server that's been taken over could ask for all of it,
     * quietly. So each read puts a note over his screen for a few seconds ("Jester read your contacts for “Mom”"), and
     * past 12 of a kind in ten minutes the next are refused until it's quieter. nil when this one may go ahead.
     */
    private func mayRead(_ what: Reading, note: String) -> String? {
        let now = Date()
        var recent = (readsAt[what] ?? []).filter { now.timeIntervalSince($0) < Self.readsOver }
        guard recent.count < Self.mostReads else {
            readsAt[what] = recent
            let minutes = max(1, Int(((Self.readsOver - now.timeIntervalSince(recent[0])) / 60).rounded(.up)))
            NSLog("phone use: a read of %@ refused (%d in ten minutes)", what.rawValue, recent.count)
            Self.note("Jester stopped reading your \(what.rawValue) for now: asked too often")
            return "Jester has read your \(what.rawValue) \(recent.count) times in the last ten minutes, the most he may, so he’s stopped for now. Ask again in \(minutes) minute\(minutes == 1 ? "" : "s")."
        }
        recent.append(now)
        readsAt[what] = recent
        Self.note(note)
        return nil
    }

    /** At most `most` characters of what he said, for a note. */
    nonisolated static func clipped(_ text: String, _ most: Int) -> String {
        let line = oneLine(text)
        return line.count > most ? "\(line.prefix(most))…" : line
    }

    /**
     * A few words over Jester's screen for about three seconds: what was just read on this iPhone, or how a Control
     * Center button went. Not an alert: nothing waits on it, taps go through it, and VoiceOver reads it out as it comes.
     * It's put on the window itself, so it's seen over the "can't reach" card too.
     */
    static func note(_ words: String) {
        NoteView.show(words, on: shared.over?.view.window)
    }

    // MARK: Text and call drafts

    /** Who a draft goes to: the number or address, and the name to say; else why not. */
    private enum Reach {
        case to(address: String, who: String)
        case not(Answer)
    }

    /** A number as he gave it, if it is one (at least 3 digits, nothing but what a number's written with). */
    nonisolated static func number(_ to: String) -> String? {
        let digits = to.filter(\.isNumber)
        guard digits.count >= 3, to.allSatisfy({ $0.isNumber || "+-(). #*,;".contains($0) }) else { return nil }
        return String(to.filter { $0.isNumber || "+#*,;".contains($0) })
    }

    private func reach(_ to: String, call: Bool) async -> Reach {
        if let number = Self.number(to) { return .to(address: number, who: to) }
        if !call, to.range(of: #"^[^@\s]+@[^@\s]+\.[^@\s]+$"#, options: .regularExpression) != nil { return .to(address: to, who: to) }
        guard Self.lookable(to) else { return .not(Answer(ok: false, text: "“\(to)” is too short to look up: say at least two letters of their name, or the number.")) }
        if let refused = await contactsAllowed() { return .not(Answer(ok: false, text: "I can’t look up \(to): \(refused)")) }
        if let refused = mayRead(.contacts, note: "Jester read your contacts for “\(Self.clipped(to, 40))”") { return .not(Answer(ok: false, text: refused)) }
        // Only the best fits come back (lookUp): one is the one meant; more, and he's asked which.
        let people = await Task.detached { Self.lookUp(to) }.value
        guard !people.isEmpty else { return .not(Answer(ok: false, text: "I couldn’t find \(to) in the iPhone’s contacts.")) }
        guard people.count == 1 else {
            let names = people.prefix(5).map(\.name)
            return .not(Answer(ok: false, text: "More than one contact matches \(to): \(names.joined(separator: ", ")). Which one?", data: ["people": Array(names)]))
        }
        let person = people[0]
        if let phone = person.bestPhone { return .to(address: phone.value, who: person.name) }
        if !call, let email = person.emails.first { return .to(address: email.value, who: person.name) }
        return .not(Answer(ok: false, text: call ? "\(person.name) has no phone number in your contacts." : "\(person.name) has no phone number or email in your contacts."))
    }

    /**
     * Whether a sheet or a question can go up over his page now; else why not. Only the app in the background is too
     * far: inactive is fine (iOS's own question, Contacts' say, just closing as the draft goes on).
     */
    private func readyToShow() -> String? {
        guard let over, over.view.window != nil, UIApplication.shared.applicationState != .background else { return "Jester’s app has to be open on the iPhone for that." }
        // A message sheet iOS took down without telling its delegate is closed, not open: said so to whoever's waiting.
        if let open = sheet, !open.isUp { open.closedUnseen() }
        guard over.presentedViewController == nil, sheet == nil else { return "Something is already open over Jester’s screen. Close it, then ask again." }
        return nil
    }

    /**
     * Apple's message sheet, filled in, over his page. Answered with what the user did (Send or Cancel), or, if he's
     * still looking at it when his server would stop waiting (`deadline`, from when it was asked), that it's there for
     * him to send.
     */
    private func textDraft(_ args: [String: Any], until deadline: Date) async -> Answer {
        guard MFMessageComposeViewController.canSendText() else { return Answer(ok: false, text: "This iPhone can’t send texts (Messages isn’t set up on it).") }
        let to = Self.words(args, "to", most: 200)
        let body = Self.words(args, "text", most: 4000)
        guard !to.isEmpty else { return Answer(ok: false, text: "Who is the text for?") }
        if let why = readyToShow() { return Answer(ok: false, text: why) }
        let address: String
        let who: String
        switch await reach(to, call: false) {
        case .not(let answer): return answer
        case .to(let found, let name): (address, who) = (found, name)
        }
        // Asked again: a contacts question may have been up meanwhile.
        if let why = readyToShow() { return Answer(ok: false, text: why) }
        guard let over else { return Answer(ok: false, text: "Jester’s app has to be open on the iPhone for that.") }
        // His server has stopped waiting (iOS's question took that long): a sheet now would answer no one.
        guard deadline.timeIntervalSinceNow > 1 else {
            return Answer(ok: false, text: "Getting the text to \(who) ready took too long, so it wasn’t opened. Ask again.", data: ["state": "not opened", "to": who])
        }
        let compose = MFMessageComposeViewController()
        compose.recipients = [address]
        compose.body = body
        let result: MessageComposeResult? = await withCheckedContinuation { (waiting: CheckedContinuation<MessageComposeResult?, Never>) in
            let once = Once(waiting)
            let shown = MessageSheet { [weak self] result in
                self?.sheet = nil
                NSLog("phone use: text sheet closed (%@)", result == .sent ? "sent" : result == .cancelled ? "cancelled" : "failed")
                once.finish(result)
            }
            sheet = shown
            shown.compose = compose
            compose.messageComposeDelegate = shown
            // Swiped down, or taken down by iOS, it says so here too (unless Messages keeps its own watch on that).
            if let presentation = compose.presentationController, presentation.delegate == nil { presentation.delegate = shown }
            over.present(compose, animated: true)
            Task { @MainActor in
                let left = deadline.timeIntervalSinceNow
                if left > 0 { try? await Task.sleep(nanoseconds: UInt64(left * 1_000_000_000)) }
                once.finish(nil)
            }
        }
        switch result {
        case .sent?:
            return Answer(ok: true, text: "You sent the text to \(who).", data: ["state": "sent", "to": who])
        case .cancelled?:
            return Answer(ok: false, text: "The text to \(who) was closed without being sent.", data: ["state": "cancelled", "to": who])
        case nil:
            return Answer(ok: true, text: "The text to \(who) is on the iPhone’s screen; it goes only when you tap Send.", data: ["state": "open", "to": who])
        default:
            return Answer(ok: false, text: "Messages couldn’t send the text to \(who).", data: ["state": "failed", "to": who])
        }
    }

    /**
     * A number as tel: can dial it, and its extension: iOS dials no tel: link with * or # in it from an app, so what
     * comes after a pause, a wait, * or # (an extension, a code) is left off, for him to dial once the call connects.
     * A letter starts an extension too ("x2", "ext. 2"), rather than its digits running on into the number. nil when
     * there's nothing to dial: no number in front (a code like *67), or one spelled in letters (1-800-FLOWERS).
     */
    nonisolated static func dialed(_ number: String) -> (number: String, extension: String)? {
        var written = number
        if let letter = number.firstIndex(where: \.isLetter) {
            guard number[letter...].contains(where: \.isNumber) else { return nil }
            written = "\(number[..<letter]),\(number[letter...].filter { !$0.isLetter })"
        }
        let kept = written.filter { $0.isNumber || "+#*,;".contains($0) }
        let cut = kept.firstIndex { "#*,;".contains($0) } ?? kept.endIndex
        let digits = kept[..<cut].filter(\.isNumber)
        guard digits.count >= 3 else { return nil }
        return ((kept.hasPrefix("+") ? "+" : "") + digits, String(kept[cut...].filter { $0.isNumber || "#*".contains($0) }))
    }

    /**
     * tel:, so iOS asks "Call …?" itself: nothing calls until the user taps Call. Answered first, and opened a moment
     * after (openSoon): iOS's call screen puts Jester's app away, and his page's connection can go with it, so an
     * answer sent after could never reach his server.
     */
    private func callDraft(_ args: [String: Any]) async -> Answer {
        let to = Self.words(args, "to", most: 200)
        guard !to.isEmpty else { return Answer(ok: false, text: "Who should I call?") }
        if let why = readyToShow() { return Answer(ok: false, text: why) }
        let number: String
        let who: String
        switch await reach(to, call: true) {
        case .not(let answer): return answer
        case .to(let found, let name): (number, who) = (found, name)
        }
        guard let dial = Self.dialed(number) else {
            return Answer(ok: false, text: "I can’t dial \(number) from Jester’s app (iOS dials only plain numbers from apps), so you’ll need to dial it yourself.")
        }
        guard let url = URL(string: "tel:\(dial.number)"), UIApplication.shared.canOpenURL(url) else {
            return Answer(ok: false, text: "This iPhone can’t make calls.")
        }
        openSoon(url)
        let shown = who == to ? number : "\(who) (\(number))"
        let left = dial.extension.isEmpty ? "" : " I left off the extension, \(dial.extension); dial it once the call connects."
        var data: [String: Any] = ["to": who, "number": number, "dialed": dial.number]
        if !dial.extension.isEmpty { data["extension"] = dial.extension }
        return Answer(ok: true, text: "Calling \(shown) — confirm on your iPhone.\(left)", data: data)
    }

    // MARK: Music

    private func music(_ args: [String: Any]) async -> Answer {
        var action = Self.words(args, "action").lowercased()
        let name = Self.words(args, "name", most: 200)
        if action.isEmpty, ["play", "pause", "next", "previous", "now", "stop", "skip", "resume", "back"].contains(Self.words(args, "text").lowercased()) {
            action = Self.words(args, "text").lowercased()
        }
        let player = MPMusicPlayerController.systemMusicPlayer
        if !name.isEmpty, action.isEmpty || action == "play" { return await play(name, on: player) }
        switch action {
        case "pause", "stop":
            guard player.playbackState == .playing else {
                return Answer(ok: false, text: "The Music app isn’t playing anything. Jester can pause only the Music app, not others like Spotify.")
            }
            player.pause()
            return Answer(ok: true, text: "Paused the music.")
        case "next", "skip", "previous", "back":
            return await skip(forward: action == "next" || action == "skip", on: player)
        case "now":
            if let refused = await musicAllowed() { return Answer(ok: false, text: refused) }
            guard let item = player.nowPlayingItem, player.playbackState == .playing || player.playbackState == .paused else {
                return Answer(ok: true, text: "Nothing’s playing in the Music app.", data: ["playing": false])
            }
            let title = item.title ?? "a song"
            let by = item.artist.map { " by \($0)" } ?? ""
            let state = player.playbackState == .playing ? "Playing" : "Paused on"
            return Answer(ok: true, text: "\(state) “\(title)”\(by).", data: ["playing": player.playbackState == .playing, "title": title, "artist": item.artist ?? "", "album": item.albumTitle ?? ""])
        default:
            // Play with nothing named: what's queued in the Music app, if anything is.
            switch await queued(player) {
            case .nothing:
                return Answer(ok: false, text: "Nothing’s queued in the Music app. Name a song, album, artist or playlist from your library, and I’ll play that.")
            case .unknown:
                player.play()
                return Answer(ok: true, text: "Asked the Music app to play. Without access to your music library, Jester can’t see what’s queued.")
            case .song(let item):
                if player.playbackState == .playing {
                    return Answer(ok: true, text: "The Music app is already playing \(Self.called(item)).", data: Self.playing(item))
                }
                player.play()
                return Answer(ok: true, text: "Playing \(Self.called(item)) in the Music app.", data: Self.playing(item))
            }
        }
    }

    /** What the Music app has now: a song, nothing at all, or unknown (his library can't be read, so neither can that). */
    private enum Queued {
        case song(MPMediaItem)
        case nothing
        case unknown
    }

    /**
     * What's queued in the Music app, asked of his library (iOS asks him the first time). Something playing with no
     * song to show (a radio station) is unknown, not nothing.
     */
    private func queued(_ player: MPMusicPlayerController) async -> Queued {
        guard await musicAllowed() == nil else { return .unknown }
        if let item = player.nowPlayingItem { return .song(item) }
        return player.playbackState == .playing ? .unknown : .nothing
    }

    /** "“Yesterday” by The Beatles", as said. */
    private static func called(_ item: MPMediaItem) -> String {
        "“\(item.title ?? "a song")”\(item.artist.map { " by \($0)" } ?? "")"
    }

    private static func playing(_ item: MPMediaItem) -> [String: Any] {
        ["title": item.title ?? "", "artist": item.artist ?? "", "album": item.albumTitle ?? ""]
    }

    /** Whether two are the same song: by his library's id, else Apple Music's (a song streamed has no library id), else by name. */
    private static func same(_ one: MPMediaItem, _ other: MPMediaItem) -> Bool {
        if one.persistentID != 0, other.persistentID != 0 { return one.persistentID == other.persistentID }
        let stored = [one.playbackStoreID, other.playbackStoreID]
        if !stored.contains(where: { $0.isEmpty || $0 == "0" }) { return stored[0] == stored[1] }
        return one.title == other.title && one.artist == other.artist
    }

    /**
     * The next song, or the one before, said as it went: nothing queued is said so, never "skipped" to nothing; and
     * a next with none after it (the music stopped) isn't taken for one that worked.
     */
    private func skip(forward: Bool, on player: MPMusicPlayerController) async -> Answer {
        switch await queued(player) {
        case .nothing:
            return Answer(ok: false, text: "Nothing’s playing or queued in the Music app, so there’s no song to \(forward ? "skip to" : "go back to"). Jester works only the Music app, not others like Spotify.")
        case .unknown:
            if forward { player.skipToNextItem() } else { player.skipToPreviousItem() }
            return Answer(ok: true, text: "Asked the Music app to \(forward ? "skip to the next song" : "go back a song"). Without access to your music library, Jester can’t see what’s queued.")
        case .song(let before):
            if forward { player.skipToNextItem() } else { player.skipToPreviousItem() }
            // The Music app moves on in its own time: a moment, then what's on now.
            try? await Task.sleep(nanoseconds: 400_000_000)
            guard let now = player.nowPlayingItem else {
                return Answer(ok: false, text: forward ? "There was no next song in the Music app’s queue, so the music stopped." : "There was no song before this one in the Music app’s queue.")
            }
            if Self.same(now, before) {
                return forward ? Answer(ok: false, text: "The Music app is still on \(Self.called(now)): there may be no next song in its queue.", data: Self.playing(now))
                               : Answer(ok: true, text: "Back to the start of \(Self.called(now)).", data: Self.playing(now))
            }
            return Answer(ok: true, text: "\(forward ? "Skipped to" : "Went back to") \(Self.called(now)).", data: Self.playing(now))
        }
    }

    /** nil when his music library may be read (asked now, the first time); else why not. */
    private func musicAllowed() async -> String? {
        switch MPMediaLibrary.authorizationStatus() {
        case .authorized:
            return nil
        case .notDetermined:
            let status = await withCheckedContinuation { (answered: CheckedContinuation<MPMediaLibraryAuthorizationStatus, Never>) in
                MPMediaLibrary.requestAuthorization { answered.resume(returning: $0) }
            }
            refresh()
            return status == .authorized ? nil : Self.refused("your music library", "Media & Apple Music")
        case .denied:
            return Self.refused("your music library", "Media & Apple Music")
        case .restricted:
            return "The music library is restricted on this iPhone."
        @unknown default:
            return nil
        }
    }

    /** Something from his library found to play: the queue, and what to say. */
    private struct Found {
        let queue: MPMediaItemCollection
        let said: String
        let data: [String: Any]
    }

    private func play(_ name: String, on player: MPMusicPlayerController) async -> Answer {
        if let refused = await musicAllowed() { return Answer(ok: false, text: "I can’t play from your library: \(refused)") }
        guard let found = Self.find(name) else {
            return Answer(ok: false, text: "I couldn’t find “\(name)” in the Music app’s library on this iPhone.")
        }
        player.setQueue(with: found.queue)
        player.play()
        return Answer(ok: true, text: found.said, data: found.data)
    }

    /**
     * A playlist, album, artist or song in his library by that name: an exact name first (in that order), then one
     * that has the name in it. "X by Y" looks for a song or album X by Y first.
     */
    private static func find(_ name: String) -> Found? {
        func query(_ base: MPMediaQuery, _ pairs: [(String, String)]) -> MPMediaQuery {
            for (property, value) in pairs {
                base.addFilterPredicate(MPMediaPropertyPredicate(value: value, forProperty: property, comparisonType: .contains))
            }
            return base
        }
        if let split = name.range(of: " by ", options: [.caseInsensitive, .backwards]) {
            let title = String(name[..<split.lowerBound]).trimmingCharacters(in: .whitespaces)
            let artist = String(name[split.upperBound...]).trimmingCharacters(in: .whitespaces)
            if !title.isEmpty, !artist.isEmpty {
                let songs = query(.songs(), [(MPMediaItemPropertyTitle, title), (MPMediaItemPropertyArtist, artist)]).items ?? []
                if let song = songs.first(where: { folded($0.title ?? "") == folded(title) }) ?? songs.first { return found(song: song) }
                let albums = query(.albums(), [(MPMediaItemPropertyAlbumTitle, title), (MPMediaItemPropertyArtist, artist)]).collections ?? []
                if let album = albums.first { return found(album: album) }
            }
        }
        let wanted = folded(name)
        let lists = (query(.playlists(), [(MPMediaPlaylistPropertyName, name)]).collections as? [MPMediaPlaylist]) ?? []
        let albums = query(.albums(), [(MPMediaItemPropertyAlbumTitle, name)]).collections ?? []
        let byArtist = query(.songs(), [(MPMediaItemPropertyArtist, name)]).items ?? []
        let songs = query(.songs(), [(MPMediaItemPropertyTitle, name)]).items ?? []
        if let list = lists.first(where: { folded($0.name ?? "") == wanted }) { return found(playlist: list) }
        if let album = albums.first(where: { folded($0.representativeItem?.albumTitle ?? "") == wanted }) { return found(album: album) }
        let artistExact = byArtist.filter { folded($0.artist ?? "") == wanted }
        if !artistExact.isEmpty { return found(artist: artistExact) }
        if let song = songs.first(where: { folded($0.title ?? "") == wanted }) { return found(song: song) }
        if let list = lists.first { return found(playlist: list) }
        if let album = albums.first { return found(album: album) }
        if !byArtist.isEmpty { return found(artist: byArtist) }
        if let song = songs.first { return found(song: song) }
        return nil
    }

    private static func found(playlist: MPMediaPlaylist) -> Found {
        let name = playlist.name ?? "your playlist"
        return Found(queue: playlist, said: "Playing your playlist “\(name)”.", data: ["kind": "playlist", "name": name])
    }

    private static func found(album: MPMediaItemCollection) -> Found {
        let item = album.representativeItem
        let name = item?.albumTitle ?? "the album"
        let artist = item?.albumArtist ?? item?.artist
        return Found(queue: album, said: "Playing the album “\(name)”\(artist.map { " by \($0)" } ?? "").", data: ["kind": "album", "name": name, "artist": artist ?? ""])
    }

    private static func found(artist songs: [MPMediaItem]) -> Found {
        let artist = songs.first?.artist ?? "them"
        return Found(queue: MPMediaItemCollection(items: songs), said: "Playing songs by \(artist).", data: ["kind": "artist", "name": artist, "songs": songs.count])
    }

    private static func found(song: MPMediaItem) -> Found {
        let title = song.title ?? "the song"
        return Found(queue: MPMediaItemCollection(items: [song]), said: "Playing “\(title)”\(song.artist.map { " by \($0)" } ?? "").",
                     data: ["kind": "song", "name": title, "artist": song.artist ?? ""])
    }

    // MARK: Apple Reminders and Calendar

    /** nil when Reminders (or the Calendar) may be used (asked now, the first time); else why not. */
    private func calendarAllowed(_ type: EKEntityType, reading: Bool) async -> String? {
        let what = type == .reminder ? "your Reminders" : "your Calendar"
        let setting = type == .reminder ? "Reminders" : "Calendars"
        switch EKEventStore.authorizationStatus(for: type) {
        case .fullAccess:
            return nil
        case .notDetermined:
            let granted: Bool
            do {
                granted = type == .reminder ? try await store.requestFullAccessToReminders() : try await store.requestFullAccessToEvents()
            } catch {
                granted = false
            }
            // A store made before access was given can show no lists: a fresh one sees them.
            if granted { store = EKEventStore() }
            refresh()
            return granted ? nil : Self.refused(what, setting)
        case .writeOnly:
            return reading ? "Jester may only add to \(what), not read it. You can allow full access in Settings, under Jester › \(setting)." : nil
        case .denied:
            return Self.refused(what, setting)
        case .restricted:
            return "\(type == .reminder ? "Reminders are" : "The Calendar is") restricted on this iPhone."
        default:
            return nil
        }
    }

    /** add (the default with text) or list (the default without). */
    private static func adding(_ args: [String: Any]) -> Bool {
        let action = words(args, "action").lowercased()
        return action.isEmpty ? !words(args, "text").isEmpty : action == "add"
    }

    /** A Reminders list or calendar by the name he gave, if there is one. */
    private func calendar(named name: String, for type: EKEntityType) -> EKCalendar? {
        guard !name.isEmpty else { return nil }
        let wanted = Self.folded(name)
        let all = store.calendars(for: type)
        return all.first { Self.folded($0.title) == wanted } ?? all.first { Self.folded($0.title).contains(wanted) }
    }

    private func reminder(_ args: [String: Any]) async -> Answer {
        let adding = Self.adding(args)
        if let refused = await calendarAllowed(.reminder, reading: !adding) { return Answer(ok: false, text: refused) }
        let listName = Self.words(args, "list", most: 80)
        let named = calendar(named: listName, for: .reminder)
        let at = Self.when(args["at"])
        if !Self.words(args, "at").isEmpty, at == nil { return Answer(ok: false, text: "I couldn’t tell when “\(Self.words(args, "at"))” is.") }
        if adding {
            let text = Self.words(args, "text", most: 300)
            guard !text.isEmpty else { return Answer(ok: false, text: "What should the reminder say?") }
            guard let list = named ?? store.defaultCalendarForNewReminders() else { return Answer(ok: false, text: "There’s no Reminders list on this iPhone to add it to.") }
            let reminder = EKReminder(eventStore: store)
            reminder.title = text
            reminder.calendar = list
            if let at {
                var parts = Calendar.current.dateComponents(at.allDay ? [.year, .month, .day] : [.year, .month, .day, .hour, .minute], from: at.date)
                if !at.allDay {
                    parts.timeZone = TimeZone.current
                    reminder.addAlarm(EKAlarm(absoluteDate: at.date))
                }
                reminder.dueDateComponents = parts
            }
            do {
                try store.save(reminder, commit: true)
            } catch {
                return Answer(ok: false, text: "Reminders wouldn’t save it (\(error.localizedDescription)).")
            }
            let missing = !listName.isEmpty && named == nil ? " There’s no list called “\(listName)”, so it went in \(list.title)." : ""
            let due = at.map { ", due \(Self.said($0))" } ?? ""
            return Answer(ok: true, text: "Added “\(text)” to \(list.title)\(due).\(missing)",
                          data: ["title": text, "list": list.title, "due": at.map { Self.stamp($0) } ?? ""])
        }
        // What's due: by the end of the day he named, else everything not done yet. Shown and counted (mayRead).
        if let refused = mayRead(.reminders, note: "Jester read your reminders\(named.map { " in “\(Self.clipped($0.title, 30))”" } ?? "")") {
            return Answer(ok: false, text: refused)
        }
        let end = at.map { Calendar.current.date(byAdding: .day, value: 1, to: Calendar.current.startOfDay(for: $0.date)) ?? $0.date }
        let predicate = store.predicateForIncompleteReminders(withDueDateStarting: nil, ending: end, calendars: named.map { [$0] })
        let rows: [Due] = await withCheckedContinuation { (fetched: CheckedContinuation<[Due], Never>) in
            _ = store.fetchReminders(matching: predicate) { found in
                let rows = (found ?? []).map { reminder in
                    let parts = reminder.dueDateComponents
                    return Due(title: reminder.title ?? "", list: reminder.calendar?.title ?? "", date: parts.flatMap { Calendar.current.date(from: $0) }, allDay: parts?.hour == nil)
                }
                fetched.resume(returning: rows)
            }
        }
        let sorted = rows.sorted { ($0.date ?? .distantFuture) < ($1.date ?? .distantFuture) }
        let place = named.map { " in \($0.title)" } ?? ""
        let by = at.map { " due by \(Self.dayWords($0.date))" } ?? ""
        guard !sorted.isEmpty else { return Answer(ok: true, text: "No reminders\(place)\(by).", data: ["reminders": []]) }
        let most = 15
        let said = sorted.prefix(most).map { row in row.date.map { "\(row.title) (\(Self.said(When(date: $0, allDay: row.allDay))))" } ?? row.title }
        let more = sorted.count > most ? ", and \(sorted.count - most) more" : ""
        return Answer(ok: true, text: "\(sorted.count) reminder\(sorted.count == 1 ? "" : "s")\(place)\(by): \(said.joined(separator: "; "))\(more).",
                      data: ["reminders": sorted.prefix(50).map { ["title": $0.title, "list": $0.list, "due": $0.date.map { Self.stamp(When(date: $0, allDay: false)) } ?? ""] }])
    }

    /** A reminder not done yet, as read for him. */
    private struct Due: Sendable {
        let title: String
        let list: String
        let date: Date?
        let allDay: Bool
    }

    private func event(_ args: [String: Any]) async -> Answer {
        let adding = Self.adding(args)
        if let refused = await calendarAllowed(.event, reading: !adding) { return Answer(ok: false, text: refused) }
        let at = Self.when(args["at"])
        if !Self.words(args, "at").isEmpty, at == nil { return Answer(ok: false, text: "I couldn’t tell when “\(Self.words(args, "at"))” is.") }
        if adding {
            let text = Self.words(args, "text", most: 300)
            guard !text.isEmpty else { return Answer(ok: false, text: "What’s the event?") }
            guard let at else { return Answer(ok: false, text: "When is it? I need a day, and a time unless it’s all day.") }
            let listName = Self.words(args, "list", most: 80)
            guard let calendar = calendar(named: listName, for: .event) ?? store.defaultCalendarForNewEvents else {
                return Answer(ok: false, text: "There’s no calendar on this iPhone to add it to.")
            }
            let until = Self.when(args["until"])
            let event = EKEvent(eventStore: store)
            event.title = text
            event.calendar = calendar
            event.isAllDay = at.allDay
            event.startDate = at.date
            var end = until?.date ?? at.date.addingTimeInterval(at.allDay ? 0 : 3600)
            if end < at.date || (!at.allDay && end == at.date) { end = at.date.addingTimeInterval(3600) }
            event.endDate = end
            do {
                try store.save(event, span: .thisEvent, commit: true)
            } catch {
                return Answer(ok: false, text: "Calendar wouldn’t save it (\(error.localizedDescription)).")
            }
            let ends = !at.allDay && until != nil ? " until \(Self.timeWords(end))" : ""
            return Answer(ok: true, text: "Added “\(text)” to your \(calendar.title) calendar, \(Self.said(at))\(ends).",
                          data: ["title": text, "calendar": calendar.title, "start": Self.stamp(at), "end": Self.stamp(When(date: end, allDay: at.allDay))])
        }
        let day = Calendar.current.startOfDay(for: at?.date ?? Date())
        guard let next = Calendar.current.date(byAdding: .day, value: 1, to: day) else { return Answer(ok: false, text: "I couldn’t tell which day.") }
        let dayName = Self.dayWords(day)
        // Shown and counted (mayRead), as every read of his is.
        if let refused = mayRead(.calendar, note: "Jester read your calendar for \(dayName)") { return Answer(ok: false, text: refused) }
        let found = store.events(matching: store.predicateForEvents(withStart: day, end: next, calendars: nil)).sorted { $0.startDate < $1.startDate }
        guard !found.isEmpty else { return Answer(ok: true, text: "Nothing on the calendar \(dayName).", data: ["events": []]) }
        let most = 20
        let said = found.prefix(most).map { event -> String in
            let title = (event.title ?? "").isEmpty ? "an event with no title" : event.title!
            return event.isAllDay ? "all day, \(title)" : "\(Self.timeWords(event.startDate)), \(title)"
        }
        let more = found.count > most ? "; and \(found.count - most) more" : ""
        let first = dayName.prefix(1).uppercased() + dayName.dropFirst()
        return Answer(ok: true, text: "\(first): \(said.joined(separator: "; "))\(more).",
                      data: ["events": found.prefix(50).map { ["title": $0.title ?? "", "calendar": $0.calendar?.title ?? "", "allDay": $0.isAllDay,
                                                                "start": Self.stamp(When(date: $0.startDate, allDay: false)), "end": Self.stamp(When(date: $0.endDate, allDay: false))] }])
    }

    // MARK: When

    /** A time he gave: the moment, and whether it's a whole day (no time said). */
    struct When: Equatable, Sendable {
        let date: Date
        let allDay: Bool
    }

    /**
     * `at` or `until` as his server sends it: "2026-12-19 17:00", "2026-12-19" (a day), ISO 8601 with a zone, ms since
     * 1970, or plain words ("tomorrow at 5pm", "today"), read in this iPhone's time zone.
     */
    nonisolated static func when(_ raw: Any?, now: Date = Date()) -> When? {
        if let number = raw as? NSNumber, CFGetTypeID(number) != CFBooleanGetTypeID() {
            let value = number.doubleValue
            guard value.isFinite, value > 0 else { return nil }
            return When(date: Date(timeIntervalSince1970: value > 100_000_000_000 ? value / 1000 : value), allDay: false)
        }
        guard let text = (raw as? String)?.trimmingCharacters(in: .whitespacesAndNewlines), !text.isEmpty else { return nil }
        let lower = text.lowercased()
        let calendar = Calendar.current
        if lower == "today" { return When(date: calendar.startOfDay(for: now), allDay: true) }
        if lower == "tomorrow", let day = calendar.date(byAdding: .day, value: 1, to: calendar.startOfDay(for: now)) { return When(date: day, allDay: true) }
        let local = DateFormatter()
        local.locale = Locale(identifier: "en_US_POSIX")
        local.timeZone = TimeZone.current
        local.calendar = Calendar(identifier: .gregorian)
        if text.range(of: #"^\d{4}-\d{2}-\d{2}$"#, options: .regularExpression) != nil {
            local.dateFormat = "yyyy-MM-dd"
            return local.date(from: text).map { When(date: $0, allDay: true) }
        }
        for format in ["yyyy-MM-dd HH:mm", "yyyy-MM-dd'T'HH:mm", "yyyy-MM-dd HH:mm:ss", "yyyy-MM-dd'T'HH:mm:ss"] {
            local.dateFormat = format
            if let date = local.date(from: text) { return When(date: date, allDay: false) }
        }
        let iso = ISO8601DateFormatter()
        for options: ISO8601DateFormatter.Options in [[.withInternetDateTime], [.withInternetDateTime, .withFractionalSeconds]] {
            iso.formatOptions = options
            if let date = iso.date(from: text) { return When(date: date, allDay: false) }
        }
        guard let detector = try? NSDataDetector(types: NSTextCheckingResult.CheckingType.date.rawValue),
              let match = detector.firstMatch(in: text, options: [], range: NSRange(text.startIndex..., in: text)), let date = match.date else { return nil }
        // No time in the words ("tomorrow", "next Friday"): the whole day.
        let timed = lower.range(of: #"\d|noon|midnight|morning|afternoon|evening|night|tonight"#, options: .regularExpression) != nil
        return timed ? When(date: date, allDay: false) : When(date: calendar.startOfDay(for: date), allDay: true)
    }

    /** "today", "tomorrow", "Friday", "Friday, January 9" as he'd say a day. */
    nonisolated static func dayWords(_ date: Date, now: Date = Date()) -> String {
        let calendar = Calendar.current
        if calendar.isDate(date, inSameDayAs: now) { return "today" }
        let days = calendar.dateComponents([.day], from: calendar.startOfDay(for: now), to: calendar.startOfDay(for: date)).day ?? 99
        if days == 1 { return "tomorrow" }
        if days == -1 { return "yesterday" }
        let format = DateFormatter()
        format.locale = Locale.current
        if days > 1, days < 7 {
            format.setLocalizedDateFormatFromTemplate("EEEE")
        } else {
            format.setLocalizedDateFormatFromTemplate(calendar.component(.year, from: date) == calendar.component(.year, from: now) ? "EEEEMMMMd" : "EEEEMMMMdy")
        }
        return format.string(from: date)
    }

    /** "5:00 PM", as this iPhone writes a time. */
    nonisolated static func timeWords(_ date: Date) -> String {
        let format = DateFormatter()
        format.locale = Locale.current
        format.dateStyle = .none
        format.timeStyle = .short
        return format.string(from: date)
    }

    /** "tomorrow at 5:00 PM", or "Friday" for a whole day. */
    nonisolated static func said(_ when: When) -> String {
        when.allDay ? dayWords(when.date) : "\(dayWords(when.date)) at \(timeWords(when.date))"
    }

    /** For `data`: "2026-12-19" for a day, else ISO 8601 with this iPhone's offset. */
    nonisolated static func stamp(_ when: When) -> String {
        if when.allDay {
            let day = DateFormatter()
            day.locale = Locale(identifier: "en_US_POSIX")
            day.timeZone = TimeZone.current
            day.dateFormat = "yyyy-MM-dd"
            return day.string(from: when.date)
        }
        let iso = ISO8601DateFormatter()
        iso.timeZone = TimeZone.current
        iso.formatOptions = [.withInternetDateTime]
        return iso.string(from: when.date)
    }

    // MARK: Arguments

    /** A text argument, trimmed and cut to `most` characters ("" when it isn't there or isn't text). */
    nonisolated static func words(_ args: [String: Any], _ key: String, most: Int = 2000) -> String {
        let text: String
        if let given = args[key] as? String {
            text = given
        } else if let number = args[key] as? NSNumber, CFGetTypeID(number) != CFBooleanGetTypeID() {
            text = number.stringValue
        } else {
            return ""
        }
        return String(text.trimmingCharacters(in: .whitespacesAndNewlines).prefix(most))
    }

    /** `level`, 0 to 100, if it's given as a number ("40" and "40%" too). */
    nonisolated static func level(_ args: [String: Any]) -> Double? {
        var value: Double?
        if let number = args["level"] as? NSNumber, CFGetTypeID(number) != CFBooleanGetTypeID() {
            value = number.doubleValue
        } else if let text = args["level"] as? String {
            value = Double(text.replacingOccurrences(of: "%", with: "").trimmingCharacters(in: .whitespaces))
        }
        guard let value, value.isFinite else { return nil }
        return min(100, max(0, value))
    }
}

/** What the app can do now, behind a lock: set on main, read from wherever PhoneHands.state is asked. */
private final class UsesNow: @unchecked Sendable {
    private let lock = NSLock()
    private var now: [String] = []

    var ops: [String] {
        lock.lock()
        defer { lock.unlock() }
        return now
    }

    /** Whether it changed. */
    func set(_ next: [String]) -> Bool {
        lock.lock()
        defer { lock.unlock() }
        guard next != now else { return false }
        now = next
        return true
    }
}

/** A continuation resumed once, by whichever comes first: the user's tap or the time running out. */
@MainActor
private final class Once<Value> {
    private var waiting: CheckedContinuation<Value, Never>?

    init(_ waiting: CheckedContinuation<Value, Never>) {
        self.waiting = waiting
    }

    /** Whether it's been answered already. */
    var finished: Bool { waiting == nil }

    func finish(_ value: Value) {
        guard let waiting else { return }
        self.waiting = nil
        waiting.resume(returning: value)
    }
}

/**
 * The message sheet's delegate: takes the sheet down and says what the user did. Said once, however it closes: Send or
 * Cancel (Messages' own delegate call), swiped away (its presentation's), or found gone with neither said (closedUnseen:
 * iOS took it down, and the next draft would otherwise wait on it forever).
 */
@MainActor
private final class MessageSheet: NSObject, MFMessageComposeViewControllerDelegate, UIAdaptivePresentationControllerDelegate {
    private var done: ((MessageComposeResult) -> Void)?
    /** The sheet, while iOS keeps it. */
    weak var compose: MFMessageComposeViewController?

    init(done: @escaping (MessageComposeResult) -> Void) {
        self.done = done
    }

    /** Whether the sheet is still up: shown, and not on its way down. */
    var isUp: Bool {
        guard let compose else { return false }
        return compose.presentingViewController != nil && !compose.isBeingDismissed
    }

    nonisolated func messageComposeViewController(_ controller: MFMessageComposeViewController, didFinishWith result: MessageComposeResult) {
        MainActor.assumeIsolated {
            controller.dismiss(animated: true)
            finish(result)
        }
    }

    func presentationControllerDidDismiss(_ presentationController: UIPresentationController) {
        finish(.cancelled)
    }

    func closedUnseen() {
        finish(.cancelled)
    }

    private func finish(_ result: MessageComposeResult) {
        let done = self.done
        self.done = nil
        done?(result)
    }
}

/** PhoneUse.note's few words: a dark pill under the island, over everything, for a few seconds. */
@MainActor
private final class NoteView: UIView {
    /** The one up now: a newer note takes its place. */
    private static weak var showing: NoteView?

    static func show(_ words: String, on given: UIWindow?, for seconds: TimeInterval = 3) {
        let window = given ?? UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.flatMap(\.windows).first(where: \.isKeyWindow)
        guard let window else {
            NSLog("phone use: a note had no window to show on")
            return
        }
        showing?.removeFromSuperview()
        let note = NoteView(words)
        window.addSubview(note)
        NSLayoutConstraint.activate([
            note.topAnchor.constraint(equalTo: window.safeAreaLayoutGuide.topAnchor, constant: 8),
            note.centerXAnchor.constraint(equalTo: window.centerXAnchor),
            note.leadingAnchor.constraint(greaterThanOrEqualTo: window.leadingAnchor, constant: 16),
            note.trailingAnchor.constraint(lessThanOrEqualTo: window.trailingAnchor, constant: -16)
        ])
        showing = note
        UIView.animate(withDuration: 0.2) { note.alpha = 1 }
        // VoiceOver says it without moving his place on the page.
        UIAccessibility.post(notification: .announcement, argument: words)
        DispatchQueue.main.asyncAfter(deadline: .now() + seconds) { [weak note] in
            guard let note else { return }
            UIView.animate(withDuration: 0.3, animations: { note.alpha = 0 }, completion: { _ in note.removeFromSuperview() })
        }
    }

    private init(_ words: String) {
        super.init(frame: .zero)
        translatesAutoresizingMaskIntoConstraints = false
        alpha = 0
        // Seen, never in the way: a tap where it is reaches his page under it.
        isUserInteractionEnabled = false
        backgroundColor = UIColor(white: 0.11, alpha: 0.94)
        layer.cornerRadius = 16
        layer.cornerCurve = .continuous
        isAccessibilityElement = true
        accessibilityLabel = words
        accessibilityTraits = .staticText
        let label = UILabel()
        label.translatesAutoresizingMaskIntoConstraints = false
        label.text = words
        label.textColor = .white
        label.textAlignment = .center
        label.numberOfLines = 0
        label.font = .preferredFont(forTextStyle: .subheadline)
        label.adjustsFontForContentSizeCategory = true
        addSubview(label)
        NSLayoutConstraint.activate([
            label.topAnchor.constraint(equalTo: topAnchor, constant: 9),
            label.bottomAnchor.constraint(equalTo: bottomAnchor, constant: -9),
            label.leadingAnchor.constraint(equalTo: leadingAnchor, constant: 14),
            label.trailingAnchor.constraint(equalTo: trailingAnchor, constant: -14)
        ])
    }

    required init?(coder: NSCoder) {
        fatalError("Made in code only.")
    }
}
