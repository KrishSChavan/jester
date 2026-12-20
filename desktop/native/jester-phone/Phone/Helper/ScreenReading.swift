// Modified for Jester (2026): from Stardive Core/AgentLoop/ScreenReading.swift (Apache-2.0), cut to what RiskGate and
// the iPhone app's task runner use; `isSecure`, the sideways swipe's path (`sideSwipe`, `cellsCrossed`) and `again`
// added. The StardiveProtocol import is dropped (one module here).

extension ScreenElement {
    /// A keyboard or keypad key. Tapping one enters a character and leaves the layout alone.
    var isKey: Bool { kind == "Key" }

    /// A field that takes the keyboard when tapped.
    var isTextInput: Bool { ["TextField", "SecureTextField", "SearchField", "TextView"].contains(kind) }

    /// Jester: a password field. Nothing is ever typed into one.
    var isSecure: Bool { kind == "SecureTextField" }

    /// An on/off control. Tapping one changes a setting; it never sends or deletes.
    var isToggle: Bool { kind == "Switch" || kind == "Toggle" }

    func contains(x pointX: Double, y pointY: Double) -> Bool {
        pointX >= x && pointX <= x + width && pointY >= y && pointY <= y + height
    }
}

extension Observation {
    /// Every listed element whose frame contains the point, smallest first.
    func elements(atX x: Double, y: Double) -> [ScreenElement] {
        elements
            .filter { $0.contains(x: x, y: y) }
            .sorted { $0.width * $0.height < $1.width * $1.height }
    }

    /// The smallest listed element whose frame contains the point: the control a tap there
    /// most plausibly lands on. Nil when no listed element covers the point.
    func element(atX x: Double, y: Double) -> ScreenElement? {
        elements(atX: x, y: y).first
    }

    /// The element a tap acts on; nil for other actions and for taps that hit nothing listed.
    func target(of action: Action) -> ScreenElement? {
        switch action {
        case .tap(let index): element(index)
        case .tapPoint(let x, let y): element(atX: x, y: y)
        default: nil
        }
    }

    /// Where a tap touches the screen: the centre of a listed element, or the point given. Nil
    /// for other actions and for an element number that is not listed.
    func point(of action: Action) -> (x: Double, y: Double)? {
        switch action {
        case .tap(let index): element(index).map { ($0.centerX, $0.centerY) }
        case .tapPoint(let x, let y): (x, y)
        default: nil
        }
    }

    /// Why `action` cannot be performed on this screen, or nil when it can be attempted.
    func problem(with action: Action) -> String? {
        switch action {
        case .tap(let index) where element(index) == nil:
            "there is no element \(index) on the screen"
        case .tapPoint(let x, let y) where x < 0 || y < 0 || x > width || y > height:
            "the point is off the screen"
        default:
            nil
        }
    }

    /// Jester: where a sideways swipe's finger goes (RunnerClient.perform): along the screen's middle row, over 60% of
    /// its width, from 80% to 20% of it for left and from 20% to 80% for right.
    static func sideSwipe(_ direction: SwipeDirection, width: Double, height: Double) -> (startX: Double, endX: Double, y: Double) {
        direction == .left ? (width * 0.8, width * 0.2, height / 2) : (width * 0.2, width * 0.8, height / 2)
    }

    /// Jester: the list cells a sideways swipe's path crosses (none for up and down, which page instead).
    func cellsCrossed(by direction: SwipeDirection) -> [ScreenElement] {
        guard direction == .left || direction == .right else { return [] }
        let path = Self.sideSwipe(direction, width: width, height: height)
        let from = min(path.startX, path.endX)
        let to = max(path.startX, path.endX)
        return elements.filter { element in
            element.kind == "Cell" && element.y <= path.y && path.y <= element.y + element.height
                && element.x <= to && from <= element.x + element.width
        }
    }

    /// Jester: `element`, read on an earlier screen of the same app, found again on this one: the one listed element of
    /// the same kind, name and identifier. Nil when it has neither a name nor an identifier, isn't listed, or more than
    /// one could be it.
    func again(_ element: ScreenElement) -> ScreenElement? {
        guard !element.name.isEmpty || !element.identifier.isEmpty else { return nil }
        let same = elements.filter { $0.kind == element.kind && $0.name == element.name && $0.identifier == element.identifier }
        return same.count == 1 ? same[0] : nil
    }
}
