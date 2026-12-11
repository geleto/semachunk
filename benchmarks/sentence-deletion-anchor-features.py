"""Measure the missing anchor occurrences with the original deletion scorers."""
import gzip
import json
import runpy
import sys
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent
original = runpy.run_path(str(HERE / "sentence-deletion-features.py"))
np = original["np"]
read, digest, session, graph_for, feed, score, publish = [
    original[name] for name in ("read", "digest", "session", "graph_for", "feed", "score", "publish")
]


def with_mass(window, attention):
    inputs = feed([(window["ids"], 0, 0)])
    layers = attention.run(None, inputs)
    pooled = np.mean([layer[0].mean(axis=0, dtype=np.float64) for layer in layers], axis=0)
    core_means = np.stack([pooled[group, :].mean(axis=0) for group in window["coreGroups"]])
    for unit in window["candidates"]:
        unit["mass"] = float(core_means[:, unit["scored"]].sum(axis=1).max())
    return window


def wait_read(path):
    while not path.is_file():
        time.sleep(3)
    for attempt in range(20):
        try:
            return read(path)
        except (EOFError, gzip.BadGzipFile, json.JSONDecodeError):
            if attempt == 19:
                raise
            time.sleep(1)


def main(directory, folds):
    manifest = read(directory / "manifest.json")
    model = original["MODEL"]
    model_info = read(model / "manifest.json")
    assert digest(model / "values.onnx") == model_info["instrumentedSHA256"]
    assert digest(model / "weights.npz") == model_info["weightsSHA256"]
    signature = {"script": digest(Path(__file__)), "scorer": digest(HERE / "sentence-deletion-features.py"),
                 "model": model_info["instrumentedSHA256"], "threads": 2, "batch": 1}
    cache = directory / ("features-" + signature["script"][:14])
    cache.mkdir(exist_ok=True)
    layer = model_info["names"][-1]
    hidden = session(graph_for(["last_hidden_state"]), 2)
    baseline = session(graph_for(["last_hidden_state", "attentions.5", layer["value"], layer["projection"]]), 2)
    attention = session(graph_for(["attentions.3", "attentions.4", "attentions.5"]), 2)
    weight = np.load(model / "weights.npz")["output_5"]
    for fold in folds:
        path = directory / f"extra-inputs-{fold}.json.gz"
        data = wait_read(path)
        assert data["stamp"] == manifest["stamp"]
        dest = directory / f"extra-features-{fold}.json.gz"
        input_hash = digest(path)
        if dest.is_file():
            saved = read(dest)
            assert saved["signature"] == signature and saved["inputSHA256"] == input_hash
            continue
        for c in data["controls"]:
            measured = [u["mass"] for u in with_mass(c, attention)["candidates"]]
            np.testing.assert_allclose(measured, c["expectedMass"], atol=1e-7, rtol=1e-5)
        results = []
        for window in data["rows"]:
            target = cache / (window["inputHash"] + ".json")
            if target.is_file():
                units = read(target)
            else:
                units = score(with_mass(window, attention), baseline, hidden, weight, 1)
                publish(target, units)
            assert [u["key"] for u in units] == [u["key"] for u in window["candidates"]]
            results.append({k: window[k] for k in ("source", "coreIndex", "inputHash")} | {"units": units})
        publish(dest, {"stamp": manifest["stamp"], "signature": signature, "inputSHA256": input_hash, "rows": results})
        print("Saved additional scores", fold, len(results), "eligible anchors", flush=True)


if __name__ == "__main__":
    main(Path(sys.argv[1]).resolve(), sys.argv[2:])
