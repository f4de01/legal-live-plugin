# DeepSeek 搜索：政府网站搜索接口

实现在 `src/gov/deepseek.ts`。这是独立的搜索接口，不是大模型内置的联网搜索：结果由程序拿到、原样上屏。本文记下文档约定和真实调用的结果。

## 来源

- 接口文档：https://api-docs.deepseek.com/api/search/
- 用法指南（运算符、计费、限流）：https://api-docs.deepseek.com/guides/search/

## 请求

- `POST https://api.deepseek.com/v1/tools/search`，`Authorization: Bearer <密钥>`，和大模型共用 `backends.deepseek` 的密钥与 `baseUrl`。
- 请求体：`query`（必填，1 到 128 个字符）、`count`（1 到 50，默认 10）、`ori_question`、`localization`（IP）、`need_content`（默认 false）。代码只用 `query` 和 `count: 5`。
- `query` 支持运算符：`site:`、`-site:`、引号短语、`lang:`、`after:`、`before:`。多个域名写成 `site:a OR site:b`。
- 代码把查询拼成「地名 问题 site:域名…」，超过 128 字时截短问题部分，`site:` 限定保持完整。域名列表来自配置文件的 `govSearch.domains`。

## 返回

`results[]`，每项有 `title`、`url`、`snippet`（100 到 200 字，给界面用）、`summary`、`content`、`rerank_score`（0 到 3，1.5 以上算高质量）、`site_name`、`date`、`authority`（-1 到 4）。代码用 `title`、`url`、`snippet`，缺标题或链接的那一条丢掉。

链接的主机名不是限定域名本身或它的子域名时，代码在本地再丢一次，不全靠 `site:`。

出错时返回 `{"error": {"message", "type", "param", "code"}}`，状态码 400、401、402（余额不足）、408、429（限流）、5xx。

计费：成功且结果非空的请求按次计费，空结果和失败不计费；`count` 不影响价格。

## 已确认

### `site:gov.cn` 能命中地方政府的子域名（2026-11-30 北京时间实测）

用 `npm run probe:gov-search` 跑了 4 条带地名的实务问题，限定 `site:gov.cn`，每条取 10 条结果。40 条结果的主机名**全部是 `gov.cn` 的子域名**，没有漏到别的域名；绝大多数是当地政府的站点：

| 查询 | 命中的主机名（举例） | 耗时 |
| --- | --- | --- |
| 江苏省苏州市 工伤认定需要什么材料 | `sz.jszwfw.gov.cn`、`www.suzhou.gov.cn`、`www.wujiang.gov.cn`、`www.taicang.gov.cn`、`www.jiangsu.gov.cn` | 2.0 秒 |
| 上海市 社保缴费基数上下限 | `rsj.sh.gov.cn`、`www.shanghai.gov.cn`、`shanghai.chinatax.gov.cn`；另有 1 条外省的 `zwfw.gansu.gov.cn` | 0.6 秒 |
| 四川省成都市 劳动人事争议仲裁怎么申请 | `cdhrss.chengdu.gov.cn`、`www.cdjinjiang.gov.cn`、`www.sczwfw.gov.cn`、`rst.sc.gov.cn` | 0.9 秒 |
| 广东省深圳市 丧葬补助金和供养亲属抚恤金标准 | `www.sz.gov.cn`、`hrss.sz.gov.cn`；另有 7 条是 `search.gd.gov.cn` 的站内搜索页 | 1.5 秒 |

结论：`domains` 写 `["gov.cn"]` 就够，省、市、区县的子域名（含 `*.jszwfw.gov.cn` 这类政务服务网的三级域名）都能命中；把地名放进查询后，当地站点排在前面。

### 不带地名时命中各地的法院和 12348 法律服务网（2026-12-01 北京时间实测）

冒烟检查回放的录制 `tools/fixtures/deepseek-search.json`（#55 重录）照管线的真实请求录：问题总结「口头辞退能不能要赔偿」，不带地域，`count: 5`，查询是 `口头辞退能不能要赔偿 site:gov.cn`，0.9 秒。5 条都在 `gov.cn` 下，但没有一条是人社部门的：1 条山西忻州忻府区法院的普法文章（`xzxffy.shanxify.gov.cn`），3 条北京 12348 法律服务网的咨询问答（`bj.12348.gov.cn`，其中一条标题就是「北京法律服务网」，没有信息量），1 条山东 12348（`12348.shandong.gov.cn`）。`rerank_score` 都在 2.1 以上。

只录了这一条：不带地名时结果落在哪些省份，这次是山西、北京、山东，有没有规律还看不出；内容偏网友咨询的问答，不是办事指南。

重录：`npm run probe:gov-search -- "问题总结" --save`，录完要同步改 `tools/smoke.ts` 里从录制读出的期望值（条数、第一条的标题、链接、摘要）。替身模型的问题总结从录制的请求里取，冒烟断言管线发出的请求和录制的一样。

## 待观察

1. **站内搜索页的噪音**：深圳那条 10 条里有 7 条是 `search.gd.gov.cn` 的「网站智能搜索平台」页面，标题没有信息量，`rerank_score` 也在 1.5 以上，按分数筛不掉。目前原样上屏、只取前 5 条；若常见，可在 `deepseek.ts` 里丢掉主机名以 `search.` 开头的结果。
2. **外省的结果**：上海那条混进 1 条甘肃政务网。没有识别出地域时查询不带地名，结果落在别的省份（见上一节的录制：山西、北京、山东）。
3. **繁体重复**：`shanghai.chinatax.gov.cn` 同一篇文章简繁各返回一次。
4. **偶发失败和慢响应**：重跑探测时，苏州那条失败过一次（错误原文没留下），紧接着重试就成功了；同一条查询的耗时在 0.6 到 5.3 秒之间。管线遇到搜索出错时副屏上的结果保持不动，下一次实质更新再查。
