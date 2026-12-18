/*
 * The phone's lights.py on a Mac, for trying it against the real bulbs before an iPhone does: `status --json` only,
 * read-only (it logs in to the nearest bulb and asks every bulb for its state; it changes nothing), with the Mac's own
 * ~/.config/cync-lights/config.json. Built from the very files the iPhone app runs (CyncLogic.swift, CyncPhone.swift),
 * so what it prints is what the phone would say, worded for a Mac where Bluetooth is off or not allowed.
 *
 *   cd desktop/native/jester-phone
 *   swiftc -parse-as-library Phone/Hands/CyncLogic.swift Phone/Hands/CyncPhone.swift tools/cync-mac-probe.swift \
 *     -o build/cync-mac-probe
 *   build/cync-mac-probe status --json
 *
 * Running it uses the Mac's Bluetooth: macOS asks the terminal app for Bluetooth the first time (as it did for
 * lights.py), and the bulb it logs in to is busy for the ~3 seconds it takes, so stop `lights serve` (Jester) first.
 * Prints lights.py's stdout and stderr, then `retry: true` on stderr when the phone would have asked another device;
 * exits with lights.py's code.
 */
import Foundation

@main
struct CyncMacProbe {
    static func main() async {
        let argv = Array(CommandLine.arguments.dropFirst())
        guard argv == ["status", "--json"] else {
            FileHandle.standardError.write(Data("usage: cync-mac-probe status --json   (read-only: nothing else is offered)\n".utf8))
            exit(2)
        }
        let path = FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent(".config/cync-lights/config.json").path
        var files: [String: String] = [:]
        if let data = FileManager.default.contents(atPath: path), let text = String(data: data, encoding: .utf8) {
            files["config.json"] = text
        }
        let phone = CyncPhone(files: files, bluetooth: .shared, configPath: path)
        do {
            let outcome = try await phone.run(argv)
            FileHandle.standardOutput.write(Data(outcome.out.utf8))
            FileHandle.standardError.write(Data(outcome.err.utf8))
            if outcome.retry { FileHandle.standardError.write(Data("retry: true\n".utf8)) }
            exit(outcome.code)
        } catch {
            FileHandle.standardError.write(Data("stopped: \(error)\n".utf8))
            exit(1)
        }
    }
}
