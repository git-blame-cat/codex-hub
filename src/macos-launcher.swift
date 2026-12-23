import AppKit
import Foundation

final class AppDelegate: NSObject, NSApplicationDelegate {
  private var workers: [Process] = []

  func applicationDidFinishLaunching(_ notification: Notification) {
    NSApp.setActivationPolicy(.accessory)
    launchWorker()
  }

  func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
    launchWorker()
    return false
  }

  private func launchWorker() {
    guard let workerPath = Bundle.main.path(forResource: "Codex Hub", ofType: nil) else {
      showStartupFailure("正式包缺少启动 Worker。")
      NSApp.terminate(nil)
      return
    }
    let process = Process()
    process.executableURL = URL(fileURLWithPath: workerPath)
    process.arguments = ["--explicit-start"]
    // A GUI launch starts the app, even if its shell inherited updater state.
    var environment = ProcessInfo.processInfo.environment
    environment.removeValue(forKey: "CODEX_QUOTA_ROLE")
    environment.removeValue(forKey: "CODEX_QUOTA_UPDATE_CONTROL")
    process.environment = environment
    process.standardInput = FileHandle.nullDevice
    process.standardOutput = FileHandle.nullDevice
    process.standardError = FileHandle.nullDevice
    process.terminationHandler = { [weak self] terminatedProcess in
      DispatchQueue.main.async {
        guard let self else { return }
        self.workers.removeAll { $0 === terminatedProcess }
        if terminatedProcess.terminationReason == .exit &&
           terminatedProcess.terminationStatus != 0 {
          let message: String
          switch terminatedProcess.terminationStatus {
          case 20: message = "未能确认旧注入器已退出。请退出 Codex Quota Injector 后重新打开。"
          case 21: message = "旧版数据迁移未完成。请保存编辑，等第三方平台任务完成并正常退出对应窗口，再核对新旧目录后重新打开。"
          default: message = "启动进程异常退出（状态码 \(terminatedProcess.terminationStatus)）。"
          }
          self.showStartupFailure(message)
        }
        if self.workers.isEmpty {
          NSApp.terminate(nil)
        }
      }
    }
    workers.append(process)
    do {
      try process.run()
    } catch {
      workers.removeAll { $0 === process }
      showStartupFailure("无法启动 Worker：\(error.localizedDescription)")
      if workers.isEmpty {
        NSApp.terminate(nil)
      }
    }
  }

  private func showStartupFailure(_ reason: String) {
    NSApp.activate(ignoringOtherApps: true)
    let alert = NSAlert()
    alert.alertStyle = .critical
    alert.messageText = "Codex Hub 启动失败"
    alert.informativeText = reason
    alert.addButton(withTitle: "知道了")
    alert.runModal()
  }
}

let application = NSApplication.shared
let delegate = AppDelegate()
application.delegate = delegate
application.run()
