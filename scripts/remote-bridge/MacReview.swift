import AppKit
import CryptoKit
import Security

typealias Object = [String: Any]
enum Failure: Error { case denied }
let luna = URL(fileURLWithPath: "/Applications/LUNA.app")
let pause = FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent(".mac-review-paused")
func hex(_ bytes: some Sequence<UInt8>) -> String {
    bytes.map { String(format: "%02x", $0) }.joined()
}

func credential(_ command: String, host: String) throws -> String {
    var query: Object = [kSecClass as String: kSecClassGenericPassword,
                         kSecAttrService as String: "Control Center Mac Review",
                         kSecAttrAccount as String: host]
    if command == "forget" {
        guard SecItemDelete(query as CFDictionary) == errSecSuccess else { throw Failure.denied }
        exit(0)
    }
    if command == "pair" {
        var bytes = [UInt8](repeating: 0, count: 32)
        guard SecRandomCopyBytes(kSecRandomDefault, 32, &bytes) == errSecSuccess else { throw Failure.denied }
        query[kSecValueData as String] = Data(hex(bytes).utf8)
        let status = SecItemAdd(query as CFDictionary, nil)
        guard status == errSecSuccess || status == errSecDuplicateItem else { throw Failure.denied }
        query.removeValue(forKey: kSecValueData as String)
    }
    query[kSecReturnData as String] = true
    var item: CFTypeRef?
    guard SecItemCopyMatching(query as CFDictionary, &item) == errSecSuccess,
          let data = item as? Data, let key = String(data: data, encoding: .utf8), key.count == 64
    else { throw Failure.denied }
    if command == "pair" {
        print("Pairing fingerprint (enter only in Remote Mac)")
        print(hex(SHA256.hash(data: data)))
        exit(0)
    }
    return key
}

final class NoRedirect: NSObject, URLSessionTaskDelegate {
    func urlSession(_ session: URLSession, task: URLSessionTask,
                    willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest,
                    completionHandler: @escaping (URLRequest?) -> Void) { completionHandler(nil) }
}

struct Bridge {
    let endpoint: URL
    let key: String
    let session = URLSession(configuration: .ephemeral, delegate: NoRedirect(), delegateQueue: nil)
    func post(_ op: String, _ args: Object) async throws -> Object {
        var request = URLRequest(url: endpoint, timeoutInterval: 5)
        request.httpMethod = "POST"
        request.setValue("Mac " + key, forHTTPHeaderField: "Authorization")
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try JSONSerialization.data(withJSONObject:
            ["op": op, "args": args.merging(["device": "studio"]) { _, new in new }])
        let (body, response) = try await session.data(for: request)
        guard (response as? HTTPURLResponse)?.statusCode == 200, body.count < 1024,
              let data = try JSONSerialization.jsonObject(with: body) as? Object else { throw Failure.denied }
        return data
    }
}

func unlocked(_ state: Object, uid: UInt32) -> Bool {
    state[kCGSessionOnConsoleKey as String] as? Bool == true &&
    state[kCGSessionLoginDoneKey as String] as? Bool == true &&
    state[kCGSessionUserIDKey as String] as? UInt32 == uid &&
    state["CGSSessionScreenIsLocked"] as? Bool == false
}

func available() -> Bool {
    guard getuid() != 0, !FileManager.default.fileExists(atPath: pause.path),
          let state = CGSessionCopyCurrentDictionary() as? Object,
          unlocked(state, uid: getuid()),
          CGDisplayIsAsleep(CGMainDisplayID()) == 0 else { return false }
    return true
}

func trustedLuna() -> Bool {
    var code: SecStaticCode?
    var rule: SecRequirement?
    let requirement = "anchor apple generic and identifier \"com.uaudio.luna\" and certificate leaf[subject.OU] = \"4KAC9AX6CG\""
    guard luna.resolvingSymlinksInPath().path == luna.path,
          SecStaticCodeCreateWithPath(luna as CFURL, [], &code) == errSecSuccess,
          SecRequirementCreateWithString(requirement as CFString, [], &rule) == errSecSuccess,
          let code, let rule else { return false }
    return SecStaticCodeCheckValidity(code, [], rule) == errSecSuccess
}

struct Claim {
    let action: String
    let until: Int
    let args: Object
    init(_ data: Object) throws {
        guard data.count == 6, data["device"] as? String == "studio",
              let policy = data["policy"] as? NSNumber, CFGetTypeID(policy) != CFBooleanGetTypeID(), policy == 1,
              let id = data["id"] as? String, UUID(uuidString: id) != nil,
              let lease = data["lease"] as? String, UUID(uuidString: lease) != nil,
              let name = data["action"] as? String, ["ping","luna_status","luna_activate"].contains(name),
              let end = data["until"] as? Int, end > Int(Date().timeIntervalSince1970),
              end <= Int(Date().timeIntervalSince1970) + 26 else { throw Failure.denied }
        action = name
        until = end
        args = ["id": id, "lease": lease]
    }
    var fresh: Bool { Date().timeIntervalSince1970 < Double(until) }
}

@MainActor func perform(_ job: Claim, allowLuna: Bool) async -> String {
    guard available(), job.fresh else { return "blocked" }
    if job.action == "ping" { return "pong" }
    guard allowLuna else { return "blocked" }
    guard FileManager.default.fileExists(atPath: luna.path) else { return "absent" }
    guard trustedLuna(), available(), job.fresh else { return "blocked" }
    let matches = NSRunningApplication.runningApplications(withBundleIdentifier: "com.uaudio.luna")
    guard matches.allSatisfy({ $0.bundleURL?.path == luna.path }) else { return "blocked" }
    if job.action == "luna_status" { return matches.isEmpty ? "closed" : "running" }
    guard job.action == "luna_activate", available(), job.fresh else { return "blocked" }
    do {
        let config = NSWorkspace.OpenConfiguration()
        config.activates = true
        config.promptsUserIfNeeded = false
        let pid: pid_t? = await withCheckedContinuation { continuation in
            NSWorkspace.shared.openApplication(at: luna, configuration: config) { app, _ in
                continuation.resume(returning: app?.processIdentifier)
            }
        }
        guard let pid, let app = NSRunningApplication(processIdentifier: pid) else { return "failed" }
        for _ in 0..<30 {
            guard job.fresh, available() else { return "blocked" }
            if app.bundleURL?.path == luna.path && app.isActive { return "activated" }
            try await Task.sleep(nanoseconds: 200_000_000)
        }
    } catch { return "failed" }
    return "failed"
}

#if FIXTURE
@main struct Fixture {
    static func main() throws {
        var session: Object = [kCGSessionOnConsoleKey as String: true,
                               kCGSessionLoginDoneKey as String: true,
                               kCGSessionUserIDKey as String: UInt32(501)]
        precondition(!unlocked(session, uid: 501))
        session["CGSSessionScreenIsLocked"] = true
        precondition(!unlocked(session, uid: 501))
        session["CGSSessionScreenIsLocked"] = false
        precondition(unlocked(session, uid: 501) && !unlocked(session, uid: 502))
        let job: Object = ["action":"ping","device":"studio","id":UUID().uuidString,
                           "lease":UUID().uuidString,"policy":1,"until":Int(Date().timeIntervalSince1970)+20]
        _ = try Claim(job)
        for invalid in [["extra":"text"],["action":"shell"],["device":"other"],["policy":2],
                        ["policy":true],["until":0],["lease":""]] as [Object] {
            precondition((try? Claim(job.merging(invalid) { _, new in new })) == nil)
        }
        print("Session and claim fixtures passed")
    }
}
#else
@main struct MacReview {
    @MainActor static func main() async {
        let argv = CommandLine.arguments
        guard argv.count == 3, ["pair","forget","run","run-luna"].contains(argv[1]),
              argv[2].range(of: "^[a-z0-9]{20}$", options: .regularExpression) != nil, getuid() != 0,
              let url = URL(string: "https://" + argv[2] + ".supabase.co/functions/v1/mac-review"),
              let key = try? credential(argv[1], host: argv[2]) else {
            print("Check command, project reference and login Keychain.")
            exit(1)
        }
        let bridge = Bridge(endpoint: url, key: key)
        while true {
            do {
                let data = try await bridge.post("poll", ["available": available(), "version": "1.0"])
                if !data.isEmpty {
                    let job = try Claim(data)
                    guard job.fresh, available() else { throw Failure.denied }
                    let permit = try await bridge.post("begin", job.args)
                    guard permit.count == 1, permit["action"] as? String == job.action else { throw Failure.denied }
                    let outcome = await perform(job, allowLuna: argv[1] == "run-luna")
                    let result = job.args.merging(["outcome": outcome]) { _, new in new }
                    for _ in 0..<3 where job.fresh {
                        if let receipt = try? await bridge.post("complete", result), receipt["ok"] as? Bool == true { break }
                        try await Task.sleep(nanoseconds: 500_000_000)
                    }
                }
            } catch { print("Review unavailable. Check pairing, access and network.") }
            try? await Task.sleep(nanoseconds: 4_000_000_000)
        }
    }
}
#endif
