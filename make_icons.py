"""Generate 100% original geometric vector icons and the 300x300 Edge Store logo.
Uses pure Pillow vector primitives with zero third-party or proprietary font dependencies."""
from pathlib import Path
from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parent
ICONS_DIR = ROOT / "icons"
DOCS_DIR = ROOT / "docs"
ICONS_DIR.mkdir(exist_ok=True)
DOCS_DIR.mkdir(exist_ok=True)


def draw_thick_segment(draw, p1, p2, width, fill):
    """Draw an anti-aliased stroke with smooth rounded endcaps."""
    draw.line([p1, p2], fill=fill, width=width)
    r = width / 2
    for x, y in (p1, p2):
        draw.ellipse([x - r, y - r, x + r, y + r], fill=fill)


def make_icon(size: int, rounded: bool = True) -> Image.Image:
    # Supersample 8x for razor-sharp edges at all icon sizes (16..300)
    S = max(size * 6, 512)
    img = Image.new("RGBA", (S, S), (0, 0, 0, 0))

    # 1. Rich ocean-indigo diagonal gradient background
    grad = Image.new("RGBA", (S, S))
    px = grad.load()
    for y in range(S):
        ty = y / (S - 1)
        for x in range(S):
            tx = x / (S - 1)
            t = 0.55 * ty + 0.45 * tx
            r = int(37 + (15 - 37) * t)
            g = int(115 + (46 - 115) * t)
            b = int(235 + (110 - 235) * t)
            px[x, y] = (r, g, b, 255)

    if rounded:
        mask = Image.new("L", (S, S), 0)
        ImageDraw.Draw(mask).rounded_rectangle(
            [0, 0, S - 1, S - 1], radius=int(S * 0.22), fill=255
        )
        img.paste(grad, (0, 0), mask)
    else:
        img.paste(grad, (0, 0))

    d = ImageDraw.Draw(img)

    # Subtle top glow overlay for depth
    glow = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    gd = ImageDraw.Draw(glow)
    gd.ellipse([-int(S * 0.15), -int(S * 0.35), int(S * 0.95), int(S * 0.52)], fill=(147, 197, 253, 42))
    if rounded:
        img = Image.alpha_composite(img, Image.composite(glow, Image.new("RGBA", (S, S), (0, 0, 0, 0)), mask))
    else:
        img = Image.alpha_composite(img, glow)
    d = ImageDraw.Draw(img)

    # 2. Back-left frosted glass card (properly alpha-composited!) holding geometric "A"
    back_layer = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    bd = ImageDraw.Draw(back_layer)
    c1 = [int(S * 0.13), int(S * 0.14), int(S * 0.59), int(S * 0.60)]
    bd.rounded_rectangle(
        c1,
        radius=int(S * 0.095),
        fill=(255, 255, 255, 46),
        outline=(219, 234, 254, 175),
        width=max(2, int(S * 0.018)),
    )
    img = Image.alpha_composite(img, back_layer)
    d = ImageDraw.Draw(img)

    sw_a = max(3, int(S * 0.046))
    ax_top = int(S * 0.36)
    ay_top = int(S * 0.235)
    ay_bot = int(S * 0.495)
    ax_left = int(S * 0.255)
    ax_right = int(S * 0.465)
    draw_thick_segment(d, (ax_top, ay_top), (ax_left, ay_bot), sw_a, (255, 255, 255, 250))
    draw_thick_segment(d, (ax_top, ay_top), (ax_right, ay_bot), sw_a, (255, 255, 255, 250))
    draw_thick_segment(
        d,
        (int(S * 0.295), int(S * 0.415)),
        (int(S * 0.425), int(S * 0.415)),
        max(2, int(S * 0.04)),
        (255, 255, 255, 250),
    )

    # 3. Front-right crisp white card (Target bilingual "文" — pure geometric strokes)
    shadow = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    ImageDraw.Draw(shadow).rounded_rectangle(
        [int(S * 0.41), int(S * 0.41), int(S * 0.87), int(S * 0.87)],
        radius=int(S * 0.095),
        fill=(7, 20, 48, 85),
    )
    img = Image.alpha_composite(img, shadow)
    d = ImageDraw.Draw(img)

    c2 = [int(S * 0.39), int(S * 0.38), int(S * 0.86), int(S * 0.85)]
    d.rounded_rectangle(c2, radius=int(S * 0.095), fill=(255, 255, 255, 250))

    ink = (26, 78, 178, 255)
    sw_w = max(3, int(S * 0.046))
    cx = int(S * 0.625)
    # Top dot of 文
    draw_thick_segment(d, (cx, int(S * 0.465)), (cx, int(S * 0.505)), sw_w, ink)
    # Horizontal bar of 文
    draw_thick_segment(d, (int(S * 0.485), int(S * 0.545)), (int(S * 0.765), int(S * 0.545)), sw_w, ink)
    # Left & right crossing diagonals of 文
    draw_thick_segment(d, (int(S * 0.705), int(S * 0.555)), (int(S * 0.505), int(S * 0.765)), sw_w, ink)
    draw_thick_segment(d, (int(S * 0.545), int(S * 0.555)), (int(S * 0.745), int(S * 0.765)), sw_w, ink)

    # 4. Subtle emerald dot at bottom-left signifying instant offline readiness
    er = int(S * 0.055)
    ex, ey = int(S * 0.24), int(S * 0.76)
    d.ellipse([ex - er, ey - er, ex + er, ey + er], fill=(52, 211, 153, 255))

    return img.resize((size, size), Image.LANCZOS)


if __name__ == "__main__":
    for s in (16, 32, 48, 128):
        make_icon(s, rounded=True).save(ICONS_DIR / f"icon{s}.png")

    # Multi-size Windows .ico
    icon_base = make_icon(128, rounded=True)
    icon_base.save(ICONS_DIR / "app.ico", format="ICO", sizes=[(16, 16), (32, 32), (48, 48), (64, 64), (128, 128)])

    # Microsoft Edge Partner Center required 300x300 store logo
    make_icon(300, rounded=True).save(DOCS_DIR / "store-logo-300.png")

    print("Generated original geometric icons:", sorted(p.name for p in ICONS_DIR.iterdir()), "+ docs/store-logo-300.png")
