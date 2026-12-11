"""BlackLight · módulo ESP32.

Deteta um ESP32 ligado por USB ao CPZ, mostra o catálogo de firmwares do
Launcher Hub, descarrega a que o utilizador escolher, flasha e faz backup,
com progresso em direto para o telemóvel.

Créditos
  - Catálogo: Launcher Hub (api.launcherhub.net), que se apoia no M5Burner
    (M5Stack). Os ficheiros .bin vêm dos CDN indicados pelo próprio catálogo,
    descarregados só quando o utilizador pede; nunca são espelhados.
  - A forma de ligar e flashar (estratégia de ligação para o USB nativo do
    ESP32-S3, 460800 baud, write_flash numa só chamada, leitura da % do
    esptool) segue o Launcher ESP Flasher de bmorcelli (MIT):
    https://github.com/bmorcelli/LauncherESPFlasher
  - Para firmwares em formato "app" lê o bootloader e as partições da pasta do
    Launcher ESP Flasher, se estiver instalado (não os copia).
"""
from __future__ import annotations

import asyncio
import gc
import hashlib
import http.client
import importlib.util
import ipaddress
import json
import os
import re
import shutil
import socket
import struct
import sys
import time
import urllib.parse
import urllib.request
from pathlib import Path

HUB_API = os.environ.get("BLACKLIGHT_HUB_API", "https://api.launcherhub.net")
CDN_FIRMWARE = "https://m5burner-cdn.m5stack.com/firmware/"
CDN_COVER = "https://m5burner-cdn.m5stack.com/cover/"
FLASHER_ASSETS = Path("/usr/share/APPLaunch/apps/launcherespflasher/assets")
UA = "BlackLight (+https://github.com/rwr0N1N/BlackLight)"

LIST_TTL = 24 * 3600          # a lista é grande (~4 MB): uma vez por dia chega
CAT_IDLE = 300                   # s sem uso até libertar o catálogo da RAM
REFRESH_MIN = 600             # e o botão "atualizar" só volta a ir à rede passados 10 min
MAX_LIST = 40 * 1024 * 1024
MAX_BIN = 64 * 1024 * 1024
KEEP_FW = 12                  # firmwares descarregados que ficam em cache
BAUD = "460800"
DETECT_FRESH = 600            # a deteção vale 10 min
READ_RATE = 14500             # bytes/s medidos em leitura (USB-Serial/JTAG): para a estimativa do backup

ESP_ENV = {"32": "esp32", "s2": "esp32s2", "s3": "esp32s3", "c3": "esp32c3",
           "c5": "esp32c5", "c6": "esp32c6", "h2": "esp32h2", "p4": "esp32p4"}
BOOT_OFF = {"32": 0x1000, "s2": 0x1000, "s3": 0x0, "c3": 0x0,
            "c6": 0x0, "h2": 0x0, "c5": 0x2000, "p4": 0x2000}

PORT_RE = re.compile(r"^/dev/tty(ACM|USB)\d{1,2}$")
NAME_RE = re.compile(r"^[a-z0-9]+-\d{8}-\d{6}\.bin$")
PCT_RE = re.compile(r"(\d+)(?:\.\d+)?\s*%")
ANSI_RE = re.compile(r"\x1b\[[0-9;?]*[A-Za-z]|\x1b[()][0-9A-Za-z]")
CHIP_RE = re.compile(r"ESP32(?:-([A-Za-z0-9]+))?", re.I)
FLASH_MB_RE = re.compile(r"(?:Embedded Flash|Detected flash size:|Flash size:)\s*(\d+)\s*MB", re.I)

# Palavras que costumam aparecer em firmwares de testes de segurança. É só um
# filtro automático por palavras (pode falhar para os dois lados) e serve para
# os esconder por defeito, com o aviso do autor à vista.
SEC_RE = re.compile(
    r"pentest|penetration|deauth|evil[- ]?(?:portal|twin|m5)|wardriv|marauder|ghost[- ]?esp|\bbruce\b|"
    r"badusb|rubber[- ]?ducky|jammer|exploit|red[- ]?team|packet[- ]?inject|handshake|sniff|keylog|"
    r"authori[sz]ed (?:networks?|devices?|testing)|rfid clon", re.I)


def _host_ok(url: str, err):
    """Só https e nunca para endereços da rede local ou do próprio CPZ (o catálogo é de terceiros)."""
    u = urllib.parse.urlsplit(url)
    if u.scheme != "https" or not u.hostname:
        raise err("endereço de download não permitido (só https)")
    try:
        infos = socket.getaddrinfo(u.hostname, u.port or 443, proto=socket.IPPROTO_TCP)
    except OSError:
        raise err("não foi possível resolver o endereço do firmware")
    for info in infos:
        ip = ipaddress.ip_address(info[4][0])
        if ip.is_private or ip.is_loopback or ip.is_link_local or ip.is_reserved or ip.is_multicast or ip.is_unspecified:
            raise err("endereço de download não permitido")


class _Redirect(urllib.request.HTTPRedirectHandler):
    def __init__(self, err):
        self.err = err

    def redirect_request(self, req, fp, code, msg, headers, newurl):
        _host_ok(newurl, self.err)
        return super().redirect_request(req, fp, code, msg, headers, newurl)


def parse_partitions(path: Path) -> list[dict]:
    """Lê uma tabela de partições binária do ESP-IDF (entradas de 32 bytes)."""
    out = []
    data = Path(path).read_bytes()[:0xC00]
    for i in range(0, len(data) - 31, 32):
        magic, ptype, sub, off, size = struct.unpack_from("<HBBII", data, i)
        if magic != 0x50AA:
            break
        out.append({"type": ptype, "sub": sub, "offset": off, "size": size,
                    "label": data[i + 12:i + 28].split(b"\0")[0].decode("ascii", "replace")})
    return out


def app_offset(partitions: Path) -> int:
    """Onde começa a app: a partição de app (tipo 0) mais baixa a partir de 0x10000."""
    try:
        offs = [p["offset"] for p in parse_partitions(partitions) if p["offset"] > 0xFFFF]
        return min(offs) if offs else 0x10000
    except Exception:
        return 0x10000


def _is_full_image(path) -> bool:
    # igual ao Launcher ESP Flasher: a imagem completa tem a magia 0xAA50 em 0x8000
    try:
        with open(path, "rb") as f:
            if f.seek(0, 2) < 0x8002:
                return False
            f.seek(0x8000)
            return f.read(2) == b"\xaa\x50"
    except OSError:
        return False


class EspFlash:
    def __init__(self, dev, hub, cache_dir: Path, err, bb=None):
        self.dev = dev
        self.hub = hub
        self.err = err
        self.bb = bb
        self.dir = Path(cache_dir) / "esp"
        self.fw_dir = self.dir / "fw"
        self.bk_dir = self.dir / "backups"
        self.job: dict | None = None
        self.proc = None
        self._cancel = False
        self._cat: list | None = None
        self._cat_t = 0.0
        self._cat_fetch_t = 0.0
        self._cat_use = 0.0                 # último pedido ao catálogo
        self._cat_timer = None              # libertar a RAM do catálogo quando ninguém o usa
        self.info: dict | None = None
        self.info_t = 0.0
        self._ticker = None
        self._last_sent = None
        self._lock = asyncio.Lock()

    # ───────── utilidades ─────────

    def note(self, msg, sync=False):
        try:
            if self.bb:
                self.bb.note(msg, sync=sync)
        except Exception:
            pass

    def _esptool(self):
        env = os.environ.get("CPZD_ESPTOOL")
        if env:
            return env.split()
        if importlib.util.find_spec("esptool"):
            return [sys.executable, "-m", "esptool"]
        for n in ("esptool", "esptool.py"):
            p = shutil.which(n)
            if p:
                return [p]
        return None

    def status(self):
        fresh = bool(self.info and time.time() - self.info_t < DETECT_FRESH)
        return {
            "esptool": True if self.dev else bool(self._esptool()),
            "assets": self.dev or FLASHER_ASSETS.is_dir(),
            "device": self.info if fresh else None,
            "job": self.job,
            "age": int(time.time() - self._cat_t) if self._cat_t else None,
        }

    def _set(self, **kw):
        if self.job is not None:
            self.job.update(kw)

    def _begin(self, kind, key, label=""):
        if self.job:
            raise self.err("já há uma operação ESP32 a decorrer")
        self.job = {"kind": kind, "key": key, "label": label, "stage": "queued", "pct": 0, "msg": "", "t0": time.time()}
        self._cancel = False
        self._last_sent = None
        if not self._ticker or self._ticker.done():
            self._ticker = asyncio.create_task(self._tick())

    async def _emit(self, force=False):
        j = self.job
        if not j:
            return
        snap = (j["stage"], j["pct"], j["msg"])
        if not force and snap == self._last_sent:
            return
        self._last_sent = snap
        try:
            await asyncio.wait_for(self.hub.broadcast("esp.progress", dict(j)), 8)
        except Exception:
            pass

    async def _tick(self):
        while self.job:
            await self._emit()
            await asyncio.sleep(0.5)

    async def _finish(self, stage, msg=""):
        if self.job:
            self.job.update(stage=stage, msg=msg, pct=100 if stage == "done" else self.job["pct"])
            await self._emit(force=True)
            self.note(f"esp {self.job['kind']} {stage} {msg[:60]}", sync=True)
        self.job = None
        self.proc = None

    def cancel(self):
        if not self.job:
            return False
        if self.job.get("kind") in ("flash", "restore"):
            raise self.err("não dá para cancelar a meio de uma escrita; espera que termine")
        self._cancel = True
        if self.proc and self.proc.returncode is None:
            try:
                self.proc.kill()
            except ProcessLookupError:
                pass
        return True

    async def _spawn(self, cmd, timeout, on_line=None):
        """Corre o esptool e entrega cada linha (sem cores) a on_line. Devolve (código, últimas linhas)."""
        env = {**os.environ, "PYTHONUNBUFFERED": "1", "NO_COLOR": "1", "TERM": "dumb", "COLUMNS": "200"}
        proc = await asyncio.create_subprocess_exec(
            *cmd, stdin=asyncio.subprocess.DEVNULL, stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.STDOUT, env=env)
        self.proc = proc
        tail: list[str] = []

        async def pump():
            buf = b""
            while True:
                chunk = await proc.stdout.read(2048)
                if not chunk:
                    break
                buf += chunk
                parts = re.split(rb"[\r\n]", buf)
                buf = parts.pop()
                for raw in parts:
                    line = ANSI_RE.sub("", raw.decode("utf-8", "replace")).strip()
                    if not line:
                        continue
                    tail.append(line)
                    del tail[:-40]
                    if on_line:
                        on_line(line)
        try:
            await asyncio.wait_for(pump(), timeout)
            await proc.wait()
        except asyncio.TimeoutError:
            proc.kill()
            return 124, tail
        return proc.returncode, tail

    # ───────── deteção ─────────

    def _ports(self):
        out = []
        for pat in ("ttyACM*", "ttyUSB*"):
            out += sorted(str(p) for p in Path("/dev").glob(pat))
        return [p for p in out if PORT_RE.match(p)]

    @staticmethod
    def _parse_chip(lines):
        text = "\n".join(lines)
        chip = None
        for ln in lines:
            if re.search(r"Chip (?:type|is)", ln, re.I):
                m = CHIP_RE.search(ln)
                if m:
                    chip = m.group(0).upper()
                    grp = (m.group(1) or "").lower()
                    esp = "32" if not grp or grp.startswith("pico") else grp
                    mb = FLASH_MB_RE.search(text)
                    return {"chip": chip, "esp": esp, "flash_mb": int(mb.group(1)) if mb else None}
        return None

    async def detect(self, _inner=False):
        """Procura um ESP32 nas portas USB. Tenta a ligação normal e, para o USB nativo do S3, a alternativa sem reset."""
        if self.job and not _inner:
            raise self.err("espera que a operação a decorrer termine")
        if self.dev:
            await asyncio.sleep(0.6)
            if os.environ.get("BL_DEV_ESP") == "none":
                self.info = None
                return None
            self.info = {"port": "/dev/ttyACM0", "chip": "ESP32-S3", "esp": "s3", "flash_mb": 8, "extra": [], "usb": "303a:1001"}
            self.info_t = time.time()
            return self.info
        cmd = self._esptool()
        if not cmd:
            raise self.err("falta o esptool. No CPZ: sudo apt install esptool (ou instala a app Launcher ESP Flasher)")
        ports = self._ports()
        if not ports:
            self.info = None
            return None
        denied = False
        for port in ports:
            if not os.access(port, os.R_OK | os.W_OK):
                denied = True
                continue
            for extra in ([], ["--before", "no_reset", "--no-stub"]):
                code, lines = await self._spawn(cmd + ["--port", port] + extra + ["chip_id"], 14)
                got = self._parse_chip(lines) if code == 0 else None
                if got:
                    got.update(port=port, extra=extra)
                    self.info, self.info_t = got, time.time()
                    return got
        if denied:
            raise self.err("sem permissão na porta USB (o serviço do BlackLight precisa de estar no grupo dialout)")
        self.info = None
        return None

    async def _need_device(self):
        if self.info and time.time() - self.info_t < DETECT_FRESH:
            return self.info
        self._set(stage="detect", msg="A procurar o dispositivo…")
        got = await self.detect(_inner=True)
        if not got:
            raise self.err("nenhum ESP32 encontrado. Liga-o por USB (se for preciso, em modo download)")
        return got

    # ───────── catálogo ─────────

    def _fetch(self, url, limit):
        _host_ok(url, self.err)
        op = urllib.request.build_opener(_Redirect(self.err))
        req = urllib.request.Request(url, headers={"User-Agent": UA, "Accept": "application/json"})
        with op.open(req, timeout=25) as r:
            data = r.read(limit + 1)
        if len(data) > limit:
            raise self.err("a resposta do catálogo é demasiado grande")
        return data

    @staticmethod
    def _compact(raw):
        out = []
        for it in raw if isinstance(raw, list) else []:
            if not isinstance(it, dict):
                continue
            vers = []
            for v in it.get("versions") or []:
                if not isinstance(v, dict) or not v.get("file"):
                    continue
                f = str(v["file"])
                inst = v.get("install")
                vers.append({"v": str(v.get("version", ""))[:40], "date": str(v.get("published_at", ""))[:10],
                             "url": f if f.startswith("http") else CDN_FIRMWARE + f,
                             "fmt": (inst.get("format") if isinstance(inst, dict) else None) or "merged"})
            if not vers:
                continue
            vers.sort(key=lambda x: x["date"], reverse=True)   # a mais recente primeiro (a API não garante a ordem)
            cover = str(it.get("cover") or "")
            if cover and not cover.startswith(("http://", "https://", "/")):
                cover = CDN_COVER + cover
            name = str(it.get("name") or "?")[:80]
            desc = str(it.get("description") or "")[:900]
            out.append({
                "fid": str(it.get("fid") or hashlib.sha1(name.encode()).hexdigest()[:10]), "name": name, "desc": desc,
                "cover": cover if cover.startswith("https://") else "", "cat": str(it.get("category") or "")[:40],
                "esp": str(it.get("esp") or "").lower()[:6], "author": str(it.get("author") or "")[:60],
                "github": it.get("github") if isinstance(it.get("github"), str) and it["github"].startswith("https://") else None,
                "dl": int(it.get("download") or 0), "star": int(it.get("star") or 0),
                "sec": bool(SEC_RE.search(f"{name} {desc}")), "vers": vers})
        return out

    def _drop_cat(self):
        """O catálogo do Hub são vários MB em RAM; fica no disco e volta quando for preciso."""
        self._cat_timer = None
        rest = CAT_IDLE - (time.time() - self._cat_use)
        if rest > 1:                        # foi usado entretanto: voltar a esperar
            self._cat_timer = asyncio.get_running_loop().call_later(rest, self._drop_cat)
            return
        if self._cat is None or self.dev:
            return
        self._cat = None
        gc.collect()
        try:                                # devolve ao sistema a memória que o Python libertou
            import ctypes
            ctypes.CDLL("libc.so.6").malloc_trim(0)
        except Exception:
            pass

    async def catalog(self, force=False):
        self._cat_use = time.time()
        if self._cat_timer is None:
            self._cat_timer = asyncio.get_running_loop().call_later(CAT_IDLE, self._drop_cat)
        now = time.time()
        if self._cat is not None and not force and now - self._cat_t < LIST_TTL:
            return self._cat
        async with self._lock:            # vários pedidos ao mesmo tempo só vão à rede uma vez
            return await self._catalog_locked(force)

    async def _catalog_locked(self, force):
        now = time.time()
        if self._cat is not None and not force and now - self._cat_t < LIST_TTL:
            return self._cat
        if self.dev:
            self._cat, self._cat_t = _dev_catalog(), now
            return self._cat
        disk = self.dir / "hub-list.json"
        if not force and disk.exists() and now - disk.stat().st_mtime < LIST_TTL:
            try:
                self._cat, self._cat_t = self._resort(json.loads(disk.read_text())), disk.stat().st_mtime
                return self._cat
            except Exception:
                pass
        if force and now - self._cat_fetch_t < REFRESH_MIN and self._cat is not None:
            return self._cat
        self._cat_fetch_t = now
        try:
            data = await asyncio.to_thread(self._fetch, f"{HUB_API}/GiveMeTheList", MAX_LIST)
            cat = self._compact(json.loads(data))
            if not cat:
                raise self.err("o catálogo veio vazio")
            self.dir.mkdir(parents=True, exist_ok=True)
            tmp = disk.with_suffix(".tmp")
            tmp.write_text(json.dumps(cat, separators=(",", ":")))
            tmp.replace(disk)
            self._cat, self._cat_t = cat, now
            return cat
        except Exception as e:
            if disk.exists():                       # sem rede: usa a cópia antiga em vez de falhar
                try:
                    self._cat, self._cat_t = self._resort(json.loads(disk.read_text())), disk.stat().st_mtime
                    return self._cat
                except Exception:
                    pass
            raise self.err(f"não foi possível obter o catálogo: {e}")

    @staticmethod
    def _resort(cat):
        for f in cat:
            f["vers"].sort(key=lambda x: x["date"], reverse=True)
        return cat

    async def cats(self):
        cat = await self.catalog()
        n: dict[str, int] = {}
        for f in cat:
            n[f["cat"]] = n.get(f["cat"], 0) + 1
        return [{"cat": k, "n": v} for k, v in sorted(n.items(), key=lambda kv: -kv[1]) if k]

    async def browse(self, p):
        cat = await self.catalog(bool(p.get("refresh")))
        q = str(p.get("q") or "").strip().lower()
        c, esp = str(p.get("cat") or ""), str(p.get("esp") or "").lower()
        sec = bool(p.get("sec"))
        items = [f for f in cat
                 if (not c or f["cat"] == c) and (not esp or f["esp"] in ("", esp)) and (sec or not f["sec"])
                 and (not q or q in f["name"].lower() or q in f["author"].lower() or q in f["desc"].lower())]
        hidden = 0
        if not sec:
            hidden = sum(1 for f in cat if f["sec"] and (not c or f["cat"] == c) and (not esp or f["esp"] in ("", esp)))
        key = str(p.get("sort") or "downloads")
        if key == "name":
            items.sort(key=lambda f: f["name"].lower())
        elif key == "new":
            items.sort(key=lambda f: f["vers"][0]["date"], reverse=True)
        else:
            items.sort(key=lambda f: (f["dl"], f["star"]), reverse=True)
        off = max(0, int(p.get("offset") or 0))
        lim = max(1, min(40, int(p.get("limit") or 24)))
        out = [{"fid": f["fid"], "name": f["name"], "desc": f["desc"][:200], "cover": f["cover"], "cat": f["cat"],
                "esp": f["esp"], "author": f["author"], "dl": f["dl"], "sec": f["sec"],
                "ver": f["vers"][0]["v"], "vn": len(f["vers"])} for f in items[off:off + lim]]
        return {"total": len(items), "items": out, "hidden_sec": hidden, "age": int(time.time() - self._cat_t)}

    async def get(self, fid):
        for f in await self.catalog():
            if f["fid"] == fid:
                return {**f, "vers": [{"i": i, "v": v["v"], "date": v["date"], "fmt": v["fmt"]} for i, v in enumerate(f["vers"])]}
        raise self.err("firmware não encontrado no catálogo")

    async def _entry(self, fid, vi):
        for f in await self.catalog():
            if f["fid"] == fid:
                try:
                    return f, f["vers"][int(vi)]
                except (IndexError, ValueError, TypeError):
                    break
        raise self.err("firmware ou versão não encontrados")

    # ───────── descarregar ─────────

    def _cached(self, ver):
        return self.fw_dir / (hashlib.sha1(ver["url"].encode()).hexdigest()[:20] + ".bin")

    def _download(self, url, dest: Path):
        _host_ok(url, self.err)
        op = urllib.request.build_opener(_Redirect(self.err))
        req = urllib.request.Request(url, headers={"User-Agent": UA})
        dest.parent.mkdir(parents=True, exist_ok=True)
        tmp = dest.with_suffix(".part")
        try:
            with op.open(req, timeout=30) as r, open(tmp, "wb") as f:
                total = int(r.headers.get("Content-Length") or 0)
                if total > MAX_BIN:
                    raise self.err("o ficheiro é demasiado grande")
                got = 0
                while True:
                    if self._cancel:
                        raise self.err("cancelado")
                    chunk = r.read(65536)
                    if not chunk:
                        break
                    got += len(chunk)
                    if got > MAX_BIN:
                        raise self.err("o ficheiro é demasiado grande")
                    f.write(chunk)
                    self._set(pct=min(99, got * 100 // total) if total else 50, msg=f"{got // 1024} KB")
            if got < 1024:
                raise self.err("o ficheiro descarregado é pequeno demais para ser um firmware")
            tmp.replace(dest)
        finally:
            tmp.unlink(missing_ok=True)
        for old in sorted(dest.parent.glob("*.bin"), key=lambda p: p.stat().st_mtime, reverse=True)[KEEP_FW:]:
            old.unlink(missing_ok=True)

    async def _ensure_file(self, ver):
        path = self._cached(ver)
        if path.exists() and path.stat().st_size > 1024:
            os.utime(path)
            return path
        self._set(stage="download", pct=0, msg="")
        if self.dev:
            for i in range(0, 101, 10):
                if self._cancel:
                    raise self.err("cancelado")
                self._set(pct=i, msg=f"{i * 12} KB")
                await asyncio.sleep(0.15)
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(b"\xe9" + os.urandom(4096))
            return path
        await asyncio.to_thread(self._download, ver["url"], path)
        return path

    def start_download(self, fid, vi):
        self._begin("download", f"{fid}:{vi}")
        asyncio.create_task(self._job_download(fid, vi))
        return "started"

    async def _job_download(self, fid, vi):
        try:
            f, ver = await self._entry(fid, vi)
            self._set(label=f["name"])
            self.note(f"esp download start {f['name']} {ver.get('v', '')}")
            path = await asyncio.wait_for(self._ensure_file(ver), 600)
            # cópia com o nome verdadeiro, numa pasta que o utilizador consegue abrir (~/Firmwares)
            out_dir = (self.dir / "Firmwares") if self.dev else (Path.home() / "Firmwares")
            out_dir.mkdir(parents=True, exist_ok=True)
            fname = re.sub(r"[^A-Za-z0-9._-]+", "_", f"{f['name']}-{ver.get('v', '')}")[:80].strip("_.") + ".bin"
            shutil.copyfile(path, out_dir / fname)
            self.note(f"esp download saved {out_dir / fname}")
            await self._finish("done", f"~/Firmwares/{fname}" if not self.dev else str(out_dir / fname))
        except asyncio.TimeoutError:
            await self._finish("error", "o download demorou demasiado")
        except Exception as e:
            await self._finish("error" if str(e) != "cancelado" else "cancelled", str(e) or type(e).__name__)

    # ───────── flashar ─────────

    def _parts(self, esp, ver, binpath: Path):
        if self.dev:
            return [("0x0", str(binpath))]
        if _is_full_image(binpath):
            return [("0x0", str(binpath))]          # imagem completa (tem a tabela de partições em 0x8000)
        d = FLASHER_ASSETS / ESP_ENV.get(esp, "")
        bl, pt = d / "bootloader.bin", d / "partitions.bin"
        if not (bl.exists() and pt.exists()):
            raise self.err("este firmware precisa do bootloader e das partições do Launcher ESP Flasher. Instala essa app na loja e tenta outra vez")
        return [(hex(BOOT_OFF.get(esp, 0x1000)), str(bl)), ("0x8000", str(pt)), (hex(app_offset(pt)), str(binpath))]

    def start_flash(self, fid, vi, force=False):
        self._begin("flash", f"{fid}:{vi}")
        asyncio.create_task(self._job_flash(fid, vi, force))
        return "started"

    async def _job_flash(self, fid, vi, force):
        try:
            f, ver = await self._entry(fid, vi)
            self._set(label=f"{f['name']} ({ver['v']})" if ver["v"] else f["name"])
            dev = await self._need_device()
            if f["esp"] and f["esp"] != dev["esp"] and not force:
                raise self.err(f"este firmware é para ESP32-{f['esp'].upper()} e o dispositivo é {dev['chip']}")
            path = await self._ensure_file(ver)
            if self._cancel:
                raise self.err("cancelado")
            await self._write(dev, self._parts(dev["esp"], ver, path))
            await self._finish("done", "flashado")
        except Exception as e:
            await self._finish("error" if str(e) != "cancelado" else "cancelled", str(e))

    async def _write(self, dev, parts):
        self._set(stage="flash", pct=0, msg="A escrever…")
        if self.dev:
            for i in range(0, 101, 4):
                self._set(pct=i)
                await asyncio.sleep(0.12)
            return
        cmd = self._esptool()
        if not cmd:
            raise self.err("falta o esptool")
        no_stub = "--no-stub" in dev["extra"]
        args = (cmd + ["--port", dev["port"]] + dev["extra"] + ([] if no_stub else ["--baud", BAUD]) +
                ["--after", "hard_reset", "write_flash", "--flash_mode", "keep", "--flash_freq", "keep", "--flash_size", "keep"] + ([] if no_stub else ["--erase-all"]) + [x for a, p in parts for x in (a, p)])
        self.note("esp write: " + " ".join(a for a in args[len(cmd):] if a != dev["port"])[:300])
        n, seg = len(parts), [0]

        def on_line(line):
            if line.startswith("Wrote ") and seg[0] < n - 1:
                seg[0] += 1
            m = PCT_RE.search(line)
            if m:
                self._set(pct=(seg[0] * 100 + min(int(m.group(1)), 100)) // n)
        code, tail = await self._spawn(args, 20 * 60, on_line)
        self.note(f"esp write exit {code}: " + " | ".join(x[:80] for x in tail[-4:]))
        if code != 0:
            raise self.err("o esptool falhou" + (f": {tail[-1][:120]}" if tail else ""))


    # ───────── Launcher: enviar para o cartão SD (WebUI) ─────────
    # A WebUI do Launcher (bmorcelli, MIT) arranca no ADV (abre a WebUI) e fala HTTP na rede local:
    # POST /login (username, password) dá o cookie ESP32SESSION; POST / (multipart, campo "folder"
    # e o ficheiro) grava no cartão; GET /listfiles?folder=… devolve linhas "Fi:<nome>:<tamanho>".

    @property
    def _sd_file(self):
        return self.dir / "launcher-webui.json"

    def sd_get(self):
        try:
            c = json.loads(self._sd_file.read_text())
        except Exception:
            c = {}
        return {"host": str(c.get("host", "")), "user": str(c.get("user", "admin")),
                "has_pass": bool(c.get("pass")), "folder": str(c.get("folder", "/downloads"))}

    def sd_set(self, p):
        old = {}
        try:
            old = json.loads(self._sd_file.read_text())
        except Exception:
            pass
        host = str(p.get("host", "")).strip()[:100]
        if host and not re.fullmatch(r"[A-Za-z0-9.\-]+", host):
            raise self.err("endereço inválido")
        folder = "/" + str(p.get("folder") or "downloads").strip().strip("/")
        if not re.fullmatch(r"/[A-Za-z0-9._ \-/]{1,80}", folder) or ".." in folder:
            raise self.err("pasta inválida")
        cfg = {"host": host, "user": str(p.get("user", "admin"))[:60], "folder": folder,
               "pass": str(p["pass"])[:120] if p.get("pass") else old.get("pass", "")}
        self.dir.mkdir(parents=True, exist_ok=True)
        tmp = self._sd_file.with_suffix(".tmp")
        fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
        with os.fdopen(fd, "w") as f:
            json.dump(cfg, f)
        tmp.replace(self._sd_file)
        return self.sd_get()

    def _sd_cfg(self):
        try:
            c = json.loads(self._sd_file.read_text())
        except Exception:
            c = {}
        if not c.get("host"):
            raise self.err("indica primeiro o endereço (IP) do ADV nas definições do cartão SD")
        return c

    def _lan_ip(self, host):
        """Só dispositivos da rede local: o endereço tem de ser privado (nunca a internet nem o próprio CPZ)."""
        try:
            infos = socket.getaddrinfo(host, 80, socket.AF_INET, socket.SOCK_STREAM)
        except OSError:
            raise self.err(f"não encontro {host} na rede")
        ips = {i[4][0] for i in infos}
        for ip in ips:
            a = ipaddress.ip_address(ip)
            if not (a.is_private or a.is_link_local) or a.is_loopback:
                raise self.err("o endereço do ADV tem de ser da rede local (192.168.x.x, 10.x.x.x…)")
        return sorted(ips)[0]

    def _sd_login(self, cfg):
        ip = self._lan_ip(cfg["host"])
        try:
            c = http.client.HTTPConnection(ip, 80, timeout=12)
            c.request("GET", "/ping")
            c.getresponse().read(200)
            c.close()
        except OSError:
            raise self.err("o ADV não responde. No Launcher abre CFG > WebUI e confirma que está na mesma rede Wi-Fi")
        c = http.client.HTTPConnection(ip, 80, timeout=15)
        body = urllib.parse.urlencode({"username": cfg.get("user", ""), "password": cfg.get("pass", "")})
        c.request("POST", "/login", body, {"Content-Type": "application/x-www-form-urlencoded"})
        r = c.getresponse()
        r.read(2000)
        cookie = ""
        for v in r.msg.get_all("Set-Cookie") or []:
            m = re.match(r"(ESP32SESSION=[^;]+)", v)
            if m:
                cookie = m.group(1)
        c.close()
        if not cookie:
            raise self.err("o Launcher recusou o utilizador ou a palavra-passe")
        return ip, cookie

    def _sd_list(self, ip, cookie, folder):
        c = http.client.HTTPConnection(ip, 80, timeout=15)
        c.request("GET", "/listfiles?" + urllib.parse.urlencode({"folder": folder}), headers={"Cookie": cookie})
        r = c.getresponse()
        txt = r.read(200000).decode("utf-8", "replace")
        c.close()
        return [ln[3:].rsplit(":", 1)[0] for ln in txt.splitlines() if ln.startswith("Fi:")]

    async def sd_test(self):
        cfg = self._sd_cfg()

        def run():
            ip, ck = self._sd_login(cfg)
            return len(self._sd_list(ip, ck, cfg.get("folder", "/downloads")))
        n = await asyncio.to_thread(run)
        return {"ok": True, "files": n}

    def _sd_upload(self, cfg, path, fname):
        ip, cookie = self._sd_login(cfg)
        folder = cfg.get("folder", "/downloads")
        size = Path(path).stat().st_size
        bd = "----bl" + hashlib.sha1(os.urandom(8)).hexdigest()[:16]
        head = (f'--{bd}\r\nContent-Disposition: form-data; name="folder"\r\n\r\n{folder}\r\n'
                f'--{bd}\r\nContent-Disposition: form-data; name="file"; filename="{fname}"\r\n'
                f'Content-Type: application/octet-stream\r\n\r\n').encode()
        tail = f"\r\n--{bd}--\r\n".encode()
        c = http.client.HTTPConnection(ip, 80, timeout=60)
        c.putrequest("POST", "/")
        c.putheader("Cookie", cookie)
        c.putheader("Content-Type", f"multipart/form-data; boundary={bd}")
        c.putheader("Content-Length", str(len(head) + size + len(tail)))
        c.endheaders()
        c.send(head)
        sent = 0
        with open(path, "rb") as f:
            while True:
                if self._cancel:
                    c.close()
                    raise self.err("cancelado")
                chunk = f.read(8192)
                if not chunk:
                    break
                c.send(chunk)
                sent += len(chunk)
                self._set(pct=min(99, sent * 100 // size), msg=f"{sent // 1024} KB")
        c.send(tail)
        try:
            c.getresponse().read(2000)
        except Exception:
            pass                     # o Launcher às vezes fecha a ligação sem resposta; confirmamos pela lista
        c.close()
        if fname not in self._sd_list(ip, cookie, folder):
            raise self.err(f"o Launcher não confirmou o ficheiro. Verifica se a pasta {folder} existe no cartão")

    def start_sd_send(self, fid, vi):
        self._sd_cfg()
        self._begin("sdsend", f"{fid}:{vi}")
        asyncio.create_task(self._job_sdsend(fid, vi))
        return "started"

    async def _job_sdsend(self, fid, vi):
        try:
            f, ver = await self._entry(fid, vi)
            self._set(label=f["name"])
            path = await asyncio.wait_for(self._ensure_file(ver), 600)
            cfg = self._sd_cfg()
            fname = re.sub(r"[^A-Za-z0-9._-]+", "_", f"{f['name']}-{ver.get('v', '')}")[:60].strip("_.") + ".bin"
            self._set(stage="send", pct=0, msg=f"→ {cfg.get('folder', '/downloads')}")
            self.note(f"esp sd send {fname} -> {cfg.get('folder')}")
            if self.dev:
                for i in range(0, 101, 10):
                    self._set(pct=i)
                    await asyncio.sleep(0.15)
            else:
                await asyncio.to_thread(self._sd_upload, cfg, path, fname)
            await self._finish("done", fname)
        except asyncio.TimeoutError:
            await self._finish("error", "o download demorou demasiado")
        except Exception as e:
            await self._finish("error" if str(e) != "cancelado" else "cancelled", str(e) or type(e).__name__)

    # ───────── backup e restauro ─────────

    def backups(self):
        out = []
        for p in sorted(self.bk_dir.glob("*.bin"), reverse=True) if self.bk_dir.exists() else []:
            if NAME_RE.match(p.name):
                out.append({"name": p.name, "size": p.stat().st_size, "t": int(p.stat().st_mtime)})
        return out

    def delete_backup(self, name):
        if not NAME_RE.match(str(name)):
            raise self.err("nome inválido")
        (self.bk_dir / name).unlink(missing_ok=True)
        return self.backups()

    def start_backup(self):
        self._begin("backup", "backup", "Backup do firmware")
        asyncio.create_task(self._job_backup())
        return "started"

    async def _job_backup(self):
        out = None
        try:
            dev = await self._need_device()
            mb = dev.get("flash_mb") or 0
            if not mb:
                raise self.err("não sei o tamanho da flash deste dispositivo")
            size = mb * 1024 * 1024
            self.bk_dir.mkdir(parents=True, exist_ok=True)
            out = self.bk_dir / f"{dev['esp']}-{time.strftime('%Y%m%d-%H%M%S')}.bin"
            os.chmod(self.bk_dir, 0o700)
            self._set(stage="backup", pct=0, msg="")
            t0 = time.time()
            real = [0]
            est_task = asyncio.create_task(self._estimate(size, t0, real))
            try:
                if self.dev:
                    for i in range(0, 101, 5):
                        if self._cancel:
                            raise self.err("cancelado")
                        real[0] = i
                        self._set(pct=i)
                        await asyncio.sleep(0.15)
                    out.write_bytes(b"\xff" * 4096)
                else:
                    cmd = self._esptool()
                    no_stub = "--no-stub" in dev["extra"]
                    args = (cmd + ["--port", dev["port"]] + dev["extra"] + ([] if no_stub else ["--baud", BAUD]) +
                            ["--after", "hard_reset", "read_flash", "0", hex(size), str(out)])

                    def on_line(line):
                        m = PCT_RE.search(line)
                        if m:
                            real[0] = max(real[0], min(int(m.group(1)), 99))
                            self._set(pct=real[0])
                    code, tail = await self._spawn(args, 40 * 60, on_line)
                    if self._cancel:
                        raise self.err("cancelado")
                    if code != 0 or not out.exists() or out.stat().st_size != size:
                        raise self.err("o backup não ficou completo" + (f": {tail[-1][:100]}" if tail else ""))
            finally:
                est_task.cancel()
            os.chmod(out, 0o600)
            await self._finish("done", out.name)
        except Exception as e:
            if out is not None:
                out.unlink(missing_ok=True)
            await self._finish("error" if str(e) != "cancelado" else "cancelled", str(e))

    async def _estimate(self, size, t0, real):
        """O esptool nem sempre mostra a % ao ler; sem ela, estima pelo ritmo medido."""
        while True:
            await asyncio.sleep(1)
            if self.job and not real[0] and not self.dev:
                self._set(pct=min(95, int((time.time() - t0) * READ_RATE * 100 / size)))

    def start_restore(self, name):
        if not NAME_RE.match(str(name)) or not (self.bk_dir / name).exists():
            raise self.err("backup não encontrado")
        self._begin("restore", name, "Restaurar backup")
        asyncio.create_task(self._job_restore(name))
        return "started"

    async def _job_restore(self, name):
        try:
            dev = await self._need_device()
            if not name.startswith(dev["esp"] + "-"):
                raise self.err("este backup é de outro tipo de chip")
            path = self.bk_dir / name
            if dev.get("flash_mb") and path.stat().st_size != dev["flash_mb"] * 1024 * 1024:
                raise self.err("o tamanho do backup não corresponde à flash do dispositivo")
            await self._write(dev, [("0x0", str(path))])
            await self._finish("done", "restaurado")
        except Exception as e:
            await self._finish("error", str(e))


def _dev_catalog():
    """Catálogo de demonstração para o modo dev (sem rede). Nomes genéricos."""
    cats = [("cardputer-adv", "s3", 24), ("cardputer", "s3", 30), ("t-deck", "s3", 12), ("core2", "32", 10),
            ("sticks3", "s3", 8), ("atom-lite", "32", 6), ("tab5", "p4", 3)]
    kinds = ["Clock", "Notes", "Snake", "Sensors", "Radio", "Terminal", "Tuner", "Dice", "Calculator", "Weather", "Recorder", "Flashlight"]
    out, n = [], 0
    for cat, esp, count in cats:
        for i in range(count):
            n += 1
            kind = kinds[(n * 7) % len(kinds)]
            name = f"Demo {kind} {n}"
            secf = n % 11 == 0
            if secf:
                name = f"Demo pentest toolkit {n}"
            fmt = "app" if n % 5 == 0 else "merged"
            vers = [{"v": f"1.{k}.0", "date": f"2026-{12 - k:02d}-0{1 + n % 8}", "url": f"https://example.invalid/fw/{n}-{k}.bin", "fmt": fmt}
                    for k in range(1 + n % 3)]
            out.append({"fid": f"demo{n:03d}", "name": name, "esp": esp, "cat": cat, "author": f"author{n % 9}",
                        "desc": f"Sample entry {n} for the development catalogue. Not a real firmware." + (" Use only on networks you are authorized to test." if secf else ""),
                        "cover": "", "github": "https://github.com/example/demo" if n % 4 == 0 else None,
                        "dl": 5000 - n * 37, "star": n % 13, "sec": secf, "vers": vers})
    return out
