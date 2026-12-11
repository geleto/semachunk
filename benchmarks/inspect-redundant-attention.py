"""Inspect the frozen keep-all review using Q, K, A, V and whole-unit deletions."""
import gzip
import hashlib
import json
import os
import re
import subprocess
import time
from collections import defaultdict
from pathlib import Path
from statistics import mean, median

os.environ["OPENBLAS_NUM_THREADS"] = "1"
os.environ["OMP_NUM_THREADS"] = "1"
import numpy as np
import onnx
import onnxruntime as ort
from onnx import TensorProto, helper

BENCH = Path(__file__).resolve().parent
REVIEW = BENCH / "results/2026-12-02-kept-context-review.json"
MODEL = BENCH / ".cache/attention-refine/model"


def read(path):
    with (gzip.open(path, "rt", encoding="utf-8") if path.suffix == ".gz" else path.open(encoding="utf-8")) as source:
        return json.load(source)


def digest(path):
    with path.open("rb") as source:
        return hashlib.file_digest(source, "sha256").hexdigest()


def identity(row):
    return row["source"], row["coreIndex"]


def session_with_qk():
    graph = onnx.load(MODEL / "values.onnx")
    nodes = {node.name: node for node in graph.graph.node}
    names = {kind: [] for kind in ("query", "key")}
    for layer in range(6):
        q, k = nodes[f"/base/encoder/layer.{layer}/attention/self/MatMul"].input
        for kind, name, shape in [("query", q, [1, 12, "sequence", 32]), ("key", k, [1, 12, 32, "sequence"])]:
            graph.graph.output.append(helper.make_tensor_value_info(name, TensorProto.FLOAT, shape))
            names[kind].append(name)
    hidden_names = [nodes["/base/encoder/layer.0/attention/self/query/MatMul"].input[0]]
    hidden_names.extend(nodes[f"/base/encoder/layer.{layer}/output/LayerNorm/LayerNormalization"].output[0] for layer in range(6))
    assert hidden_names[-1] == "last_hidden_state"
    for name in hidden_names[:-1]:
        graph.graph.output.append(helper.make_tensor_value_info(name, TensorProto.FLOAT, [1, "sequence", 384]))
    return make_session(graph.SerializeToString()), names, hidden_names


def make_session(graph):
    options = ort.SessionOptions()
    options.intra_op_num_threads = 4
    options.inter_op_num_threads = 1
    return ort.InferenceSession(graph, options, providers=["CPUExecutionProvider"])


def encode(session, ids, outputs, masked=()):
    array = np.asarray([ids], dtype=np.int64)
    attention_mask = np.ones_like(array)
    for start, end in masked:
        attention_mask[:, start:end] = 0
    feed = {"input_ids": array, "attention_mask": attention_mask, "token_type_ids": np.zeros_like(array)}
    return [value[0] for value in session.run(outputs, feed)]


def normalized_rows(array):
    return array / np.maximum(np.linalg.norm(array, axis=-1, keepdims=True), 1e-12)


def cosine_change(before, after):
    before = before.mean(axis=0, dtype=np.float64)
    after = after.mean(axis=0, dtype=np.float64)
    return float(1 - normalized_rows(before) @ normalized_rows(after))


def token_change(before, after):
    # Half the squared distance between normalized tokens equals 1 - cosine and
    # avoids subtracting two almost equal numbers when positions match exactly.
    delta = normalized_rows(before.astype(np.float64)) - normalized_rows(after.astype(np.float64))
    return float(np.square(delta).sum(axis=1).mean() / 2)


def path_shares(layer_means, core_positions, deletions):
    width = layer_means.shape[-1]
    flows = np.zeros((len(deletions), width))
    flows[:, core_positions] = 1 / len(core_positions)
    survives = np.ones_like(flows)
    for row, deletion in enumerate(deletions):
        survives[row, deletion["start"]:deletion["end"]] = 0
    for layer in reversed(layer_means):
        flows = (flows + flows @ layer) * .5 * survives
    return np.clip(1 - flows.sum(axis=1), 0, 1)


def word_weights(positions, word_ids):
    memberships = np.array([word_ids[pos] for pos in positions])
    _, inverse, counts = np.unique(memberships, return_inverse=True, return_counts=True)
    return len(counts), 1 / (len(counts) * counts[inverse])


def group_statistics(attentions, queries, keys, positions):
    """Each matrix has axes [layer, head, source unit, destination unit]."""
    density, logits, cosines = [], [], []
    max_error = 0.0
    for attention, query, transposed_key in zip(attentions, queries, keys):
        key = transposed_key.transpose(0, 2, 1)
        width = query.shape[1]
        # Check both core and context query rows against all keys, including specials.
        probes = sorted({0, width - 1, *(int(pos[len(pos) // 2]) for pos in positions)})
        direct = query[:, probes] @ transposed_key / np.sqrt(query.shape[-1])
        direct = np.exp(direct - direct.max(axis=-1, keepdims=True))
        direct /= direct.sum(axis=-1, keepdims=True)
        max_error = max(max_error, float(np.abs(direct - attention[:, probes]).max()))

        group_rows = np.stack([attention[:, group, :].mean(axis=1, dtype=np.float64) for group in positions], axis=1)
        density.append(width * np.stack([group_rows[:, :, group].mean(axis=2) for group in positions], axis=2))
        for source, destination, output, scale in [
            (query, key, logits, np.sqrt(query.shape[-1])),
            (normalized_rows(query), normalized_rows(key), cosines, 1.0),
        ]:
            pooled_source = np.stack([source[:, group].mean(axis=1, dtype=np.float64) for group in positions], axis=1)
            pooled_destination = np.stack([destination[:, group].mean(axis=1, dtype=np.float64) for group in positions], axis=1)
            output.append(pooled_source @ pooled_destination.transpose(0, 2, 1) / scale)
    assert max_error < 1e-5, max_error
    return np.stack(density), np.stack(logits), np.stack(cosines), max_error


def directed_pairs(matrix, context_index, core_count):
    forward = matrix[:, :, :core_count, context_index]
    reverse = matrix[:, :, context_index, :core_count]
    return np.stack([forward, reverse], axis=-1).transpose(2, 0, 1, 3)


def frozen_feature_score(pairs, recipe, width):
    if recipe["method"] == "current":
        return max(float(np.mean(pair["raw"])) for pair in pairs)
    scores = []
    for pair in pairs:
        values = np.asarray(pair[recipe["feature"]])
        layer_count = {"all": 6, "last3": 3, "last1": 1}[recipe["pool"]]
        forward, reverse = values[-layer_count:].mean(axis=0)
        value = np.dot(recipe["weights"], [forward, reverse, max(forward, reverse)])
        if "geometry" in recipe:
            gamma, delta = recipe["geometry"]
            value *= (256 / width) ** gamma * (1 + pair["gap"] / 32) ** delta
        scores.append(float(value))
    return max(scores)


def projection_change(attention, values, weight, total, original, start, end, verify=True):
    """Remove this unit from the last layer's keys and renormalize, holding its inputs fixed."""
    selected = attention[:, :, start:end]
    mass = selected.sum(axis=2, keepdims=True)
    assert np.all(1 - mass > 1e-8)
    contribution = selected @ values[:, start:end]
    delta = (mass * total - contribution) / (1 - mass)
    # Verify the formula by zeroing the actual keys and recomputing several output rows.
    if verify:
        masked = attention[:, ::31].copy()
        masked[:, :, start:end] = 0
        masked /= masked.sum(axis=2, keepdims=True)
        assert np.allclose(masked @ values - total[:, ::31], delta[:, ::31], atol=5e-6, rtol=5e-5)
    projected = delta.transpose(1, 0, 2).reshape(original.shape) @ weight
    return float(np.linalg.norm(projected) / np.linalg.norm(original))


def simple_removal(example, unit):
    if unit["type"] != "sentence":
        return None
    text = " ".join(unit["text"].split())
    core = " ".join(example["core"].split())
    if unit["scoredWordPieces"] >= 6 and re.search(r"(?<!\w)" + re.escape(text) + r"(?!\w)", core):
        return "verbatim in core"
    courtesy = r"(?:good (?:morning|afternoon|evening)|thank you(?: very much)?|thanks|diolch)[.!]*"
    if example["domain"] == "spoken" and re.fullmatch(courtesy, text, re.I):
        return "standalone courtesy"
    return None


def inspect_case(example, frozen, features, rendered, recipes, masks, model, qk_names, hidden_names, projection_name, weight):
    assert example["inputHash"] == frozen["inputHash"] == features["inputHash"] == rendered["inputHash"]
    assert frozen["ids"] == rendered["ids"] and len(frozen["ids"]) == example["selectorTokens"]
    core_keys = frozen["coreUnits"]
    context_keys = [u["key"] for u in example["units"]]
    group_keys = core_keys + context_keys
    positions = [np.asarray(frozen["groups"][key], dtype=int) for key in group_keys]
    core_count = len(core_keys)
    core_positions = np.sort(np.concatenate(positions[:core_count]))
    aligned_core = np.arange(rendered["coreStart"], rendered["coreEnd"])
    assert set(core_positions) <= set(aligned_core)
    assert len(set(np.concatenate(positions))) == sum(map(len, positions))
    width = len(frozen["ids"])
    names = (["last_hidden_state"] + [f"attentions.{layer}" for layer in range(6)] +
             qk_names["query"] + qk_names["key"] + [projection_name["value"], projection_name["projection"]] + hidden_names[:-1])
    output = encode(model, frozen["ids"], names)
    hidden, attentions, values, projected = output[0], output[1:7], output[19], output[20]
    layers = output[21:] + [hidden]
    assert len(layers) == 7
    density, logits, cosines, qk_error = group_statistics(attentions, output[7:13], output[13:19], positions)
    layer_means = np.stack([a.mean(axis=0, dtype=np.float64) for a in attentions])
    pool_matrix = layer_means[-3:].mean(axis=0)
    all_core_mass = pool_matrix[core_positions].mean(axis=0)
    assert abs(all_core_mass.sum() - 1) < 1e-6
    last_attention = attentions[-1][:, core_positions, :].astype(np.float64)
    total = last_attention @ values
    before_projection = projected[core_positions]
    assert np.allclose(total.transpose(1, 0, 2).reshape(before_projection.shape) @ weight,
                       before_projection, atol=5e-5, rtol=5e-5)
    by_key = {u["key"]: u["pairs"] for u in features["units"]}
    deletions = {d["key"]: d for d in rendered["deletions"]}
    word_ids = {pos: index for index, word in enumerate(rendered["wordGroups"]) for pos in word}
    words = [word_weights(group, word_ids) for group in positions]
    paths = dict(zip(deletions, path_shares(layer_means, core_positions, list(deletions.values()))))
    joint = rendered["joint"]
    singles = {}
    head_scores, rows, max_replay_error = {}, [], 0.0
    for index, unit in enumerate(example["units"], core_count):
        key = unit["key"]
        pairs = by_key[key]
        assert [p["coreKey"] for p in pairs] == core_keys
        original = np.array([p["raw"] for p in pairs])
        per_head = directed_pairs(density, index, core_count)
        replay = per_head.mean(axis=2)
        error = float(np.abs(replay - original).max())
        max_replay_error = max(max_replay_error, error)
        # Exposing intermediate states changes the runtime's FP32 fusion choices.
        # Densities are multiplied by the input length and can be much larger than one.
        assert np.allclose(replay, original, atol=2e-6, rtol=1e-5), (example["source"], key, error)
        pool = original[:, -3:].mean(axis=1)
        winner = core_keys.index(unit["strongestPair"]["coreKey"])
        assert abs(pool[winner].max() - unit["selectedScore"]) < 1e-8
        assert (replay[:, -3:].mean(axis=1).max() >= .5) == (unit["selectedScore"] >= .5)
        both_score = float(pool.min(axis=-1).max())
        heads = per_head[winner, -3:]
        head_scores[key] = per_head[:, -3:].max(axis=(0, 3))  # Max over core units and both directions.
        logit_pairs = directed_pairs(logits, index, core_count)[:, -3:].mean(axis=(1, 2))
        cosine_pairs = directed_pairs(cosines, index, core_count)[:, -3:].mean(axis=(1, 2))
        family_scores = {name: frozen_feature_score(pairs, r, width) for name, r in recipes.items()}
        for name, value in family_scores.items():
            assert (value >= recipes[name]["threshold"]) == (key in masks[name]), (name, key, value)

        deletion = deletions[key]
        start, end = deletion["start"], deletion["end"]
        group = positions[index]
        assert end - start == unit["wordPieces"] and group.min() >= start and group.max() < end
        after_core_positions = aligned_core + deletion["coreShift"]
        after_ids = np.asarray(deletion["after"])
        assert np.array_equal(after_ids[after_core_positions], np.asarray(frozen["ids"])[aligned_core])
        after_layers = encode(model, deletion["after"], hidden_names)
        masked_layers = encode(model, frozen["ids"], hidden_names, [(start, end)])
        deleted_deltas = [token_change(a[aligned_core], b[after_core_positions]) for a, b in zip(layers, after_layers)]
        masked_deltas = [token_change(a[aligned_core], b[aligned_core]) for a, b in zip(layers, masked_layers)]
        assert masked_deltas[0] < 1e-10
        if deletion["coreShift"] == 0:
            assert deleted_deltas[0] < 1e-10
        if joint and key in joint["keys"]:
            singles[key] = {"delete": after_layers[-1][after_core_positions], "mask": masked_layers[-1][aligned_core]}
        count_words, context_weights = words[index]
        word_density = width * max(words[i][1] @ pool_matrix[np.ix_(positions[i], group)] @ context_weights
                                   for i in range(core_count))
        best_mass = float(pool[:, 0].max()) * len(group) / width
        freed = width - len(deletion["after"])
        assert freed > 0
        rows.append({
            "key": key, "reviewedForRemoval": key in example["proposed"]["removed"],
            "excerpt": unit["text"][:90], "wordPieces": end - start,
            "scoredWordPieces": len(group), "words": count_words, "freedWordPieces": freed, "position": unit["position"],
            "gapToNearestCore": min(p["gap"] for p in pairs),
            "winningCore": core_keys[winner], "winningDirections": pool[winner].tolist(),
            "bestForward": float(pool[:, 0].max()), "bestReverse": float(pool[:, 1].max()),
            "both": both_score, "raw": unit["selectedScore"], "qkLogitMax": float(logit_pairs.max()),
            "qkCosineMax": float(cosine_pairs.max()), "winningLogits": logit_pairs[winner].tolist(),
            "winningQKCosines": cosine_pairs[winner].tolist(), "layerDirections": original[winner].tolist(),
            "headCellsBothAtHalf": int((heads.min(axis=-1) >= .5).sum()),
            "headCellsForwardAtHalf": int((heads[:, :, 0] >= .5).sum()),
            "headCellsReverseAtHalf": int((heads[:, :, 1] >= .5).sum()),
            "layersBothAtHalf": int((original[winner].min(axis=-1) >= .5).sum()),
            "sentenceMass": best_mass, "massPerWord": best_mass * width / count_words,
            "wordDensity": float(word_density), "sqrtLength": best_mass * width / np.sqrt(len(group)),
            "pathShare": float(paths[key]),
            "scoredMass": float(all_core_mass[group].sum()), "wholeMass": float(all_core_mass[start:end].sum()),
            "lastLayerChange": projection_change(last_attention, values, weight, total, before_projection, start, end),
            "coreChange": deleted_deltas[-1], "maskedCoreChange": masked_deltas[-1],
            "coreChangePerToken": float(np.sqrt(2 * deleted_deltas[-1]) / freed),
            "maskedChangePerToken": float(np.sqrt(2 * masked_deltas[-1]) / freed),
            "layersAfterDeletion": deleted_deltas, "layersAfterMasking": masked_deltas,
            "pooledCoreChange": cosine_change(hidden[aligned_core], after_layers[-1][after_core_positions]),
            "windowChange": cosine_change(hidden, after_layers[-1]),
            "frozenScores": family_scores, "simpleRemoval": simple_removal(example, unit),
        })
    comparison = None
    if example["source"] == "qmsum-test-13" and example["coreIndex"] == 73:
        greeting, short_answer, long_answer = (head_scores[k] for k in ("s10", "s19", "s20"))
        comparison = {"greetingAboveBoth": int((greeting > np.maximum(short_answer, long_answer)).sum()),
                      "greetingBelowBoth": int((greeting < np.minimum(short_answer, long_answer)).sum()),
                      "cells": int(greeting.size)}
    interaction = {}
    if joint:
        first, second = joint["keys"]
        pair_deleted, = encode(model, joint["after"], [hidden_names[-1]])
        pair_masked, = encode(model, frozen["ids"], [hidden_names[-1]],
                              [(deletions[k]["start"], deletions[k]["end"]) for k in joint["keys"]])
        for mode, state in [("delete", pair_deleted[aligned_core + joint["coreShift"]]), ("mask", pair_masked[aligned_core])]:
            interaction[mode] = {"first": first, "second": second, "secondAlone": token_change(hidden[aligned_core], singles[second][mode]),
                                 "secondAfterFirst": token_change(singles[first][mode], state),
                                 "firstAlone": token_change(hidden[aligned_core], singles[first][mode]),
                                 "firstAfterSecond": token_change(singles[second][mode], state)}
    return {"source": example["source"], "coreIndex": example["coreIndex"], "selection": example["selection"],
            "domain": example["domain"], "units": rows, "greetingHeadComparison": comparison,
            "interaction": interaction, "wordBoundaryJoins": rendered["wordBoundaryJoins"],
            "maxQKProbabilityError": qk_error, "maxRawReplayError": max_replay_error}


METRICS = ("wordPieces", "bestForward", "bestReverse", "raw", "both", "massPerWord", "wordDensity", "sentenceMass",
           "sqrtLength", "wholeMass", "qkLogitMax", "qkCosineMax", "headCellsBothAtHalf", "pathShare",
           "lastLayerChange", "maskedCoreChange", "coreChange", "maskedChangePerToken", "coreChangePerToken",
           "pooledCoreChange", "windowChange")


def concordance(examples, reference=None, length_matched=False):
    # Count within-window pairs only. Equal scores earn half credit.
    scores = defaultdict(list)
    for example in examples:
        units = example["units"]
        pairs = [(a, b) for a in units for b in units
                 if (a[reference] < b[reference] if reference else a["reviewedForRemoval"] and not b["reviewedForRemoval"])]
        if length_matched:
            pairs = [(a, b) for a, b in pairs if max(a["wordPieces"], b["wordPieces"]) <= 1.25 * min(a["wordPieces"], b["wordPieces"])]
        if pairs:
            for metric in METRICS:
                wins = sum((a[metric] < b[metric]) + .5 * (a[metric] == b[metric]) for a, b in pairs)
                scores[metric].append((wins, len(pairs)))
    return {key: {"perPair": sum(w for w, n in values) / sum(n for w, n in values),
                  "perWindow": mean(w / n for w, n in values), "pairs": sum(n for w, n in values), "windows": len(values)}
            for key, values in scores.items()}


def summarize(examples, recipes):
    by_label = {}
    for label in (True, False):
        units = [u for c in examples for u in c["units"] if u["reviewedForRemoval"] == label]
        by_label["flagged" if label else "kept"] = {
            "units": len(units), "bothAtHalf": sum(u["both"] >= .5 for u in units),
            "bothAtOne": sum(u["both"] >= 1 for u in units),
            "simpleRemovals": sum(u["simpleRemoval"] is not None for u in units),
            "simpleFreedIndividually": sum(u["freedWordPieces"] for u in units if u["simpleRemoval"]),
            "removedByFrozenRule": {name: sum(u["frozenScores"][name] < r["threshold"] for u in units) for name, r in recipes.items()},
            "medians": {m: median(u[m] for u in units) for m in METRICS},
            "medianLayerDeltas": {m: np.median([u[m] for u in units], axis=0).tolist()
                                  for m in ("layersAfterDeletion", "layersAfterMasking")}}
    # Only windows with 3+ candidates offer a choice when checking two of them.
    multi = [c["units"] for c in examples if len(c["units"]) > 2]
    shortlist = {}
    for metric in ("wordPieces", "raw", "sentenceMass", "wholeMass", "pathShare", "lastLayerChange"):
        captured = 0
        for units in multi:
            lowest = min(units, key=lambda u: u["maskedCoreChange"])
            captured += lowest in sorted(units, key=lambda u: u[metric])[:2]
        shortlist[metric] = {"capturedLowestMaskedDelta": captured, "windows": len(multi)}
    return {"labels": by_label, "twoCandidateShortlist": shortlist, "reviewAgreement": concordance(examples),
            "lengthMatchedReviewAgreement": concordance(examples, length_matched=True),
            "maskedCoreOrdering": concordance(examples, "maskedCoreChange"),
            "deletedCoreOrdering": concordance(examples, "coreChange")}


def short_graph(source, outputs):
    graph = onnx.load(source)
    existing = {item.name: item for item in graph.graph.output}
    del graph.graph.output[:]
    graph.graph.output.extend([existing[name] for name in outputs])
    return make_session(graph.SerializeToString())


def elapsed(call):
    start = time.perf_counter()
    call()
    return time.perf_counter() - start


def benchmark(rendered, frozen, model_manifest, weight, expected):
    projection = model_manifest["names"][-1]
    activation_names = ["attentions.5", projection["value"], projection["projection"]]
    hidden = ["last_hidden_state"]
    # Allow the runtime to optimize each graph for the outputs its method needs.
    exact = short_graph(MODEL / "values.onnx", hidden)
    update = short_graph(MODEL / "values.onnx", activation_names)
    cache = BENCH / ".cache/attention-context/models"
    original = next(p for p in cache.glob("dbernsohn/all-MiniLM-L6-v2-onnx/*/onnx/model.onnx")
                    if digest(p) == model_manifest["sourceSHA256"])
    assert digest(original) == model_manifest["sourceSHA256"]
    standard = make_session(str(original))
    standard_names = [item.name for item in standard.get_outputs()]
    assert standard_names == hidden + [f"attentions.{i}" for i in range(6)]
    long_input = next(c["ids"] for c in rendered if len(c["ids"]) == 512)
    widths = {}
    for width in (128, 256, 512):
        ids = long_input[:width - 1] + long_input[-1:]
        baseline = encode(standard, ids, standard_names)[0]
        optimized = encode(exact, ids, hidden)[0]
        assert np.allclose(baseline, optimized, atol=2e-4, rtol=2e-4)
        runs = {"hiddenOnly": lambda: encode(exact, ids, hidden), "attentionOutputs": lambda: encode(standard, ids, standard_names),
                "lastLayerAV": lambda: encode(update, ids, activation_names)}
        for call in runs.values():
            call()
        samples = defaultdict(list)
        for repetition in range(7):
            names = list(runs)
            for name in names[repetition % 3:] + names[:repetition % 3]:
                samples[name].append(elapsed(runs[name]))
        widths[width] = {name: {"medianMs": median(times) * 1000, "tokensPerSecond": width / median(times),
                                 "minMs": min(times)*1000, "maxMs": max(times)*1000} for name, times in samples.items()}
    case = next(c for c in rendered if identity(c) == ("qmsum-test-0", 70))
    core = np.sort(np.concatenate([frozen["groups"][k] for k in frozen["coreUnits"]]))
    ids, deletions = case["ids"], case["deletions"]

    def reencode_all():
        original_hidden, = encode(exact, ids, hidden)
        full_core = np.arange(case["coreStart"], case["coreEnd"])
        return [token_change(original_hidden[full_core], encode(exact, d["after"], hidden)[0][full_core + d["coreShift"]]) for d in deletions]

    def get_activations():
        attention, values, projected = encode(update, ids, activation_names)
        attention = attention[:, core, :]
        return attention, values, weight, attention @ values, projected[core]

    def update_all(data):
        return [projection_change(*data, d["start"], d["end"], verify=False) for d in deletions]

    cached = get_activations()
    assert np.allclose(update_all(cached), [u["lastLayerChange"] for u in expected], rtol=4e-4, atol=1e-6)
    assert np.allclose(reencode_all(), [u["coreChange"] for u in expected], rtol=4e-4, atol=1e-6)
    timings = defaultdict(list)
    for repetition in range(5):
        calls = [("onePlusDeletions", reencode_all), ("onePlusUpdates", lambda: update_all(get_activations())),
                 ("updatesAlreadyCached", lambda: update_all(cached))]
        for name, call in calls[repetition % 3:] + calls[:repetition % 3]:
            timings[name].append(elapsed(call))
    return {"runtime": ort.__version__, "threads": 4, "batchSize": 1, "widths": widths, "warmRepeatsPerWidth": 7,
            "example": {"source": case["source"], "coreIndex": case["coreIndex"], "tokens": len(ids),
                        "candidates": len(deletions), "warmRepeats": 5, "ms": {n: 1000*median(t) for n,t in timings.items()}}}


def main():
    review = read(REVIEW)
    directory = BENCH / ".cache/attention-refine" / review["run"]
    manifest = read(directory / "manifest.json")
    selection = read(directory / "selection.json")
    assert selection["stamp"] == manifest["stamp"] and digest(directory / "selection.json") == review["hashes"]["selection"]
    assert digest(BENCH / "kept-context-review.json") == review["hashes"]["review"]
    assert digest(MODEL / "values.onnx") == manifest["model"]["instrumentedSHA256"]
    assert digest(MODEL / "weights.npz") == manifest["model"]["weightsSHA256"]
    weight = np.load(MODEL / "weights.npz")["output_5"]
    geometry = json.loads(subprocess.check_output(["node", str(BENCH / "redundant-unit-spans.mjs")]))
    rendered = {identity(c): c for c in geometry}
    assert len(rendered) == len(geometry) == len(review["cases"])
    names = ["current", *[selection["nominees"][k] for k in ("direction", "layers", "geometry", "renorm", "vnorm", "vshare", "vvector")]]
    recipes = {n: selection["recipes"][n] for n in names}
    prepared, population = {}, []
    for fold in manifest["protocol"]["folds"]:
        if fold == "development":
            continue
        wanted = {identity(c) for c in review["cases"] if c["fold"] == fold}
        inputs = read(directory / f"inputs-{fold}.json.gz")
        assert inputs["stamp"] == manifest["stamp"]
        population.extend(len(p["units"]) for p in inputs["inputs"] if not p["reason"])
        if not wanted:
            del inputs
            continue
        features = read(directory / f"features-{fold}.json.gz")
        assert inputs["inputHash"] == features["inputHash"] and inputs["stamp"] == features["stamp"] == manifest["stamp"]
        window_map = {identity(p): p for p in inputs["inputs"] if identity(p) in wanted}
        feature_map = {identity(p): p for p in features["rows"] if identity(p) in wanted}
        del inputs, features
        for source in read(directory / f"geometry-{fold}-final.json.gz"):
            for source_id, core in wanted:
                if source["source"] == source_id:
                    masks = {n: next(u["kept"] for u in source["retention"][n] if u["coreIndex"] == core) for n in names}
                    prepared[source_id, core] = (window_map[source_id, core], feature_map[source_id, core], masks)
        del source
    assert len(population) == 1021
    model, qk_names, hidden_names = session_with_qk()
    cases = []
    started = time.perf_counter()
    for example in review["cases"]:
        key = identity(example)
        frozen, features, masks = prepared[key]
        cases.append(inspect_case(example, frozen, features, rendered[key], recipes, masks, model, qk_names, hidden_names,
                                  manifest["model"]["names"][-1], weight))
        print(f"{len(cases)}/{len(geometry)} {example['source']} {example['coreIndex']}", flush=True)
    inspect_seconds = time.perf_counter() - started
    del model
    sample = [c for c in cases if c["selection"] == "stratified"]
    targeted = [c for c in cases if c["selection"] != "stratified"]
    bench_case = next(c for c in cases if identity(c) == ("qmsum-test-0", 70))
    timing = benchmark(geometry, prepared[identity(bench_case)][0], manifest["model"], weight, bench_case["units"])
    result = {"run": review["run"], "reviewHash": digest(REVIEW), "codeHash": digest(Path(__file__)),
              "rendererHash": digest(BENCH / "redundant-unit-spans.mjs"), "modelHash": manifest["model"]["instrumentedSHA256"],
              "recipes": recipes, "sample": summarize(sample, recipes), "targeted": summarize(targeted, recipes), "cases": cases,
              "eligible": len(population), "totalSingleDeletionsOnEligible": sum(population),
              "medianCandidatesOnEligible": median(population), "p90CandidatesOnEligible": float(np.quantile(population, .9)),
              "timing": timing, "inspectionSeconds": inspect_seconds}
    target = BENCH / "results/2026-12-02-redundant-attention.json"
    target.write_text(json.dumps(result, ensure_ascii=False, allow_nan=False, indent=2) + "\n", encoding="utf-8")
    print("Saved", target, json.dumps(timing["example"]), flush=True)


if __name__ == "__main__":
    main()
