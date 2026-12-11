"""Study paths and atomic checkpoints shared by the ModernBERT benchmark."""
import gzip
import hashlib
import json
import os
from pathlib import Path

HERE = Path(__file__).resolve().parent
BENCH = HERE.parent
SPEC = json.loads((HERE / "protocol.json").read_bytes())
STUDY_ID = hashlib.sha256(json.dumps(SPEC, separators=(",", ":"), ensure_ascii=False).encode()).hexdigest()[:16]
ROOT = BENCH / ".cache/modernbert-context"
RUN = ROOT / STUDY_ID


def read(path):
    data = path.read_bytes()
    return json.loads(gzip.decompress(data) if path.suffix == ".gz" else data)


def sha(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def put(path, data):
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(path.name + f".{os.getpid()}.tmp")
    tmp.write_bytes(data)
    os.replace(tmp, path)


def write_json(path, data):
    put(path, (json.dumps(data, allow_nan=False, indent=2) + "\n").encode())
