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

private func saved() -> Data? {
    var query = item
    query[kSecReturnData as String] = true
    query[kSecMatchLimit as String] = kSecMatchLimitOne
    var value: CFTypeRef?
    let status = SecItemCopyMatching(query as CFDictionary, &value)
    guard status == errSecSuccess else { return nil }
    return value as? Data
}

private func allowed(_ url: URL?) -> Bool {
    guard let url, url.scheme == "https", let domain = url.host,
          url.user == nil, url.password == nil, url.port == nil || url.port == 443 else { return false }
    return domain == host || domain == "feishu.cn" || domain.hasSuffix(".feishu.cn") ||
        domain == "larksuite.com" || domain.hasSuffix(".larksuite.com")
}

private func valid(_ session: HTTPCookie) -> Bool {
    (session.domain == host || session.domain == "." + host) && session.name == "qijing_session" &&
    session.isHTTPOnly && session.isSecure && session.path == "/" &&
    (session.expiresDate ?? .distantFuture) > Date() &&
    !session.value.isEmpty && session.value.utf8.count <= 8192 &&
    session.value.range(of: "[^a-zA-Z0-9_.-]", options: .regularExpression) == nil
}

private func identified(_ response: URLResponse?, _ data: Data?) -> Bool {
    guard let http = response as? HTTPURLResponse, http.url == identity, http.statusCode == 200,
          let data, let root = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
          let user = root["user"] as? [String: Any], let id = user["id"] as? String else { return false }
    return !id.isEmpty
}

private final class NoRedirect: NSObject, URLSessionTaskDelegate {
    func urlSession(_ session: URLSession, task: URLSessionTask,
                    willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) {
        completionHandler(nil)
    }
}

private func writeToClient(_ bytes: Data) {
    // Never send session material to a terminal or a regular file.
    var info = stat()
    guard fstat(3, &info) == 0,
          (info.st_mode & S_IFMT == S_IFSOCK || info.st_mode & S_IFMT == S_IFIFO) else { exit(2) }
    FileHandle(fileDescriptor: 3).write(bytes)
}

if CommandLine.arguments.dropFirst().first == "--test-pipe" {
    writeToClient(Data("offline.test".utf8))
    exit(0)
}

if CommandLine.arguments.dropFirst().first == "--self-test" {
    // No network, Keychain or login window in the installation check.
    let good = Data(#"{"user":{"id":"offline"}}"#.utf8)
    let response = HTTPURLResponse(url: identity, statusCode: 200, httpVersion: nil, headerFields: nil)
    let denied = HTTPURLResponse(url: identity, statusCode: 401, httpVersion: nil, headerFields: nil)
    let cookies = HTTPCookie.cookies(withResponseHeaderFields: [
        "Set-Cookie": "qijing_session=offline.test; Path=/; Secure; HttpOnly"
    ], for: identity)
    guard allowed(identity), allowed(URL(string: "https://accounts.feishu.cn/")),
          !allowed(URL(string: "https://accounts.feishu.cn.example.org")),
          !allowed(URL(string: "http://\(host)/")), !allowed(URL(string: "https://\(host):3000/")),
          cookies.count == 1, valid(cookies[0]),
          identified(response, good), !identified(response, Data("{}".utf8)), !identified(denied, good) else { exit(1) }
    exit(0)
}
if CommandLine.arguments.dropFirst().first == "--read" {
    // No session on stdout, stderr, in a URL, or as a command argument.
    guard let data = saved() else { exit(1) }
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

final class LoginWindow: NSObject, WKNavigationDelegate, WKHTTPCookieStoreObserver, NSWindowDelegate {
    let window: NSWindow
    let web: WKWebView
    var checking = false
    var lastStatus = ""
    var timer: Timer?
    var nextCheck = Date.distantPast
    let deadline = Date().addingTimeInterval(600)
    var succeeded = false
    override init() {
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .nonPersistent()
        web = WKWebView(frame: .zero, configuration: config)
        window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 840, height: 720),
                          styleMask: [.titled, .closable, .resizable],
                          backing: .buffered, defer: false)
        super.init()
        web.navigationDelegate = self
        web.configuration.websiteDataStore.httpCookieStore.add(self)
        window.delegate = self
        window.title = "奇镜个人 MCP · 飞书扫码登录 · 会话保存在此 Mac 的钥匙串"
        window.contentView = web
        window.center()
        window.makeKeyAndOrderFront(nil)
        timer = Timer.scheduledTimer(withTimeInterval: 1, repeats: true) { [weak self] _ in
            self?.checkSession()
        }
        web.load(URLRequest(url: URL(string: "https://\(host)/")!))
    }
    func status(_ text: String) {
        if text != lastStatus {
            lastStatus = text
            window.title = "奇镜个人 MCP · " + text
            signalStatus(text)
        }
    }
    func windowWillClose(_ notification: Notification) {
        timer?.invalidate()
        if !succeeded { signalStatus("已关闭窗口，本次未确认登录。") }
        NSApp.terminate(nil)
    }
    func webView(_ view: WKWebView, decidePolicyFor action: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        if action.targetFrame?.isMainFrame == false { decisionHandler(.allow); return }
        guard allowed(action.request.url) else {
            decisionHandler(.cancel)
            return
        }
        if action.targetFrame == nil {
            decisionHandler(.cancel)
            view.load(action.request)
        } else { decisionHandler(.allow) }
    }
    func cookiesDidChange(in cookieStore: WKHTTPCookieStore) { checkSession() }
    func webView(_ webView: WKWebView, didCommit navigation: WKNavigation!) { checkSession() }
    func webView(_ view: WKWebView, didFinish navigation: WKNavigation!) {
        checkSession()
    }
    func checkSession() {
        guard !checking, !succeeded else { return }
        if Date() >= deadline {
            timer?.invalidate()
            status("本次等待已超时，未保存新的登录。")
            web.stopLoading()
            return
        }
        guard Date() >= nextCheck else { return }
        checking = true
        web.configuration.websiteDataStore.httpCookieStore.getAllCookies { cookies in
            // Cookie updates can arrive before WebKit commits the return URL.
            // Check the isolated store even while the top page is still SSO.
            let sessions = cookies.filter(valid)
            guard sessions.count == 1, let session = sessions.first else {
                self.checking = false
                self.status(self.web.url?.host == host ? "等待奇镜登录回执。" : "正在等待飞书确认。")
                return
            }
            self.verify(session.value)
        }
    }
    private func verify(_ value: String) {
        status("正在核对奇镜账号和本机钥匙串。")
        let config = URLSessionConfiguration.ephemeral
        config.httpCookieStorage = nil
        config.urlCredentialStorage = nil
        config.urlCache = nil
        let client = URLSession(configuration: config, delegate: NoRedirect(), delegateQueue: .main)
        var request = URLRequest(url: identity, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 12)
        request.setValue("qijing_session=" + value, forHTTPHeaderField: "Cookie")
        client.dataTask(with: request) { data, response, error in
            let ok = error == nil && identified(response, data)
            let code = (response as? HTTPURLResponse)?.statusCode
            DispatchQueue.main.async {
                self.checking = false
                guard ok else {
                    self.status("尚未核实奇镜账号，未保存。")
                    self.nextCheck = [401,403,429].contains(code ?? 0) ? .distantFuture : Date().addingTimeInterval(30)
                    return
                }
                self.timer?.invalidate()
                let bytes = Data(value.utf8)
                guard store(bytes), saved() == bytes else {
                    self.nextCheck = .distantFuture
                    self.status("未通过钥匙串写入和回读检查。")
                    return
                }
                self.succeeded = true
                self.status("已核实奇镜账号并保存接口会话。")
                NSApp.terminate(nil)
            }
        }.resume()
        client.finishTasksAndInvalidate()
    }
}
let app = NSApplication.shared
app.setActivationPolicy(.regular)
let controller = LoginWindow()
app.activate(ignoringOtherApps: true)
withExtendedLifetime(controller) { app.run() }
