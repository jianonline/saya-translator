# 隐私政策 / Privacy Policy — Saya 翻译

_最后更新：2026-12-02_

## 中文

### 一句话概括

Saya 翻译不运营任何服务器，不收集、不出售、不分析你的数据。你翻译的内容只会发送到**你自己在设置里填写的接口地址**。

### 我们处理哪些数据

| 数据 | 何时 | 去哪 | 是否存留 |
|---|---|---|---|
| 网页正文、选中文字 | 你触发划词或整页翻译时 | 发往你配置的模型接口 | 不存留；译文按原文哈希缓存在本地 |
| 图片（缩放后的 JPEG） | 你触发图片翻译且模型支持视觉时 | 发往你配置的模型接口 | 不存留 |
| 接口地址、API Key、模型名 | 你保存设置时 | 仅写入浏览器本地 `chrome.storage.local` | 一直保留，直到你删除 |
| 翻译缓存 | 每次翻译成功 | 本地 `chrome.storage.local` | 最多 2000 条，可在设置里清空 |

### 我们不做什么

- 不收集浏览历史、不记录你访问过哪些网站、不统计使用行为；
- 不向开发者或任何第三方回传使用数据、崩溃日志或设备标识；
- 不含广告、不含推广链接、不做用户画像；
- 不出售、不共享数据给除你配置的模型服务商以外的任何一方。

### 关于第三方模型服务

翻译请求由浏览器直接发往你填写的接口地址（例如 `https://api.deepseek.com/v1`）。该服务商如何处理请求，取决于它自己的隐私政策，与开发者无关。**请不要把你不信任的接口地址填进来。**

### 关于 API Key

API Key 以明文形式保存在浏览器扩展的本地存储中，只有本扩展能读取；它不会被发送给开发者，只作为请求头随翻译请求发给你配置的服务商。共享电脑上使用请自行注意。

### 权限用途

- `storage`：保存设置、密钥与本地缓存。
- `contextMenus`：右键菜单入口。
- `activeTab` / `scripting`：在你主动触发时操作当前标签页。
- `<all_urls>`：在任意网页注入翻译界面并读取正文，以及向你自定义的任意接口地址发起请求。

扩展不含远程代码，所有逻辑都打包在安装包内。

### 儿童

本扩展不面向 13 岁以下儿童，也不会有意收集其数据。

### 变更

政策更新会同步修改本页顶部的日期与仓库中的 `store/privacy-policy.md`。

### 联系方式

GitHub Issues：https://github.com/jianonline/saya-translator/issues

---

## English

### Summary

Saya Translate runs no servers. It does not collect, sell, or analyze your data. Translated content is sent only to **the endpoint you configure yourself**.

### What is processed

| Data | When | Where it goes | Retention |
|---|---|---|---|
| Page text, selected text | When you trigger selection or full-page translation | The model endpoint you configured | Not retained; translations are cached locally keyed by a hash of the source |
| Images (resized JPEG) | When you trigger image translation and the model supports vision | The model endpoint you configured | Not retained |
| Endpoint URL, API key, model names | When you save settings | `chrome.storage.local` only | Kept until you delete them |
| Translation cache | After each successful translation | Local `chrome.storage.local` | Up to 2000 entries; clearable in Settings |

### What we do not do

- No browsing history, no site logs, no usage analytics;
- No data, crash reports, or device identifiers sent to the developer;
- No ads, no affiliate links, no profiling;
- No selling or sharing with anyone other than the model provider you chose.

### Third-party model providers

Requests go directly from your browser to the endpoint you enter. How that provider handles the request is governed by its own privacy policy. Do not configure an endpoint you do not trust.

### API keys

Your API key is stored in plain text in the extension's local storage, readable only by this extension. It is never sent to the developer; it is sent to your provider as an authorization header with each request. Be mindful on shared computers.

### Permissions

- `storage`: settings, credentials, local cache.
- `contextMenus`: right-click entry points.
- `activeTab` / `scripting`: act on the current tab when you invoke the extension.
- `<all_urls>`: inject the translation UI on any page, read page content, and call any endpoint you configure.

The extension contains no remote code; all logic ships inside the package.

### Children

Not directed to children under 13, and no data is knowingly collected from them.

### Changes

Updates will be reflected in the date above and in `store/privacy-policy.md` in the repository.

### Contact

GitHub Issues: https://github.com/jianonline/saya-translator/issues
