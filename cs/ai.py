"""AI 助秘（電腦版）：摘要、翻譯、潤飾、條列、創意彙整、看圖說文字。

兩種來源（系統 → AI 設定）：
* claude：Claude API（公司或自己的金鑰，金鑰加密存在資料庫，不會送到畫面上）
* ollama：本機免費模型（電腦有裝 Ollama 時；不用網路、不花錢，速度看電腦）

提示詞（各動作的規則）在網頁 js/ai.js，和線上版共用；這裡只負責代為呼叫。
"""
import base64
import json
import urllib.error
import urllib.request

DEFAULT_MODEL = "claude-opus-5-5"
FALLBACK_BETA = "server-side-fallback-2026-07-01"
FALLBACK_MODELS = ("claude-opus-5-5", "claude-sonnet-5-5", "claude-fable-5-2")


class AIError(Exception):
    pass


def _content(m):
    """訊息內容：文字或 [{type:'text'}, {type:'image', png_b64}]。"""
    c = m.get("content")
    if isinstance(c, str):
        return c[:60000]
    out = []
    for b in c or []:
        if b.get("type") == "text" and b.get("text"):
            out.append({"type": "text", "text": str(b["text"])[:60000]})
        elif b.get("type") == "image" and b.get("data"):
            out.append({"type": "image", "source": {"type": "base64", "media_type": b.get("media_type") or "image/png",
                                                    "data": b["data"]}})
    return out


def _messages(ms):
    out = []
    for m in ms or []:
        if m.get("role") in ("user", "assistant"):
            c = _content(m)
            if c:
                out.append({"role": m["role"], "content": c})
    while out and out[0]["role"] != "user":
        out.pop(0)
    if not out:
        raise AIError("沒有要處理的內容")
    return out


def call_claude(key, model, req):
    if not key:
        raise AIError("還沒有設定 Claude API 金鑰：請到「系統 → AI 設定」填入金鑰，或改用本機免費的 Ollama。")
    import anthropic
    model = model or DEFAULT_MODEL
    effort = req.get("effort") if req.get("effort") in ("low", "medium", "high") else "low"
    kw = dict(model=model, max_tokens=max(256, min(16000, int(req.get("max_tokens") or 4000))),
              system=str(req.get("system") or "")[:30000], messages=_messages(req.get("messages")),
              output_config={"effort": effort})
    client = anthropic.Anthropic(api_key=key, timeout=120.0, max_retries=2)
    try:
        if model in FALLBACK_MODELS:
            r = client.beta.messages.create(betas=[FALLBACK_BETA], fallbacks="default", **kw)
        else:
            r = client.messages.create(**kw)
    except anthropic.AuthenticationError:
        raise AIError("Claude API 金鑰不正確或已失效，請到「系統 → AI 設定」重新填寫。")
    except anthropic.PermissionDeniedError:
        raise AIError("這把金鑰沒有使用此模型的權限，請換一把金鑰或改用其他模型。")
    except anthropic.NotFoundError:
        raise AIError("找不到模型 %s，請到「系統 → AI 設定」改成其他模型。" % model)
    except anthropic.RateLimitError:
        raise AIError("AI 使用量暫時到上限了，請稍等一下再試。")
    except anthropic.BadRequestError as e:
        msg = str(getattr(e, "message", e))
        if "credit" in msg.lower() or "billing" in msg.lower():
            raise AIError("Claude API 帳戶的額度不足，請到 Claude Console 儲值，或改用本機免費的 Ollama。")
        raise AIError("AI 請求格式錯誤：%s" % msg[:300])
    except anthropic.APIConnectionError:
        raise AIError("連不上 AI 服務，請確認網路。")
    except anthropic.APIStatusError as e:
        raise AIError("AI 服務暫時有問題（%s），請稍後再試。" % e.status_code)
    if r.stop_reason == "refusal":
        raise AIError("AI 助秘無法處理這段內容，換個方式試試看。")
    text = "".join(b.text for b in r.content if getattr(b, "type", "") == "text")
    return {"text": text, "model": r.model, "usage": {"in": r.usage.input_tokens, "out": r.usage.output_tokens}}


def call_ollama(url, model, req):
    """本機 Ollama（/api/chat）。圖片要用有視覺能力的模型（例如 llava、qwen2.5vl）。"""
    url = (url or "http://127.0.0.1:11434").rstrip("/")
    msgs = [{"role": "system", "content": str(req.get("system") or "")}] if req.get("system") else []
    for m in _messages(req.get("messages")):
        c = m["content"]
        if isinstance(c, str):
            msgs.append({"role": m["role"], "content": c})
        else:
            msgs.append({"role": m["role"], "content": "\n".join(b["text"] for b in c if b["type"] == "text"),
                         "images": [b["source"]["data"] for b in c if b["type"] == "image"]})
    body = json.dumps({"model": model or "qwen2.5:3b", "messages": msgs, "stream": False}).encode("utf-8")
    try:
        with urllib.request.urlopen(urllib.request.Request(url + "/api/chat", data=body,
                                                           headers={"Content-Type": "application/json"}),
                                    timeout=300) as r:
            j = json.loads(r.read().decode("utf-8"))
    except urllib.error.HTTPError as e:
        detail = e.read().decode("utf-8", "replace")[:300]
        if "not found" in detail:
            raise AIError("本機沒有模型 %s：請在命令提示字元執行 ollama pull %s，或到「系統 → AI 設定」換模型。" % (model, model))
        raise AIError("本機 AI 回應錯誤：%s" % detail)
    except (urllib.error.URLError, OSError):
        raise AIError("連不上本機 Ollama（%s）。請先安裝並開啟 Ollama（ollama.com，免費），或改用 Claude。" % url)
    text = (j.get("message") or {}).get("content", "")
    return {"text": text, "model": j.get("model", model),
            "usage": {"in": j.get("prompt_eval_count", 0), "out": j.get("eval_count", 0)}}


def ollama_models(url):
    try:
        with urllib.request.urlopen((url or "http://127.0.0.1:11434").rstrip("/") + "/api/tags", timeout=3) as r:
            return [m["name"] for m in json.loads(r.read().decode("utf-8")).get("models", [])]
    except Exception:
        return None


def image_block(png_bytes):
    return {"type": "image", "media_type": "image/png", "data": base64.b64encode(png_bytes).decode("ascii")}
