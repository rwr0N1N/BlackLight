"""Código de emparelhamento curto do BlackLight.

O token verdadeiro (24 caracteres aleatórios) é difícil de escrever à mão. Em vez
disso, quem tem acesso ao CPZ (SSH, ecrã do CPZ) gera um código curto, de uso único
e com validade de 10 minutos, que o browser troca pelo token.

O código fica num ficheiro (~/.config/cpzd/pair, modo 0600) para que o `blacklight-url`
e o ecrã do CPZ (processos separados) o possam criar e o cpzd o possa validar.

Alfabeto de 32 símbolos sem 0, 1, I, O (fáceis de confundir): 8 símbolos são 40 bits,
o que com a validade curta e o limite de tentativas torna inviável adivinhá-lo.
"""
from __future__ import annotations

import os
import re
import secrets
import time
from pathlib import Path

ALPHABET = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ"
LENGTH = 8
TTL = 600            # segundos de validade
MAX_BAD = 20         # tentativas erradas (de qualquer endereço) até o código ser invalidado


def _file(conf) -> Path:
    return Path(conf).expanduser() / "pair"


def pretty(code: str) -> str:
    return f"{code[:4]}-{code[4:]}" if len(code) == LENGTH else code


def normalize(text: str) -> str:
    return re.sub(r"[^A-Z0-9]", "", str(text or "").upper())


def looks_like_code(text: str) -> bool:
    """Um código tem 8 símbolos do alfabeto; um token ou um endereço é bem mais comprido."""
    n = normalize(text)
    return len(n) == LENGTH and all(c in ALPHABET for c in n)


def _read(conf):
    try:
        parts = _file(conf).read_text().split()
        return parts[0], int(parts[1]), int(parts[2]) if len(parts) > 2 else 0
    except (OSError, ValueError, IndexError):
        return None


def current(conf):
    """Código ainda válido (sem o consumir), ou None."""
    rec = _read(conf)
    if rec and rec[1] > time.time():
        return rec[0]
    return None


def create(conf) -> str:
    """Gera um código novo (invalida o anterior) e devolve-o."""
    code = "".join(secrets.choice(ALPHABET) for _ in range(LENGTH))
    f = _file(conf)
    f.parent.mkdir(parents=True, exist_ok=True)
    tmp = f.with_name(f.name + ".tmp")
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w") as fh:
        fh.write(f"{code} {int(time.time()) + TTL} 0")
    os.replace(tmp, f)
    return code


def current_or_create(conf) -> str:
    """Para o ecrã do CPZ: mostra o código ainda válido ou cria um novo."""
    return current(conf) or create(conf)


def consume(conf, entered: str) -> bool:
    """Verifica o código escrito. Se estiver certo, é usado e apagado.
    Demasiadas tentativas erradas apagam-no (obriga a gerar outro)."""
    rec = _read(conf)
    f = _file(conf)
    if not rec or rec[1] <= time.time():
        return False
    code, exp, bad = rec
    if secrets.compare_digest(normalize(entered), code):
        try:
            f.unlink()
        except OSError:
            pass
        return True
    bad += 1
    if bad >= MAX_BAD:
        try:
            f.unlink()
        except OSError:
            pass
    else:
        try:
            f.write_text(f"{code} {exp} {bad}")
        except OSError:
            pass
    return False
