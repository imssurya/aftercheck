// The aftercheck menu bar app: how many checks are due, the board in a small panel, and one notification a day.
// `aftercheck menubar --install` compiles it on your Mac. It starts `aftercheck board --serve` from its own bundle and
// talks only to that, on this machine.
import AppKit
import OSLog
import UserNotifications
import WebKit

/// Read it with: log show --last 1h --predicate 'subsystem == "io.github.imssurya.aftercheck.menubar"'
let logger = Logger(subsystem: "io.github.imssurya.aftercheck.menubar", category: "app")

struct Config: Decodable {
  let node: String
  /// AFTERCHECK_HOME, when it was set at install.
  let home: String?
  /// Whom the board's "Ask" button opens, when one was picked.
  let agent: String?
}

struct Board: Decodable {
  struct Item: Decodable {
    let project: String
    let title: String
  }
  let today: String
  let dueCount: Int
  let open: [Item]
}

/// Runs the board and restarts it when it stops. It stops by itself when this app quits, because its stdin closes.
@MainActor
final class BoardServer {
  private(set) var url: URL?
  private(set) var problem: String?
  var onChange: () -> Void = {}

  private var process: Process?
  private var input: Pipe?
  private var failures = 0

  func start() {
    guard let resources = Bundle.main.resourceURL,
      let data = try? Data(contentsOf: resources.appendingPathComponent("config.json")),
      let config = try? JSONDecoder().decode(Config.self, from: data)
    else { return fail("The app is missing its files.") }
    guard FileManager.default.isExecutableFile(atPath: config.node) else { return fail("Node isn't at \(config.node) any more.") }

    let process = Process()
    let output = Pipe()
    let input = Pipe()
    process.executableURL = URL(fileURLWithPath: config.node)
    process.arguments = [resources.appendingPathComponent("aftercheck/dist/cli.js").path, "board", "--serve"] + (config.agent.map { ["--agent", $0] } ?? [])
    process.currentDirectoryURL = FileManager.default.homeDirectoryForCurrentUser
    var environment = ProcessInfo.processInfo.environment
    if let home = config.home { environment["AFTERCHECK_HOME"] = home }
    process.environment = environment
    process.standardOutput = output
    process.standardInput = input
    process.standardError = FileHandle.nullDevice
    process.terminationHandler = { [weak self] _ in
      Task { @MainActor in self?.stopped() }
    }
    // Its first line is the address, with the token.
    output.fileHandleForReading.readabilityHandler = { handle in
      let text = String(decoding: handle.availableData, as: UTF8.self)
      handle.readabilityHandler = nil
      guard let line = text.split(separator: "\n").first, let url = URL(string: String(line)) else { return }
      Task { @MainActor [weak self] in
        self?.failures = 0
        self?.problem = nil
        self?.url = url
        self?.onChange()
      }
    }
    do {
      try process.run()
      self.process = process
      self.input = input
    } catch {
      fail("The board didn't start: \(error.localizedDescription)")
    }
  }

  private func stopped() {
    url = nil
    failures += 1
    if failures > 3 { return fail("The board keeps stopping.") }
    DispatchQueue.main.asyncAfter(deadline: .now() + Double(failures * 2)) { self.start() }
  }

  private func fail(_ text: String) {
    problem = "\(text) Run “npx aftercheck menubar --install” again."
    onChange()
  }

  func load() async -> Board? {
    guard let url, let token = url.fragment, let api = URL(string: "/api/board", relativeTo: url) else { return nil }
    var request = URLRequest(url: api.absoluteURL)
    request.setValue(token, forHTTPHeaderField: "x-aftercheck-token")
    guard let (data, _) = try? await URLSession.shared.data(for: request) else { return nil }
    return try? JSONDecoder().decode(Board.self, from: data)
  }
}

@MainActor
final class AppDelegate: NSObject, NSApplicationDelegate, NSPopoverDelegate, WKNavigationDelegate, UNUserNotificationCenterDelegate {
  private let server = BoardServer()
  private let item = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
  private let popover = NSPopover()
  private let web: WKWebView = {
    let configuration = WKWebViewConfiguration()
    configuration.websiteDataStore = .nonPersistent()  // The token is only good until the app quits.
    return WKWebView(frame: NSRect(x: 0, y: 0, width: 380, height: 560), configuration: configuration)
  }()
  private let morning = 9
  private var notificationsAreOff = false

  /// Our logo in one colour. As a template, macOS draws it dark or light to suit the menu bar.
  private static func icon() -> NSImage? {
    let logo = Bundle.main.url(forResource: "icon", withExtension: "svg").flatMap { NSImage(contentsOf: $0) }
    if let logo, logo.size.height > 0 { logo.size = NSSize(width: 16 * logo.size.width / logo.size.height, height: 16) }
    let image = logo ?? NSImage(systemSymbolName: "clock.badge.checkmark", accessibilityDescription: nil)
    image?.isTemplate = true
    return image
  }

  func applicationDidFinishLaunching(_ notification: Notification) {
    item.button?.image = Self.icon()
    item.button?.imagePosition = .imageLeading
    item.button?.action = #selector(clicked)
    item.button?.target = self
    item.button?.sendAction(on: [.leftMouseUp, .rightMouseUp])
    show(count: 0)

    web.navigationDelegate = self
    let controller = NSViewController()
    controller.view = web
    popover.contentViewController = controller
    popover.contentSize = web.frame.size
    popover.behavior = .transient
    popover.delegate = self
    NSApp.mainMenu = editMenu()

    server.onChange = { [weak self] in self?.serverChanged() }
    server.start()
    Timer.scheduledTimer(withTimeInterval: 300, repeats: true) { [weak self] _ in
      Task { @MainActor in await self?.refresh() }
    }
    NSWorkspace.shared.notificationCenter.addObserver(self, selector: #selector(woke), name: NSWorkspace.didWakeNotification, object: nil)
    askForNotifications()
  }

  // MARK: The panel

  @objc private func clicked() {
    if NSApp.currentEvent?.type == .rightMouseUp { return showMenu() }
    if popover.isShown { popover.performClose(nil) } else { openPanel() }
  }

  private func openPanel() {
    guard let button = item.button else { return }
    web.evaluateJavaScript("window.refreshBoard?.()", completionHandler: nil)
    popover.show(relativeTo: button.bounds, of: button, preferredEdge: .minY)
    NSApp.activate(ignoringOtherApps: true)
    popover.contentViewController?.view.window?.makeKey()
  }

  func popoverDidClose(_ notification: Notification) {
    Task { await refresh() }
  }

  private func serverChanged() {
    if let url = server.url {
      web.load(URLRequest(url: url))
      Task { await refresh() }
    } else if let problem = server.problem {
      let text = problem.replacingOccurrences(of: "&", with: "&amp;").replacingOccurrences(of: "<", with: "&lt;")
      web.loadHTMLString("<meta name=color-scheme content='light dark'><p style='font:13px system-ui;margin:20px'>\(text)</p>", baseURL: nil)
    }
  }

  /// The panel only ever shows the board.
  func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction) async -> WKNavigationActionPolicy {
    guard let target = action.request.url else { return .cancel }
    return target.scheme == "about" || (target.host == server.url?.host && target.port == server.url?.port) ? .allow : .cancel
  }

  private func showMenu() {
    let menu = NSMenu()
    menu.addItem(withTitle: "Open in browser", action: #selector(openInBrowser), keyEquivalent: "").target = self
    if notificationsAreOff {
      menu.addItem(withTitle: "Turn on notifications…", action: #selector(openNotificationSettings), keyEquivalent: "").target = self
    }
    menu.addItem(.separator())
    menu.addItem(withTitle: "Quit aftercheck", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "")
    item.menu = menu
    item.button?.performClick(nil)
    item.menu = nil
  }

  @objc private func openInBrowser() {
    if let url = server.url { NSWorkspace.shared.open(url) }
  }

  /// macOS asks only once. After a no, only the person can turn them on, in System Settings.
  @objc private func openNotificationSettings() {
    let page = "x-apple.systempreferences:com.apple.Notifications-Settings.extension?id=\(Bundle.main.bundleIdentifier ?? "")"
    if let url = URL(string: page) { NSWorkspace.shared.open(url) }
  }

  /// Without an Edit menu, Cmd+C and Cmd+V don't work in the panel's text fields.
  private func editMenu() -> NSMenu {
    let edit = NSMenu(title: "Edit")
    edit.addItem(withTitle: "Cut", action: #selector(NSText.cut(_:)), keyEquivalent: "x")
    edit.addItem(withTitle: "Copy", action: #selector(NSText.copy(_:)), keyEquivalent: "c")
    edit.addItem(withTitle: "Paste", action: #selector(NSText.paste(_:)), keyEquivalent: "v")
    edit.addItem(withTitle: "Select All", action: #selector(NSText.selectAll(_:)), keyEquivalent: "a")
    let holder = NSMenuItem()
    holder.submenu = edit
    let menu = NSMenu()
    menu.addItem(holder)
    return menu
  }

  // MARK: The count and the notification

  @objc private func woke() {
    Task { await refresh() }
  }

  private func refresh() async {
    guard let board = await server.load() else { return }
    show(count: board.dueCount)
    notificationsAreOff = await UNUserNotificationCenter.current().notificationSettings().authorizationStatus == .denied
    await notifyOnceToday(board)
  }

  private func show(count: Int) {
    item.button?.title = count > 0 ? " \(count)" : ""
    item.button?.setAccessibilityLabel(count == 0 ? "aftercheck, nothing due" : "aftercheck, \(count) due")
  }

  private func askForNotifications() {
    let center = UNUserNotificationCenter.current()
    center.delegate = self
    Task {
      do {
        let allowed = try await center.requestAuthorization(options: [.alert, .sound])
        logger.notice("Notifications \(allowed ? "allowed" : "turned off", privacy: .public)")
      } catch {
        logger.error("Notifications refused: \(String(describing: error), privacy: .public)")
      }
      await refresh()
    }
  }

  private func notifyOnceToday(_ board: Board) async {
    let defaults = UserDefaults.standard
    guard board.dueCount > 0, Calendar.current.component(.hour, from: Date()) >= morning, defaults.string(forKey: "notified") != board.today
    else { return }
    let center = UNUserNotificationCenter.current()
    guard await center.notificationSettings().authorizationStatus == .authorized else { return }
    let content = UNMutableNotificationContent()
    content.title = board.dueCount == 1 ? "1 check is due" : "\(board.dueCount) checks are due"
    let names = board.open.prefix(min(board.dueCount, 3)).map { "\($0.title) (\($0.project))" }
    content.body = names.joined(separator: "\n") + (board.dueCount > 3 ? "\nand \(board.dueCount - 3) more" : "")
    do {
      try await center.add(UNNotificationRequest(identifier: "due", content: content, trigger: nil))
      defaults.set(board.today, forKey: "notified")
      logger.notice("Notified about \(board.dueCount, privacy: .public)")
    } catch {
      logger.error("Notification failed: \(String(describing: error), privacy: .public)")
    }
  }

  nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification) async -> UNNotificationPresentationOptions {
    [.banner, .list]
  }

  nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse) async {
    await MainActor.run { openPanel() }
  }
}

@main
enum Main {
  @MainActor
  static func main() {
    let delegate = AppDelegate()
    NSApplication.shared.delegate = delegate
    NSApplication.shared.setActivationPolicy(.accessory)
    // The app only keeps a weak reference to its delegate.
    withExtendedLifetime(delegate) { NSApplication.shared.run() }
  }
}
