import AppIntents
import Foundation

/*
 * Any one of his scripts' controls this phone can run, from Siri or a Shortcut (the user, 2026-12-18): "Lights: On",
 * "Projector: Off", "Lights: Brightness" with a level. They're the controls of each script whose settings his Mac has
 * sealed to this phone, as the phone's own script matcher lists them (OfflineJester): so they work with his server
 * down, and say what they did as his server would.
 *
 * Run in the app in front (openAppWhenRun): the lights' Bluetooth is only the app's there. A control that asks first
 * gets its yes and Face ID in the app (OfflineJester), and the phone has to be unlocked for any of them.
 */

/** One control of one held script, as Siri and Shortcuts offer it. */
struct ControlEntity: AppEntity {
    static var typeDisplayRepresentation: TypeDisplayRepresentation = "Jester Control"
    static var defaultQuery = ControlQuery()

    /** The script's block and the control's id, joined: what Shortcuts keeps for a saved one. */
    let id: String
    let name: String

    var displayRepresentation: DisplayRepresentation {
        DisplayRepresentation(title: "\(name)")
    }

    /** Between a block's id and its control's: a character neither has. */
    private static let joint = "\u{1F}"

    static func key(of control: OfflineControl) -> String {
        control.block + joint + control.control
    }

    /** "Lights: On": the script's name and the control's, unless the control's already says the script's. */
    @MainActor
    static func of(_ control: OfflineControl, names: [String: [String: Any]]) -> ControlEntity {
        let script = (names[control.block]?["name"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        let label = control.label.trimmingCharacters(in: .whitespacesAndNewlines)
        let name: String
        if script.isEmpty || label.lowercased().hasPrefix(script.lowercased()) {
            name = label.isEmpty ? control.control : label
        } else {
            name = "\(script): \(label.isEmpty ? control.control : label)"
        }
        return ControlEntity(id: key(of: control), name: name)
    }

    /** Every control this phone can run now, with its entity. */
    @MainActor
    static func all() -> [(control: OfflineControl, entity: ControlEntity)] {
        let names = PhoneHands.shared.manifests()
        return OfflineJester.shared.controls().map { ($0, of($0, names: names)) }
    }
}

struct ControlQuery: EntityStringQuery {
    init() {}

    @MainActor
    func entities(for identifiers: [String]) async throws -> [ControlEntity] {
        let wanted = Set(identifiers)
        return ControlEntity.all().map(\.entity).filter { wanted.contains($0.id) }
    }

    @MainActor
    func suggestedEntities() async throws -> [ControlEntity] {
        ControlEntity.all().map(\.entity)
    }

    @MainActor
    func entities(matching string: String) async throws -> [ControlEntity] {
        let asked = string.lowercased().split(whereSeparator: { !$0.isLetter && !$0.isNumber })
        guard !asked.isEmpty else { return try await suggestedEntities() }
        return ControlEntity.all().map(\.entity).filter { entity in
            let name = entity.name.lowercased()
            return asked.allSatisfy { name.contains($0) }
        }
    }
}

/** "Run Lights: On with Jester", or a Shortcut's step: one control, with a level for a slider. */
struct RunControlIntent: AppIntent {
    static var title: LocalizedStringResource = "Run a Jester Control"
    static var description = IntentDescription("Runs one of your Jester scripts' controls from this iPhone, even with Jester's server down.")
    static var openAppWhenRun: Bool = true
    static var authenticationPolicy: IntentAuthenticationPolicy = .requiresAuthentication

    @Parameter(title: "Control", requestValueDialog: "Which one?")
    var control: ControlEntity

    @Parameter(title: "Level", description: "For a slider, like a brightness: how far.", requestValueDialog: "To what?")
    var value: Double?

    static var parameterSummary: some ParameterSummary {
        Summary("Run \(\.$control)") {
            \.$value
        }
    }

    init() {}
    init(control: ControlEntity, value: Double? = nil) {
        self.control = control
        self.value = value
    }

    @MainActor
    func perform() async throws -> some IntentResult & ProvidesDialog {
        guard let found = ControlEntity.all().first(where: { $0.entity.id == control.id })?.control else {
            return .result(dialog: "This iPhone doesn't have that one any more. Open Jester on your Mac to share your scripts again.")
        }
        // A slider needs its level: asked for, as Siri asks for anything it was given too little of.
        let slider = found.min != nil || found.max != nil
        if slider, value == nil { throw $value.needsValueError("To what?") }
        await AppSide.forward()
        let answer = await OfflineJester.shared.run(found, value: slider ? value : nil, locked: AppSide.fromOutside)
        NSLog("phone use: control %@ run from Siri or Shortcuts: %@", found.control, answer.ok ? "done" : "not done")
        return .result(dialog: "\(answer.said)")
    }
}
