"""One-pass A/V updates and full masked and physically deleted counterfactuals."""
import gzip
import hashlib
import json
import os
import runpy
import sys
import time
from pathlib import Path

os.environ["OPENBLAS_NUM_THREADS"] = "1"
os.environ["OMP_NUM_THREADS"] = "1"
import numpy as np
import onnx
import onnxruntime as ort

HERE = Path(__file__).resolve().parent
MODEL = HERE / ".cache/attention-refine/model"
AUDIT = runpy.run_path(str(HERE / "inspect-redundant-attention.py"))
read, digest, token_change, projection_change = [AUDIT[k] for k in ("read", "digest", "token_change", "projection_change")]


def publish(path, value):
    text = json.dumps(value, allow_nan=False, separators=(",", ":")).encode()
    tmp = path.with_suffix(path.suffix + ".tmp")
    tmp.write_bytes(gzip.compress(text, compresslevel=4) if path.suffix == ".gz" else text)
    os.replace(tmp, path)


def graph_for(names):
    graph = onnx.load(MODEL / "values.onnx")
    outputs = {value.name: value for value in graph.graph.output}
    del graph.graph.output[:]
    graph.graph.output.extend([outputs[name] for name in names])
    return graph.SerializeToString()


def session(graph, threads):
    options = ort.SessionOptions()
    options.intra_op_num_threads = threads
    options.inter_op_num_threads = 1
    options.add_session_config_entry("session.intra_op.allow_spinning", "0")
    return ort.InferenceSession(graph, options, providers=["CPUExecutionProvider"])


def feed(rows):
    width = max(len(ids) for ids, _, _ in rows)
    ids = np.zeros((len(rows), width), dtype=np.int64)
    mask = np.zeros_like(ids)
    for i, (tokens, start, end) in enumerate(rows):
        ids[i, :len(tokens)] = tokens
        mask[i, :len(tokens)] = 1
        mask[i, start:end] = 0
    return {"input_ids": ids, "attention_mask": mask, "token_type_ids": np.zeros_like(ids)}


def runtime(directory, hidden_graph, ids):
    # Choose a CPU schedule solely by wall time, before reading retrieval outcomes.
    path = directory / "cpu.json"
    if path.is_file():
        choice = read(path)
    else:
        timings = []
        for threads in (2, 4):
            model = session(hidden_graph, threads)
            for size in (1, 2, 4):
                times = []
                for width in (256, 512):
                    tokens = ids[:width-1] + ids[-1:]
                    inputs = feed([(tokens, 0, 0)] * size)
                    model.run(None, inputs)
                    start = time.perf_counter()
                    for _ in range(2):
                        model.run(None, inputs)
                    times.append((time.perf_counter()-start)/(2*size))
                timings.append({"threads":threads, "batch":size, "secondsPerInput":times})
            del model
        best = min(timings, key=lambda row: sum(row["secondsPerInput"]))
        choice = {**best, "timings":timings, "onnxruntime":ort.__version__}
        publish(path, choice)
    print("CPU", choice["threads"], "threads, batch", choice["batch"], flush=True)
    return session(hidden_graph, choice["threads"]), choice


def score(window, baseline, hidden, weight, batch_size):
    ids = window["ids"]
    full, attention, values, projected = [v[0] for v in baseline.run(None, feed([(ids,0,0)]))]
    core = full[window["coreStart"]:window["coreEnd"]]
    selected = window["coreScored"]
    attention = attention[:, selected, :]
    total = attention @ values
    projection = projected[selected]
    assert np.allclose(total.transpose(1,0,2).reshape(projection.shape) @ weight, projection, atol=5e-5, rtol=5e-5)
    variants, result = [], []
    for i, unit in enumerate(window["candidates"]):
        a, b = unit["start"], unit["end"]
        update = projection_change(attention, values, weight, total, projection, a, b, verify=False)
        result.append({"key":unit["key"], "mass":unit["mass"], "length":b-a, "update":update})
        after = unit.get("after", ids[:a]+ids[b:])
        assert after[unit["coreAt"]:unit["coreAt"]+len(core)] == ids[window["coreStart"]:window["coreEnd"]]
        variants.append((i, "mask", window["coreStart"], (ids,a,b)))
        variants.append((i, "delete", unit["coreAt"], (after,0,0)))
    variants.sort(key=lambda v:len(v[3][0]))
    for offset in range(0,len(variants),batch_size):
        batch = variants[offset:offset+batch_size]
        states, = hidden.run(None, feed([v[3] for v in batch]))
        for (i, mode, start, _), state in zip(batch, states):
            result[i][mode] = token_change(core, state[start:start+len(core)])
    return result


def main(directory, folds):
    manifest = read(directory / "manifest.json")
    model_info = read(MODEL / "manifest.json")
    assert digest(MODEL / "values.onnx") == model_info["instrumentedSHA256"]
    assert digest(MODEL / "weights.npz") == model_info["weightsSHA256"]
    weight = np.load(MODEL / "weights.npz")["output_5"]
    previous = read(HERE / "results/2026-12-02-redundant-attention.json")
    original = read(HERE / "results/2026-12-02-kept-context-review.json")
    assert digest(HERE / "results/2026-12-02-kept-context-review.json") == previous["reviewHash"]
    assert previous["run"] == manifest["spec"]["parent"]
    hashes = {(c["source"],c["coreIndex"]):c["inputHash"] for c in original["cases"]}
    known = {hashes[c["source"],c["coreIndex"]]:c["units"] for c in previous["cases"]}
    signature = {"code":digest(Path(__file__)), "helper":digest(HERE / "inspect-redundant-attention.py"),
                 "model":model_info["instrumentedSHA256"], "stamp":manifest["stamp"]}
    cache = directory / ("features-" + signature["code"][:14])
    cache.mkdir(exist_ok=True)
    hidden = None
    for fold in folds:
        dest = directory / f"features-{fold}.json.gz"
        input_file = directory / f"inputs-{fold}.json.gz"
        while not input_file.is_file():
            time.sleep(3)
        # Input producer writes each completed fold once. Wait for gzip close if necessary.
        for attempt in range(20):
            try:
                data = read(input_file)
                break
            except (EOFError, gzip.BadGzipFile, json.JSONDecodeError):
                if attempt == 19: raise
                time.sleep(1)
        assert data["stamp"] == manifest["stamp"]
        input_sha = digest(input_file)
        if dest.is_file():
            check = read(dest)
            assert check["signature"] == signature and check["inputSHA256"] == input_sha
            continue
        if hidden is None:
            ids = max((p["ids"] for p in data["rows"]), key=len)
            hidden, choice = runtime(directory, graph_for(["last_hidden_state"]), ids)
            layer = model_info["names"][-1]
            baseline = session(graph_for(["last_hidden_state","attentions.5",layer["value"],layer["projection"]]), choice["threads"])
        started = time.perf_counter()
        results = []
        for i, window in enumerate(data["rows"]):
            target = cache / (window["inputHash"] + ".json")
            if target.is_file():
                units = read(target)
            else:
                units = score(window,baseline,hidden,weight,choice["batch"])
                if window["inputHash"] in known:
                    for u, old in zip(units,known[window["inputHash"]],strict=True):
                        assert u["key"] == old["key"]
                        for a,b in [("mass","sentenceMass"),("mask","maskedCoreChange"),("delete","coreChange"),("update","lastLayerChange")]:
                            assert abs(u[a]-old[b]) < 1e-5 + 2e-4*old[b], (u["key"],a,u[a],old[b])
                publish(target, units)
            assert [u["key"] for u in units] == [u["key"] for u in window["candidates"]]
            results.append({"source":window["source"],"coreIndex":window["coreIndex"],"inputHash":window["inputHash"],"units":units})
            if (i+1)%20==0:
                print(fold, i+1, "/",len(data["rows"]), "windows",round(time.perf_counter()-started),"s",flush=True)
        publish(dest,{"signature":signature,"inputSHA256":input_sha,"rows":results,"seconds":time.perf_counter()-started})
        print("Saved",dest,flush=True)


if __name__ == "__main__":
    main(Path(sys.argv[1]).resolve(), sys.argv[2:])
