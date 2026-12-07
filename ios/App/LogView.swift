import SwiftUI

/// 日志页：主 App 和扩展的日志按时间合在一起看，可以导出（分享成一个文本文件）。
struct LogView: View {
    @State private var text = ""
    @State private var exported: URL?

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 12) {
                Text("日志\(AppLog.place.note)").font(.footnote).foregroundStyle(.secondary)
                Text(text.isEmpty ? "还没有日志" : text)
                    .font(.system(.footnote, design: .monospaced))
                    .textSelection(.enabled)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding()
        }
        .navigationTitle("日志")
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
        text = AppLog.readAll()
        exported = AppLog.exportFile()
    }
}
