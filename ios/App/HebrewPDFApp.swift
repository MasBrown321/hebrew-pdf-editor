import SwiftUI
import WebKit

@main
struct HebrewPDFApp: App {
    @StateObject private var model = WebModel()
    var body: some Scene {
        WindowGroup {
            WebScreen(model: model)
                .ignoresSafeArea(.container, edges: .bottom)
                .ignoresSafeArea(.keyboard)
                .onOpenURL { model.open($0) }
        }
    }
}

struct WebScreen: UIViewRepresentable {
    let model: WebModel
    func makeUIView(context: Context) -> WKWebView { model.webView }
    func updateUIView(_ view: WKWebView, context: Context) {}
}

/// Serves the bundled site over a private address and connects it to Files and the share sheet.
@MainActor
final class WebModel: NSObject, ObservableObject, WKURLSchemeHandler, WKNavigationDelegate, WKScriptMessageHandler {
    private static let scheme = "hebrewpdf"
    private var incoming: (name: String, data: Data)?
    private var announced = true
    private var loaded = false

    lazy var webView: WKWebView = {
        let config = WKWebViewConfiguration()
        config.setURLSchemeHandler(self, forURLScheme: Self.scheme)
        config.userContentController.add(self, name: "savePDF")
        let view = WKWebView(frame: .zero, configuration: config)
        view.navigationDelegate = self
        view.load(URLRequest(url: URL(string: "\(Self.scheme)://app/index.html")!))
        return view
    }()

    // MARK: Opening a PDF from another app

    func open(_ url: URL) {
        let scoped = url.startAccessingSecurityScopedResource()
        defer { if scoped { url.stopAccessingSecurityScopedResource() } }
        guard let data = try? Data(contentsOf: url) else { return }
        incoming = (url.lastPathComponent, data)
        announced = false
        announce()
    }

    private func announce() {
        guard loaded, !announced, let name = incoming?.name else { return }
        announced = true
        webView.callAsyncJavaScript("window.incoming = name; window.openIncoming?.()",
                                    arguments: ["name": name], in: nil, in: .page, completionHandler: nil)
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        loaded = true
        announce()
    }

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                 decisionHandler: @escaping @MainActor @Sendable (WKNavigationActionPolicy) -> Void) {
        if let url = action.request.url, action.navigationType == .linkActivated, url.scheme == "https" {
            UIApplication.shared.open(url)
            decisionHandler(.cancel)
        } else {
            decisionHandler(.allow)
        }
    }

    // MARK: Saving

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        guard let body = message.body as? [String: String], let name = body["name"],
              let text = body["data"], let data = Data(base64Encoded: text) else { return }
        let safe = name.replacingOccurrences(of: "/", with: "-")
        let file = FileManager.default.temporaryDirectory.appendingPathComponent(safe)
        guard (try? data.write(to: file, options: .atomic)) != nil else { return }
        let sheet = UIActivityViewController(activityItems: [file], applicationActivities: nil)
        sheet.popoverPresentationController?.sourceView = webView
        sheet.popoverPresentationController?.sourceRect = CGRect(x: webView.bounds.midX, y: 60, width: 1, height: 1)
        webView.window?.rootViewController?.present(sheet, animated: true)
    }

    // MARK: Serving the site

    func webView(_ webView: WKWebView, start task: any WKURLSchemeTask) {
        guard let url = task.request.url else { return }
        var data: Data?
        if url.path == "/incoming.pdf" {
            data = incoming?.data
        } else if let root = Bundle.main.resourceURL?.appendingPathComponent("site").standardizedFileURL {
            let file = root.appendingPathComponent(url.path).standardizedFileURL
            if file.path.hasPrefix(root.path + "/") { data = try? Data(contentsOf: file) }
        }
        let types = ["html": "text/html; charset=utf-8", "js": "text/javascript; charset=utf-8", "json": "application/json",
                     "wasm": "application/wasm", "ttf": "font/ttf", "png": "image/png", "pdf": "application/pdf"]
        let headers = ["Content-Type": types[url.pathExtension] ?? "application/octet-stream", "Content-Length": "\(data?.count ?? 0)"]
        task.didReceive(HTTPURLResponse(url: url, statusCode: data == nil ? 404 : 200, httpVersion: "HTTP/1.1", headerFields: headers)!)
        task.didReceive(data ?? Data())
        task.didFinish()
    }

    func webView(_ webView: WKWebView, stop task: any WKURLSchemeTask) {}
}
