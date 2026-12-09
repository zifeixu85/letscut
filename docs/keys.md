# 自带 Key 与分享版

2026-11-08 起：第一版没有登录，别人只用自己的 Key。

## 两个版本，一套代码

| | 私有版本（private） | 开源版和发给别人的版本（share） |
|---|---|---|
| 云端功能谁付钱 | 有平台密钥时走平台，扣积分；没有时用自己的 Key | 永远用用户自己的 Key，服务商直接收钱 |
| 平台地址 | 写在私有版本里 | 包里没有 |
| 「我的声音」 | 本机配音工具在就显示 | 没有 |
| 第一次打开 | 有项目或平台密钥就不弹引导 | 两步引导：AI 搭档，然后 Key（可以跳过） |

区分靠「版本槽」（`scripts/edition-slots.mjs`）：只属于私有版本的东西不在公开仓库里；代码经别名 `@aicut/edition-core` 引用，公开仓库里拿到的是 `src/core/edition/open.ts`。打分享包时 `scripts/share-edition.mjs` 一律换成 `open.ts`，所以平台地址等根本不进包。运行时 `AICUT_EDITION=share` 也能切到分享版，给测试和干净环境检查用；`AICUT_NO_PRIVATE=1` 让测试和打包当作没有 `private/`。

## 本机服务商层

`src/server/keys/router.ts` 在本机回答和平台一样的接口（`/v1/models`、各种 estimate、generations、`/v1/audio/*`）。`src/server/generate/client.ts` 的 `call()` 按 `cloudSource()` 分流：`keys` 时交给它，`platform` 时照旧发平台。所以生成卡、配音、照片说话的代码没有第二条路。

- 每家服务商一个文件：`src/server/keys/vendors/*.ts`，接口见 `src/server/keys/types.ts`。
- 价格：各家的标价（美元）× 72 换成软件内部的单位，限额、每日花费照常算。界面上用 `src/web/keys/cost.ts` 显示：平台时写「17.5 积分」，自己的 Key 时写「约 $0.24」。
- 账本：用自己的 Key 花的钱在 `usage.jsonl` 里记成 `usd` 和 `paidBy: "keys"`，「AI 消耗」里算 API 费用，不算积分。
- 没测过真 Key 的服务商 `verified: false`，「我的 Key」里标「测试中」。

## Key 存在哪

- 登录钥匙串，一家一项（服务名「Letscut · My Keys」），值是 `区域|Key`。没有明文备用文件：钥匙串存不进去就告诉用户。
- 只有本机服务读它；网页只拿到最后 4 位；保存和删除只能在应用窗口里点（`windowOnly`）。
- 测试和干净环境检查用 `AICUT_KEYS_FILE` 指向一个 0600 的临时文件，不碰真实钥匙串。
- 还没验证：AI 的命令行能不能用 `security` 读出钥匙串里的 Key（沙盒能不能挡住）。

## 测试

- `tests/keys-source.test.ts`：分享版就算环境里有平台密钥也不碰平台；没填 Key 时说清楚去哪填。私有版本自己的检查（打出的包里没有平台地址和本机配音工具的目录、有平台密钥时照旧走平台）跟着私有版本走。
- `tests/keys-router.test.ts`：用假的服务商走一遍列模型、估价、提交、防重复、查结果、记账。
- `tests/keys-vendors.test.ts`：六家各自的请求和返回（假的 fetch，不联网、不花钱）。
