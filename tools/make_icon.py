"""產生程式圖示（網址列小圖示、建立捷徑、安裝檔、手機主畫面都用這一組）：

* icons/icon-512.png、icon-192.png、maskable-512.png、apple-touch-icon.png、favicon-32.png
* favicon.ico（網頁）、packaging/icon.ico（Windows 執行檔與捷徑，含 16～256）

深藍→天藍→青綠的圓角方塊；中間是白色剪貼簿（夾子＋文字行），右下角兩個環狀同步箭頭
（代表跨裝置互傳），左下角「資料助秘」標籤。字型 tools/fonts/NotoSansTC-VF.ttf（思源黑體，OFL）。
用法：python tools/make_icon.py
"""
import os

from PIL import Image, ImageDraw, ImageFilter, ImageFont

HERE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
S = 1024


def lerp(a, b, t):
    return tuple(int(a[i] + (b[i] - a[i]) * t) for i in range(3))


def font(size, weight="Black"):
    for p in (os.path.join(HERE, "tools", "fonts", "NotoSansTC-VF.ttf"), r"C:\Windows\Fonts\msjhbd.ttc"):
        try:
            f = ImageFont.truetype(p, size)
            try:
                f.set_variation_by_name(weight)
            except Exception:
                pass
            return f
        except Exception:
            continue
    return ImageFont.load_default()


def draw(size_px=S, maskable=False, tag=True):
    img = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    grad = Image.new("RGBA", (S, S))
    gd = ImageDraw.Draw(grad)
    for y in range(S):
        t = y / S
        c = lerp((20, 48, 120), (30, 120, 220), t / 0.6) if t < 0.6 else lerp((30, 120, 220), (20, 190, 170), (t - 0.6) / 0.4)
        gd.line([(0, y), (S, y)], fill=c + (255,))
    mask = Image.new("L", (S, S), 0)
    if maskable:
        ImageDraw.Draw(mask).rectangle([0, 0, S, S], fill=255)
    else:
        ImageDraw.Draw(mask).rounded_rectangle([40, 40, S - 40, S - 40], radius=220, fill=255)
    img.paste(grad, (0, 0), mask)
    gloss = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    ImageDraw.Draw(gloss).ellipse([-200, -560, S + 200, 380], fill=(255, 255, 255, 30))
    img = Image.alpha_composite(img, Image.composite(gloss, Image.new("RGBA", (S, S)), mask))
    k = 0.78 if maskable else 1.0

    def T(v):
        return int(S / 2 + (v - S / 2) * k)
    # 剪貼簿（陰影→白板→夾子→文字行）
    x0, y0, x1, y1 = T(230), T(200), T(720), T(800)
    sh = Image.new("RGBA", img.size, (0, 0, 0, 0))
    ImageDraw.Draw(sh).rounded_rectangle([x0 + 14, y0 + 30, x1 + 14, y1 + 30], radius=int(70 * k), fill=(0, 0, 0, 120))
    img.alpha_composite(sh.filter(ImageFilter.GaussianBlur(22)))
    d = ImageDraw.Draw(img)
    d.rounded_rectangle([x0, y0, x1, y1], radius=int(70 * k), fill=(255, 255, 255, 255))
    cx = (x0 + x1) // 2
    d.rounded_rectangle([cx - int(120 * k), y0 - int(50 * k), cx + int(120 * k), y0 + int(60 * k)], radius=int(34 * k), fill=(20, 48, 120, 255))
    d.ellipse([cx - int(28 * k), y0 - int(34 * k), cx + int(28 * k), y0 + int(22 * k)], fill=(255, 255, 255, 255))
    for i, w in enumerate((360, 300, 340, 220)):
        yy = y0 + int((150 + i * 95) * k)
        d.rounded_rectangle([x0 + int(65 * k), yy, x0 + int((65 + w) * k), yy + int(40 * k)], radius=int(20 * k), fill=(196, 214, 240, 255))
    # 同步圓環（兩個彎箭頭）
    sx, sy, r = T(700), T(690), int(190 * k)
    d.ellipse([sx - r - int(18 * k), sy - r - int(18 * k), sx + r + int(18 * k), sy + r + int(18 * k)], fill=(247, 181, 0, 255))
    ring = int(46 * k)
    rr = int(118 * k)
    box = [sx - rr, sy - rr, sx + rr, sy + rr]
    d.arc(box, 200, 330, fill=(255, 255, 255, 255), width=ring)
    d.arc(box, 20, 150, fill=(255, 255, 255, 255), width=ring)
    import math

    def head(ang, direction):
        a = math.radians(ang)
        px, py = sx + rr * math.cos(a), sy + rr * math.sin(a)
        tx, ty = -math.sin(a) * direction, math.cos(a) * direction        # 切線方向
        nx, ny = math.cos(a), math.sin(a)
        L, W = 80 * k, 62 * k
        tip = (px + tx * L * 0.75, py + ty * L * 0.75)
        b1 = (px - tx * L * 0.35 + nx * W, py - ty * L * 0.35 + ny * W)
        b2 = (px - tx * L * 0.35 - nx * W, py - ty * L * 0.35 - ny * W)
        d.polygon([tip, b1, b2], fill=(255, 255, 255, 255))
    head(330, 1)
    head(150, 1)
    if tag:
        d.rounded_rectangle([T(90), T(836), T(460), T(944)], radius=int(40 * k), fill=(255, 255, 255, 240))
        d.text((T(275), T(890)), "資料助秘", font=font(int(82 * k)), fill=(20, 48, 120, 255), anchor="mm")
    return img.resize((size_px, size_px), Image.LANCZOS)


def main():
    icons = os.path.join(HERE, "icons")
    os.makedirs(icons, exist_ok=True)
    os.makedirs(os.path.join(HERE, "packaging"), exist_ok=True)
    big = draw(1024)
    big.resize((512, 512), Image.LANCZOS).save(os.path.join(icons, "icon-512.png"))
    big.resize((192, 192), Image.LANCZOS).save(os.path.join(icons, "icon-192.png"))
    draw(512, maskable=True).save(os.path.join(icons, "maskable-512.png"))
    a = Image.new("RGBA", (180, 180), (20, 48, 120, 255))
    a.alpha_composite(big.resize((180, 180), Image.LANCZOS))
    a.convert("RGB").save(os.path.join(icons, "apple-touch-icon.png"))
    small = draw(1024, tag=False)                 # 小尺寸不放「資料助秘」字（太小看不清）
    small.resize((32, 32), Image.LANCZOS).save(os.path.join(icons, "favicon-32.png"))
    ico_big = [big.resize((s, s), Image.LANCZOS) for s in (256, 128, 64, 48)]
    ico_small = [small.resize((s, s), Image.LANCZOS) for s in (32, 24, 16)]
    ico_big[0].save(os.path.join(HERE, "packaging", "icon.ico"), sizes=[(256, 256), (128, 128), (64, 64), (48, 48), (32, 32), (24, 24), (16, 16)],
                    append_images=ico_big[1:] + ico_small)
    small.resize((48, 48), Image.LANCZOS).save(os.path.join(HERE, "favicon.ico"), sizes=[(16, 16), (32, 32), (48, 48)])
    # 手機 App：iOS 圖示不可透明（底色填滿）、Android 各密度、iPhone 線上安裝頁
    def opaque(n):
        bg = Image.new("RGBA", (n, n), (20, 48, 120, 255))
        bg.alpha_composite(big.resize((n, n), Image.LANCZOS))
        return bg.convert("RGB")
    ios_set = os.path.join(HERE, "apps", "ios", "ZMSClipSync", "Assets.xcassets", "AppIcon.appiconset")
    if os.path.isdir(ios_set):
        opaque(1024).save(os.path.join(ios_set, "icon-1024.png"))
    for d, n in (("mdpi", 48), ("hdpi", 72), ("xhdpi", 96), ("xxhdpi", 144), ("xxxhdpi", 192)):
        out = os.path.join(HERE, "apps", "android", "res", "mipmap-" + d)
        if os.path.isdir(out):
            big.resize((n, n), Image.LANCZOS).save(os.path.join(out, "ic_launcher.png"))
    page = os.path.join(HERE, "ios")
    os.makedirs(page, exist_ok=True)
    for n in (57, 180, 512):
        opaque(n).save(os.path.join(page, "icon-%d.png" % n))
    print("完成")


if __name__ == "__main__":
    main()
