"""Grade exact visible evidence, with and without a whole-passage token budget."""
import argparse
import collections
import hashlib
import json
import os
import runpy
import sys
import time
from pathlib import Path

from files import BENCH, ROOT, RUN, SPEC, STUDY_ID, read, sha, write_json

os.environ["OPENBLAS_NUM_THREADS"] = "1"
import numpy as np

BASE = runpy.run_path(str(BENCH / "structural-merge-budget.py"))
EV, macro, interval = BASE["EV"], BASE["macro"], BASE["interval"]
FIELDS = ["complete1","complete5","evidenceF1","firstTokens","fiveTokens","budgetComplete5","budgetTokens","budgetHits"]
MODES = ("dense","default")


def budget_rows(run, docs):
    values=BASE["grade"](run,docs)
    extra=collections.defaultdict(list)
    for q in run["questions"]:
        citations=[(q["source"],r) for r in q.get("references",[q.get("ranges")])]
        citations.extend((v["source"],v["ranges"]) for v in q.get("alternativeSources",[]))
        refs=[]
        for owner,ranges in citations:
            ordinal=docs[owner]["o"]
            ink=EV.union((ordinal[a],ordinal[b]) for a,b in ranges)
            refs.append((owner,ink,EV.size(ink)))
        for arm,hits in q["hits"].items():
            pieces=collections.defaultdict(list)
            cost=n=0
            for i in hits:
                v=run["views"][i]
                if cost+v["tokens"]>SPEC["evidenceBudget"]:
                    break
                cost+=v["tokens"]
                n+=1
                pieces[v["source"]].extend(v["ink"])
            coverage={s:EV.union(r) for s,r in pieces.items()}
            complete=any(EV.size(EV.intersect(coverage.get(owner,[]),ink))==size for owner,ink,size in refs)
            extra[arm].append([int(complete),cost,n])
    return {k:np.column_stack((rows,extra[k])) for k,rows in values.items()}


def load(fold,controls=False):
    root=RUN/fold
    path=root/("controls.json.gz" if controls else "results.json.gz")
    while not path.exists():
        time.sleep(3)
    raw=read(path)
    assert raw["studyId"]==STUDY_ID
    if fold=="external":
        docs={d["source"]["id"]:{"o":EV.ordinals(d["source"]["source"])} for d in read(root/"sources.json.gz")}
    else:
        docs=BASE["sources"](fold)
    scores={}
    ids=None
    for run in raw["runs"]:
        keys=[BASE["identity"](q) for q in run["questions"]]
        assert len(keys)==len(set(keys))
        if ids is not None:
            assert keys==ids
        ids=keys
        scores[run["composition"]]=budget_rows(run,docs)
    return ids,scores,raw["geometry"],raw["examples"],raw["embedding"]


def choose():
    ids,scores,_,_,_=load("development")
    rates={key:macro(rows,ids)[0] for key,rows in scores["windows"].items()}
    def objective(arm):
        mean=(rates[arm+"/dense"]+rates[arm+"/default"])/2
        return [mean[5],mean[0],-mean[4]]
    families={}
    for family in ("raw","learned"):
        ts=SPEC[family+"Thresholds"]
        t=max(ts,key=lambda v:objective(f"{family}-{v}"))
        families[family]={"threshold":t,"arm":f"{family}-{t}"}
    primary=max((families[f]["arm"] for f in ("raw","learned")), key=objective)
    out={"studyId":STUDY_ID,"families":families,"primary":primary,"n":len(ids),"fields":FIELDS,
         "development":{k:v.tolist() for k,v in rates.items()},"sourceResults":sha(RUN/"development/results.json.gz")}
    target=RUN/"selection.json"
    if target.exists():
        assert read(target)==out
    else:
        write_json(target,out)
    print("Frozen development choice",families,primary,flush=True)


def aggregate_geo(rows):
    output={}
    for row in rows:
        for arm,s in row["stats"].items():
            a=output.setdefault(arm,collections.Counter())
            a.update({k:v for k,v in s.items() if k!="reasons"})
            a.update({"fallback/"+k:v for k,v in s["reasons"].items()})
    return {k:dict(v) for k,v in output.items()}


def eligible_geometry(folds):
    core_tokens=count=short_wide=oversized=0
    for fold in folds:
        root=RUN/fold
        for file in sorted((root/"geometry").glob("*.json.gz")):
            data=read(file)
            scores=read(root/"scores"/(file.name[:3]+".json"))
            for j,a in enumerate(data["anchors"]):
                oversized+=a["coreTokens"]>SPEC["outputBudget"]
                if a["reason"] or str(j) in scores["fallback"]:
                    continue
                core_tokens+=a["coreTokens"]
                count+=1
                short_wide+=data["views"][a["views"][2]]["tokens"]<=SPEC["outputBudget"]
    return {"eligible":count,"eligibleCoreTokens":core_tokens,"eligibleWideAlreadyFits":short_wide,"coresOverOutputBudget":oversized}


def collect(folds,controls=False):
    keys=[]
    all_scores=collections.defaultdict(lambda:collections.defaultdict(list))
    geometry=[]
    cases=[]
    by_fold={}
    case_queries={}
    embedding=collections.Counter()
    for fold in folds:
        ids,scores,geo,ex,usage=load(fold,controls)
        by_fold[fold]={"questions":len(ids),"windows":{k:macro(v,ids)[0].tolist() for k,v in scores["windows"].items()}}
        for i,(_,_,qid) in enumerate(ids):
            if qid in ("story-of-prince-yamato-take/75","psf-2012/2"):
                case_queries[qid]={k:v[i].tolist() for k,v in scores["windows"].items()}
        keys.extend(ids)
        geometry.extend(geo)
        cases.extend(ex)
        embedding.update(usage)
        for composition,values in scores.items():
            for arm,v in values.items():
                all_scores[composition][arm].append(v)
    assert len(keys)==len(set(keys))
    names=sorted({s for _,s,_ in keys})
    data={"sources":len(names),"questions":len(keys),"geometry":aggregate_geo(geometry),
          "examples":cases,"caseQuestions":case_queries,"embeddings":dict(embedding),"folds":by_fold,"compositions":{}}
    for composition,values in all_scores.items():
        obs={k:np.vstack(v) for k,v in values.items()}
        means={}
        for k,v in obs.items():
            avg,by=macro(v,keys)
            means[k]={"macro":avg.tolist(),"domains":{d:a.tolist() for d,a in by.items()}}
        pairs={}
        candidates={k.split("/")[0] for k in obs}
        selected=RUN/"selection.json"
        families=read(selected)["families"] if selected.exists() else {}
        for cand in sorted(candidates):
            baselines=["plain512","plain768","plain1024"]
            if families and cand==families["learned"]["arm"] and families["raw"]["arm"] in candidates:
                baselines.append(families["raw"]["arm"])
            for ref in baselines:
                if ref==cand:
                    continue
                modes={}
                for mode in MODES:
                    d=obs[cand+"/"+mode]-obs[ref+"/"+mode]
                    modes[mode]={"delta":macro(d,keys)[0].tolist(),"ci95":interval(d,keys),
                        "gained":[int((d[:,i]>0).sum()) for i in (0,1,5)],
                        "lost":[int((d[:,i]<0).sum()) for i in (0,1,5)]}
                pairs[cand+" vs "+ref]=modes
        data["compositions"][composition]={"means":means,"pairs":pairs}
    return data


def verdict(summary,arm):
    s=summary["compositions"]["windows"]
    a=s["pairs"][arm+" vs plain512"]
    gain=any(a[m]["delta"][5]>=.01 and a[m]["ci95"][5][0]>0 and
             a[other]["ci95"][5][0]>-.005 for m,other in (MODES,MODES[::-1]))
    gain=bool(gain and all(a[m]["ci95"][0][0]>-.005 for m in MODES))
    def noninferior(n):
        b=s["pairs"][n+" vs plain1024"]
        return (all(b[m]["ci95"][j][0]>-.005 for m in MODES for j in (0,1)) and
                all(s["means"][n+"/"+m]["macro"][4]<=.8*s["means"]["plain1024/"+m]["macro"][4] for m in MODES))
    matched=noninferior(arm)
    return {"superiorTo512":gain,"matched1024WithSavings":matched,"ordinary512AlsoMatches1024":noninferior("plain512"),
            "successful":gain or (matched and not noninferior("plain512"))}


def performance(folds):
    sys.path.insert(0,str(ROOT/"python-deps"))
    from tokenizers import Tokenizer
    tokenizer=Tokenizer.from_file(str(ROOT/"model"/SPEC["revision"]/"tokenizer.json"))
    tokenizer.no_truncation()
    tokenizer.no_padding()
    passes=positions=0
    forward=0.
    per={}
    lengths=[]
    for fold in folds:
        fwd=0.
        n=t=0
        for path in sorted((RUN/fold/"features").glob("*.npz")):
            with np.load(path) as z:
                n+=int(z["passes"]);t+=int(z["modelTokens"]);fwd+=float(z["forwardSeconds"])
            geo=read(RUN/fold/"geometry"/(path.stem+".json.gz"))
            candidates={a["views"][2] for a in geo["anchors"] if not a["reason"]}
            for idx in candidates:
                length=len(tokenizer.encode(geo["views"][idx]["text"]).ids)
                if length<=8192:
                    lengths.append(length)
        per[fold]={"inputs":n,"positions":t,"inferenceSeconds":fwd}
        passes+=n;positions+=t;forward+=fwd
    assert len(lengths)==passes and sum(lengths)==positions
    perf={"inputs":passes,"positions":positions,"inferenceSeconds":forward,"folds":per,
          "nativeLengths":{"min":min(lengths),"median":float(np.median(lengths)),
                           "p95":float(np.quantile(lengths,.95)),"max":max(lengths)}}
    mem=RUN/"cpu-memory.json"
    if mem.exists():
        perf["historicalWorker"]=read(mem)
    return perf


def report(include_external):
    s=read(RUN/"selection.json")
    old=SPEC["folds"][1:]
    data={"studyId":STUDY_ID,"fields":FIELDS,"selection":s,"development":collect(["development"]),
          "historical":collect(old),"model":performance(SPEC["folds"]+(["external"] if include_external else []))}
    data["model"]["graph"]=read(ROOT/"model"/SPEC["revision"]/"setup.json")
    data["model"]["runtime"]=read(RUN/"development/features-complete.json")
    data["model"]["numpy"]=np.__version__
    data["model"]["head"]=read(RUN/"head.json")
    data["decision"]=verdict(data["historical"],s["primary"])
    data["development"].update(eligible_geometry(["development"]))
    data["historical"].update(eligible_geometry(old))
    if include_external:
        data["external"]=collect(["external"])
        data["external"].update(eligible_geometry(["external"]))
    bodies={}
    ids=set()
    counts={}
    for fold in SPEC["folds"]+(["external"] if include_external else []):
        if fold=="external":
            docs={r["source"]["id"]:{"hash":hashlib.sha256(r["source"]["source"].encode()).hexdigest()}
                  for r in read(RUN/fold/"sources.json.gz")}
        else:
            docs=BASE["sources"](fold)
        counts[fold]=len(docs)
        assert ids.isdisjoint(docs)
        ids.update(docs)
        for d in docs.values():
            assert bodies.setdefault(d["hash"],fold)==fold
    data["corpus"]={"sources":counts,"sourceIds":len(ids),"uniqueBodies":len(bodies)}
    metered=collections.Counter()
    usage=[read(f)["stats"] for f in RUN.glob("embeddings-*.json")
           if include_external or not f.name.startswith("embeddings-external-")]
    if include_external:
        usage.extend(read(f) for f in (RUN/"external/usage").glob("*.json.gz"))
    for u in usage:
        metered.update({k:u[k] for k in ("apiRequests","apiInputs","apiInputTokens")})
    data["newEmbeddingUsage"]=dict(metered)
    target=RUN/("summary.json" if include_external else "historical-summary.json")
    write_json(target,data)
    print("Saved",target, data["decision"],flush=True)


if __name__=="__main__":
    p=argparse.ArgumentParser()
    p.add_argument("action", choices=("select","report","historical","controls"))
    p.add_argument("folds",nargs="*")
    args=p.parse_args()
    if args.action=="select":
        choose()
    elif args.action=="controls":
        d=collect(args.folds,True)
        write_json(RUN/("controls-"+"-".join(args.folds)+".json"),d)
    else:
        report(args.action=="report")
