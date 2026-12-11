"""Freeze pruning cutoffs on development and evaluate the paired retrieval results."""
import json
import runpy
import sys
from pathlib import Path

import numpy as np

HERE = Path(__file__).resolve().parent
LIB = runpy.run_path(str(HERE / "window-baseline-report.py"))
read, zipped, sha, grade, metrics, compare = [LIB[k] for k in ("read", "zipped", "sha", "grade", "metrics", "compare")]
MODES = ("dense", "default")


def load(directory, fold, phase, manifest):
    path = directory / f"results-{fold}-{phase}.json.gz"
    result = zipped(path)
    assert result["stamp"] == manifest["stamp"]
    geometry = directory / f"geometry-{fold}-{phase}.json.gz"
    assert sha(geometry) == result["geometrySHA256"]
    values, identities = grade(result)
    return result["recipes"], values, identities, zipped(geometry)


def savings(geometry):
    out = {}
    for name in geometry[0]["retention"]:
        rows = [row for doc in geometry for row in doc["retention"][name]]
        eligible = [row for row in rows if not row["reason"]]
        capacity = sum(r["available"] for r in eligible)
        freed = sum(r["original"]-r["after"] for r in eligible)
        changed = [r for r in eligible if r["removed"]]
        assert all(r["original"] == r["after"] and not r["removed"] for r in rows if r["reason"])
        out[name] = {
            "windows":len(rows), "eligible":len(eligible), "changed":len(changed),
            "keepAll":len(eligible)-len(changed), "dropAll":sum(r["units"]==r["removed"] for r in changed),
            "removedUnits":sum(r["removed"] for r in eligible), "availableWordPieces":capacity, "freed":freed,
            "fraction":freed/capacity if capacity else 0,
            "eligibleFraction":freed/sum(r["original"] for r in eligible) if eligible else 0,
            "allWindowFraction":freed/sum(r["original"] for r in rows),
            "removedUnitWordPieces":sum(r["removedPieces"] for r in eligible)}
    return out


def quality(rates, name, spec):
    deltas = [rates[f"windows/{name}/{mode}"]["macro"][i] - rates[f"windows/unpruned/{mode}"]["macro"][i]
              for mode in MODES for i in (0,1)]
    violation = max(0, -min(deltas)-spec["selection"]["margin"])
    return {"deltas":deltas,"violation":violation,"withinMargin":violation<1e-12}


def choose(recipes, rates, space, spec):
    quality_checks = {n:quality(rates,n,spec) for n in recipes}
    order = spec["selection"]["priority"]
    nominees = {}
    for family in order:
        names = [n for n,r in recipes.items() if r["method"]==family and space[n]["freed"]>0]
        if not names:  # Report an inert family without promoting it.
            names = [n for n,r in recipes.items() if r["method"]==family]
        nominees[family] = min(names,key=lambda n:(quality_checks[n]["violation"],-space[n]["freed"],recipes[n]["level"]))
    candidates = [n for family,n in nominees.items() if family != "length"]
    violation = min(quality_checks[n]["violation"] for n in candidates)
    feasible = [n for n in candidates if quality_checks[n]["violation"]<=violation+1e-12]
    most = max(space[n]["fraction"] for n in feasible)
    nearby = [n for n in feasible if space[n]["fraction"] >= most-spec["selection"]["capacityTie"]]
    primary = min(nearby,key=lambda n:order.index(recipes[n]["method"]))
    level = recipes[primary]["level"]
    matched = {family:f"{family}-{level}" for family in order}
    return primary, nominees, matched, quality_checks


def development(directory, manifest):
    recipes, values, space, hashes = {}, {}, {}, {}
    ids = None
    for phase in ("simple","effects"):
        part, scores, questions, geometry = load(directory, "development", phase, manifest)
        assert ids is None or ids==questions
        ids = questions
        for key in scores.keys() & values.keys():
            assert np.array_equal(scores[key],values[key])
        space.update(savings(geometry))
        recipes.update(part)
        values.update(scores)
        hashes[phase] = sha(directory / f"results-development-{phase}.json.gz")
    rates = metrics(values,ids)
    primary, nominees, matched, checks = choose(recipes,rates,space,manifest["spec"])
    names = dict.fromkeys(["unpruned",primary,*nominees.values(),*matched.values()])
    return {"stamp":manifest["stamp"], "developmentSHA256":hashes, "questions":len(ids), "primary":primary,
            "nominees":nominees, "matched":matched, "recipes":{n:recipes[n] for n in names},
            "allRecipes":recipes, "rates":rates, "savings":space, "quality":checks}


def freeze(path, value):
    if path.exists():
        assert read(path)==value, f"Frozen file changed: {path}"
    else:
        path.write_text(json.dumps(value,allow_nan=False,indent=2)+"\n",encoding="utf8")


def reviewed_decisions(directory, selection):
    """Replay frozen decisions on the previously labelled keep-all windows."""
    review_path = HERE / "results/2026-12-02-redundant-attention.json"
    cases = read(review_path)["cases"]
    labels = {(case["source"], case["coreIndex"]): case for case in cases}
    seen = set()
    counts = {}
    for fold in ("confirmation", "fresh", "holdout", "replication"):
        for window in zipped(directory / f"features-{fold}.json.gz")["rows"]:
            key = window["source"], window["coreIndex"]
            if key not in labels:
                continue
            assert key not in seen
            seen.add(key)
            case = labels[key]
            group = counts.setdefault(case["selection"], {})
            for name, rule in selection["recipes"].items():
                totals = group.setdefault(name, {"flagged": 0, "other": 0, "flaggedRemoved": 0, "otherRemoved": 0})
                for unit, label in zip(window["units"], case["units"], strict=True):
                    assert unit["key"] == label["key"]
                    category = "flagged" if label["reviewedForRemoval"] else "other"
                    totals[category] += 1
                    if rule["method"] != "keep" and unit[rule["method"]] < rule["threshold"]:
                        totals[category + "Removed"] += 1
    assert seen == set(labels)
    return {"reviewSHA256": sha(review_path), "windowsByGroup": {
        group: sum(case["selection"] == group for case in cases) for group in counts
    }, "decisions": counts}


def removal_by_side(directory, selection):
    """Count removable and deleted pieces on each side of the protected core."""
    available = {"before": 0, "after": 0}
    removed = {family: available.copy() for family in selection["matched"]}
    for fold in ("confirmation", "fresh", "holdout", "replication"):
        inputs = zipped(directory / f"inputs-{fold}.json.gz")["rows"]
        features = zipped(directory / f"features-{fold}.json.gz")["rows"]
        for window, scores in zip(inputs, features, strict=True):
            assert window["inputHash"] == scores["inputHash"]
            for candidate, unit in zip(window["candidates"], scores["units"], strict=True):
                assert candidate["key"] == unit["key"]
                if candidate["end"] <= window["coreStart"]:
                    side = "before"
                else:
                    assert candidate["start"] >= window["coreEnd"]
                    side = "after"
                available[side] += unit["length"]
                for family, name in selection["matched"].items():
                    if unit[family] < selection["recipes"][name]["threshold"]:
                        removed[family][side] += unit["length"]
    return {"availableWordPieces": available, "removedWordPieces": removed}


def report(directory,manifest,selection):
    ids, all_views, parts, artifacts = [], [], {}, {}
    all_cost = {"apiInputs":0,"apiInputTokens":0,"apiRequests":0}
    per_fold = {}
    for fold in manifest["spec"]["folds"]:
        stages = ("simple","effects") if fold=="development" else ("final",)
        for phase in stages:
            for prefix in ("results","geometry"):
                name=f"{prefix}-{fold}-{phase}.json.gz"; artifacts[name]=sha(directory/name)
            stage = read(directory/f"embeddings-{fold}-{phase}.json")["stats"]
            for k in all_cost: all_cost[k]+=stage[k]
        if fold=="development": continue
        recipes, values, questions, geometry = load(directory,fold,"final",manifest)
        assert recipes==selection["recipes"]
        ids+=questions
        all_views+=geometry
        per_fold[fold]={"questions":len(questions),"savings":savings(geometry),"metrics":metrics(values,questions)}
        for k,rows in values.items(): parts.setdefault(k,[]).append(rows)
    audit=read(directory/"drift-audit.json")
    assert audit["passed"]
    for k in all_cost: all_cost[k]+=audit["stats"][k]
    values={k:np.concatenate(rows) for k,rows in parts.items()}
    rates=metrics(values,ids); vol=savings(all_views)
    names=list(selection["recipes"])
    contrasts={n:{f"{composition}/{mode}":compare(values[f"{composition}/unpruned/{mode}"],values[f"{composition}/{n}/{mode}"],ids)
                  for composition in ("windows","combined") for mode in MODES} for n in names}
    primary=selection["primary"]; length=selection["nominees"]["length"]; margin=manifest["spec"]["selection"]["margin"]
    safe={n:bool(vol[n]["freed"]>0 and all(contrasts[n]["windows/"+mode]["paired95CI"][i][0]>-margin
               for mode in MODES for i in (0,1))) for n in names}
    passed=bool(selection["quality"][primary]["withinMargin"] and safe[primary])
    prefer_length=bool(safe[length] and selection["quality"][length]["withinMargin"] and
                       vol[length]["fraction"]>=vol[primary]["fraction"]-manifest["spec"]["selection"]["capacityTie"])
    matched={m:{mode:compare(values[f"windows/{arm}/{mode}"],values[f"windows/{primary}/{mode}"],ids)
                for mode in MODES} for m,arm in selection["matched"].items()}
    result={"manifest":manifest,"selection":selection,"questions":len(ids),"folds":per_fold,"validation":rates,"savings":vol,
            "comparisons":contrasts,"primaryVersusMatched":matched,"withinQualityBound":safe,"primaryPassed":passed,
            "preferLength":prefer_length, "embeddingCost":all_cost,"audit":audit,"hashes":artifacts,
            "scoreInputs":{f:sha(directory/f"inputs-{f}.json.gz") for f in manifest["spec"]["folds"]},
            "features":{f:sha(directory/f"features-{f}.json.gz") for f in manifest["spec"]["folds"]},
            "reviewedDecisions":reviewed_decisions(directory,selection),
            "matchedRemovalBySide":removal_by_side(directory,selection),
            "reportSHA256":sha(Path(__file__)),"graderSHA256":sha(HERE/"structural-merge-budget.py")}
    dest=HERE/"results/2026-12-02-sentence-deletion.json"
    dest.write_text(json.dumps(result,allow_nan=False,indent=2)+"\n",encoding="utf8")
    print("Saved",dest,"primary",primary,"passed",passed,"prefer length",prefer_length)
    for n in names:
        print(n,"freed %.3f%%"%(100*vol[n]["fraction"]),[round(rates[f"windows/{n}/{m}"]["macro"][i]*100,3) for m in MODES for i in (0,1)],"within bound",safe[n])


if __name__=="__main__":
    action, location = sys.argv[1:]; directory=Path(location).resolve(); manifest=read(directory/"manifest.json")
    if action=="select":
        selected=development(directory,manifest)
        freeze(directory/"selection.json",selected)
        print("Frozen pruning nominees",selected["nominees"],"primary",selected["primary"],flush=True)
    elif action=="report":
        selected=read(directory/"selection.json")
        assert selected==development(directory,manifest)
        report(directory,manifest,selected)
    else: raise SystemExit("Use select or report")
