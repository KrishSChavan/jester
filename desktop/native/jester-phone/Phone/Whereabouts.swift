import CoreLocation

/**
 * Where the phone is, for his page (page.js): asked of iOS by the app, which keeps the answer, so it's asked once ever
 * (WebKit's own asks about his site again each time the app opens).
 *
 * Each answer is what web/shim.js `answerWhere` reads: {ok, lat, lon, accuracy, at} or {ok: false, code, message},
 * code 1 meaning "not allowed", 2 "not to be had just now", as a browser's are.
 */
@MainActor
final class Whereabouts: NSObject, CLLocationManagerDelegate {
    typealias Answer = ([String: Any]) -> Void

    private let manager = CLLocationManager()
    private var waiting: [Answer] = []
    /** A position asked of iOS and not come yet. */
    private var asking = false

    override init() {
        super.init()
        manager.delegate = self
        manager.desiredAccuracy = kCLLocationAccuracyHundredMeters
    }

    /**
     * What the page's permissions.query says. Not asked yet counts as allowed: iOS asks as the page first wants to
     * know, so the page puts no bar of its own in front of iOS's question.
     */
    var state: String {
        switch manager.authorizationStatus {
        case .denied, .restricted: return "denied"
        default: return "granted"
        }
    }

    func locate(high: Bool, maximumAgeMs: Double, answer: @escaping Answer) {
        switch manager.authorizationStatus {
        case .denied, .restricted:
            return answer(Self.refused())
        default:
            break
        }
        // One iOS has, new enough for the page.
        if let last = manager.location, last.horizontalAccuracy >= 0, -last.timestamp.timeIntervalSinceNow * 1000 <= maximumAgeMs {
            return answer(Self.place(last))
        }
        waiting.append(answer)
        if high { manager.desiredAccuracy = kCLLocationAccuracyBest }
        // The first time: iOS asks, and locationManagerDidChangeAuthorization goes on from its answer.
        if manager.authorizationStatus == .notDetermined { return manager.requestWhenInUseAuthorization() }
        request()
    }

    private func request() {
        guard !asking else { return }
        asking = true
        manager.requestLocation()
    }

    private func answerAll(_ reply: [String: Any]) {
        let answers = waiting
        waiting = []
        manager.desiredAccuracy = kCLLocationAccuracyHundredMeters
        for answer in answers { answer(reply) }
    }

    nonisolated func locationManagerDidChangeAuthorization(_ manager: CLLocationManager) {
        MainActor.assumeIsolated {
            switch self.manager.authorizationStatus {
            case .notDetermined:
                break
            case .denied, .restricted:
                answerAll(Self.refused())
            default:
                if !waiting.isEmpty { request() }
            }
        }
    }

    nonisolated func locationManager(_ manager: CLLocationManager, didUpdateLocations locations: [CLLocation]) {
        MainActor.assumeIsolated {
            asking = false
            if let last = locations.last { answerAll(Self.place(last)) }
        }
    }

    nonisolated func locationManager(_ manager: CLLocationManager, didFailWithError error: Error) {
        MainActor.assumeIsolated {
            asking = false
            if (error as? CLError)?.code == .denied { return answerAll(Self.refused()) }
            answerAll(["ok": false, "code": 2, "message": error.localizedDescription])
        }
    }

    private static func refused() -> [String: Any] {
        ["ok": false, "code": 1, "message": "Location is off for Jester in the iPhone’s Settings."]
    }

    private static func place(_ where: CLLocation) -> [String: Any] {
        let height = `where`.verticalAccuracy >= 0
        return [
            "ok": true,
            "lat": `where`.coordinate.latitude,
            "lon": `where`.coordinate.longitude,
            "accuracy": `where`.horizontalAccuracy,
            "altitude": height ? `where`.altitude : NSNull(),
            "altitudeAccuracy": height ? `where`.verticalAccuracy : NSNull(),
            "at": `where`.timestamp.timeIntervalSince1970 * 1000,
        ]
    }
}
