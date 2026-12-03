#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""本地演示服务：给商店截图用的文章页 + 假的 OpenAI 兼容接口。

只用标准库，监听 127.0.0.1:18787。
  GET  /            演示文章
  GET  /chart.png   文章里的图表（图片翻译用）
  POST /v1/chat/completions   SSE 流式翻译；带 image_url 时返回视觉结果
"""
import json
import os
import re
import sys
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

PORT = int(sys.argv[1]) if len(sys.argv) > 1 else 18987
HERE = os.path.dirname(os.path.abspath(__file__))

ARTICLE = """<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>Why local-first AI changes everything — Field Notes</title>
<style>
  :root { --ink:#1d2330; --muted:#6b7280; --line:#e8e8ef; --accent:#5b47d6; }
  * { box-sizing: border-box; }
  body { margin:0; background:#fff; color:var(--ink);
         font:17px/1.75 -apple-system,"Segoe UI",Roboto,"Helvetica Neue",sans-serif; }
  .nav { height:56px; border-bottom:1px solid var(--line); display:flex; align-items:center;
         padding:0 40px; gap:26px; font-size:14px; color:var(--muted); }
  .nav b { color:var(--ink); font-size:15px; letter-spacing:.2px; }
  .nav .sp { flex:1; }
  .wrap { max-width:760px; margin:0 auto; padding:44px 0 80px; }
  .kicker { color:var(--accent); font-size:12.5px; font-weight:700; letter-spacing:.14em;
            text-transform:uppercase; }
  h1 { font-size:42px; line-height:1.18; margin:10px 0 14px; letter-spacing:-.6px; }
  .meta { color:var(--muted); font-size:14px; margin-bottom:30px; }
  .meta span + span:before { content:"·"; margin:0 8px; }
  p { margin:0 0 20px; }
  .lede { font-size:19px; color:#2b3340; }
  blockquote { margin:26px 0; padding:14px 20px; border-left:3px solid var(--accent);
               background:#faf9ff; color:#3b4252; font-size:16.5px; }
  ol { padding-left:22px; }
  li { margin:0 0 10px; }
  figure { margin:30px 0; }
  figure img { width:100%; border:1px solid var(--line); border-radius:10px; display:block; }
  figcaption { color:var(--muted); font-size:13.5px; margin-top:8px; }
  pre { background:#14161f; color:#e7e9f3; padding:16px 18px; border-radius:10px;
        font:13.5px/1.6 "Cascadia Code",Consolas,monospace; overflow:auto; }
  .tag { display:inline-block; font-size:12px; color:#5b47d6; background:#f1eefe;
         border-radius:999px; padding:2px 10px; margin-right:6px; }
</style>
</head>
<body>
<div class="nav"><b>Field Notes</b><span>Engineering</span><span>Product</span>
  <span class="sp"></span><span>Subscribe</span></div>
<div class="wrap">
  <div class="kicker">Infrastructure</div>
  <h1>Why local-first AI changes everything</h1>
  <div class="meta"><span>Mira Chen</span><span>Nov 28</span><span>8 min read</span></div>

  <p class="lede">Local-first AI is quietly changing how we build software, and most teams have not noticed yet.</p>

  <p>Instead of sending every keystroke to a data center, the model runs on the machine in front of you.</p>

  <p>That shift sounds small, but it changes the economics, the latency and the privacy story at the same time.</p>

  <pre><code>const reply = await model.chat({
  model: "local-32b",
  messages,
  stream: true,
});</code></pre>

  <p>Latency drops from seconds to milliseconds, because the round trip disappears.</p>

  <figure>
    <img src="/chart.png" alt="Monthly revenue chart">
    <figcaption>Ship cadence and revenue, measured over the last four quarters.</figcaption>
  </figure>

  <p>Privacy improves for the same reason: the text never leaves the laptop.</p>

  <blockquote>If the data never crosses the network, there is no network policy to write, no retention window to argue about, and nothing to breach.</blockquote>

  <p>The trade-off is memory. A capable model needs several gigabytes of VRAM, and that budget is not free.</p>

  <p>Three rules make the trade practical:</p>
  <ol>
    <li>Keep the model small enough to stay resident in VRAM.</li>
    <li>Batch requests so the GPU is never idle between paragraphs.</li>
    <li>Cache aggressively, because identical input is common.</li>
  </ol>

  <p>None of this is exotic. It is just the old advice about databases, applied to a new kind of workload.</p>
</div>
</body>
</html>
"""

CHART = """<svg xmlns="http://www.w3.org/2000/svg" width="640" height="360" viewBox="0 0 640 360">
  <rect width="640" height="360" fill="#ffffff"/>
  <text x="40" y="62" font-family="Segoe UI, sans-serif" font-size="26" font-weight="700" fill="#1d2330">Monthly revenue</text>
  <text x="40" y="88" font-family="Segoe UI, sans-serif" font-size="14" fill="#6b7280">USD, thousands</text>
  <g stroke="#ececf4" stroke-width="1">
    <line x1="40" y1="130" x2="600" y2="130"/><line x1="40" y1="190" x2="600" y2="190"/>
    <line x1="40" y1="250" x2="600" y2="250"/>
  </g>
  <g fill="#7c5cff">
    <rect x="70" y="214" width="70" height="86" rx="6"/><rect x="190" y="186" width="70" height="114" rx="6"/>
    <rect x="310" y="150" width="70" height="150" rx="6"/><rect x="430" y="118" width="70" height="182" rx="6"/>
  </g>
  <g font-family="Segoe UI, sans-serif" font-size="14" fill="#6b7280" text-anchor="middle">
    <text x="105" y="330">Q1</text><text x="225" y="330">Q2</text>
    <text x="345" y="330">Q3</text><text x="465" y="330">Q4</text>
  </g>
  <text x="40" y="352" font-family="Segoe UI, sans-serif" font-size="15" fill="#5b47d6">Revenue grows 42% year over year</text>
</svg>
"""

TRANSLATIONS = {
    "Field Notes": "Field Notes",
    "Engineering": "工程",
    "Product": "产品",
    "Subscribe": "订阅",
    "Infrastructure": "基础设施",
    "Why local-first AI changes everything": "为什么「本地优先」的 AI 会改变一切",
    "Mira Chen": "Mira Chen",
    "Nov 28": "11 月 28 日",
    "8 min read": "8 分钟阅读",
    "Local-first AI is quietly changing how we build software, and most teams have not noticed yet.":
        "本地优先的 AI 正在悄悄改变我们构建软件的方式，而大多数团队还没有注意到。",
    "Instead of sending every keystroke to a data center, the model runs on the machine in front of you.":
        "它不再把每一次按键都送往数据中心，而是让模型运行在你面前的这台机器上。",
    "That shift sounds small, but it changes the economics, the latency and the privacy story at the same time.":
        "这个变化听起来不大，却同时改写了成本、延迟和隐私这三件事的叙事。",
    "Latency drops from seconds to milliseconds, because the round trip disappears.":
        "延迟从秒级降到毫秒级，因为那次往返消失了。",
    "Ship cadence and revenue, measured over the last four quarters.":
        "过去四个季度的发布节奏与营收。",
    "Privacy improves for the same reason: the text never leaves the laptop.":
        "隐私的改善出于同样的原因：文本从未离开这台笔记本。",
    "If the data never crosses the network, there is no network policy to write, no retention window to argue about, and nothing to breach.":
        "如果数据从未跨过网络，就不必再写网络策略、不必再争论保留窗口，也没有东西可以被攻破。",
    "The trade-off is memory. A capable model needs several gigabytes of VRAM, and that budget is not free.":
        "代价是显存。一个够用的模型要占用数 GB 显存，而这份预算并不免费。",
    "Three rules make the trade practical:": "让这笔交易变得可行的三条规则：",
    "Keep the model small enough to stay resident in VRAM.":
        "把模型控制得足够小，让它常驻显存。",
    "Batch requests so the GPU is never idle between paragraphs.":
        "把请求合批，别让 GPU 在段落之间空转。",
    "Cache aggressively, because identical input is common.":
        "激进地做缓存，因为相同输入非常常见。",
    "None of this is exotic. It is just the old advice about databases, applied to a new kind of workload.":
        "这些都不新鲜，不过是把当年关于数据库的老建议，套用在新的一类负载上。",
    "Monthly revenue": "月度营收",
    "Revenue grows 42% year over year": "营收同比增长 42%",
}

VISION = {
    "texts": [
        {"text": "Monthly revenue", "translation": "月度营收",
         "box": {"x": 0.062, "y": 0.066, "w": 0.335, "h": 0.086}},
        {"text": "Revenue grows 42% year over year", "translation": "营收同比增长 42%",
         "box": {"x": 0.135, "y": 0.906, "w": 0.545, "h": 0.068}},
    ]
}

# 日文译文集：英文界面截图里把英文文章翻成日语，展示「真实外语翻译」场景。
TRANSLATIONS_JA = {
    "Field Notes": "Field Notes",
    "Engineering": "エンジニアリング",
    "Product": "プロダクト",
    "Subscribe": "購読",
    "Infrastructure": "インフラストラクチャ",
    "Why local-first AI changes everything": "なぜローカルファーストのAIがすべてを変えるのか",
    "Mira Chen": "Mira Chen",
    "Nov 28": "11月28日",
    "8 min read": "読了8分",
    "Local-first AI is quietly changing how we build software, and most teams have not noticed yet.":
        "ローカルファーストのAIは、私たちのソフトウェアの作り方を静かに変えつつあり、多くのチームはまだそれに気づいていない。",
    "Instead of sending every keystroke to a data center, the model runs on the machine in front of you.":
        "すべてのキー入力をデータセンターへ送る代わりに、モデルは目の前のマシン上で動く。",
    "That shift sounds small, but it changes the economics, the latency and the privacy story at the same time.":
        "その変化は小さく聞こえるが、経済性・遅延・プライバシーの物語を同時に書き換える。",
    "Latency drops from seconds to milliseconds, because the round trip disappears.":
        "往復が消えるため、遅延は秒単位からミリ秒単位へ下がる。",
    "Ship cadence and revenue, measured over the last four quarters.":
        "過去4四半期で測ったリリースのペースと収益。",
    "Privacy improves for the same reason: the text never leaves the laptop.":
        "プライバシーが向上するのも同じ理由だ。テキストは決してノートPCの外へ出ない。",
    "If the data never crosses the network, there is no network policy to write, no retention window to argue about, and nothing to breach.":
        "データがネットワークを越えないなら、書くべきネットワークポリシーも、議論すべき保持期間も、侵害されるものも存在しない。",
    "The trade-off is memory. A capable model needs several gigabytes of VRAM, and that budget is not free.":
        "トレードオフはメモリだ。十分な性能のモデルには数GBのVRAMが必要で、その予算は無料ではない。",
    "Three rules make the trade practical:": "そのトレードオフを現実的にする3つのルールがある。",
    "Keep the model small enough to stay resident in VRAM.":
        "モデルをVRAMに常駐できるほど小さく保つ。",
    "Batch requests so the GPU is never idle between paragraphs.":
        "リクエストをまとめて、段落の合間にGPUを遊ばせない。",
    "Cache aggressively, because identical input is common.":
        "同じ入力はよくあるので、積極的にキャッシュする。",
    "None of this is exotic. It is just the old advice about databases, applied to a new kind of workload.":
        "どれも特別ではない。データベースについての昔からの助言を、新しい種類のワークロードに当てはめただけだ。",
    "Monthly revenue": "月次収益",
    "Revenue grows 42% year over year": "収益は前年比42%成長",
}

VISION_JA = {
    "texts": [
        {"text": "Monthly revenue", "translation": "月次収益",
         "box": {"x": 0.062, "y": 0.066, "w": 0.335, "h": 0.086}},
        {"text": "Revenue grows 42% year over year", "translation": "収益は前年比42%成長",
         "box": {"x": 0.135, "y": 0.906, "w": 0.545, "h": 0.068}},
    ]
}


IGNORE = {
    "Field Notes", "Engineering", "Product", "Subscribe",
    "Mira Chen", "Nov 28", "8 min read",
}


def translate_text(text, lang="zh"):
    key = text.strip()
    if key in IGNORE:
        return ""
    table = TRANSLATIONS_JA if lang == "ja" else TRANSLATIONS
    if key in table:
        return table[key]
    return ("（デモ訳）" if lang == "ja" else "（演示译文）") + key[:18]


def detect_target(messages):
    """从 system prompt 里判断目标语言：含「日本語」即日语，否则中文。"""
    for msg in messages:
        content = msg.get("content")
        if isinstance(content, str) and "日本語" in content:
            return "ja"
    return "zh"


def sse_write(handler, obj):
    handler.wfile.write(("data: " + json.dumps(obj, ensure_ascii=False) + "\n\n").encode("utf-8"))
    handler.wfile.flush()


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, fmt, *args):  # 安静一点
        pass

    def _cors(self):
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Headers", "*")
        self.send_header("Access-Control-Allow-Methods", "POST, GET, OPTIONS")

    def do_OPTIONS(self):
        self.send_response(204)
        self._cors()
        self.send_header("Content-Length", "0")
        self.end_headers()

    def do_GET(self):
        if self.path == "/chart.png":
            png = os.path.join(HERE, "chart.png")
            if os.path.exists(png):
                with open(png, "rb") as fh:
                    body = fh.read()
                self.send_response(200)
                self.send_header("Content-Type", "image/png")
                self._cors()
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)
                return
        if self.path == "/chart.svg":
            body = CHART.encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", "image/svg+xml; charset=utf-8")
            self._cors()
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            return
        body = ARTICLE.encode("utf-8")
        self.send_response(200)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self._cors()
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_POST(self):
        length = int(self.headers.get("Content-Length", "0"))
        raw = self.rfile.read(length) if length else b"{}"
        try:
            payload = json.loads(raw.decode("utf-8"))
        except Exception:
            payload = {}

        messages = payload.get("messages") or []
        is_vision = False
        text_parts = []
        for msg in messages:
            content = msg.get("content")
            if isinstance(content, list):
                for part in content:
                    if isinstance(part, dict):
                        if part.get("type") == "image_url":
                            is_vision = True
                        elif isinstance(part.get("text"), str):
                            text_parts.append(part["text"])
            elif isinstance(content, str):
                text_parts.append(content)

        lang = detect_target(messages)
        if is_vision:
            vision = VISION_JA if lang == "ja" else VISION
            body = {"choices": [{"message": {"role": "assistant",
                                             "content": json.dumps(vision, ensure_ascii=False)}}]}
            data = json.dumps(body, ensure_ascii=False).encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self._cors()
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)
            return

        joined = "\n".join(text_parts)
        pairs = {}
        for line in joined.splitlines():
            match = re.match(r"^\s*(?:<<<(\d+)>>>|\[(\d+)\])\s*(.+)$", line)
            if match:
                idx = int(match.group(1) or match.group(2))
                pairs[idx] = match.group(3).strip()

        if pairs:
            out = "\n".join(
                "<<<%d>>> %s" % (index, translate_text(source, lang)) for index, source in sorted(pairs.items())
            )
        else:
            # 划词只发一段原文：取最后一段（system prompt 在前，用户原文在最后）
            user_text = text_parts[-1].strip() if text_parts else ""
            out = translate_text(user_text, lang)

        if payload.get("stream") is False:
            body = {
                "id": "chatcmpl-demo",
                "object": "chat.completion",
                "choices": [{"index": 0, "message": {"role": "assistant", "content": out}}],
            }
            data = json.dumps(body, ensure_ascii=False).encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self._cors()
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)
            return

        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream; charset=utf-8")
        self.send_header("Cache-Control", "no-cache")
        self._cors()
        self.send_header("Connection", "close")
        self.end_headers()
        self.close_connection = True

        # 切成三片，模拟流式输出
        step = max(1, len(out) // 3)
        for i in range(0, len(out), step):
            sse_write(self, {"id": "chatcmpl-demo", "object": "chat.completion.chunk",
                             "choices": [{"index": 0, "delta": {"content": out[i:i + step]}}]})
            time.sleep(0.05)
        self.wfile.write(b"data: [DONE]\n\n")
        self.wfile.flush()


if __name__ == "__main__":
    server = ThreadingHTTPServer(("127.0.0.1", PORT), Handler)
    print("demo server on http://127.0.0.1:%d" % PORT, flush=True)
    server.serve_forever()
