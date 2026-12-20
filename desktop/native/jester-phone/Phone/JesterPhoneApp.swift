import SwiftUI

/*
 * Jester on an iPhone as an app of his own (the user, 2026-12-06: it asked for the microphone again "if I close it
 * completly and reopen it, fix that too"). His website, put on the Home Screen from Safari, is asked about the mic each
 * time it's opened fresh: iOS keeps no answer for those (WebKit bug 327237), and nothing a page does changes that. An
 * app keeps its own: iOS asks this one once, ever, and the app itself lets his page use the mic (Browser.swift), so
 * nothing asks again. Where the phone is (Whereabouts.swift) is the app's to answer too, for the same reason.
 *
 * Everything else is his website, as in Safari: the app shows his server's pages, and of its own only a box for his
 * server's address, if it wasn't built with one (scripts/phone.mjs builds it with the Mac's), and a card when his
 * server can't be reached.
 */
@main
struct JesterPhoneApp: App {
    /** For Apple's notification token, which only an app delegate is given (Notifier.swift). */
    @UIApplicationDelegateAdaptor(AppDelegate.self) private var delegate
    @StateObject private var jester = Jester()

    var body: some Scene {
        WindowGroup {
            JesterView(jester: jester)
                // His voice: loaded if it's here, fetched (on Wi-Fi) if it isn't (VoiceMaker.swift).
                .task { VoiceMaker.shared.start() }
                // jester-phone://helper?…: the helper app calling back once it's started (Helper/Helper.swift).
                .onOpenURL { Helper.shared.opened($0) }
        }
    }
}

/** His colours: the page's ground (its theme-color, #08060c) and the lilac of his icon's line. */
enum Look {
    static let inkUI = UIColor(red: 8 / 255, green: 6 / 255, blue: 12 / 255, alpha: 1)
    static let ink = Color(uiColor: inkUI)
    static let lilac = Color(red: 0xC9 / 255, green: 0xB8 / 255, blue: 1)
}

/** What the app knows: his server, and whether its page could be shown. */
@MainActor
final class Jester: ObservableObject {
    @Published private(set) var server: Server?
    /** Why his page couldn't be shown, in words: a card says so, with Try again. */
    @Published var trouble: String?
    /** The page to open first, once: a sign-in link just typed. Otherwise his server's own first page. */
    private(set) var firstPage: URL?
    weak var browser: BrowserController?

    /** The address typed here, kept. An empty one: forgotten on purpose, so the one built in isn't used either. */
    private static let kept = "server"

    init() {
        let typed = UserDefaults.standard.string(forKey: Self.kept)
        let built = Bundle.main.object(forInfoDictionaryKey: "JesterServer") as? String
        server = Server.parse(typed ?? built ?? "")?.server
    }

    /** An address typed: nil, and his page opens; or why not, in words. */
    func use(_ typed: String) -> String? {
        guard let parsed = Server.parse(typed) else {
            return "That isn’t a server’s address. It looks like jester.your-tailnet.ts.net."
        }
        UserDefaults.standard.set(parsed.server.origin.absoluteString, forKey: Self.kept)
        firstPage = parsed.page
        trouble = nil
        server = parsed.server
        return nil
    }

    func forget() {
        UserDefaults.standard.set("", forKey: Self.kept)
        firstPage = nil
        trouble = nil
        server = nil
    }

    func retry() {
        trouble = nil
        browser?.retry()
    }
}

struct JesterView: View {
    @ObservedObject var jester: Jester

    var body: some View {
        ZStack {
            Look.ink.ignoresSafeArea()
            if let server = jester.server {
                BrowserView(jester: jester, server: server)
                    // Edge to edge: his page is drawn under the status bar, the island and the home indicator, and
                    // keeps clear of them, and of the keyboard, itself (env(safe-area-inset-*), visualViewport).
                    .ignoresSafeArea()
                    .id(server)
                VoiceFetching(voice: VoiceMaker.shared)
                if let trouble = jester.trouble {
                    TroubleCard(trouble: trouble, retry: jester.retry, change: jester.forget)
                }
            } else {
                AddressForm(jester: jester)
            }
        }
        .preferredColorScheme(.dark)
    }
}

/**
 * His server couldn't be reached: why, Try again, and another address. Meanwhile his scripts still run from this
 * iPhone, held here and sealed by his Mac: "Talk to Jester here" (Offline/OfflineView.swift).
 */
struct TroubleCard: View {
    let trouble: String
    let retry: () -> Void
    let change: () -> Void
    @State private var offline = false

    var body: some View {
        ZStack {
            Look.ink.opacity(0.9).ignoresSafeArea()
            VStack(alignment: .leading, spacing: 12) {
                Text("Jester’s server can’t be reached right now.").font(.headline)
                Text(trouble).font(.subheadline).foregroundStyle(.secondary)
                HStack {
                    Button("Change address", action: change).buttonStyle(.bordered).tint(Look.lilac)
                    Spacer()
                    Button("Try again", action: retry).buttonStyle(.borderedProminent).tint(Look.lilac).foregroundStyle(.black)
                }
                .padding(.top, 4)
                Button { offline = true } label: {
                    Label("Talk to Jester here", systemImage: "mic").frame(maxWidth: .infinity)
                }
                .buttonStyle(.bordered)
                .tint(Look.lilac)
            }
            .padding(20)
            .background(RoundedRectangle(cornerRadius: 20, style: .continuous).fill(Color(white: 0.11)))
            .frame(maxWidth: 520)
            .padding(20)
        }
        .fullScreenCover(isPresented: $offline) {
            OfflineView(close: { offline = false }, retry: retry)
        }
    }
}

/** The first time, with no address built in: his server's, typed or pasted once. */
struct AddressForm: View {
    @ObservedObject var jester: Jester
    @State private var typed = ""
    @State private var problem = ""

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            Text("Jester").font(.largeTitle.weight(.semibold))
            Text("His server’s address, or a sign-in link (Settings › Copy a sign-in link, on a device that’s signed in).")
                .foregroundStyle(.secondary)
            TextField("jester.your-tailnet.ts.net", text: $typed)
                .textInputAutocapitalization(.never)
                .autocorrectionDisabled()
                .keyboardType(.URL)
                .submitLabel(.go)
                .onSubmit(go)
                .padding(12)
                .background(RoundedRectangle(cornerRadius: 12, style: .continuous).fill(Color.white.opacity(0.08)))
            if !problem.isEmpty {
                Text(problem).font(.subheadline).foregroundStyle(.red)
            }
            Button("Open Jester", action: go)
                .buttonStyle(.borderedProminent)
                .tint(Look.lilac)
                .foregroundStyle(.black)
        }
        .padding(24)
        .frame(maxWidth: 520)
    }

    private func go() {
        problem = jester.use(typed) ?? ""
    }
}

/** His voice coming to this phone, once (VoiceMaker.swift): a slim note under the island while it's fetched. */
struct VoiceFetching: View {
    @ObservedObject var voice: VoiceMaker

    var body: some View {
        VStack {
            if voice.stage == .fetching || voice.stage == .unpacking {
                HStack(spacing: 8) {
                    ProgressView(value: voice.stage == .unpacking ? 1 : voice.progress).progressViewStyle(.circular).tint(Look.lilac).scaleEffect(0.7)
                    Text(voice.stage == .unpacking ? "Setting up Jester’s voice on this phone" : "Getting Jester’s voice for this phone · \(Int(voice.progress * 100))%")
                        .font(.caption)
                        .foregroundStyle(.secondary)
                }
                .padding(.horizontal, 12)
                .padding(.vertical, 6)
                .background(Capsule().fill(Color(white: 0.11).opacity(0.92)))
                .padding(.top, 4)
                .transition(.opacity)
            }
            Spacer()
        }
        .allowsHitTesting(false)
        .animation(.easeInOut(duration: 0.3), value: voice.stage)
    }
}
