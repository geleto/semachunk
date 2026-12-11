"""Compare fixed physical-deletion thresholds with the unpruned semantic windows."""
import json
import runpy
import sys
from itertools import combinations
from pathlib import Path

HERE = Path(__file__).resolve().parent
prior = runpy.run_path(str(HERE / "sentence-deletion-anchors-report.py"))
np = prior["np"]
read, zipped, sha, grade, metrics, compare, index_geometry = [
    prior[name] for name in ("read", "zipped", "sha", "grade", "metrics", "compare", "index_geometry")
]
MODES = ("dense", "default")


def capacity(geometry, rules):
    result = {}
    for name in rules:
        rows = [source["stats"][name] for source in geometry]
        total = {key: sum(r[key] for r in rows) for key in rows[0]}
        assert total["keepAll"] + total["partial"] + total["dropAll"] == total["eligible"]
        total["fraction"] = total["freed"] / total["available"]
        total["allAnchorFraction"] = total["freed"] / total["original"]
        result[name] = total
    return result


def summarize(values, identities, geometry, rules):
    contrasts = {}
    for name in rules:
        contrasts[name] = {}
        for composition in ("windows", "combined"):
            for mode in MODES:
                group = composition + "/" + mode
                contrasts[name][group] = compare(values[f"{composition}/unpruned/{mode}"],
                                                 values[f"{composition}/{name}/{mode}"], identities)
    return {"questions":len(identities), "rates":metrics(values, identities), "space":capacity(geometry, rules),
            "versusUnpruned":contrasts}


def final_layer_agreement(anchor_directory, folds):
    counts = {m:{"agree":0, "disagree":0, "tie":0} for m in ("mask", "delete")}
    windows = 0
    for fold in folds:
        for path in (anchor_directory / f"extra-features-{fold}.json.gz", anchor_directory.parent / f"features-{fold}.json.gz"):
            for window in zipped(path)["rows"]:
                units = window["units"]
                if len(units) > 1:
                    windows += 1
                for a,b in combinations(units, 2):
                    updated = a["update"] - b["update"]
                    for method, total in counts.items():
                        full = a[method] - b[method]
                        if updated == 0 or full == 0:
                            total["tie"] += 1
                        elif (updated > 0) == (full > 0):
                            total["agree"] += 1
                        else:
                            total["disagree"] += 1
    return {"windowsWithPairs":windows, "withinWindowPairs":counts}


def main(directory):
    manifest = read(directory / "manifest.json")
    protocol, rules = manifest["protocol"], manifest["rules"]
    previous = read(HERE / "results/2026-12-02-sentence-deletion-all-anchors.json")
    assert manifest["stamp"]["parent"] == previous["manifest"]["stamp"]
    folds = previous["manifest"]["spec"]["folds"]
    parent_data = HERE / ".cache/attention-refine" / previous["manifest"]["spec"]["parent"]
    base_key = next(name for name,rule in rules.items() if rule.get("threshold") == protocol["controlThreshold"])
    parts, identities, geometry, reports, artifacts = {}, [], [], {}, {}
    embedding_cost = {"apiInputs":0, "apiInputTokens":0, "apiRequests":0}
    for fold in folds:
        path = directory / f"results-{fold}.json.gz"
        raw = zipped(path)
        assert raw["stamp"] == manifest["stamp"] and raw["rules"] == rules and raw["fold"] == fold
        stage = "effects" if fold == "development" else "final"
        assert raw["previousSHA256"] == sha(directory.parent / f"results-{fold}-{stage}.json.gz")
        values, questions = grade(raw)
        rates = metrics(values, questions)
        index = index_geometry(raw, read(parent_data / f"data-{fold}.json"))
        if fold == "development":
            reference = previous["development"]["rates"]
        else:
            reference = previous["folds"][fold]["metrics"]
        for composition in ("windows", "combined"):
            for mode in MODES:
                for name, old in [("unpruned", "unpruned"), (base_key, "delete-1")]:
                    assert rates[f"{composition}/{name}/{mode}"] == reference[f"{composition}/{old}/{mode}"]
        reports[fold] = {"questions":len(questions), "rates":rates, "index":index, "space":capacity(raw["geometry"], rules)}
        if fold == "development":
            development = summarize(values, questions, raw["geometry"], rules)
        else:
            identities.extend(questions)
            geometry.extend(raw["geometry"])
            for name, rows in values.items():
                parts.setdefault(name, []).append(rows)
        for k in embedding_cost:
            embedding_cost[k] += raw["embedding"]["stats"][k]
        artifacts[fold] = sha(path)
    values = {k:np.concatenate(v) for k,v in parts.items()}
    validation = summarize(values, identities, geometry, rules)
    assert validation["questions"] == previous["questions"]
    for name, old in [("unpruned", "unpruned"), (base_key, "delete-1")]:
        assert validation["space"][name]["freed"] == previous["savings"][old]["freed"]
        for mode in MODES:
            assert validation["versusUnpruned"][name]["windows/"+mode] == previous["comparisons"][old]["windows/"+mode]
    checks, ordered_pass, largest = {}, True, base_key
    for name,rule in rules.items():
        if name == "unpruned":
            continue
        dev = development["versusUnpruned"][name]
        val = validation["versusUnpruned"][name]
        dev_pass = all(dev["windows/"+m]["delta"][i] >= -protocol["margin"] for m in MODES for i in (0,1))
        val_pass = all(val["windows/"+m]["paired95CI"][i][0] > -protocol["margin"] for m in MODES for i in (0,1))
        has_extra_space = validation["space"][name]["freed"] > validation["space"][base_key]["freed"]
        if name == base_key:
            assert dev_pass and val_pass
        else:
            ordered_pass = ordered_pass and dev_pass and val_pass and has_extra_space
            if ordered_pass:
                largest = name
        checks[name] = {"threshold":rule["threshold"], "developmentPass":dev_pass, "validationPass":val_pass,
                        "moreSpace":has_extra_space, "passedInOrder":ordered_pass}
    index = {n:{k:sum(reports[f]["index"][n][k] for f in folds[1:]) for k in reports[folds[1]]["index"][n]} for n in rules}
    result = {"manifest":manifest, "development":development, "validation":validation, "folds":reports,
              "validationIndex":index, "checks":checks, "largestSupported":largest, "increased":largest != base_key,
              "finalLayerAgreement":final_layer_agreement(directory.parent, folds[1:]),
              "embeddingCost":embedding_cost, "runHashes":artifacts, "reportSHA256":sha(Path(__file__))}
    output = HERE / "results/2026-12-02-physical-deletion-thresholds.json"
    output.write_text(json.dumps(result, allow_nan=False, indent=2)+"\n", encoding="utf8")
    print("Saved",output,"largest supported threshold",largest,flush=True)
    for n in rules:
        s = validation["space"][n]
        print(n, f"{s['fraction']*100:.2f}% freed",
              [round(100*validation["rates"][f"windows/{n}/{m}"]["macro"][i],3) for m in MODES for i in (0,1)],
              checks.get(n,{}).get("passedInOrder"))


if __name__ == "__main__":
    main(Path(sys.argv[1]).resolve())
