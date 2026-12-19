"""Erzeugt ein Y4M-Testvideo als Kameraersatz: leere Scheibe, dann steckt ein Pfeil, dann wieder leer (Schleife)."""
import sys
W, H, FPS = 640, 360, 10
out = sys.argv[1]
def plane(dart):
    rows = []
    for y in range(H):
        base = 95 + (y * 20) // H            # leichter Verlauf
        row = bytearray([base] * W)
        if dart and 2 <= y < 82:            # Pfeil: 12 px breit, 80 px lang, Spitze unten
            for x in range(314, 326):
                row[x] = 235
        rows.append(bytes(row))
    return b''.join(rows)
empty, dart = plane(False), plane(True)
uv = bytes([128]) * (W * H // 4)
with open(out, 'wb') as f:
    f.write(f'YUV4MPEG2 W{W} H{H} F{FPS}:1 Ip A1:1 C420jpeg\n'.encode())
    for i in range(60):
        f.write(b'FRAME\n' + (dart if i >= 30 else empty) + uv + uv)
