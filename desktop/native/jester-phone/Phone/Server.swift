import Foundation
import WebKit

/** His server: where his pages are, and which pages are his (only those get the mic, and where the phone is). */
struct Server: Hashable {
    let scheme: String
    let host: String
    let port: Int
    /** His server's own first page. */
    let origin: URL

    /**
     * An address as typed: "jester.your-tailnet.ts.net", with or without https://, or a whole sign-in link
     * (Settings › Copy a sign-in link), whose page is the one opened first. Only https, but for a server on the
     * device itself (a test page), as his Mac's own link allows (cloud-link.js).
     */
    static func parse(_ typed: String) -> (server: Server, page: URL)? {
        var text = typed.trimmingCharacters(in: .whitespacesAndNewlines)
        // Built with no address: Xcode leaves the setting's name.
        guard !text.isEmpty, !text.hasPrefix("$(") else { return nil }
        if !text.contains("://") { text = "https://" + text }
        guard var parts = URLComponents(string: text),
              let scheme = parts.scheme?.lowercased(),
              let host = parts.host?.lowercased(), !host.isEmpty
        else { return nil }
        let local = host == "localhost" || host == "127.0.0.1"
        guard scheme == "https" || (local && scheme == "http") else { return nil }
        parts.scheme = scheme
        parts.host = host
        if parts.path.isEmpty { parts.path = "/" }
        var bare = URLComponents()
        bare.scheme = scheme
        bare.host = host
        bare.port = parts.port
        bare.path = "/"
        guard let origin = bare.url, let page = parts.url else { return nil }
        return (Server(scheme: scheme, host: host, port: Self.port(parts.port, scheme), origin: origin), page)
    }

    private static func port(_ port: Int?, _ scheme: String?) -> Int {
        if let port, port != 0 { return port }
        return scheme?.lowercased() == "http" ? 80 : 443
    }

    func owns(scheme: String?, host: String?, port: Int?) -> Bool {
        scheme?.lowercased() == self.scheme && host?.lowercased() == self.host && Self.port(port, scheme) == self.port
    }

    func owns(_ url: URL) -> Bool {
        owns(scheme: url.scheme, host: url.host, port: url.port)
    }

    func owns(_ origin: WKSecurityOrigin) -> Bool {
        owns(scheme: origin.protocol, host: origin.host, port: origin.port)
    }
}
