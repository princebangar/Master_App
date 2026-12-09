"""Draws the four Rides banner pictures (no words: the app lays the admin's words over them). Run from the repo root:
   python Backend-v2/scripts/seedData/rides-banners/make.py
The product pictures are the cut-outs in UserApk/src/assets/rides."""
import math, os
from PIL import Image, ImageDraw, ImageFilter

HERE = os.path.dirname(os.path.abspath(__file__))
ART = os.path.join(HERE, '..', '..', '..', '..', 'UserApk', 'src', 'assets', 'rides')
W, H = 840, 386

BANNERS = {
    # name: (gradient top-left, gradient bottom-right, picture, picture height, accent for the route)
    'ride': ((255, 247, 236), (255, 214, 170), 'carBanner.png', 190, (242, 106, 27)),
    'bike': ((255, 245, 228), (255, 221, 168), 'bikeBig.png', 270, (232, 89, 12)),
    'parcel': ((236, 244, 255), (200, 220, 255), 'parcelBig.png', 260, (29, 78, 216)),
    'outstation': ((232, 248, 238), (190, 232, 205), 'car.png', 150, (22, 140, 90)),
}

def gradient(c0, c1):
    img = Image.new('RGB', (W, H))
    px = img.load()
    for y in range(H):
        for x in range(W):
            t = (x / W * 0.45 + y / H * 0.55)
            px[x, y] = tuple(int(c0[i] + (c1[i] - c0[i]) * t) for i in range(3))
    return img

def skyline(draw, color):
    xs = [470, 520, 566, 612, 664, 716, 766]
    hs = [120, 190, 140, 230, 160, 200, 130]
    for x, h in zip(xs, hs):
        draw.rectangle([x, H - 70 - h, x + 40, H - 70], fill=color)

for name, (c0, c1, pic, ph, accent) in BANNERS.items():
    img = gradient(c0, c1).convert('RGBA')
    layer = Image.new('RGBA', (W, H), (0, 0, 0, 0))
    d = ImageDraw.Draw(layer)
    # a faint city behind the picture
    skyline(d, (90, 130, 190, 46))
    # a soft light disc behind the product
    d.ellipse([430, 40, 830, 440], fill=(255, 255, 255, 90))
    # a dashed route with a pin
    pts = [(300 + i * 12, 250 - 150 * math.sin(i / 40 * math.pi * 0.9)) for i in range(0, 41)]
    for i in range(0, len(pts) - 1, 2):
        d.line([pts[i], pts[i + 1]], fill=accent + (230,), width=4)
    px, py = 660, 70
    d.polygon([(px, py + 56), (px - 22, py + 22), (px + 22, py + 22)], fill=accent + (255,))
    d.ellipse([px - 26, py - 4, px + 26, py + 48], fill=accent + (255,))
    d.ellipse([px - 10, py + 12, px + 10, py + 32], fill=(255, 255, 255, 255))
    layer = layer.filter(ImageFilter.GaussianBlur(0.6))
    img = Image.alpha_composite(img, layer)
    # the product, bottom right, on a soft ground shadow
    prod = Image.open(os.path.join(ART, pic)).convert('RGBA')
    r = ph / prod.height
    prod = prod.resize((int(prod.width * r), int(prod.height * r)), Image.LANCZOS)
    x = W - prod.width - 24
    y = H - prod.height - 26
    shadow = Image.new('RGBA', (W, H), (0, 0, 0, 0))
    ImageDraw.Draw(shadow).ellipse([x + 10, y + prod.height - 16, x + prod.width - 10, y + prod.height + 12], fill=(0, 0, 0, 70))
    shadow = shadow.filter(ImageFilter.GaussianBlur(8))
    img = Image.alpha_composite(img, shadow)
    img.alpha_composite(prod, (x, y))
    img.convert('RGB').save(os.path.join(HERE, name + '.png'), optimize=True)
    print('wrote', name)
