// Modified for Jester (2026): from Stardive Core/StardiveProtocol (Apache-2.0), cut to what the iPhone app uses: the
// model, speech and status types are gone, `Action` keeps only what touches the phone, a ScreenElement also carries
// its raw name and value, and an Observation the name of the app in front.
import Foundation

// MARK: - What the agent sees

/// A control the user can see, taken from the runner's element list.
public struct ScreenElement: Sendable, Equatable, Codable {
    /// 1-based position in the list shown to the model. `Action.tap(element:)` refers to it.
    public var index: Int
    /// The accessibility type, such as "Button", "Key", "TextField" or "Cell".
    public var kind: String
    /// The label shown to a model, with the value folded in where it carries state ("Wi-Fi (on)").
    public var label: String
    /// The accessibility identifier; empty when the element has none.
    public var identifier: String
    /// Frame in points, origin at the top left of the screen.
    public var x: Double
    public var y: Double
    public var width: Double
    public var height: Double
    /// Jester: the element's own label, on one line, without its value.
    public var name: String
    /// Jester: the element's value, on one line ("1" or "0" for a switch); empty when it has none.
    public var value: String

    public var centerX: Double { x + width / 2 }
    public var centerY: Double { y + height / 2 }

    public init(index: Int, kind: String, label: String, identifier: String = "", x: Double, y: Double, width: Double, height: Double,
                name: String = "", value: String = "") {
        self.index = index
        self.kind = kind
        self.label = label
        self.identifier = identifier
        self.x = x
        self.y = y
        self.width = width
        self.height = height
        self.name = name
        self.value = value
    }
}

/// One look at the screen.
public struct Observation: Sendable, Equatable {
    /// A JPEG of the whole screen at one pixel per point, or nil when no image was requested.
    public var jpeg: Data?
    /// Screen size in points. Tap coordinates use this space.
    public var width: Double
    public var height: Double
    /// Visible elements, numbered from 1 in list order.
    public var elements: [ScreenElement]
    /// Bundle identifier of the app in front; empty when unknown.
    public var appBundleID: String
    /// Jester: the app in front's name, as its tree's Application root is labelled; empty when unknown.
    public var appName: String
    public var keyboardVisible: Bool
    public var capturedAt: Date

    public init(jpeg: Data?, width: Double, height: Double, elements: [ScreenElement], appBundleID: String = "", appName: String = "",
                keyboardVisible: Bool = false, capturedAt: Date = Date()) {
        self.jpeg = jpeg
        self.width = width
        self.height = height
        self.elements = elements
        self.appBundleID = appBundleID
        self.appName = appName
        self.keyboardVisible = keyboardVisible
        self.capturedAt = capturedAt
    }

    public func element(_ index: Int) -> ScreenElement? {
        elements.first { $0.index == index }
    }
}

// MARK: - What the agent does

public enum SwipeDirection: String, Sendable, Codable, CaseIterable {
    case up, down, left, right
}

/// One step on the phone. In Jester the server decides them; the iPhone app performs them through the runner.
public enum Action: Sendable, Equatable {
    case tap(element: Int)
    case tapPoint(x: Double, y: Double)
    case type(text: String)
    case enter
    case swipe(SwipeDirection)
    case home
    case open(app: String)
    case wait(seconds: Double)

    /// Whether this is a tap on an element or at a point.
    public var isTap: Bool {
        switch self {
        case .tap, .tapPoint: true
        default: false
        }
    }
}
