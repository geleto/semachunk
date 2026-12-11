"""Evaluate the frozen sentence thresholds after retaining every semantic anchor."""
import json
import runpy
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
original = runpy.run_path(str(HERE / "sentence-deletion-report.py"))
np = original["np"]
read, zipped, sha, grade, compare, metrics, savings = [
    original[key] for key in ("read", "zipped", "sha", "grade", "compare", "metrics", "savings")
]
ev = original["LIB"]["BASE"]["EV"]

EXPLORATORY_RULE = (
    "Keep the original primary frozen. If the original grid on corrected development identifies a qualifying "
    "model-based rule freeing at least one additional percentage point of removable context beyond the primary, "
    "freeze it for a secondary validation comparison before reading corrected validation results."
)


def select_exploratory(directory):
    manifest = read(directory / "manifest.json")
    frozen = read(directory.parent / "selection.json")
    dev = original["development"](directory, manifest)
    primary, candidate = frozen["primary"], dev["primary"]
    extra_capacity = dev["savings"][candidate]["fraction"] - dev["savings"][primary]["fraction"]
    arm = candidate if dev["quality"][candidate]["withinMargin"] and extra_capacity >= 0.01 else None
    result = {"rule": EXPLORATORY_RULE, "correctedDevelopmentSHA256": dev["developmentSHA256"],
              "frozenPrimary": primary, "developmentChoice": candidate, "additionalFraction": extra_capacity,
              "secondary": arm}
    original["freeze"](directory / "exploratory-selection.json", result)
    print("Corrected development choice", candidate, "secondary", arm, flush=True)
    return result


def index_geometry(raw, frozen_data):
    semantic = {v["source"]: [ev.union(core["raw"]) for core in v["cores"] if core["layout"] == "semantic"]
                for v in frozen_data["sources"]}
    run = raw["runs"][0]
    assert run["composition"] == "windows"
    ranges = [ev.union(view["raw"]) for view in run["views"]]
    result = {}
    for entry in run["windows"]:
        views = entry["views"]
        indexed = [ranges[i] for i in views]
        counts = result.setdefault(entry["arm"], {"indexed": 0, "embeddingTokens": 0, "protectedCores": 0})
        counts["indexed"] += len(views)
        counts["embeddingTokens"] += sum(run["views"][i]["tokens"] for i in views)
        for core in semantic[entry["source"]]:
            assert any(window[0][0] <= core[0][0] and core[-1][1] <= window[-1][1]
                       and ev.size(ev.intersect(core, window)) == ev.size(core) for window in indexed), (
                           raw["fold"], entry["source"], entry["arm"], core)
            counts["protectedCores"] += 1
    return result


def answer_check(raw):
    run = raw["runs"][0]
    question = next(q for q in run["questions"] if q["id"] == "finn-the-giant-and-the-minister-of-lund/5")
    source = question["source"]
    doc = original["LIB"]["BASE"]["sources"]("development")[source]
    ref = ev.union((doc["o"][a], doc["o"][b]) for a,b in question["references"][0])
    result = {}
    for name in ("unpruned", "mass-2"):
        ids = next(w["views"] for w in run["windows"] if w["source"] == source and w["arm"] == name)
        result[name] = {"completeCandidates": sum(ev.size(ev.intersect(ref, run["views"][i]["ink"])) == ev.size(ref)
                                                  for i in ids)}
        for mode in original["MODES"]:
            hits = question["hits"][name + "/" + mode]
            ink = ev.union(r for i in hits if run["views"][i]["source"] == source for r in run["views"][i]["ink"])
            result[name][mode + "Complete5"] = ev.size(ev.intersect(ref, ink)) == ev.size(ref)
    return result


def explain_top_five_losses(raw, values, name):
    """Check what evidence remained searchable for each lost reranked question."""
    run = raw["runs"][0]
    docs = original["LIB"]["BASE"]["sources"](raw["fold"])
    index = {w["source"]:set(w["views"]) for w in run["windows"] if w["arm"] == name}
    views = run["views"]
    old, new = values["windows/unpruned/default"], values[f"windows/{name}/default"]
    counts = {"losses":0, "originalHitsStillSufficient":0, "someFinalWindowSufficient":0, "wholeIndexSufficient":0}
    examples = {}
    for i,q in enumerate(run["questions"]):
        if old[i,1] <= new[i,1]:
            continue
        references = [(q["source"], rs) for rs in q.get("references",[q.get("ranges")])]
        references.extend((other["source"], other["ranges"]) for other in q.get("alternativeSources",[]))
        refs = [(s, ev.union((docs[s]["o"][a],docs[s]["o"][b]) for a,b in rs)) for s,rs in references]
        def sufficient(ids):
            return any(ev.size(ev.intersect(ref, ev.union(r for j in ids if views[j]["source"] == s
                                                         for r in views[j]["ink"]))) == ev.size(ref) for s,ref in refs)
        old_hits = q["hits"]["unpruned/default"]
        assert sufficient(old_hits) and not sufficient(q["hits"][name+"/default"])
        intact = sufficient([j for j in old_hits if j in index[views[j]["source"]]])
        available = {j for s,_ in refs for j in index[s]}
        single = any(sufficient([j]) for j in available)
        whole = sufficient(available)
        counts["losses"] += 1
        counts["originalHitsStillSufficient"] += int(intact)
        counts["someFinalWindowSufficient"] += int(single)
        counts["wholeIndexSufficient"] += int(whole)
        if intact:
            scenario = "originalAnswerPassageRetained"
        elif single:
            scenario = "anotherCompletePassageAvailable"
        else:
            scenario = "distributedEvidence" if whole else "evidenceMissingFromIndex"
        examples.setdefault(scenario, {"id":q["id"], "source":q["source"], "question":q["text"]})
    return {"counts":counts, "firstExamplePerCase":examples}


def main(directory):
    parent = directory.parent
    manifest = read(directory / "manifest.json")
    frozen = read(parent / "selection.json")
    development = original["development"](directory, manifest)
    assert frozen["allRecipes"] == development["allRecipes"]
    parent_inputs = HERE / ".cache/attention-refine" / manifest["spec"]["parent"]
    primary = frozen["primary"]
    ids, geometries, parts, original_primary = [], [], {}, {}
    folds, core_stats, checksums = {}, {}, {}
    cost = {"apiInputs": 0, "apiInputTokens": 0, "apiRequests": 0}
    side_available = {"before": 0, "after": 0}
    side_removed = {method: side_available.copy() for method in frozen["matched"]}
    for fold in manifest["spec"]["folds"]:
        extra_input = zipped(directory / f"extra-inputs-{fold}.json.gz")
        extra_values = zipped(directory / f"extra-features-{fold}.json.gz")
        if fold != "development":
            # Add corrected anchors to the side counts already measured in the original run.
            for window, features in zip(extra_input["rows"], extra_values["rows"], strict=True):
                assert window["inputHash"] == features["inputHash"]
                for u, score in zip(window["candidates"], features["units"], strict=True):
                    assert u["key"] == score["key"]
                    side = "before" if u["end"] <= window["coreStart"] else "after"
                    side_available[side] += score["length"]
                    for method, name in frozen["matched"].items():
                        if score[method] < frozen["recipes"][name]["threshold"]:
                            side_removed[method][side] += score["length"]
        core_stats[fold] = extra_input["counts"]
        data = read(parent_inputs / f"data-{fold}.json")
        for phase in (("simple", "effects") if fold == "development" else ("final",)):
            label = fold + "-" + phase
            path = directory / ("results-" + label + ".json.gz")
            raw = zipped(path)
            assert raw["stamp"] == manifest["stamp"]
            geo_path = directory / ("geometry-" + label + ".json.gz")
            assert raw["geometrySHA256"] == sha(geo_path)
            checksums[label] = {"retrieval": sha(path), "geometry": raw["geometrySHA256"]}
            stats = read(parent / ("embeddings-all-anchors-" + label + ".json"))["stats"]
            for k in cost:
                cost[k] += stats[k]
            index = index_geometry(raw, data)
            geometry = zipped(geo_path)
            for name in raw["recipes"]:
                assert index[name]["indexed"] == sum(d["distinct"][name] for d in geometry)
            if fold == "development":
                development.setdefault("index", {}).update(index)
                if phase == "simple":
                    grade(raw)
                    previous = zipped(parent / ("results-" + label + ".json.gz"))
                    grade(previous)
                    example = {"original": answer_check(previous), "allAnchors": answer_check(raw)}
                continue
            assert raw["recipes"] == frozen["recipes"]
            values, questions = grade(raw)
            previous = zipped(parent / ("results-" + label + ".json.gz"))
            old_values, old_questions = grade(previous)
            assert old_questions == questions
            for mode in original["MODES"]:
                baseline_key = f"windows/unpruned/{mode}"
                assert np.array_equal(old_values[baseline_key], values[baseline_key])
                key = f"windows/{primary}/{mode}"
                original_primary.setdefault(mode, []).append(old_values[key])
            ids += questions
            geometries += geometry
            folds[fold] = {"questions": len(questions), "savings": savings(geometry), "index": index,
                           "metrics": metrics(values, questions)}
            for k, v in values.items():
                parts.setdefault(k, []).append(v)
    values = {k: np.concatenate(v) for k, v in parts.items()}
    rates = metrics(values, ids)
    space = savings(geometries)
    totals = {n: {k: sum(f["index"][n][k] for f in folds.values()) for k in next(iter(folds.values()))["index"][n]}
              for n in frozen["recipes"]}
    comparisons = {n: {f"{composition}/{mode}": compare(values[f"{composition}/unpruned/{mode}"],
                                                       values[f"{composition}/{n}/{mode}"], ids)
                       for composition in ("windows", "combined") for mode in original["MODES"]}
                   for n in frozen["recipes"]}
    margin = manifest["spec"]["selection"]["margin"]
    safe = {n: bool(space[n]["freed"] and all(comparisons[n]["windows/" + mode]["paired95CI"][i][0] > -margin
                                             for mode in original["MODES"] for i in (0, 1)))
            for n in frozen["recipes"]}
    length = frozen["nominees"]["length"]
    position = original["removal_by_side"](parent, frozen)
    for side in side_available:
        position["availableWordPieces"][side] += side_available[side]
        for method in side_removed:
            position["removedWordPieces"][method][side] += side_removed[method][side]
    for method, n in frozen["matched"].items():
        assert sum(position["removedWordPieces"][method].values()) == space[n]["removedUnitWordPieces"]
    result = {
        "manifest": manifest, "questions": len(ids), "primary": primary, "nominees": frozen["nominees"],
        "matched": frozen["matched"], "thresholds": frozen["recipes"], "selectionSHA256": sha(parent/"selection.json"),
        "development": development, "folds": folds, "anchorCounts": core_stats, "index": totals, "savings": space,
        "validation": rates, "comparisons": comparisons, "withinQualityBound": safe,
        "primaryPassed": bool(frozen["quality"][primary]["withinMargin"] and development["quality"][primary]["withinMargin"] and safe[primary]),
        "preferLength": bool(safe[length] and development["quality"][length]["withinMargin"] and
                             space[length]["fraction"] >= space[primary]["fraction"]-manifest["spec"]["selection"]["capacityTie"]),
        "primaryVersusMatched": {method: {mode: compare(values[f"windows/{n}/{mode}"], values[f"windows/{primary}/{mode}"], ids)
                                          for mode in original["MODES"]} for method, n in frozen["matched"].items()},
        "originalToCorrectedPrimary": {mode: compare(np.concatenate(old), values[f"windows/{primary}/{mode}"], ids)
                                      for mode, old in original_primary.items()},
        "reviewedDecisions": original["reviewed_decisions"](parent, frozen), "matchedRemovalBySide": position,
        "developmentAnswerExample": example, "extraEmbeddingCost": cost, "hashes": checksums,
        "exploratorySelection": read(directory / "exploratory-selection.json"),
        "reportSHA256": sha(Path(__file__)),
    }
    dest = HERE / "results/2026-12-02-sentence-deletion-all-anchors.json"
    dest.write_text(json.dumps(result, allow_nan=False, indent=2)+"\n", encoding="utf8")
    print("Saved", dest, "primary", primary, "passed", result["primaryPassed"], flush=True)
    for n in frozen["recipes"]:
        print(n, round(100*space[n]["fraction"], 3), [round(rates[f"windows/{n}/{m}"]["macro"][i]*100,3)
              for m in original["MODES"] for i in (0,1)], safe[n])


def higher_removal(directory):
    protocol = read(directory / "extra-level-protocol.json")
    manifest = read(directory / "manifest.json")
    assert protocol["stamp"] == manifest["stamp"]
    primary = protocol["selection"]["secondary"]
    assert primary and primary in protocol["recipes"]
    parent_inputs = HERE / ".cache/attention-refine" / manifest["spec"]["parent"]
    previous = read(HERE / "results/2026-12-02-sentence-deletion-all-anchors.json")
    assert previous["exploratorySelection"] == protocol["selection"]
    assert previous["development"]["quality"][primary]["withinMargin"]
    parts, ids, geometries, folds, hashes, evidence = {}, [], [], {}, {}, {}
    cost = {"apiInputs": 0, "apiInputTokens": 0, "apiRequests": 0}
    for fold in manifest["spec"]["folds"][1:]:
        p = directory / ("extra-level-"+fold+".json.gz")
        raw = zipped(p)
        assert raw["stamp"] == manifest["stamp"] and raw["recipes"] == protocol["recipes"]
        geo_path = directory / ("extra-level-geometry-"+fold+".json.gz")
        assert sha(geo_path) == raw["geometrySHA256"]
        geometry = zipped(geo_path)
        values, questions = grade(raw)
        evidence[fold] = explain_top_five_losses(raw,values,primary)
        index = index_geometry(raw, read(parent_inputs / f"data-{fold}.json"))
        rates = metrics(values, questions)
        for mode in original["MODES"]:
            key = f"windows/unpruned/{mode}"
            assert rates[key] == previous["folds"][fold]["metrics"][key]
        folds[fold] = {"questions":len(questions), "savings":savings(geometry), "metrics":rates, "index":index}
        ids += questions
        geometries += geometry
        for key, rows in values.items():
            parts.setdefault(key, []).append(rows)
        stats = read(directory.parent / ("embeddings-extra-level-"+fold+".json"))["stats"]
        for k in cost:
            cost[k] += stats[k]
        hashes[fold] = {"retrieval": sha(p), "geometry":raw["geometrySHA256"]}
    values = {k:np.concatenate(v) for k,v in parts.items()}
    contrasts = {n: {f"{composition}/{mode}":compare(values[f"{composition}/unpruned/{mode}"],
                                                     values[f"{composition}/{n}/{mode}"], ids)
                     for composition in ("windows","combined") for mode in original["MODES"]}
                 for n in protocol["recipes"]}
    space = savings(geometries)
    margin = manifest["spec"]["selection"]["margin"]
    safe = {n: bool(space[n]["freed"] and all(contrasts[n]["windows/"+m]["paired95CI"][i][0] > -margin
                                             for m in original["MODES"] for i in (0,1))) for n in protocol["recipes"]}
    index = {n: {k:sum(f["index"][n][k] for f in folds.values()) for k in next(iter(folds.values()))["index"][n]}
             for n in protocol["recipes"]}
    result = {"protocol":protocol, "secondary":primary, "secondaryPassed":safe[primary], "questions":len(ids),
              "folds":folds, "savings":space, "index":index, "validation":metrics(values,ids), "comparisons":contrasts,
              "withinQualityBound":safe, "embeddingCost":cost, "hashes":hashes, "rerankedLossDiagnostics":evidence,
              "reviewedDecisions":original["reviewed_decisions"](directory.parent,protocol),
              "secondaryVersusMatched":{n:{m:compare(values[f"windows/{n}/{m}"],values[f"windows/{primary}/{m}"],ids)
                                         for m in original["MODES"]} for n in protocol["recipes"] if n!="unpruned"},
              "reportSHA256":sha(Path(__file__))}
    dest = HERE / "results/2026-12-02-sentence-deletion-higher-removal.json"
    dest.write_text(json.dumps(result,allow_nan=False,indent=2)+"\n",encoding="utf8")
    print("Saved",dest,"secondary",primary,"passed",safe[primary],flush=True)
    for n in protocol["recipes"]:
        print(n,round(100*space[n]["fraction"],3),
              [round(100*result["validation"][f"windows/{n}/{m}"]["macro"][i],3) for m in original["MODES"] for i in (0,1)])


if __name__ == "__main__":
    directory = Path(sys.argv[1]).resolve()
    if len(sys.argv) == 3 and sys.argv[2] == "select":
        select_exploratory(directory)
    elif len(sys.argv) == 3 and sys.argv[2] == "extra":
        higher_removal(directory)
    else:
        main(directory)
