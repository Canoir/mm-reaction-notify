#!/usr/bin/env python3
"""Deterministically generate app-bar-icon.svg and bot-avatar.png using Python stdlib only."""

from __future__ import annotations

import math
from pathlib import Path
import struct
import zlib

ROOT = Path(__file__).resolve().parent.parent
PUBLIC_DIR = ROOT / "public"
ASSETS_DIR = ROOT / "assets"

BG_RGB = (15, 118, 110)   # #0F766E deliberate teal badge accent
FG_RGB = (255, 255, 255)  # crisp white bell + heart mark


SVG_CONTENT = """<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="24" height="24" role="img" aria-label="Reaction Notifications">
  <rect x="1" y="1" width="22" height="22" rx="6" fill="#0F766E"/>
  <path d="M12 5.2c-2.55 0-4.4 1.85-4.4 4.35v2.7c0 .7-.26 1.38-.73 1.9l-.62.68a.55.55 0 0 0 .41.92h10.68a.55.55 0 0 0 .41-.92l-.62-.68a2.84 2.84 0 0 1-.73-1.9v-2.7c0-2.5-1.85-4.35-4.4-4.35Z" fill="#FFFFFF"/>
  <path d="M10.2 17.2a1.85 1.85 0 0 0 3.6 0Z" fill="#FFFFFF"/>
  <path d="M12 10.65c-.35-.4-.95-.52-1.4-.2-.48.34-.54 1-.18 1.46l1.36 1.56a.3.3 0 0 0 .44 0l1.36-1.56c.36-.46.3-1.12-.18-1.46-.45-.32-1.05-.2-1.4.2Z" fill="#0F766E"/>
</svg>
"""


def _clamp01(v: float) -> float:
    return 0.0 if v < 0.0 else (1.0 if v > 1.0 else v)


def _rounded_rect_sdf(px: float, py: float, cx: float, cy: float, half: float, r: float) -> float:
    qx = abs(px - cx) - (half - r)
    qy = abs(py - cy) - (half - r)
    ox = max(qx, 0.0)
    oy = max(qy, 0.0)
    return math.hypot(ox, oy) + min(max(qx, qy), 0.0) - r


def _in_bell(u: float, v: float) -> bool:
    """Normalized coordinates u,v in [0,1]. Crisp bell silhouette centered at (0.5, 0.5)."""
    # Top knob
    if math.hypot(u - 0.5, v - 0.215) <= 0.042:
        return True
    # Upper dome
    if v >= 0.23 and v <= 0.44:
        rx = 0.195
        ry = 0.21
        dx = (u - 0.5) / rx
        dy = (v - 0.44) / ry
        if dx * dx + dy * dy <= 1.0:
            return True
    # Bell body flaring downward
    if 0.44 <= v <= 0.655:
        t = (v - 0.44) / 0.215
        half_w = 0.195 + 0.085 * (t ** 1.45)
        if abs(u - 0.5) <= half_w:
            return True
    # Rim bar
    if 0.635 <= v <= 0.695:
        if _rounded_rect_sdf(u, v, 0.5, 0.665, 0.295, 0.03) <= 0.0:
            pass
        if abs(u - 0.5) <= 0.285 and abs(v - 0.665) <= 0.032:
            return True
        if math.hypot(abs(u - 0.5) - 0.285, v - 0.665) <= 0.032:
            return True
    # Clapper arc
    if v >= 0.705 and math.hypot(u - 0.5, v - 0.705) <= 0.078:
        return True
    return False


def _in_heart(u: float, v: float) -> bool:
    """Centered heart cutout inside bell."""
    x = (u - 0.5) / 0.092
    y = (0.505 - v) / 0.092 + 0.18
    # Classic implicit heart equation (x^2 + y^2 - 1)^3 - x^2 * y^3 <= 0
    a = x * x + y * y - 1.0
    return (a * a * a - x * x * y * y * y) <= 0.0


def _write_png_rgba(path: Path, size: int) -> None:
    # 4x4 supersampling for clean antialiased edges
    sub = 4
    inv_sub = 1.0 / sub
    inv_n2 = 1.0 / (sub * sub)
    rows = bytearray()
    for y in range(size):
        rows.append(0)  # filter type None
        for x in range(size):
            r_sum = 0.0
            g_sum = 0.0
            b_sum = 0.0
            a_sum = 0.0
            for sy in range(sub):
                py = (y + (sy + 0.5) * inv_sub) / size
                for sx in range(sub):
                    px = (x + (sx + 0.5) * inv_sub) / size
                    # Full square canvas with slight rounded corners for Mattermost circular/square crops
                    if _rounded_rect_sdf(px, py, 0.5, 0.5, 0.5, 0.22) <= 0.0:
                        if _in_bell(px, py) and not _in_heart(px, py):
                            r_sum += FG_RGB[0]
                            g_sum += FG_RGB[1]
                            b_sum += FG_RGB[2]
                        else:
                            r_sum += BG_RGB[0]
                            g_sum += BG_RGB[1]
                            b_sum += BG_RGB[2]
                        a_sum += 255.0
            if a_sum <= 0.0:
                rows.extend((0, 0, 0, 0))
            else:
                # Straight alpha RGB from premultiplied sum
                alpha = int(round(_clamp01(a_sum * inv_n2 / 255.0) * 255.0))
                rr = int(round(r_sum / (a_sum / 255.0))) if a_sum > 0 else 0
                gg = int(round(g_sum / (a_sum / 255.0))) if a_sum > 0 else 0
                bb = int(round(b_sum / (a_sum / 255.0))) if a_sum > 0 else 0
                rows.extend((min(255, rr), min(255, gg), min(255, bb), alpha))

    def chunk(ctype: bytes, data: bytes) -> bytes:
        crc = zlib.crc32(ctype + data) & 0xFFFFFFFF
        return struct.pack(">I", len(data)) + ctype + data + struct.pack(">I", crc)

    ihdr = struct.pack(">IIBBBBB", size, size, 8, 6, 0, 0, 0)
    idat = zlib.compress(bytes(rows), level=9)
    png = b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", ihdr) + chunk(b"IDAT", idat) + chunk(b"IEND", b"")
    path.write_bytes(png)


def main() -> None:
    PUBLIC_DIR.mkdir(parents=True, exist_ok=True)
    ASSETS_DIR.mkdir(parents=True, exist_ok=True)
    svg_path = PUBLIC_DIR / "app-bar-icon.svg"
    png_path = ASSETS_DIR / "bot-avatar.png"
    svg_path.write_text(SVG_CONTENT, encoding="utf-8")
    _write_png_rgba(png_path, 256)
    print(f"wrote {svg_path} ({svg_path.stat().st_size} bytes)")
    print(f"wrote {png_path} ({png_path.stat().st_size} bytes)")


if __name__ == "__main__":
    main()
