import SwiftUI

/// 首页：律师开播前看一眼、点一下就进副屏。上面是「开始直播」和开播前要看的三件事，下面是拿剧本练习。
/// 工程师用的（录音识别、电平报告、日志等）收进设置里的「工程师工具」（ToolsView.swift）。
struct HomeView: View {
    private let scripts = Script.bundled()
    @State private var settings = SettingsStore.load()

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 32) {
                    LiveCard(settings: settings)
                    practice
                }
                .padding(.horizontal, 20)
                .padding(.vertical, 16)
                .frame(maxWidth: .infinity)
            }
            .background(Color(.systemGroupedBackground))
            .navigationTitle("法律直播")
            .toolbar {
                ToolbarItem(placement: .primaryAction) {
                    NavigationLink { SettingsView() } label: { Label("设置", systemImage: "gearshape") }
                }
            }
            // 从设置页回来时重读，开播前那几行跟着变
            .onAppear { settings = SettingsStore.load() }
        }
    }

    private var practice: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text("练习").font(.title2.bold())
            Text(settings.useFakeBackend
                ? "放一段写好的连麦对话，看看副屏怎么用。现在是演示模式，只出对话，不出分析。"
                : "放一段写好的连麦对话，看看副屏怎么用。会真的去检索和分析，按量计费。")
                .foregroundStyle(.secondary)
            LazyVGrid(columns: [GridItem(.adaptive(minimum: 250), spacing: 12)], spacing: 12) {
                ForEach(scripts) { script in
                    NavigationLink { ScreenView(script: script) } label: { ScriptCard(script: script) }
                        .buttonStyle(.plain)
                }
            }
        }
    }
}

/// 「开始直播」和开播前要看的三件事：声音怎么接、分析能不能用、App 还能用几天。
private struct LiveCard: View {
    let settings: StoredSettings

    var body: some View {
        VStack(alignment: .leading, spacing: 20) {
            // 够宽时按钮在标题右边，窄条里放到下面
            ViewThatFits(in: .horizontal) {
                HStack(spacing: 16) { heading.fixedSize(); Spacer(minLength: 24); startButton }
                VStack(alignment: .leading, spacing: 20) { heading; startButton }
            }
            Divider()
            VStack(alignment: .leading, spacing: 14) {
                CheckRow(state: .todo, title: "声音", detail: "用数据线接到开播的电脑，在电脑上打开采集工具。先后不限，声音不上传。")
                CheckRow(state: settings.ready ? .ok : .attention, title: "分析", detail: settings.readiness)
                CheckRow(state: Signing.current.expiresAt == nil || Signing.current.needsRenewal() ? .attention : .ok, title: "安装", detail: Signing.current.daysLeftText())
            }
        }
        .padding(24)
        .card()
    }

    private var heading: some View {
        HStack(spacing: 16) {
            Image(systemName: "waveform")
                .font(.system(size: 28, weight: .semibold))
                .foregroundStyle(.white)
                .frame(width: 60, height: 60)
                .background(Color.accentColor, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
            VStack(alignment: .leading, spacing: 2) {
                Text("直播副屏").font(.title2.bold())
                Text("听连麦对话，给出结论、追问和法条依据").foregroundStyle(.secondary)
            }
        }
    }

    private var startButton: some View {
        NavigationLink { LiveScreenView() } label: {
            Text("开始直播").font(.title3.weight(.semibold)).padding(.horizontal, 24).frame(minHeight: 40)
        }
        .buttonStyle(.borderedProminent)
        .buttonBorderShape(.capsule)
        .controlSize(.large)
    }
}

/// 开播前的一件事：绿勾是好了，橙色是要处理，灰圈是要律师自己动手的。
private struct CheckRow: View {
    enum Status { case ok, attention, todo }
    let state: Status
    let title: String
    let detail: String

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 12) {
            Image(systemName: symbol).foregroundStyle(color).imageScale(.large).frame(width: 26)
            Text(title).fontWeight(.semibold).fixedSize()
            Text(detail).foregroundStyle(.secondary)
        }
        .accessibilityElement(children: .combine)
    }

    private var symbol: String {
        switch state {
        case .ok: return "checkmark.circle.fill"
        case .attention: return "exclamationmark.triangle.fill"
        case .todo: return "cable.connector"
        }
    }

    private var color: Color {
        switch state {
        case .ok: return .green
        case .attention: return .orange
        case .todo: return .accentColor
        }
    }
}

private struct ScriptCard: View {
    let script: Script

    var body: some View {
        HStack(spacing: 14) {
            Image(systemName: script.symbol)
                .font(.title3)
                .foregroundStyle(Color.accentColor)
                .frame(width: 32)
            VStack(alignment: .leading, spacing: 2) {
                Text(script.title).font(.headline).lineLimit(1)
                Text(script.category).font(.subheadline).foregroundStyle(.secondary)
            }
            Spacer(minLength: 0)
            Image(systemName: "chevron.right").font(.footnote.weight(.semibold)).foregroundStyle(.tertiary)
        }
        .padding(16)
        .card()
        .contentShape(Rectangle())
    }
}

private extension View {
    /// 系统设置里那种白底圆角卡片，深色下跟着变。
    func card() -> some View {
        background(Color(.secondarySystemGroupedBackground), in: RoundedRectangle(cornerRadius: 20, style: .continuous))
    }
}

/// 安装包里的一段文字剧本：npm run build:ipad 把 scenarios/ 合进核心包的 scenarios.json（包里的文件名只能用 ASCII）。
struct Script: Identifiable, Decodable {
    let name: String
    let text: String
    var id: String { name }

    /// 剧本文件名写成「类别-内容」，见 scenarios/README.md；没有连字符的整个当内容。
    var category: String { name.firstIndex(of: "-").map { String(name[..<$0]) } ?? "剧本" }
    var title: String { name.firstIndex(of: "-").map { String(name[name.index(after: $0)...]) } ?? name }

    var symbol: String {
        switch category {
        case "劳动": return "briefcase"
        case "婚姻": return "person.2"
        case "借贷": return "yensign.circle"
        case "交通": return "car"
        case "租房": return "key"
        case "买房": return "house"
        case "消费": return "cart"
        default: return "text.bubble"
        }
    }

    static func bundled() -> [Script] {
        guard let url = Bundle.main.url(forResource: "scenarios", withExtension: "json", subdirectory: "ipad") else {
            AppLog.error("安装包里没有 ipad/scenarios.json")
            return []
        }
        do {
            return try JSONDecoder().decode([Script].self, from: Data(contentsOf: url))
        } catch {
            AppLog.error("剧本读不了：\(error.localizedDescription)")
            return []
        }
    }
}
