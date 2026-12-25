import AppKit

// A second window of my own, for what a window says of itself besides its buttons (a snapshot's landmarks), for
// setting sliders, and for being minimized, covered, hidden, sent to another Space or made full screen.
//   things <seconds> <x> <y> [title] [stuck]
// "stuck": it shows a window and never gets to its run loop, as an app stuck while opening doesn't.
// It never takes the front: an accessory app, its window ordered in behind. It takes single words on stdin and answers
// each with a line: "minimize", "restore", "top" (over the others where it is, still not in front), "hide", "unhide", "away" (its window to a desktop that isn't showing, if
// there is one), "back" (to the one that is), "full" and "small" (into and out of full screen: only ever asked for by
// `behind-check --windows`, as it takes a screen over).

typealias Connection = Int32
private let sky = dlopen("/System/Library/PrivateFrameworks/SkyLight.framework/SkyLight", RTLD_NOW)
private func call<T>(_ name: String, _ type: T.Type) -> T? {
    guard let found = dlsym(sky, name) else { return nil }
    return unsafeBitCast(found, to: type)
}

final class Stepped: NSSlider {
    // A slider that can't be told a number, only stepped: some apps' are.
    override func isAccessibilitySelectorAllowed(_ selector: Selector) -> Bool {
        selector == #selector(setAccessibilityValue(_:)) ? false : super.isAccessibilitySelectorAllowed(selector)
    }
    override func accessibilityPerformIncrement() -> Bool { doubleValue = min(maxValue, doubleValue + 7); sendAction(action, to: target); return true }
    override func accessibilityPerformDecrement() -> Bool { doubleValue = max(minValue, doubleValue - 7); sendAction(action, to: target); return true }
}

final class Things: NSObject, NSApplicationDelegate, NSTableViewDataSource, NSTableViewDelegate {
    var window: NSWindow!, bright: NSSlider!, coarse: Stepped!, stepper: NSStepper!, stock: NSStepper!, said: NSTextField!, home: UInt64 = 0
    var sets = 0
    let rows = ["Order 1", "Order 2", "Order 3", "Order 4"]
    func numberOfRows(in tableView: NSTableView) -> Int { rows.count }
    func tableView(_ tableView: NSTableView, viewFor column: NSTableColumn?, row: Int) -> NSView? { NSTextField(labelWithString: rows[row]) }
    @objc func changed() { sets += 1; said.stringValue = "bright=\(Int(bright.doubleValue)) coarse=\(Int(coarse.doubleValue)) stepper=\(Int(stepper.doubleValue)) stock=\(Int(stock.doubleValue)) sets=\(sets)" }

    func place<T: NSView>(_ view: T, _ x: Double, _ y: Double, _ w: Double, _ h: Double) -> T {
        view.frame = NSRect(x: x, y: y, width: w, height: h)
        window.contentView!.addSubview(view)
        return view
    }

    func applicationDidFinishLaunching(_ n: Notification) {
        let args = CommandLine.arguments
        let number = { (i: Int, other: Double) in args.count > i ? Double(args[i]) ?? other : other }
        window = NSWindow(contentRect: NSRect(x: number(2, 60), y: number(3, 60), width: 460, height: 420), styleMask: [.titled, .miniaturizable, .resizable, .closable], backing: .buffered, defer: false)
        window.title = args.count > 4 ? args[4] : "Things"
        window.isReleasedWhenClosed = false
        window.collectionBehavior = [.fullScreenPrimary]
        let heading = place(NSTextField(labelWithString: "Desk lamp"), 20, 380, 200, 24)
        heading.setAccessibilityRole(NSAccessibility.Role(rawValue: "AXHeading"))
        let buy = place(NSButton(title: "Buy", target: nil, action: nil), 20, 340, 90, 30)
        buy.setAccessibilityLabel("Buy")
        window.defaultButtonCell = buy.cell as? NSButtonCell
        _ = place(NSTextField(labelWithString: "$5 and free delivery"), 120, 344, 200, 20)
        let picture = place(NSImageView(image: NSImage(size: NSSize(width: 60, height: 60), flipped: false) { NSColor.brown.setFill(); $0.fill(); return true }), 380, 340, 60, 60)
        picture.setAccessibilityLabel("A brass lamp")
        let size = place(NSPopUpButton(), 20, 300, 120, 26)
        size.addItems(withTitles: ["Small", "Medium"]); size.selectItem(at: 1); size.setAccessibilityLabel("Size")
        let gift = place(NSButton(checkboxWithTitle: "Gift wrap", target: nil, action: nil), 160, 302, 120, 22)
        gift.state = .on
        let loading = place(NSProgressIndicator(), 300, 302, 140, 20)
        loading.isIndeterminate = false; loading.maxValue = 100; loading.doubleValue = 30; loading.setAccessibilityLabel("Loading")
        let secret = place(NSSecureTextField(string: ProcessInfo.processInfo.environment["JESTER_CHECK_TYPED"] ?? ""), 20, 262, 180, 24)
        secret.setAccessibilityLabel("Password")
        // A field named only by the words beside it.
        let beside = place(NSTextField(labelWithString: "Postcode"), 220, 264, 70, 20)
        let postcode = place(NSTextField(string: "90210"), 295, 262, 145, 24)
        postcode.setAccessibilityTitleUIElement(beside)
        bright = place(NSSlider(value: 60, minValue: 0, maxValue: 100, target: self, action: #selector(changed)), 20, 220, 200, 24)
        bright.setAccessibilityLabel("Brightness")
        coarse = place(Stepped(value: 0, minValue: 0, maxValue: 100, target: self, action: #selector(changed)), 240, 220, 200, 24)
        coarse.setAccessibilityLabel("Volume")
        stepper = place(NSStepper(), 20, 180, 20, 28)
        stepper.minValue = 0; stepper.maxValue = 100; stepper.doubleValue = 6; stepper.target = self; stepper.action = #selector(changed); stepper.setAccessibilityLabel("Copies")
        // A step of one beside a number so large that one is next to nothing of it.
        stock = place(NSStepper(), 420, 180, 20, 28)
        stock.minValue = 0; stock.maxValue = 100_000_000; stock.doubleValue = 20_000_000; stock.target = self; stock.action = #selector(changed); stock.setAccessibilityLabel("Stock")
        said = place(NSTextField(labelWithString: ""), 60, 184, 350, 20)
        let table = NSTableView(); table.addTableColumn(NSTableColumn(identifier: .init("what"))); table.dataSource = self; table.delegate = self
        table.setAccessibilityLabel("Orders")
        let scroll = place(NSScrollView(), 20, 20, 420, 150)
        scroll.documentView = table; scroll.hasVerticalScroller = true
        changed()
        window.orderBack(nil)
        print("pid \(ProcessInfo.processInfo.processIdentifier) window \(window.windowNumber)"); fflush(stdout)
        DispatchQueue.main.asyncAfter(deadline: .now() + number(1, 30)) { NSApp.terminate(nil) }
        DispatchQueue.global().async {
            while let word = readLine() { DispatchQueue.main.sync { self.take(word) } }
            DispatchQueue.main.async { NSApp.terminate(nil) }
        }
    }

    func take(_ word: String) {
        var answer = "done"
        switch word {
        case "minimize": window.miniaturize(nil)
        case "top": window.orderFrontRegardless()
        case "restore": window.deminiaturize(nil); window.orderBack(nil)
        case "hide": NSApp.hide(nil)
        case "unhide": NSApp.unhideWithoutActivation(); window.orderBack(nil)
        case "full", "small": window.toggleFullScreen(nil)
        case "away": answer = away()
        case "back": move(to: home)
        default: answer = "unknown"
        }
        print("\(word) \(answer)"); fflush(stdout)
    }

    // My own window, by my own connection: the only one either call may move without more rights than I have.
    func move(to space: UInt64) {
        guard let connection = call("SLSMainConnectionID", (@convention(c) () -> Connection).self)?(),
              let move = call("SLSMoveWindowsToManagedSpace", (@convention(c) (Connection, CFArray, UInt64) -> Void).self) else { return }
        move(connection, [NSNumber(value: window.windowNumber)] as CFArray, space)
    }

    // To an ordinary desktop that isn't showing. "none" when every one is.
    func away() -> String {
        guard let connection = call("SLSMainConnectionID", (@convention(c) () -> Connection).self)?(),
              let listed = call("SLSCopyManagedDisplaySpaces", (@convention(c) (Connection) -> Unmanaged<CFArray>).self)?(connection).takeRetainedValue() as? [[String: Any]] else { return "none" }
        let id = { (space: [String: Any]) in (space["id64"] as? NSNumber)?.uint64Value ?? 0 }
        let showing = listed.compactMap { $0["Current Space"] as? [String: Any] }.map(id)
        let others = listed.flatMap { $0["Spaces"] as? [[String: Any]] ?? [] }.filter { ($0["type"] as? NSNumber)?.intValue == 0 }.map(id).filter { $0 != 0 && !showing.contains($0) }
        guard let there = others.first, let of = call("SLSCopySpacesForWindows", (@convention(c) (Connection, Int32, CFArray) -> Unmanaged<CFArray>).self),
              let now = (of(connection, 7, [NSNumber(value: window.windowNumber)] as CFArray).takeRetainedValue() as? [NSNumber])?.first else { return "none" }
        home = now.uint64Value
        move(to: there)
        return "done"
    }
}

let app = NSApplication.shared
app.setActivationPolicy(.accessory)
if CommandLine.arguments.last == "stuck" {
    let window = NSWindow(contentRect: NSRect(x: 340, y: 240, width: 300, height: 200), styleMask: [.titled], backing: .buffered, defer: false)
    window.title = "Stuck"
    window.orderBack(nil)
    app.finishLaunching()
    CATransaction.flush()
    print("pid \(ProcessInfo.processInfo.processIdentifier)"); fflush(stdout)
    sleep(UInt32(CommandLine.arguments[1]) ?? 30)
    exit(0)
}
let things = Things()
app.delegate = things
app.run()
