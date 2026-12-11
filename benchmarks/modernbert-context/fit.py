"""Fit a query-independent head on development evidence, with source-wise cross-fitting."""
import argparse
import hashlib
import io
import json
import os
import time
from pathlib import Path

from files import RUN, SPEC, STUDY_ID, put, read, sha, write_json

os.environ["OPENBLAS_NUM_THREADS"] = "1"
os.environ["OMP_NUM_THREADS"] = "1"
import numpy as np


def wait(path, enabled):
    while enabled and not path.is_file():
        time.sleep(3)
    return read(path)


def example(fold, i, labels=False):
    root = RUN / fold
    path = root / "features" / f"{i:03}.npz"
    geometry = root / "geometry" / f"{i:03}.json.gz"
    with np.load(path) as z:
        assert z["geometry"].item() == sha(geometry)
        features = z["features"].copy()
        raw = np.sqrt(features[:, 0] * features[:, 1])
        features[:,:2] = np.log(np.maximum(features[:,:2], 1e-9))
        x = np.column_stack([z["vectors"].astype(np.float32), features])
        members = z["memberships"].copy()
        gaps = json.loads(z["fallback"].item())
    d = read(geometry)
    y = np.array([d["anchors"][a]["units"][u]["evidence"] for a,u in members], dtype=float) if labels else None
    return {"x":x, "y":y, "raw":raw, "members":members, "fallback":gaps,
            "source":d["source"], "domain":d["domain"], "lengths":[len(a["units"]) for a in d["anchors"]],
            "hash":sha(path)}


def probabilities(logits):
    return 1/(1+np.exp(-np.clip(logits,-40,40)))


def fit(rows):
    data = [r for r in rows if len(r["x"])]
    x = np.vstack([r["x"] for r in data]).astype(np.float64)
    y = np.concatenate([r["y"] for r in data])
    weights = np.concatenate([np.full(len(r["y"]),1/len(r["y"])) for r in data])
    for value in (0,1):
        mask = y==value
        assert mask.any()
        weights[mask] *= .5/weights[mask].sum()
    mean = weights@x
    scale = np.maximum(np.sqrt(weights@((x-mean)**2)), .01)
    scale[:768] *= np.sqrt(768)
    x = np.clip((x-mean)/scale, -8, 8)
    x = np.column_stack([x,np.ones(len(x))])
    coef = np.zeros(x.shape[1])
    penalty = .02
    def loss(w):
        z=x@w
        return weights@(np.logaddexp(0,z)-y*z) + .5*penalty*(w[:-1]@w[:-1])
    current, step = loss(coef), 1.
    for iteration in range(150):
        grad = x.T@(weights*(probabilities(x@coef)-y))
        grad[:-1] += penalty*coef[:-1]
        g2 = grad@grad
        if g2 < 1e-10:
            break
        while True:
            candidate=coef-step*grad
            new=loss(candidate)
            if new <= current-.05*step*g2:
                break
            step *= .5
            if step < 1e-10:
                raise RuntimeError("Logistic optimization failed")
        coef,current,step=candidate,new,min(16.,step*1.3)
    return {"mean":mean,"scale":scale,"coef":coef}


def predict(model, row):
    z=np.clip((row["x"]-model["mean"])/model["scale"],-8,8)
    return probabilities(z@model["coef"][:-1]+model["coef"][-1])


def publish(fold, i, row, prediction, model_hash):
    out=[[] for _ in row["lengths"]]
    for (a,u), raw, prob in zip(row["members"],row["raw"],prediction,strict=True):
        assert len(out[a])==u
        out[a].append([float(raw),float(prob)])
    for j,amount in enumerate(row["lengths"]):
        assert len(out[j])==amount or str(j) in row["fallback"]
    payload={"studyId":STUDY_ID,"source":row["source"],"model":model_hash,"features":row["hash"],
             "scores":out,"fallback":row["fallback"]}
    write_json(RUN/fold/"scores"/f"{i:03}.json",payload)


def train(waiting):
    root=RUN/"development"
    wait(root/"features-complete.json",waiting)
    manifest=read(root/"manifest.json")
    rows=[example("development",i,True) for i in range(len(manifest["sources"]))]
    parts={}
    for domain in sorted({r["domain"] for r in rows}):
        names=sorted((r["source"] for r in rows if r["domain"]==domain),
                     key=lambda n:hashlib.sha256(("ModernBERT OOF "+n).encode()).digest())
        parts.update({n:i%4 for i,n in enumerate(names)})
    for part in range(4):
        model=fit([r for r in rows if parts[r["source"]]!=part])
        for i,row in enumerate(rows):
            if parts[row["source"]]==part:
                publish("development",i,row,predict(model,row),f"out-of-fold-{part}")
    model=fit(rows)
    buf=io.BytesIO()
    np.savez(buf,**model)
    target=RUN/"head.npz"
    put(target,buf.getvalue())
    write_json(RUN/"head.json",{"hash":sha(target),"sourceFolds":parts,"pipeline":sha(Path(__file__)),
        "developmentSources":len(rows),"examples":sum(len(r["x"]) for r in rows),
        "positives":int(sum(r["y"].sum() for r in rows))})
    write_json(root/"scores-complete.json",{"studyId":STUDY_ID,"sources":len(rows),"crossFitted":True})
    print("Fitted four source-held-out heads and the final development head",read(RUN/"head.json")["examples"],flush=True)


def apply(fold,waiting):
    meta=wait(RUN/"head.json",waiting)
    assert sha(RUN/"head.npz")==meta["hash"] and sha(Path(__file__))==meta["pipeline"]
    with np.load(RUN/"head.npz") as m:
        model=dict(m)
    root=RUN/fold
    manifest=wait(root/"manifest.json",waiting)
    for i,source in enumerate(manifest["sources"]):
        features=root/"features"/f"{i:03}.npz"
        while waiting and not features.is_file():
            time.sleep(3)
        row=example(fold,i)
        assert row["source"]==source
        publish(fold,i,row,predict(model,row),meta["hash"])
    write_json(root/"scores-complete.json",{"studyId":STUDY_ID,"sources":len(manifest["sources"]),"model":meta["hash"]})
    print("Scored",fold,len(manifest["sources"]),"sources",flush=True)


if __name__=="__main__":
    parser=argparse.ArgumentParser()
    parser.add_argument("actions",nargs="+")
    parser.add_argument("--wait",action="store_true")
    args=parser.parse_args()
    for action in args.actions:
        if action=="train":
            train(args.wait)
        else:
            assert action!="development"
            apply(action,args.wait)
