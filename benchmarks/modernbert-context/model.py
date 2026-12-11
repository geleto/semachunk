"""One INT8 ModernBERT forward per distinct candidate window, shared across its anchors."""
import argparse
import gc
import hashlib
import io
import json
import os
import sys
import time
import urllib.request
from collections import defaultdict
from pathlib import Path

from files import HERE, ROOT, RUN, SPEC, STUDY_ID, put, read, sha, write_json

os.environ["OPENBLAS_NUM_THREADS"] = "1"
os.environ["OMP_NUM_THREADS"] = "1"
sys.path.insert(0, str(ROOT / "python-deps"))
import numpy as np
import onnx
import onnxruntime as ort
import tokenizers
from onnx import TensorProto, helper, numpy_helper

MODEL = ROOT / "model" / SPEC["revision"]
GRAPH = MODEL / "encoder-global-mean.onnx"
HIDDEN = "/model/final_norm/Mul_output_0"
ATTENTION = "mean_global_attention"


def download(name, expected=None):
    path = MODEL / Path(name).name
    if path.exists() and (expected is None or sha(path) == expected):
        return path
    url = f"https://huggingface.co/{SPEC['model']}/resolve/{SPEC['revision']}/{name}?download=true"
    tmp = path.with_suffix(path.suffix + ".part")
    for attempt in range(3):
        try:
            with urllib.request.urlopen(url, timeout=60) as response, tmp.open("wb") as out:
                while part := response.read(2**20):
                    out.write(part)
            if expected and sha(tmp) != expected:
                raise ValueError("Unexpected model digest")
            os.replace(tmp, path)
            return path
        except OSError:
            if attempt == 2:
                raise
            time.sleep(2)


def setup():
    MODEL.mkdir(parents=True, exist_ok=True)
    official = download(SPEC["graph"], SPEC["graphSHA256"])
    for name in ("tokenizer.json", "config.json", "tokenizer_config.json"):
        download(name)
    config = read(MODEL / "config.json")
    layers = list(range(0, config["num_hidden_layers"], config["global_attn_every_n_layers"]))
    assert layers == SPEC["globalLayers"]
    model = onnx.load(official)
    g = model.graph
    taps = [f"/model/layers.{i}/attn/Softmax_output_0" for i in layers]
    assert set(taps) <= {o for n in g.node if n.op_type == "Softmax" for o in n.output}
    keep = {HIDDEN, *taps}
    for i in reversed(range(len(g.node))):
        node = g.node[i]
        if keep.intersection(node.output):
            keep.update(x for x in node.input if x)
        else:
            del g.node[i]
    for i in reversed(range(len(g.initializer))):
        if g.initializer[i].name not in keep:
            del g.initializer[i]
    for i in reversed(range(len(g.value_info))):
        if g.value_info[i].name not in keep or g.value_info[i].name == HIDDEN:
            del g.value_info[i]
    opset = next(o.version for o in model.opset_import if not o.domain)
    heads = []
    if opset >= 18:
        g.initializer.extend([numpy_helper.from_array(np.array([0, 1], dtype=np.int64), "head_axes")])
    for layer, tap in zip(layers, taps):
        name = f"mean_heads_{layer}"
        inputs = [tap, "head_axes"] if opset >= 18 else [tap]
        attributes = {} if opset >= 18 else {"axes": [0, 1]}
        g.node.append(helper.make_node("ReduceMean", inputs, [name], keepdims=0, **attributes))
        heads.append(name)
    g.node.append(helper.make_node("Mean", heads, [ATTENTION]))
    del g.output[:]
    g.output.extend([helper.make_tensor_value_info(HIDDEN, TensorProto.FLOAT, [1, "n", 768]),
                     helper.make_tensor_value_info(ATTENTION, TensorProto.FLOAT, ["n", "n"])])
    put(GRAPH, model.SerializeToString())
    write_json(MODEL / "setup.json", {"graph": sha(GRAPH), "upstream": sha(official), "layers": layers,
               "tokenizer": sha(MODEL / "tokenizer.json"), "opset": opset})
    print("Verified encoder with eight global attention layers", sha(GRAPH), flush=True)


def unit_vector(x):
    return x / max(float(np.linalg.norm(x)), 1e-12)


def token_points(text, encoding):
    # Native tokenizer offsets count Unicode code points. JS citations count UTF-16 units.
    utf16 = [0]
    for ch in text:
        utf16.append(utf16[-1] + (2 if ord(ch) > 65535 else 1))
    points = np.full(len(encoding.ids), -1, dtype=np.int32)
    for i, ((a, b), special) in enumerate(zip(encoding.offsets, encoding.special_tokens_mask)):
        assert 0 <= a <= b <= len(text)
        if not special:
            first = next((j for j in range(a, b) if not text[j].isspace()), None)
            if first is not None:
                points[i] = utf16[first]
    return points


def measure_anchor(anchor, points, hidden, attn):
    def positions(span):
        return np.flatnonzero((points >= span["start"]) & (points < span["end"]))
    core = positions(anchor["range"])
    candidates = [positions(u) for u in anchor["units"]]
    if not len(core) or any(not len(p) for p in candidates):
        return None
    core_vector = unit_vector(hidden[core].mean(axis=0))
    outgoing = attn[core].mean(axis=0, dtype=np.float64)
    incoming = attn[:, core].sum(axis=1, dtype=np.float64)
    result = []
    for group in candidates:
        before = group[-1] < core[0]
        assert before or group[0] > core[-1]
        gap = core[0]-group[-1]-1 if before else group[0]-core[-1]-1
        forward = float(outgoing[group].sum())
        reverse = float(incoming[group].mean())
        vector = unit_vector(hidden[group].mean(axis=0))
        result.append((vector, [forward, reverse, float(vector @ core_vector),
                                np.log1p(len(group)), np.log1p(gap), float(before)]))
    return result


def score_source(data, session, tokenizer):
    groups = defaultdict(list)
    for j, anchor in enumerate(data["anchors"]):
        if not anchor["reason"]:
            groups[anchor["views"][2]].append(j)
    features, vectors, memberships = [], [], []
    fallback = {}
    passes = tokens = 0
    elapsed = 0.
    for wide, anchors in groups.items():
        text = data["views"][wide]["text"]
        enc = tokenizer.encode(text)
        ids = np.asarray([enc.ids], dtype=np.int64)
        n = ids.shape[1]
        assert ids[0, 0] == 50281 and ids[0, -1] == 50282
        if n > 8192:
            fallback.update({j: "model-overflow" for j in anchors})
            continue
        points = token_points(text, enc)
        start = time.perf_counter()
        h, a = session.run(None, {"input_ids": ids, "attention_mask": np.ones_like(ids)})
        elapsed += time.perf_counter()-start
        assert h.shape == (1, n, 768) and a.shape == (n,n)
        assert np.isfinite(h).all() and np.allclose(a.sum(axis=1), 1, atol=3e-5)
        passes += 1
        tokens += n
        for j in anchors:
            rows = measure_anchor(data["anchors"][j], points, h[0], a)
            if rows is None:
                fallback[j] = "unscored-unit"
                continue
            for k, (v, f) in enumerate(rows):
                vectors.append(v)
                features.append(f)
                memberships.append([j, k])
        del h, a
    return {"vectors": np.asarray(vectors, dtype=np.float16).reshape(-1,768),
            "features": np.asarray(features,dtype=np.float32).reshape(-1,6),
            "memberships": np.asarray(memberships,dtype=np.int32).reshape(-1,2),
            "fallback": np.asarray(json.dumps(fallback)), "passes": passes, "modelTokens": tokens,
            "forwardSeconds": elapsed}


def wait_for(path, wait):
    while wait and not path.exists():
        time.sleep(2)
    if not path.is_file():
        raise FileNotFoundError(path)


def score(folds, wait):
    model = read(MODEL / "setup.json")
    assert sha(GRAPH) == model["graph"] and sha(MODEL / "tokenizer.json") == model["tokenizer"]
    assert tokenizers.__version__ == "0.22.2"
    tokenizer = tokenizers.Tokenizer.from_file(str(MODEL / "tokenizer.json"))
    tokenizer.no_truncation()
    tokenizer.no_padding()
    probe = "A 🙂 café."
    pts = token_points(probe, tokenizer.encode(probe))
    assert np.any(pts == 2) and np.any(pts >= 5)
    options = ort.SessionOptions()
    options.intra_op_num_threads = 4
    options.inter_op_num_threads = 1
    options.add_session_config_entry("session.intra_op.allow_spinning","0")
    options.log_severity_level = 3
    session = ort.InferenceSession(str(GRAPH),options, providers=["CPUExecutionProvider"])
    sig = hashlib.sha256((sha(Path(__file__))+model["graph"]+model["tokenizer"]+ort.__version__).encode()).hexdigest()
    for fold in folds:
        root = RUN / fold
        wait_for(root / "manifest.json",wait)
        manifest = read(root / "manifest.json")
        assert manifest["studyId"] == STUDY_ID
        for i, sid in enumerate(manifest["sources"]):
            source = root / "geometry" / f"{i:03}.json.gz"
            target = root / "features" / f"{i:03}.npz"
            wait_for(source, wait)
            fingerprint = sha(source)
            if target.exists():
                with np.load(target) as existing:
                    assert existing["signature"].item() == sig and existing["geometry"].item() == fingerprint
                continue
            data = read(source)
            assert data["source"] == sid and data["studyId"] == STUDY_ID
            result = score_source(data,session,tokenizer)
            buf = io.BytesIO()
            np.savez_compressed(buf, **result, signature=sig, geometry=fingerprint)
            put(target,buf.getvalue())
            if i%5==0 or i==len(manifest["sources"])-1:
                print(fold, f"{i+1}/{len(manifest['sources'])}", sid, result["passes"], "forwards", flush=True)
        write_json(root/"features-complete.json",{"sources":len(manifest["sources"]), "signature":sig,
                   "onnxruntime":ort.__version__,"tokenizers":tokenizers.__version__})


if __name__ == "__main__":
    parser=argparse.ArgumentParser()
    parser.add_argument("action",choices=("setup","score"))
    parser.add_argument("folds",nargs="*")
    parser.add_argument("--wait",action="store_true")
    args=parser.parse_args()
    if args.action=="setup":
        setup()
    else:
        score(args.folds,args.wait)
