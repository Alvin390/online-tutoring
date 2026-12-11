"""Nova's avatar, made once from the source picture (021Fixes / 05).

    python scripts/nova/makeAvatar.py issues/021Fixes/plan/chatbot_avatar.png

Crops to the visible pixels (alpha > 16) plus 4% padding, squares it, and
writes public/nova/nova-{64,128,256}.webp (quality 85, transparency kept).
The 1 MB original never ships; the outputs are committed.
"""
import sys
from pathlib import Path
from PIL import Image

src = Path(sys.argv[1] if len(sys.argv) > 1 else 'issues/021Fixes/plan/chatbot_avatar.png')
out = Path('public/nova')
out.mkdir(parents=True, exist_ok=True)

img = Image.open(src).convert('RGBA')
box = img.getchannel('A').point(lambda a: 255 if a > 16 else 0).getbbox()
img = img.crop(box)
w, h = img.size
side = int(max(w, h) * 1.08)
square = Image.new('RGBA', (side, side), (0, 0, 0, 0))
square.paste(img, ((side - w) // 2, (side - h) // 2))
for size in (64, 128, 256):
    path = out / f'nova-{size}.webp'
    square.resize((size, size), Image.LANCZOS).save(path, 'WEBP', quality=85, method=6)
    print(path, path.stat().st_size, 'bytes')
