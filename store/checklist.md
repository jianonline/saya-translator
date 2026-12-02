# 上架清单（Chrome Web Store）

## 0. 你需要准备的网址

| 用途 | 地址 | 说明 |
|---|---|---|
| 开发者控制台（注册 / 上传 / 提交审核） | https://chrome.google.com/webstore/devconsole | 首次使用需注册，一次性 5 美元；账号与付款邮箱绑定，换不了 |
| 隐私政策（**必填**，必须公网可访问） | 你自己的 URL，例如 `https://<你>.github.io/saya-translator-site/privacy.html` | 私有的代码仓库不能直接当隐私政策地址，需要单独挂一个公开页面 |
| 主页（可选） | 同上站点的首页 | 私有仓库地址填进去，审核方打不开，会被要求修改 |
| 商店条目（**发布后才有**） | `https://chromewebstore.google.com/detail/<商店分配的 ID>` | 见下方「关于 ID」 |

参考文档：
- 商品详情规范：https://developer.chrome.com/docs/webstore/images
- 计划政策：https://developer.chrome.com/docs/webstore/program-policies
- 发布流程：https://developer.chrome.com/docs/webstore/publish

## 1. 素材

| 项目 | 规格 | 文件 |
|---|---|---|
| 商店图标 | 128×128 PNG | `store/icon-128.png` |
| 小型宣传图块 | 440×280 PNG | `store/promo-440x280.png` |
| 截图 | 1280×800 或 640×400，1–5 张 | `store/screenshots/` 四张（中文界面，日文译文）：划词气泡、整页双语、图片覆盖、设置页；`store/screenshots/en/` 四张（英文界面，日文译文），场景相同 |
| 上传包 | zip，根目录即 `manifest.json` | Release 里的 `saya-translator.zip` |

重新生成图标与宣传图：`powershell -File tools\make-store-assets.ps1`

重拍截图：`powershell -File tools\shots\run-shots.ps1`（默认中文界面）或加 `-Lang en`（英文界面 + 英→日演示，输出到 `store/screenshots/en/`）。会自己起一个临时 profile 的 headless Chrome、跑本地 mock、拍完清理。四张图的场景与参数都在 `tools/shots/make-shots.py` 里，改文案先改 `mock-server.py` 的 `TRANSLATIONS`（中）或 `TRANSLATIONS_JA`（英）。

## 2. 上传与填写

1. 控制台 → **新增项目** → 上传 `saya-translator.zip`。
2. **商店详情**：名称、简短说明、详细说明、类别（生产力工具）、语言，全部照抄 `listing-zh.md`。
3. **图片**：上传 `icon-128.png`、`promo-440x280.png` 和截图。
4. **隐私权**：
   - 单一用途：见 `listing-zh.md` 的「单一用途说明」；
   - 权限理由：见 `permissions-justification.md`；
   - 数据用途：勾选「网站内容」，用途选「应用功能」；「身份验证信息」按你的判断勾选并在说明里写明只发给用户自己的服务商；
   - 隐私政策 URL：填第 0 步准备的地址。
5. **分发**：公开 / 不公开测试（未列出的测试者）/ 私有。首发建议先「不公开」，拉几个人装一遍再转公开。
6. **提交审核**：一般 1–5 个工作日。宽泛主机权限可能触发补充说明，直接引用 `permissions-justification.md`。

## 3. 关于 ID

- 你在本地用 `CRX_PRIVATE_KEY` 签出来的 crx，扩展 ID 是 `bbceomhngnagheaakkclbanlfmohglhh`，这只影响**侧载**安装；
- 上架时商店会用自己的密钥重新签名，分配一个**新的 ID**，商店地址、`chrome://extensions` 里的 ID 都会变成那个新的；
- 所以：侧载用户和商店用户是两套 ID，不要互相推送更新；商店版本靠控制台上传更新。

## 4. 常见驳回原因（对照自查）

- 详细说明里写了没实现的功能 → 已按实际功能写，注意别再自己加。
- 权限理由太笼统（「为了更好体验」）→ 用 `permissions-justification.md` 的具体说法。
- 隐私政策打不开或与扩展实际行为不符 → 发布后自己点一遍链接。
- 图标/截图含误导性文字（「官方」「Chrome 出品」）→ 不要加。
- 上传包与列出的版本号不一致 → 每次上传前改 `manifest.json` 的 `version`。
