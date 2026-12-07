import SwiftUI
import UIKit

/// 检查点 2i 的电平报告列表（#83）：采集工具每次开始写一份，新的在前。
struct ReportListView: View {
    @State private var reports: [URL] = []

    var body: some View {
        List {
            Section {
                if reports.isEmpty {
                    Text("还没有报告：在首页点「开始采集」，在系统确认框里点「开始直播」。")
                        .foregroundStyle(.secondary)
                }
                ForEach(reports, id: \.self) { url in
                    NavigationLink(url.deletingPathExtension().lastPathComponent) { ReportView(url: url) }
                }
            } footer: {
                Text(AppLog.place.shared ? "报告和日志放在同一处：\(AppLog.place.note)。" : "\(AppLog.place.note)，采集工具写的报告在这里看不到。")
            }
        }
        .navigationTitle("电平报告")
        .toolbar {
            ToolbarItem(placement: .primaryAction) { Button("刷新", action: reload) }
        }
        .onAppear(perform: reload)
    }

    private func reload() { reports = LevelReport.all() }
}

/// 一份电平报告：原样显示，可以导出。没写结束段的，末尾写明扩展是正在写还是被系统结束了。
struct ReportView: View {
    let url: URL
    @State private var text = ""
    @State private var exported: URL?

    var body: some View {
        PlainTextView(text: text)
            .navigationTitle(url.deletingPathExtension().lastPathComponent)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItemGroup(placement: .primaryAction) {
                    Button("刷新", action: reload)
                    if let exported {
                        ShareLink(item: exported) { Text("导出") }
                    }
                }
            }
            .onAppear(perform: reload)
    }

    private func reload() {
        let raw = (try? String(contentsOf: url, encoding: .utf8)) ?? "报告读不了：\(url.lastPathComponent)"
        if LevelReport.isFinished(raw) {
            text = raw
        } else {
            // 屏幕正被采集，说明广播还在进行，这一份还在写
            let note = LevelReport.unfinishedNote(lastWrite: LevelReport.lastWrite(url), stillRunning: UIScreen.main.isCaptured)
            text = raw + note + "\n"
        }
        let copy = FileManager.default.temporaryDirectory.appendingPathComponent(url.lastPathComponent)
        exported = (try? text.write(to: copy, atomically: true, encoding: .utf8)) == nil ? nil : copy
    }
}

/// 只读的大段文字。一小时的报告有三千多行，SwiftUI 的 Text 排一整段太慢，用 UITextView。
private struct PlainTextView: UIViewRepresentable {
    let text: String

    func makeUIView(context: Context) -> UITextView {
        let view = UITextView()
        view.isEditable = false
        view.isSelectable = true
        view.font = .monospacedSystemFont(ofSize: 12, weight: .regular)
        view.textContainerInset = UIEdgeInsets(top: 12, left: 8, bottom: 12, right: 8)
        return view
    }

    func updateUIView(_ view: UITextView, context: Context) {
        if view.text != text { view.text = text }
    }
}
