import asyncio
import os
import sys

from playwright.async_api import async_playwright

EXT = r"D:\codex\AI\saya-translator"
PORT = 18987
CDP_URL = os.environ.get("SAYA_CDP", "http://127.0.0.1:9336")
SITE = "http://127.0.0.1:%d/" % PORT

# 语言模式：zh = 中文界面截图（现有）；en = 英文界面 + 英→日 翻译场景。
LANG = os.environ.get("SAYA_LANG", "zh")
IS_EN = LANG == "en"

# 中文截图沿用原目录；英文截图单独放 en/ 子目录，raw 与 final 都在里面。
BASE_OUT = os.path.join(EXT, "store", "screenshots", "en" if IS_EN else "")
OUT = os.path.join(BASE_OUT, "raw") if IS_EN else os.path.join(EXT, "store", "screenshots", "raw")
FINAL = os.path.join(BASE_OUT, "") if IS_EN else os.path.join(EXT, "store", "screenshots", "")

def _demo_settings(target_lang, silicon_label, local_label):
    return {
        "providers": [
            {"id": "p-deepseek", "label": "DeepSeek",
             "apiBaseUrl": "http://127.0.0.1:%d/v1" % PORT, "apiKey": "sk-demo-0000000000000000"},
            {"id": "p-silicon", "label": silicon_label,
             "apiBaseUrl": "https://api.siliconflow.cn/v1", "apiKey": "sk-demo-siliconflow"},
            {"id": "p-local", "label": local_label,
             "apiBaseUrl": "http://127.0.0.1:8092/v1", "apiKey": ""},
        ],
        "models": [
            {"id": "m-chat", "label": "DeepSeek Chat", "providerId": "p-deepseek",
             "model": "deepseek-chat", "vision": False},
            {"id": "m-vl", "label": "DeepSeek VL", "providerId": "p-deepseek",
             "model": "deepseek-vl2", "vision": True},
            {"id": "m-qwen", "label": "Qwen2.5 32B", "providerId": "p-local",
             "model": "qwen2.5-32b", "vision": False},
        ],
        "activeModelId": "m-chat",
        "targetLang": target_lang,
        "displayMode": "bilingual",
        "autoBubble": True,
        "imageTranslate": False,
        "imageMaxPerPage": 12,
        "imageMinSide": 80,
        "imageOverlayOpacity": 0.92,
        "chunkSize": 1200,
        "concurrency": 3,
        "cacheEnabled": True,
        "maxCacheEntries": 2000,
    }

DEMO_SETTINGS = _demo_settings(
    "日本語" if IS_EN else "简体中文",
    "SiliconFlow" if IS_EN else "硅基流动",
    "Local server" if IS_EN else "本地服务",
)


async def shot(page, name):
    os.makedirs(OUT, exist_ok=True)
    path = os.path.join(OUT, name)
    for attempt in range(3):
        try:
            await page.screenshot(path=path, animations="disabled", timeout=60000)
            print("saved", path, flush=True)
            return
        except Exception as exc:  # noqa: BLE001
            print("shot retry", name, attempt, repr(exc)[:120], flush=True)
            await asyncio.sleep(2)
    raise RuntimeError("screenshot failed: " + name)


def convert_to_rgb(name):
    """raw 目录是 RGBA PNG，商店要求 24bpp（无 alpha）JPEG/PNG；转成 RGB 写回 final。"""
    try:
        from PIL import Image
    except ImportError:
        print("PIL not available, skip RGB conversion for", name, flush=True)
        return
    src = os.path.join(OUT, name)
    dst_dir = os.path.join(BASE_OUT, "") if IS_EN else os.path.join(EXT, "store", "screenshots", "")
    os.makedirs(dst_dir, exist_ok=True)
    dst = os.path.join(dst_dir, name)
    try:
        Image.open(src).convert("RGB").save(dst, "PNG")
        print("converted", dst, flush=True)
    except Exception as exc:  # noqa: BLE001
        print("convert failed", name, repr(exc)[:120], flush=True)


async def article_tab_id(opt_page):
    return await opt_page.evaluate(
        """async () => {
            const tabs = await chrome.tabs.query({});
            const tab = tabs.find((t) => (t.url || '').startsWith('http://127.0.0.1:%d'));
            return tab ? tab.id : null;
        }""" % PORT
    )


async def ensure_content(opt_page):
    """内容脚本跑在隔离世界，主世界读不到它的全局变量；补一次注入兜底。"""
    result = await opt_page.evaluate(
        """async () => {
            const tabs = await chrome.tabs.query({});
            const tab = tabs.find((t) => (t.url || '').startsWith('http://127.0.0.1:%d'));
            if (!tab) return 'no tab';
            try {
                await chrome.scripting.executeScript({
                    target: { tabId: tab.id },
                    files: ['src/content/content.js'],
                });
                return 'ok';
            } catch (e) {
                return 'failed: ' + e.message;
            }
        }""" % PORT
    )
    print("inject:", result, flush=True)
    await asyncio.sleep(0.8)


async def send_to_article(opt_page, message):
    result = await opt_page.evaluate(
        """async (msg) => {
            const tabs = await chrome.tabs.query({});
            const tab = tabs.find((t) => (t.url || '').startsWith('http://127.0.0.1:%d'));
            if (!tab) throw new Error('找不到演示文章标签页');
            try {
                return await chrome.tabs.sendMessage(tab.id, msg);
            } catch (e) {
                return 'send-failed: ' + e.message;
            }
        }""" % PORT,
        message,
    )
    print("message:", message.get("type"), "->", result, flush=True)


async def main():
    async with async_playwright() as p:
        browser = await p.chromium.connect_over_cdp(CDP_URL)
        ctx = browser.contexts[0]
        cdp = await browser.new_browser_cdp_session()
        loaded = await cdp.send("Extensions.loadUnpacked", {"path": EXT})
        ext_id = loaded["id"]
        print("extension id:", ext_id, flush=True)
        await asyncio.sleep(2)

        opt = await ctx.new_page()
        await opt.set_viewport_size({"width": 1280, "height": 800})
        await opt.goto("chrome-extension://%s/src/options/options.html" % ext_id)
        await opt.evaluate(
            """async (settings) => { await chrome.storage.local.set({ settings }); }""",
            DEMO_SETTINGS,
        )
        await opt.reload()
        await asyncio.sleep(1.5)

        art = await ctx.new_page()
        await art.set_viewport_size({"width": 1280, "height": 800})
        await art.goto(SITE, wait_until="load")
        await ensure_content(opt)
        await asyncio.sleep(0.6)

        # 1) 划词气泡（先把目标段落滚到视口底部，面板向上展开，不盖原文）
        await art.evaluate(
            "document.querySelectorAll('p')[2].scrollIntoView({ block: 'end' })"
        )
        await asyncio.sleep(0.5)
        para = art.locator("p").nth(2)
        await para.evaluate(
            """(el) => {
                const range = document.createRange();
                range.selectNodeContents(el);
                const sel = getSelection();
                sel.removeAllRanges();
                sel.addRange(range);
                const r = el.getBoundingClientRect();
                el.dispatchEvent(new MouseEvent('mouseup', {
                    bubbles: true, clientX: r.x + r.width * 0.5, clientY: r.y + r.height * 0.6,
                }));
            }"""
        )
        await art.wait_for_function(
            """() => {
                const host = document.querySelector('#saya-translator-root');
                const bubble = host && host.shadowRoot.querySelector('.bubble');
                return bubble && bubble.getBoundingClientRect().width > 0;
            }""",
            timeout=8000,
        )
        box = await art.evaluate(
            """() => {
                const host = document.querySelector('#saya-translator-root');
                const b = host.shadowRoot.querySelector('.bubble');
                const r = b.getBoundingClientRect();
                return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
            }"""
        )
        # 气泡用的是 mousedown 监听，必须发真实鼠标事件
        await art.mouse.click(box["x"], box["y"])
        await art.wait_for_function(
            """() => {
                const host = document.querySelector('#saya-translator-root');
                const body = host && host.shadowRoot.querySelector('.panel-body');
                return body && body.innerText.trim().length > 8;
            }""",
            timeout=20000,
        )
        await asyncio.sleep(0.9)
        dump = await art.evaluate(
            """() => {
                const host = document.querySelector('#saya-translator-root');
                if (!host) return 'no host';
                const sr = host.shadowRoot;
                const body = sr.querySelector('.panel-body');
                return JSON.stringify({
                    hidden: sr.querySelector('.panel')?.hidden,
                    text: body ? body.innerText : null,
                    rect: body ? body.getBoundingClientRect().width : null,
                });
            }"""
        )
        print("panel dump:", dump, flush=True)
        await shot(art, "01-selection.png")
        convert_to_rgb("01-selection.png")

        # 2) 整页对照
        await art.reload(wait_until="load")
        await ensure_content(opt)
        await send_to_article(opt, {"type": "translate-page"})
        await art.wait_for_function(
            "document.querySelectorAll('.saya-translation').length >= 6", timeout=30000
        )
        await asyncio.sleep(2.6)  # 等「翻译完成」提示自己消失，避免 15/22 的误导
        await art.evaluate("window.scrollTo(0, 0)")
        await asyncio.sleep(0.3)
        await shot(art, "02-bilingual.png")
        convert_to_rgb("02-bilingual.png")

        # 3) 图片翻译
        settings = dict(DEMO_SETTINGS)
        settings["activeModelId"] = "m-vl"
        settings["imageTranslate"] = True
        settings["imageOverlayOpacity"] = 1.0
        await opt.evaluate(
            """async (settings) => { await chrome.storage.local.set({ settings }); }""", settings
        )
        await art.reload(wait_until="load")
        await ensure_content(opt)
        await asyncio.sleep(0.8)
        await send_to_article(opt, {"type": "translate-page"})
        await art.wait_for_function(
            "document.querySelectorAll('.saya-translation').length >= 6", timeout=30000
        )
        await art.wait_for_function(
            "document.querySelectorAll('.saya-image-box').length >= 1", timeout=30000
        )
        await art.evaluate("document.querySelector('figure').scrollIntoView({ block: 'center' })")
        await asyncio.sleep(1.0)
        await shot(art, "03-images.png")
        convert_to_rgb("03-images.png")

        # 4) 设置页（换成真实服务地址展示，避免 127.0.0.1 出镜）
        real = dict(DEMO_SETTINGS)
        real["providers"] = [
            {"id": "p-deepseek", "label": "DeepSeek",
             "apiBaseUrl": "https://api.deepseek.com/v1", "apiKey": "sk-0000-4f2c8a1d9b7e"},
            {"id": "p-silicon", "label": "SiliconFlow" if IS_EN else "硅基流动",
             "apiBaseUrl": "https://api.siliconflow.cn/v1", "apiKey": "sk-0000-77ad3e9c1b40"},
            {"id": "p-local", "label": "Local server" if IS_EN else "本地服务",
             "apiBaseUrl": "http://127.0.0.1:8092/v1", "apiKey": ""},
        ]
        real["models"] = [
            {"id": "m-chat", "label": "DeepSeek Chat", "providerId": "p-deepseek",
             "model": "deepseek-chat", "vision": False},
            {"id": "m-vl", "label": "DeepSeek VL", "providerId": "p-deepseek",
             "model": "deepseek-vl2", "vision": True},
            {"id": "m-qwen", "label": "Qwen2.5 32B", "providerId": "p-local",
             "model": "qwen2.5-32b", "vision": False},
        ]
        real["activeModelId"] = "m-chat"
        real["imageTranslate"] = False
        await opt.evaluate(
            """async (settings) => { await chrome.storage.local.set({ settings }); }""", real
        )
        await opt.reload()
        await asyncio.sleep(1.5)
        await shot(opt, "04-options.png")
        convert_to_rgb("04-options.png")

        await browser.close()
        print("done", flush=True)


if __name__ == "__main__":
    try:
        asyncio.run(main())
    except Exception as exc:  # noqa: BLE001
        print("FAILED:", repr(exc), file=sys.stderr, flush=True)
        raise
