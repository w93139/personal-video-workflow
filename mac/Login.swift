import AppKit
import WebKit
import Security

// Isolated, user-operated sign-in. Never open the user's browser profile.
// The API client accepts only a session issued by this exact HTTPS origin.
private let host = "qijing.kjjhz.cn"
private let identity = URL(string: "https://\(host)/api/auth/me")!
private let item: [String: Any] = [
    kSecClass as String: kSecClassGenericPassword,
    kSecAttrService as String: "personal-video-workflow.qijing.api",
    kSecAttrAccount as String: host
]

private func store(_ bytes: Data) -> Bool {
    var attrs = item
    attrs[kSecValueData as String] = bytes
    attrs[kSecAttrLabel as String] = "奇镜个人 MCP · 接口登录"
    let status = SecItemAdd(attrs as CFDictionary, nil)
    if status == errSecDuplicateItem {
        return SecItemUpdate(item as CFDictionary,
            [kSecValueData as String: bytes] as CFDictionary) == errSecSuccess
    }
    return status == errSecSuccess
}

private func saved() -> (OSStatus, Data?) {
    var query = item
    query[kSecReturnData as String] = true
    query[kSecMatchLimit as String] = kSecMatchLimitOne
    var value: CFTypeRef?
    let status = SecItemCopyMatching(query as CFDictionary, &value)
    return (status, status == errSecSuccess ? value as? Data : nil)
}

private let loginPage = URL(string: "https://\(host)/login")!
private let startURL = URL(string: "https://\(host)/api/auth/feishu")!
private let callbackURL = startURL.appendingPathComponent("callback")

private func isSSO(_ url: URL?) -> Bool {
    guard let url, url.scheme == "https", let domain = url.host,
          url.user == nil, url.password == nil, url.port == nil || url.port == 443 else { return false }
    return domain == "feishu.cn" || domain.hasSuffix(".feishu.cn") ||
        domain == "larksuite.com" || domain.hasSuffix(".larksuite.com")
}

// The server may advertise an HTTP return address behind its TLS terminator.
// Treat that address as a signal only. Never navigate to it or follow Location.
private func returnAddress(_ url: URL, path: String) -> Bool {
    guard let parts = URLComponents(url: url, resolvingAgainstBaseURL: false),
          parts.percentEncodedHost == host, parts.user == nil, parts.password == nil,
          parts.fragment == nil, parts.percentEncodedPath == path else { return false }
    return (parts.scheme == "https" && (parts.port == nil || parts.port == 443)) ||
           (parts.scheme == "http" && parts.port == nil)
}

private func parameter(_ name: String, in url: URL) -> String? {
    let items = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems?.filter { $0.name == name }
    guard items?.count == 1 else { return nil }
    return items?.first?.value
}

private func validStart(_ url: URL) -> Bool {
    if url == startURL { return true }
    guard let org = parameter("org", in: url), !org.isEmpty, org.utf8.count <= 32,
          org.range(of: "[^a-zA-Z0-9_-]", options: .regularExpression) == nil else { return false }
    return url.absoluteString == startURL.absoluteString + "?org=" + org
}

// Only consume Set-Cookie from the exact, non-redirected HTTPS response to
// our own request. No cookie jar, WebKit session, HTTP hop or browser export.
private func receipt(_ response: HTTPURLResponse?, for url: URL, cookie name: String) -> (URL, HTTPCookie)? {
    guard url.scheme == "https", url.host == host, let response, response.url == url,
          [302,303,307].contains(response.statusCode),
          let location = response.value(forHTTPHeaderField: "Location"), let destination = URL(string: location),
          let header = response.value(forHTTPHeaderField: "Set-Cookie") else { return nil }
    let cookies = HTTPCookie.cookies(withResponseHeaderFields: ["Set-Cookie": header], for: url)
        .filter { $0.name == name }
    guard cookies.count == 1, let cookie = cookies.first, cookie.domain == host,
          cookie.isHTTPOnly, cookie.path == "/", (cookie.expiresDate ?? .distantPast) > Date(),
          !cookie.value.isEmpty, cookie.value.utf8.count <= 8192,
          cookie.value.range(of: "[^a-zA-Z0-9_.-]", options: .regularExpression) == nil else { return nil }
    return (destination, cookie)
}

private struct Challenge {
    let authorize: URL
    let state: HTTPCookie

    init?(_ response: HTTPURLResponse?, start: URL) {
        guard validStart(start),
              let (url, cookie) = receipt(response, for: start, cookie: "feishu_oauth_state"),
              isSSO(url), url.path == "/open-apis/authen/v1/authorize",
              parameter("state", in: url) == cookie.value, parameter("response_type", in: url) == "code",
              let redirect = parameter("redirect_uri", in: url), let target = URL(string: redirect),
              returnAddress(target, path: callbackURL.path), target.query == nil else { return nil }
        authorize = url
        state = cookie
    }

    func exchange(_ url: URL) -> URLRequest? {
        guard returnAddress(url, path: callbackURL.path), (state.expiresDate ?? .distantPast) > Date(),
              parameter("state", in: url) == state.value,
              let fields = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems,
              !fields.contains(where: { $0.name == "error" }),
              let code = parameter("code", in: url), !code.isEmpty, code.utf8.count <= 4096,
              code.rangeOfCharacter(from: .controlCharacters) == nil else { return nil }
        var parts = URLComponents(url: callbackURL, resolvingAgainstBaseURL: false)!
        parts.queryItems = [URLQueryItem(name: "code", value: code), URLQueryItem(name: "state", value: state.value)]
        parts.percentEncodedQuery = parts.percentEncodedQuery?.replacingOccurrences(of: "+", with: "%2B")
        guard let target = parts.url else { return nil }
        var request = URLRequest(url: target, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 45)
        request.setValue("feishu_oauth_state=" + state.value, forHTTPHeaderField: "Cookie")
        return request
    }
}

private func sessionValue(_ response: HTTPURLResponse?, request: URLRequest) -> String? {
    guard let url = request.url, returnAddress(url, path: callbackURL.path),
          let (next, cookie) = receipt(response, for: url, cookie: "qijing_session"),
          returnAddress(next, path: "/"), next.query == nil else { return nil }
    return cookie.value
}

private func identified(_ response: URLResponse?, _ data: Data?) -> Bool {
    guard let http = response as? HTTPURLResponse, http.url == identity, http.statusCode == 200,
          let data, let root = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
          let user = root["user"] as? [String: Any], let id = user["id"] as? String else { return false }
    return !id.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
}

private final class NoRedirect: NSObject, URLSessionTaskDelegate {
    func urlSession(_ session: URLSession, task: URLSessionTask,
                    willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) {
        completionHandler(nil)
    }
}

private func privateClient() -> URLSession {
    let config = URLSessionConfiguration.ephemeral
    config.httpCookieStorage = nil
    config.httpShouldSetCookies = false
    config.urlCredentialStorage = nil
    config.urlCache = nil
    config.timeoutIntervalForRequest = 15
    return URLSession(configuration: config, delegate: NoRedirect(), delegateQueue: .main)
}

private func writeToClient(_ bytes: Data) {
    // Never send session material to a terminal or a regular file.
    var info = stat()
    guard fstat(3, &info) == 0,
          (info.st_mode & S_IFMT == S_IFSOCK || info.st_mode & S_IFMT == S_IFIFO) else { exit(2) }
    FileHandle(fileDescriptor: 3).write(bytes)
}

// WKWebView can request its own file-based WebCrypto item, even in a
// nonpersistent store. Deny interactive access for this process only.
// LAContext on our own SecItem query would not cover WebKit's request.
guard SecKeychainSetUserInteractionAllowed(false) == errSecSuccess else {
    signalStatus("无法启用无弹窗登录检查，已停止。")
    exit(3)
}

if CommandLine.arguments.dropFirst().first == "--test-pipe" {
    writeToClient(Data("offline.test".utf8))
    exit(0)
}

if CommandLine.arguments.dropFirst().first == "--self-test" {
    // Model both versions of the gateway. No network, Keychain or login window.
    let state = "offline.test"
    let ok = Data(#"{"user":{"id":"offline"}}"#.utf8)
    func reply(_ url: URL, _ status: Int, _ location: String = "", _ cookie: String = "") -> HTTPURLResponse? {
        HTTPURLResponse(url: url, statusCode: status, httpVersion: nil,
                        headerFields: ["Location": location, "Set-Cookie": cookie])
    }
    let auth = "https://accounts.feishu.cn/open-apis/authen/v1/authorize?response_type=code&state=\(state)&redirect_uri="
    let attrs = "; Path=/; HttpOnly; Max-Age=600; SameSite=lax"
    let initial = "feishu_oauth_state=\(state)" + attrs
    let token = "qijing_session=offline.test.value"
    let deleted = "feishu_oauth_state=; Path=/; Expires=Thu, 01 Jan 1970 00:00:00 GMT, "
    let target = "http://\(host)/api/auth/feishu/callback"
    let finished = "http://\(host)/"
    func check(_ passed: Bool, at line: UInt = #line) {
        if !passed { signalStatus("登录自检失败，检查点 \(line)。"); exit(1) }
    }
    var interactive: DarwinBoolean = true
    check(SecKeychainGetUserInteractionAllowed(&interactive) == errSecSuccess && !interactive.boolValue)
    check(isSSO(URL(string: "https://accounts.feishu.cn/")))
    check(!isSSO(URL(string: "https://accounts.feishu.cn.example.org")))
    check(!isSSO(URL(string: "http://accounts.feishu.cn/")))
    check(validStart(URL(string: startURL.absoluteString + "?org=office-1")!))
    check(!validStart(URL(string: startURL.absoluteString + "?org=a&redirect=/")!))
    check(Challenge(reply(startURL, 307, auth + target, initial + ", " + initial), start: startURL) == nil)
    check(Challenge(reply(startURL, 307, auth + target + "/extra", initial), start: startURL) == nil)
    check(Challenge(reply(startURL, 307, auth + target, "feishu_oauth_state=other" + attrs), start: startURL) == nil)
    for scheme in ["http", "https"] {
        let source = scheme + "://\(host)/api/auth/feishu/callback"
        let secure = scheme == "https" ? "; Secure" : ""
        let begin = reply(startURL, 307, auth + source, initial + secure)
        guard let challenge = Challenge(begin, start: startURL),
              let request = challenge.exchange(URL(string: source + "?code=abc%2B1&state=\(state)")!),
              let url = request.url else { signalStatus("登录回调自检失败。"); exit(1) }
        check(url.scheme == "https" && url.host == host && url.path == callbackURL.path)
        check(parameter("code", in: url) == "abc+1" && url.query?.contains("%2B") == true)
        check(request.value(forHTTPHeaderField: "Cookie") == "feishu_oauth_state=" + state)
        for bad in [source + "?code=x&state=no", source + "?code=x&code=y&state=\(state)",
                    source + "?code=x&state=\(state)&state=no", source + "?error=denied&code=x&state=\(state)",
                    source + "?state=\(state)", source + "?code=x&state=\(state)#extra",
                    source + "/?code=x&state=\(state)", "https://\(host).example.org/api/auth/feishu/callback?code=x&state=\(state)",
                    "https://user@\(host)/api/auth/feishu/callback?code=x&state=\(state)",
                    "http://\(host):8080/api/auth/feishu/callback?code=x&state=\(state)"] {
            check(challenge.exchange(URL(string: bad)!) == nil)
        }
        let header = deleted + token + attrs + secure
        let next = scheme + "://\(host)/"
        check(sessionValue(reply(url, 307, next, header), request: request) == "offline.test.value")
        for bad in [token + "; Path=/; Max-Age=600", token + "; Path=/; HttpOnly; Max-Age=0",
                    token + attrs + "; Domain=.kjjhz.cn", token + "; Path=/api; HttpOnly; Max-Age=600",
                    header + ", " + token + attrs, "qijing_session=invalid!" + attrs] {
            check(sessionValue(reply(url, 307, next, bad), request: request) == nil)
        }
        check(sessionValue(reply(url, 307, finished + "login?error=denied", header), request: request) == nil)
        check(sessionValue(reply(url, 307, "https://other.example/", header), request: request) == nil)
        check(sessionValue(reply(url, 200, next, header), request: request) == nil)
        let insecure = URLRequest(url: URL(string: target + "?code=x&state=\(state)")!)
        check(sessionValue(reply(insecure.url!, 307, next, header), request: insecure) == nil)
        check(sessionValue(reply(identity, 307, next, header), request: request) == nil)
    }
    check(identified(reply(identity, 200), ok))
    check(!identified(reply(identity, 200), Data("{}".utf8)))
    check(!identified(reply(startURL, 200), ok))
    for status in [302,401,403,429,500] { check(!identified(reply(identity, status), ok)) }
    exit(0)
}
if CommandLine.arguments.dropFirst().first == "--check-entry" {
    // Inspect only the HTTPS entry response. Do not visit Feishu or create a login.
    let client = privateClient()
    client.dataTask(with: startURL) { _, response, error in
        guard error == nil, Challenge(response as? HTTPURLResponse, start: startURL) != nil else {
            signalStatus("奇镜登录入口未通过校验。未打开扫码窗口。")
            exit(1)
        }
        print("奇镜 HTTPS 登录入口和回调地址已核对。未扫码，未建立登录。")
        exit(0)
    }.resume()
    dispatchMain()
}
if CommandLine.arguments.dropFirst().first == "--read" {
    // No session on stdout, stderr, in a URL, or as a command argument.
    let (status, data) = saved()
    if status == errSecItemNotFound { exit(1) }
    guard let data else { exit(3) }
    writeToClient(data)
    exit(0)
}
if CommandLine.arguments.dropFirst().first == "--logout" {
    let status = SecItemDelete(item as CFDictionary)
    guard status == errSecSuccess || status == errSecItemNotFound else { exit(1) }
    print("已移除这台 Mac 上个人 MCP 的接口会话。")
    exit(0)
}
guard CommandLine.arguments.count == 1 else { exit(2) }

private func signalStatus(_ text: String) {
    FileHandle.standardError.write(Data((text + "\n").utf8))
}

private final class LoginWindow: NSObject, WKNavigationDelegate, NSWindowDelegate {
    private enum Phase { case choosing, starting, scanning(Challenge), exchanging, verifying, finished }
    private var phase = Phase.choosing
    private let window: NSWindow
    private let web: WKWebView
    private let client = privateClient()
    private var timer: Timer?
    private var pageTimer: Timer?
    private var waitingForPage = false
    private let deadline = Date().addingTimeInterval(600)
    private var succeeded = false

    override init() {
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .nonPersistent()
        if #available(macOS 15.2, *) {
            config.defaultWebpagePreferences.preferredHTTPSNavigationPolicy = .errorOnFailure
        }
        web = WKWebView(frame: .zero, configuration: config)
        window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 840, height: 720),
                          styleMask: [.titled, .closable, .resizable],
                          backing: .buffered, defer: false)
        super.init()
        web.navigationDelegate = self
        window.delegate = self
        window.contentView = web
        window.center()
        window.makeKeyAndOrderFront(nil)
        status("请选择所在组织，用飞书扫码登录")
        timer = Timer.scheduledTimer(withTimeInterval: 600, repeats: false) { [weak self] _ in
            self?.fail("本次等待已超时，未保存新的登录。")
        }
        web.load(URLRequest(url: loginPage))
    }

    private func status(_ text: String) {
        window.title = "奇镜个人 MCP · " + text
        signalStatus(text)
    }

    private func fail(_ message: String) {
        if case .finished = phase { return }
        phase = .finished
        timer?.invalidate()
        pageTimer?.invalidate()
        client.invalidateAndCancel()
        web.stopLoading()
        status(message)
        let label = NSTextField(wrappingLabelWithString: message + "\n请关闭此窗口。")
        label.alignment = .center
        label.font = .systemFont(ofSize: 16)
        let content = NSView()
        window.contentView = content
        label.translatesAutoresizingMaskIntoConstraints = false
        content.addSubview(label)
        NSLayoutConstraint.activate([label.centerXAnchor.constraint(equalTo: content.centerXAnchor),
                                     label.centerYAnchor.constraint(equalTo: content.centerYAnchor),
                                     label.widthAnchor.constraint(lessThanOrEqualTo: content.widthAnchor, multiplier: 0.85)])
    }

    private func active() -> Bool {
        if case .finished = phase { return false }
        guard Date() < deadline else { fail("本次等待已超时，未保存新的登录。"); return false }
        return true
    }

    func windowWillClose(_ notification: Notification) {
        phase = .finished
        timer?.invalidate()
        pageTimer?.invalidate()
        client.invalidateAndCancel()
        if !succeeded { signalStatus("已关闭窗口，本次未确认登录。"); exit(1) }
    }

    func webView(_ view: WKWebView, decidePolicyFor action: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        guard active(), let url = action.request.url else { decisionHandler(.cancel); return }
        let main = action.targetFrame?.isMainFrame != false
        if main, case .choosing = phase, validStart(url), action.request.httpMethod == "GET" {
            phase = .starting
            decisionHandler(.cancel)
            begin(url)
            return
        }
        if returnAddress(url, path: callbackURL.path) {
            // Consume the challenge before making the one-time exchange.
            // WebKit never sends the advertised HTTP request.
            guard case .scanning(let challenge) = phase else { decisionHandler(.cancel); return }
            phase = .exchanging
            pageTimer?.invalidate()
            decisionHandler(.cancel)
            guard action.request.httpMethod == "GET", let request = challenge.exchange(url) else {
                fail("飞书授权未完成或不属于本次扫码，未保存登录。")
                return
            }
            exchange(request)
            return
        }
        let allowed: Bool
        switch phase {
        case .choosing: allowed = url == loginPage
        case .scanning: allowed = isSSO(url)
        default: allowed = false
        }
        if !main && url.absoluteString == "about:blank" { decisionHandler(.allow); return }
        guard allowed else { decisionHandler(.cancel); return }
        if action.targetFrame == nil {
            decisionHandler(.cancel)
            view.load(action.request)
        } else { decisionHandler(.allow) }
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        let reason = error as NSError
        if (reason.domain == NSURLErrorDomain && reason.code == NSURLErrorCancelled) ||
           (reason.domain == "WebKitErrorDomain" && reason.code == 102) { return }
        switch phase {
        case .choosing, .scanning: fail("登录页面连接失败，请检查网络。")
        default: break
        }
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        switch phase {
        case .choosing, .scanning: fail("登录页已停止加载，本次未保存登录。")
        default: break
        }
    }

    // This is a UI hint only. Never read QR content, form fields or cookies.
    // A rendered page is never evidence of a successful login.
    private func observeLoginPage() {
        status("正在加载飞书登录页，请稍候。")
        let start = Date()
        pageTimer = Timer.scheduledTimer(withTimeInterval: 1, repeats: true) { [weak self] timer in
            guard let self, case .scanning = self.phase else { timer.invalidate(); return }
            if Date().timeIntervalSince(start) >= 25 {
                timer.invalidate()
                self.status("尚未确认二维码已显示。若页面空白，请关闭窗口，勿反复授权。")
                return
            }
            guard !self.waitingForPage, isSSO(self.web.url) else { return }
            self.waitingForPage = true
            let check = """
            Array.from(document.querySelectorAll('canvas')).some(el => {
                const b = el.getBoundingClientRect()
                return b.width >= 120 && b.height >= 120 && Math.abs(b.width - b.height) < 3 &&
                    document.elementFromPoint(b.x + b.width/2, b.y + b.height/2) === el
            })
            """
            self.web.evaluateJavaScript(check) { result, _ in
                self.waitingForPage = false
                guard case .scanning = self.phase, isSSO(self.web.url), result as? Bool == true else { return }
                timer.invalidate()
                self.status("二维码已显示，请用飞书扫码并确认一次。")
            }
        }
    }

    private func begin(_ url: URL) {
        status("正在核对奇镜登录入口。")
        client.dataTask(with: url) { _, response, error in
            guard self.active(), case .starting = self.phase else { return }
            guard error == nil, let challenge = Challenge(response as? HTTPURLResponse, start: url) else {
                self.fail("奇镜登录入口未通过校验，未发起扫码。")
                return
            }
            self.phase = .scanning(challenge)
            self.observeLoginPage()
            self.web.load(URLRequest(url: challenge.authorize))
        }.resume()
    }

    private func exchange(_ request: URLRequest) {
        status("正在通过 HTTPS 接收本次登录，请勿重复扫码。")
        client.dataTask(with: request) { _, response, error in
            guard self.active(), case .exchanging = self.phase else { return }
            guard error == nil, let value = sessionValue(response as? HTTPURLResponse, request: request) else {
                self.fail("未收到有效的奇镜登录回执，未保存。请先核对登录状态，勿重复扫码。")
                return
            }
            self.phase = .verifying
            self.verify(value)
        }.resume()
    }

    private func verify(_ value: String) {
        status("正在核对奇镜账号和本机钥匙串。")
        var request = URLRequest(url: identity, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 12)
        request.setValue("qijing_session=" + value, forHTTPHeaderField: "Cookie")
        client.dataTask(with: request) { data, response, error in
            guard self.active(), case .verifying = self.phase else { return }
            guard error == nil, identified(response, data) else {
                switch (response as? HTTPURLResponse)?.statusCode {
                case 401: self.fail("登录未被奇镜接受，未保存。请核对账号与设备数。")
                case 403: self.fail("当前账号没有访问权限，未保存。")
                case 429: self.fail("奇镜暂时限流，未保存。请勿连续扫码。")
                default: self.fail("未核实奇镜账号，未保存。请检查网络。")
                }
                return
            }
            let bytes = Data(value.utf8)
            guard store(bytes), saved().1 == bytes else {
                self.fail("钥匙串写入或回读失败，请检查本机访问权限，勿重复扫码。")
                return
            }
            self.phase = .finished
            self.timer?.invalidate()
            self.client.finishTasksAndInvalidate()
            self.succeeded = true
            self.status("已核实奇镜账号并保存接口会话。")
            NSApp.terminate(nil)
        }.resume()
    }
}

// A second double-click must not start a second authorization.
let instance = open(CommandLine.arguments[0], O_RDONLY | O_EXLOCK | O_NONBLOCK)
guard instance >= 0 else { signalStatus("无法启动登录窗口，请先检查是否已打开。"); exit(1) }
let app = NSApplication.shared
app.setActivationPolicy(.regular)
private let controller = LoginWindow()
app.activate(ignoringOtherApps: true)
withExtendedLifetime(controller) { app.run() }
