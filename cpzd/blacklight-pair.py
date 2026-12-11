#!/usr/bin/env python3
"""BlackLight — ecrã de emparelhamento no LCD do CardputerZero.

Abre a partir do menu do launcher. Mostra um QR com o endereço (e o código de
acesso) do BlackLight para o telemóvel ler com a câmara. Sai com ESC, Enter
ou ao fim de 5 minutos.
"""
import argparse
import os
import select
import socket
import time
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

KBD = "/dev/input/cardputer-zero-internal"
FB = os.environ.get("APPLAUNCH_LINUX_FBDEV_DEVICE", "/dev/fb0")
VIOLET = (143, 107, 255)
LIME = (201, 255, 92)
INK = (13, 11, 20)
DIM = (150, 142, 175)
WHITE = (240, 236, 250)


TEXTS = {
    "pt": ("Lê o QR com a", "câmara do telemóvel", "ou abre no browser:", "Sem rede Wi-Fi.", "Liga o CPZ a uma rede", "e volta a abrir.", "ESC para sair"),
    "pt-BR": ("Leia o QR com a", "câmera do celular", "ou abra no navegador:", "Sem rede Wi-Fi.", "Conecte o CPZ a uma rede", "e abra de novo.", "ESC para sair"),
    "en": ("Scan the QR with", "your phone camera", "or open in a browser:", "No Wi-Fi network.", "Connect the CPZ to a", "network and reopen.", "ESC to exit"),
    "es": ("Escanea el QR con", "la cámara del móvil", "o ábrelo en el navegador:", "Sin red Wi-Fi.", "Conecta el CPZ a una red", "y vuelve a abrir.", "ESC para salir"),
    "fr": ("Scanne le QR avec", "l'appareil photo", "ou ouvre dans un navigateur :", "Pas de Wi-Fi.", "Connecte le CPZ à un", "réseau puis rouvre.", "ESC pour quitter"),
    "de": ("Scanne den QR mit", "der Handykamera", "oder im Browser öffnen:", "Kein WLAN.", "Verbinde den CPZ mit", "einem Netz, neu öffnen.", "ESC zum Beenden"),
    "it": ("Inquadra il QR con", "la fotocamera", "o apri nel browser:", "Nessuna rete Wi-Fi.", "Collega il CPZ a una", "rete e riapri.", "ESC per uscire"),
    "zh": ("用手机相机", "扫描二维码", "或在浏览器中打开：", "没有 Wi-Fi 网络。", "请将 CPZ 连接到网络", "然后重新打开。", "按 ESC 退出"),
    "ja": ("スマホのカメラで", "QRを読み取ってください", "またはブラウザで開く：", "Wi-Fi に未接続です。", "CPZ をネットワークに", "接続して再度開いてください。", "ESC で終了"),
}
CJK_FONTS = ["/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc", "/usr/share/fonts/truetype/wqy/wqy-microhei.ttc",
             "/usr/share/fonts/truetype/wqy/wqy-zenhei.ttc", "/usr/share/fonts/truetype/droid/DroidSansFallbackFull.ttf"]


CODE_LABEL = {"pt": "Código", "pt-BR": "Código", "en": "Code", "es": "Código", "fr": "Code", "de": "Code",
              "it": "Codice", "zh": "代码", "ja": "コード"}


def system_lang():
    lang = os.environ.get("LC_ALL") or os.environ.get("LC_MESSAGES") or os.environ.get("LANG") or ""
    if not lang:
        for f in ("/etc/default/locale", "/etc/locale.conf"):
            for line in (Path(f).read_text().splitlines() if Path(f).exists() else []):
                if line.startswith("LANG="):
                    lang = line.split("=", 1)[1].strip('"')
    lang = lang.split(".")[0].replace("_", "-")
    if lang.lower() in ("pt-br",):
        return "pt-BR"
    base = lang.split("-")[0].lower()
    return base if base in TEXTS else "en"


def cjk_font():
    for f in CJK_FONTS:
        if Path(f).exists():
            return f
    return None


def font(size, bold=False):
    names = ["DejaVuSans-Bold.ttf" if bold else "DejaVuSans.ttf"]
    for n in names:
        for d in ("/usr/share/fonts/truetype/dejavu", "/usr/share/fonts/TTF"):
            p = Path(d) / n
            if p.exists():
                return ImageFont.truetype(str(p), size)
    return ImageFont.load_default()


def mono(size):
    p = Path("/usr/share/fonts/truetype/dejavu/DejaVuSansMono-Bold.ttf")
    return ImageFont.truetype(str(p), size) if p.exists() else ImageFont.load_default()


def local_ip():
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    try:
        s.connect(("10.255.255.255", 1))
        return s.getsockname()[0]
    except OSError:
        return None
    finally:
        s.close()


def fb_geometry():
    w, h = (int(x) for x in Path("/sys/class/graphics/fb0/virtual_size").read_text().split(","))
    stride = int(Path("/sys/class/graphics/fb0/stride").read_text())
    return w, h, stride


def to_rgb565(img):
    px = img.tobytes()
    out = bytearray(len(px) // 3 * 2)
    j = 0
    for i in range(0, len(px), 3):
        v = ((px[i] >> 3) << 11) | ((px[i + 1] >> 2) << 5) | (px[i + 2] >> 3)
        out[j] = v & 0xFF
        out[j + 1] = v >> 8
        j += 2
    return bytes(out)


def blit(img, w, h, stride):
    data = to_rgb565(img)
    row = w * 2
    with open(FB, "r+b") as f:
        if stride == row:
            f.write(data)
        else:
            for y in range(h):
                f.seek(y * stride)
                f.write(data[y * row:(y + 1) * row])


def draw(w, h, url, ip, port, lang="pt", code=""):
    tx = TEXTS.get(lang, TEXTS["en"])
    body = font
    if lang in ("zh", "ja"):
        f = cjk_font()
        if f:
            body = lambda size, bold=False: ImageFont.truetype(f, size)  # noqa: E731
        else:
            tx = TEXTS["en"]
    img = Image.new("RGB", (w, h), INK)
    d = ImageDraw.Draw(img)
    # QR à esquerda
    if url:
        import sys
        sys.path.insert(0, str(Path(__file__).resolve().parent))
        from qrcodegen import QrCode
        qr = QrCode.encode_text(url, QrCode.Ecc.LOW)
        n, border = qr.get_size(), 2
        side = n + 2 * border
        qi = Image.new("RGB", (side, side), (255, 255, 255))
        for yy in range(n):
            for xx in range(n):
                if qr.get_module(xx, yy):
                    qi.putpixel((xx + border, yy + border), (0, 0, 0))
        scale = max(1, (h - 16) // side)
        qi = qi.resize((side * scale, side * scale), Image.NEAREST)
        y0 = (h - qi.size[1]) // 2
        img.paste(qi, (10, y0))
        x = 10 + qi.size[0] + 14
    else:
        x = 14
    # marca
    d.rectangle([x, 14, x + 6, 34], fill=VIOLET)
    d.text((x + 12, 10), "Black", font=font(20, True), fill=WHITE)
    bw = d.textlength("Black", font=font(20, True))
    d.text((x + 12 + bw, 10), "Light", font=font(20, True), fill=VIOLET)
    if url:
        d.text((x, 46), tx[0], font=body(13), fill=WHITE)
        d.text((x, 63), tx[1], font=body(13), fill=WHITE)
        d.text((x, 80), tx[2], font=body(11), fill=DIM)
        d.text((x, 93), f"{ip}:{port}", font=mono(12), fill=LIME)
        if code:                      # código curto para escrever noutro dispositivo (PC)
            lab = CODE_LABEL.get(lang, "Code")
            d.text((x, 113), lab, font=body(11), fill=DIM)
            d.text((x + d.textlength(lab, font=body(11)) + 6, 108), f"{code[:4]}-{code[4:]}", font=mono(16), fill=LIME)
    else:
        d.text((x, 50), tx[3], font=body(14, True), fill=WHITE)
        d.text((x, 72), tx[4], font=body(12), fill=DIM)
        d.text((x, 88), tx[5], font=body(12), fill=DIM)
    d.text((x, h - 22), tx[6], font=body(11), fill=DIM)
    return img


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--port", type=int, default=8780)
    args = ap.parse_args()
    conf = Path.home() / ".config/cpzd"
    token = (conf / "token").read_text().strip() if (conf / "token").exists() else ""
    import sys
    sys.path.insert(0, str(Path(__file__).resolve().parent))
    try:
        import pairing
    except ImportError:
        pairing = None
    last_code = ""
    w, h, stride = fb_geometry()
    kbd = None
    try:
        kbd = os.open(KBD, os.O_RDONLY | os.O_NONBLOCK)
    except OSError:
        pass
    last_ip = "?"
    lang = system_lang()
    t_end = time.time() + 300
    import struct
    ev_size = struct.calcsize("llHHi")
    while time.time() < t_end:
        ip = local_ip()
        try:
            code = pairing.current_or_create(conf) if pairing else ""
        except OSError:
            code = ""
        if ip != last_ip or code != last_code:      # o código muda quando é usado ou expira
            last_ip, last_code = ip, code
            url = f"http://{ip}:{args.port}/#t={token}" if ip and token else ""
            blit(draw(w, h, url, ip, args.port, lang, code), w, h, stride)
        if kbd is None:
            time.sleep(1)
            continue
        r, _, _ = select.select([kbd], [], [], 2.0)
        if not r:
            continue
        try:
            data = os.read(kbd, ev_size * 32)
        except BlockingIOError:
            continue
        for i in range(0, len(data) - ev_size + 1, ev_size):
            _, _, etype, code, value = struct.unpack("llHHi", data[i:i + ev_size])
            if etype == 1 and value == 1 and code in (1, 28):  # ESC ou Enter
                return


if __name__ == "__main__":
    main()
