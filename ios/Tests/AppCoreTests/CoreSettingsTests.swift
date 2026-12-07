import XCTest
@testable import AppCore

/// 设置页拼给核心的配置（#81）：形状对上 src/core-config.ts 的 CoreConfig，空的地址不写、让核心用官方地址，
/// 首尾的空白去掉（从别处粘贴密钥常带空格换行）。
final class CoreSettingsTests: XCTestCase {
    func testFilledSettingsBecomeCoreConfig() throws {
        let settings = CoreSettings(
            model: " deepseek-flash ",
            deepseekKey: "sk-test\n",
            deepseekURL: "http://192.168.1.5:8787",
            faruiKey: " farui-test",
            faruiURL: "http://192.168.1.5:8787 "
        )
        let config = settings.coreConfig()

        XCTAssertEqual(config["llm"] as? [String: String], ["backend": "deepseek", "model": "deepseek-flash"])
        XCTAssertEqual(config["lawSearch"] as? [String: String], ["backend": "farui"])
        let gov = try XCTUnwrap(config["govSearch"] as? [String: Any])
        XCTAssertEqual(gov["backend"] as? String, "deepseek")
        XCTAssertEqual(gov["domains"] as? [String], ["gov.cn"])
        let backends = try XCTUnwrap(config["backends"] as? [String: [String: String]])
        XCTAssertEqual(backends["deepseek"], ["apiKey": "sk-test", "baseUrl": "http://192.168.1.5:8787"])
        XCTAssertEqual(backends["farui"], ["apiKey": "farui-test", "endpoint": "http://192.168.1.5:8787"])
        XCTAssertTrue(JSONSerialization.isValidJSONObject(config))
        XCTAssertEqual(settings.missing, [])
    }

    func testEmptyAddressesAreLeftOutAndMissingKeysNamed() throws {
        let settings = CoreSettings(model: "", deepseekKey: " ", deepseekURL: "  ", faruiKey: "", faruiURL: "")
        let config = settings.coreConfig()

        // 没填模型时用默认的；没填地址时不写，核心用官方地址；没填密钥时照样给空串，由核心报「设置：缺少 …」
        XCTAssertEqual((config["llm"] as? [String: String])?["model"], CoreSettings.defaultModel)
        let backends = try XCTUnwrap(config["backends"] as? [String: [String: String]])
        XCTAssertEqual(backends["deepseek"], ["apiKey": ""])
        XCTAssertEqual(backends["farui"], ["apiKey": ""])
        XCTAssertEqual(settings.missing, ["DeepSeek 密钥", "法睿密钥"])
    }
}
