import AVFoundation
import SwiftUI
import UIKit
import UniformTypeIdentifiers
import WebKit

/// 資料助秘跨裝置同步剪貼簿 — iPhone／iPad 版
/// WKWebView 開啟 App 內建的網頁（和線上版同一份程式），由 LocalServer 在 127.0.0.1 提供。
/// App 另外提供「原生剪貼簿」：網頁可以直接讀寫 iPhone 的剪貼簿（文字、圖片），
/// 回到 App 時自動檢查剪貼簿有沒有新內容（只看變更序號不會跳出「允許貼上」，真的有新內容才讀取）。
@main
struct ZMSClipSyncApp: App {
    @Environment(\.scenePhase) private var phase

    init() {
        LocalServer.shared.start()
        // 語音教學：靜音開關打開時也要聽得到
        try? AVAudioSession.sharedInstance().setCategory(.playback, mode: .default, options: [.mixWithOthers])
        try? AVAudioSession.sharedInstance().setActive(true)
        LocalServer.shared.onSaved = { url in Web.shared.share(url) }
    }

    var body: some Scene {
        WindowGroup {
            WebContainer()
                .background(Color(red: 0.09, green: 0.25, blue: 0.56))
                .ignoresSafeArea()
        }
        .onChange(of: phase) { _, p in
            if p == .active { Web.shared.appActive() }
        }
    }
}

struct WebContainer: UIViewRepresentable {
    func makeUIView(context: Context) -> SafeWebView { Web.shared.view }
    func updateUIView(_ v: SafeWebView, context: Context) {}
}

/// 把瀏海／動態島／底部橫條的安全區域直接告訴網頁（CSS 變數 --sa-top 等），旋轉時也會更新
final class SafeWebView: WKWebView {
    override func safeAreaInsetsDidChange() { super.safeAreaInsetsDidChange(); pushSafeArea() }
    override func didMoveToWindow() { super.didMoveToWindow(); pushSafeArea() }
    func pushSafeArea() {
        let i = window?.safeAreaInsets ?? safeAreaInsets
        evaluateJavaScript("(function(s){s.setProperty('--sa-top','\(i.top)px');s.setProperty('--sa-bottom','\(i.bottom)px');s.setProperty('--sa-left','\(i.left)px');s.setProperty('--sa-right','\(i.right)px');s.setProperty('--sat','\(i.top)px');})(document.documentElement.style)", completionHandler: nil)
    }
}

/// 網頁與 App 之間的橋：網頁呼叫 ZMSIOS.call(cmd, ...args)，回傳 Promise
final class Web: NSObject, WKScriptMessageHandlerWithReply, WKNavigationDelegate, WKUIDelegate {
    static let shared = Web()
    let view: SafeWebView

    override init() {
        let cfg = WKWebViewConfiguration()
        cfg.allowsInlineMediaPlayback = true
        cfg.mediaTypesRequiringUserActionForPlayback = []      // 語音教學一句接一句自動播放
        cfg.websiteDataStore = .default()
        let ver = Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String ?? "0"
        // 讓網頁知道自己在 iPhone／iPad App 裡；網頁的錯誤訊息轉到 iOS 系統記錄
        let shim = WKUserScript(source: """
            window.ZMSIOS = {
              version: '\(ver)',
              call: function (cmd) { return window.webkit.messageHandlers.zms.postMessage({ cmd: cmd, args: Array.prototype.slice.call(arguments, 1) }); },
              openUrl: function (u) { window.webkit.messageHandlers.zms.postMessage({ cmd: 'open_url', args: [String(u)] }); return true; }
            };
            (function () {
              function send(k, a) { try { window.webkit.messageHandlers.zms.postMessage({ cmd: 'log', args: [k, Array.prototype.map.call(a, function (x) { return x && x.stack ? x.stack : String(x); }).join(' ')] }); } catch (e) {} }
              var ce = console.error.bind(console);
              console.error = function () { send('error', arguments); ce.apply(null, arguments); };
              window.addEventListener('error', function (e) { send('pageerror', [e.message + ' @' + e.filename + ':' + e.lineno]); });
              window.addEventListener('unhandledrejection', function (e) { send('rejection', [e.reason]); });
            })();
            """, injectionTime: .atDocumentStart, forMainFrameOnly: true)
        cfg.userContentController.addUserScript(shim)
        view = SafeWebView(frame: .zero, configuration: cfg)
        super.init()
        cfg.userContentController.addScriptMessageHandler(self, contentWorld: .page, name: "zms")
        view.navigationDelegate = self
        view.uiDelegate = self
        view.isOpaque = false
        view.backgroundColor = UIColor(red: 0.09, green: 0.25, blue: 0.56, alpha: 1)
        view.scrollView.backgroundColor = view.backgroundColor
        view.scrollView.bounces = false
        view.scrollView.contentInsetAdjustmentBehavior = .never
        view.allowsBackForwardNavigationGestures = false
        if #available(iOS 16.4, *) { view.isInspectable = true }
        view.load(URLRequest(url: LocalServer.shared.url))
    }

    /// App 回到前景：通知網頁檢查剪貼簿
    func appActive() {
        view.evaluateJavaScript("window.__zmsActive && window.__zmsActive()", completionHandler: nil)
    }

    /// 匯出的檔案：開分享選單（存到檔案、LINE、Email、AirDrop…）
    func share(_ url: URL) {
        let vc = UIActivityViewController(activityItems: [url], applicationActivities: nil)
        if let pop = vc.popoverPresentationController {         // iPad 一定要指定位置
            pop.sourceView = view
            pop.sourceRect = CGRect(x: view.bounds.midX, y: view.bounds.midY, width: 1, height: 1)
            pop.permittedArrowDirections = []
        }
        present(vc) {}
    }

    // 不需要鏡頭、麥克風
    @available(iOS 15.0, *)
    func webView(_ w: WKWebView, requestMediaCapturePermissionFor origin: WKSecurityOrigin, initiatedByFrame frame: WKFrameInfo,
                 type: WKMediaCaptureType, decisionHandler: @escaping (WKPermissionDecision) -> Void) {
        decisionHandler(.deny)
    }

    // 外部連結（GitHub、安裝頁、使用說明）用 Safari 開
    func webView(_ w: WKWebView, decidePolicyFor a: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        if let u = a.request.url, u.host != "127.0.0.1", ["http", "https", "itms-services"].contains(u.scheme ?? ""), a.targetFrame?.isMainFrame != false {
            UIApplication.shared.open(u); decisionHandler(.cancel); return
        }
        decisionHandler(.allow)
    }
    func webView(_ w: WKWebView, createWebViewWith c: WKWebViewConfiguration, for a: WKNavigationAction, windowFeatures f: WKWindowFeatures) -> WKWebView? {
        if let u = a.request.url { UIApplication.shared.open(u) }
        return nil
    }

    func webView(_ w: WKWebView, runJavaScriptConfirmPanelWithMessage m: String, initiatedByFrame f: WKFrameInfo, completionHandler: @escaping (Bool) -> Void) {
        let ac = UIAlertController(title: nil, message: m, preferredStyle: .alert)
        ac.addAction(UIAlertAction(title: "取消", style: .cancel) { _ in completionHandler(false) })
        ac.addAction(UIAlertAction(title: "確定", style: .default) { _ in completionHandler(true) })
        present(ac) { completionHandler(false) }
    }
    func webView(_ w: WKWebView, runJavaScriptAlertPanelWithMessage m: String, initiatedByFrame f: WKFrameInfo, completionHandler: @escaping () -> Void) {
        let ac = UIAlertController(title: nil, message: m, preferredStyle: .alert)
        ac.addAction(UIAlertAction(title: "確定", style: .default) { _ in completionHandler() })
        present(ac) { completionHandler() }
    }

    // 網頁被系統回收時（記憶體不足）自動重新載入
    func webViewWebContentProcessDidTerminate(_ w: WKWebView) { w.reload() }

    // 剛開 App 時網頁可能還沒載入成功（第一次啟動較慢）→ 載入失敗就稍等再試（最多 20 次）
    private var retries = 0
    func webView(_ w: WKWebView, didFailProvisionalNavigation n: WKNavigation!, withError e: Error) {
        guard retries < 20 else { return }
        retries += 1
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.5) { w.load(URLRequest(url: LocalServer.shared.url)) }
    }
    func webView(_ w: WKWebView, didFinish n: WKNavigation!) { retries = 0; view.pushSafeArea() }

    // ============================================================ 原生剪貼簿
    /// 只看狀態（不會跳出「允許貼上」）：變更序號、有沒有文字／圖片／網址
    private func clipInfo() -> [String: Any] {
        let pb = UIPasteboard.general
        return ["status": "ok", "count": pb.changeCount, "hasText": pb.hasStrings, "hasImage": pb.hasImages, "hasURL": pb.hasURLs]
    }

    /// 讀取剪貼簿內容（其他 App 複製的東西，iOS 會問一次「允許貼上」；到「設定 → 資料助秘剪貼簿 → 從其他 App 貼上」選「允許」就不再問）
    private func clipRead() -> [String: Any] {
        let pb = UIPasteboard.general
        var out: [String: Any] = ["status": "ok", "count": pb.changeCount]
        if pb.hasImages, let img = pb.image, let png = img.pngData() {
            out["kind"] = "image"
            out["png"] = png.base64EncodedString()
        } else if pb.hasStrings, let s = pb.string {
            out["kind"] = "text"
            out["text"] = s
        } else if pb.hasURLs, let u = pb.url {
            out["kind"] = "text"
            out["text"] = u.absoluteString
        } else {
            out["kind"] = "none"
        }
        return out
    }

    func userContentController(_ u: WKUserContentController, didReceive m: WKScriptMessage, replyHandler: @escaping (Any?, String?) -> Void) {
        guard let body = m.body as? [String: Any], let cmd = body["cmd"] as? String else { replyHandler(nil, "bad message"); return }
        let args = body["args"] as? [Any] ?? []
        let s = { (i: Int) -> String in args.count > i ? "\(args[i])" : "" }
        let ver = Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String ?? "0"
        switch cmd {
        case "app_info":
            replyHandler(["status": "ok", "name": "資料助秘跨裝置同步剪貼簿", "version": ver, "platform": "ios", "model": UIDevice.current.model], nil)
        case "log":
            NSLog("[web %@] %@", s(0), s(1))
            replyHandler(true, nil)
        case "open_url":
            if let u = URL(string: s(0)), ["https", "itms-services"].contains(u.scheme ?? "") { UIApplication.shared.open(u) }
            replyHandler(true, nil)
        case "clip_info":
            replyHandler(clipInfo(), nil)
        case "clip_read":
            // 讀其他 App 的內容時 iOS 會跳「允許貼上」並卡住呼叫的執行緒 → 放到背景執行，畫面才不會凍結
            DispatchQueue.global(qos: .userInitiated).async {
                let r = self.clipRead()
                DispatchQueue.main.async { replyHandler(r, nil) }
            }
        case "clip_write_text":
            UIPasteboard.general.string = s(0)
            replyHandler(["status": "ok", "count": UIPasteboard.general.changeCount], nil)
        case "clip_write_image":
            if let d = Data(base64Encoded: s(0)), let img = UIImage(data: d) {
                UIPasteboard.general.image = img
                replyHandler(["status": "ok", "count": UIPasteboard.general.changeCount], nil)
            } else {
                replyHandler(["status": "error", "message": "圖片格式不正確"], nil)
            }
        default:
            replyHandler(nil, "unknown command \(cmd)")
        }
    }

    private func present(_ vc: UIViewController, fail: () -> Void) {
        let scene = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first
        var top = scene?.windows.first(where: { $0.isKeyWindow })?.rootViewController
        while let p = top?.presentedViewController { top = p }
        if let top { top.present(vc, animated: true) } else { fail() }
    }
}
