"""Publish the completed experiment with its decision and paired uncertainty."""
from files import BENCH, RUN, SPEC, read, write_json

data=read(RUN/"summary.json")
selection=data["selection"]
primary=selection["primary"]
arms=["plain512","plain768","plain1024"]+[selection["families"][f]["arm"] for f in ("raw","learned")]
names={"plain512":"Unpruned 512","plain768":"Unpruned 768","plain1024":"Unpruned 1,024",
       **{selection["families"][k]["arm"]:v for k,v in (("raw","Two-way attention"),("learned","Trained sentence score"))}}
lines=[]


def table(header,rows):
    lines.append("| "+" | ".join(header)+" |")
    lines.append("|"+"|".join("---" for _ in header)+"|")
    lines.extend("| "+" | ".join(map(str,row))+" |" for row in rows)
    lines.append("")


def pct(value):
    return f"{100*value:.2f}%"


def result_table(split,composition="windows"):
    means=data[split]["compositions"][composition]["means"]
    rows=[]
    for arm in arms:
        d,r=[means[arm+"/"+m]["macro"] for m in ("dense","default")]
        rows.append([names[arm],pct(d[0]),pct(d[1]),pct(d[5]),pct(r[0]),pct(r[1]),pct(r[5]),f"{r[4]:,.0f}"])
    table(["Window","Dense @1","Dense @5","Dense @5 within 2,048","Reranked @1","Reranked @5",
           "Reranked @5 within 2,048","Reranked top-five tokens"],rows)


def delta(s,i):
    lo,hi=s["ci95"][i]
    return f"{100*s['delta'][i]:+.2f} [{100*lo:+.2f}, {100*hi:+.2f}]"


old=data["historical"]
decision=data["decision"]
lines+=["# Selecting a 512-token chunk context window with 8-bit ModernBERT-base","",
        "The experiment ran on 2026-12-02 and 2026-12-03. The encoder read each scorable wider window once per source. An absolute sentence threshold could retain all, some or none of the context. Eligible sentences then competed for space alongside the protected semantic core. Each semantic retrieval key embedded exactly the text returned for that hit.","",
        f"Development selected the **{('trained sentence scorer' if primary.startswith('learned-') else 'two-way attention scorer')}** at a cutoff of **{float(primary.split('-')[-1]):.2f}**. "+
        ("It passed the predeclared retrieval criterion." if decision["successful"] else "It missed the predeclared retrieval criterion."),"",
        "Success required either a budgeted top-five gain of at least one percentage point over ordinary 512 in one ranking mode, with a positive paired lower bound and the other budgeted and both first-hit lower bounds above −0.5 points, or first-hit and top-five lower bounds above −0.5 points against ordinary 1,024 in both modes while returning at least 20% fewer top-five tokens.","",
        "## Four historical validation folds","",
        f"The results cover {old['questions']:,} questions. The scores weight domains equally. Complete @1 and @5 require every cited non-whitespace character of at least one accepted evidence set. The 2,048-token comparison takes consecutive whole hits from the top five, stopping before the first hit that exceeds the remaining budget.",""]
result_table("historical")
main=old["compositions"]["windows"]["means"]
if not decision["successful"]:
    base=main["plain512/default"]["macro"]
    big=main["plain1024/default"]["macro"]
    choice=main[primary+"/default"]["macro"]
    lines+=[f"Keep ordinary 512 under the shared retrieval budget. The selected method returned {100*(1-choice[4]/base[4]):.1f}% fewer reranked top-five tokens than ordinary 512, and its budgeted evidence coverage fell by {100*(base[5]-choice[5]):.2f} points. For a caller reading one result, ordinary 1,024 raised reranked first-hit coverage by {100*(big[0]-base[0]):.2f} points. Its unrestricted top-five gain was {100*(big[1]-base[1]):.2f} points.",""]
lines+=["Across development and all four validation folds, the ordinary 512 control reproduced the earlier hits, text and source spans in rank order under dense and reranked search, both with and without the structural candidates. Every score agreed to within 1e-10.",""]
lines+=["Paired changes for the development-selected method are in percentage points. Brackets give 95% intervals from 2,000 source-cluster bootstrap draws within domains. Gain and loss counts are unweighted numbers of questions.",""]
rows=[]
for base in ("plain512","plain1024"):
    for mode in ("dense","default"):
        s=old["compositions"]["windows"]["pairs"][primary+" vs "+base][mode]
        rows.append([names[base],mode,delta(s,0),delta(s,1),delta(s,5),f"{s['gained'][2]} / {s['lost'][2]}"])
table(["Compared with","Ranking","First hit","Top five","Top five within 2,048","Budgeted gains / losses"],rows)
lines+=["### With the structural companion","",
        "These runs add the same structural candidates to each index. Their search, lexical reranking and source citations follow the existing benchmark.",""]
result_table("historical","combined")
lines+=["## Sentence decisions","",
        f"The four folds contain {old['geometry']['plain512']['anchors']:,} semantic anchors. The selector could score removable context at {old['eligible']:,}. At {old['eligibleWideAlreadyFits']:,} of these the wider text already fit within 512 tokens. The reader preserved {old['coresOverOutputBudget']:,} indivisible cores that themselves exceeded 512 tokens.",""]
g=old["geometry"][primary]
lines+=[f"The ordinary 512 window served as a fallback at {g.get('fallback/unscored-unit',0)} anchors with an unscorable unit and {g.get('fallback/uncovered-text',0)} where parser units left text uncovered. Another {g.get('fallback/no-context',0):,} anchors had no removable context, and {g.get('fallback/core-full',0):,} cores filled or exceeded the output budget.",""]
rows=[]
for arm in arms[3:]:
    g=old["geometry"][arm]
    available=g["eligibleWide"]-old["eligibleCoreTokens"]
    rows.append([names[arm],g["keepAll"],g["partial"],g["dropAll"],pct((g["eligibleWide"]-g["eligibleTokens"])/available),
        pct((g["candidates"]-g["admitted"])/g["candidates"]),pct((g["admitted"]-g["kept"])/g["candidates"]),
        f"{g['outsideSmall']:,} ({pct(g['outsideSmall']/g['eligible'])})"])
table(["Selector","Kept all","Kept some","Kept none","Removable tokens freed","Units below threshold",
       "Units rejected for space","Anchors retaining text beyond ordinary 512"],rows)
lines+=["Removable tokens are the exact candidate-window token count minus the protected core token count. Removal is measured after rendering the selected text. Unit rejection rates use all scorable context units as their denominator. All contexts in this table used the same family-specific threshold.",""]
indexrows=old["geometry"]
lines+=[f"Deduplication by source spans produced {indexrows['plain512']['windows']:,} ordinary 512-token windows, {indexrows['plain1024']['windows']:,} ordinary 1,024-token windows and {indexrows[primary]['windows']:,} windows for the chosen selector. These averaged {indexrows['plain512']['indexTokens']/indexrows['plain512']['windows']:.0f}, {indexrows['plain1024']['indexTokens']/indexrows['plain1024']['windows']:.0f} and {indexrows[primary]['indexTokens']/indexrows[primary]['windows']:.0f} tokens, respectively.",""]

cases=read(RUN/"case-decisions.json")
data["caseDecisions"]=cases
lines+=["### Decisions at previously examined anchors","",
        "Two separate resolutions at anchor 26 end with the same vote. The source offsets in the data file distinguish the occurrences. These examples describe individual indexing decisions.",""]
rows=[]
for case in cases:
    text=case["text"].strip()
    if len(text)>108:
        text=text[:105].rsplit(" ",1)[0]+"…"
    rows.append([case["source"]+" #"+str(case["anchor"]),text.replace("|","\\|"),"yes" if case["outside512"] else "no",
        *[f"{case['families'][f]['decision']} ({case['families'][f]['score']:.3f})" for f in ("raw","learned")]])
table(["Source and anchor","Candidate","Outside ordinary 512","Attention","Trained score"],rows)
yamato=next(c for c in cases if c["source"]=="story-of-prince-yamato-take")
picked=yamato["families"]["learned"]
if picked["decision"]=="capacity":
    strongest=max(picked["higherScoringKept"],key=lambda u:u["score"])
    lines+=[f"The Yamato question asks what he saw when he tried to retreat. The sentence saying that the prairie was on fire lay outside ordinary 512, and the core plus that sentence needed only {yamato['tokensWithCoreAlone']} tokens. The trained scorer admitted it at {picked['score']:.3f}. A description of the princess's travels scored {strongest['score']:.3f} and took enough space to exclude it. This was a packing decision after the threshold had passed the evidence.",""]
def hit(row):
    return "first hit" if row[0] else "within five" if row[1] else "miss"

lines+=["Other anchors can still supply a sentence omitted at the inspected anchor. The actual reranked search outcomes for the two annotated questions were as follows.",""]
table(["Question","Unpruned 512","Unpruned 1,024","Two-way attention","Trained score"],
    [[qid,*[hit(values[w+"/default"]) for w in ("plain512","plain1024",*arms[3:])]] for qid,values in old["caseQuestions"].items()])
extra=data["external"]
lines+=["## Independent papers","",
        f"These {extra['questions']} questions cover {extra['sources']} papers outside the historical and semantic-settings corpora. Paper IDs were selected by a frozen hash order. All mappable questions were retained. Source IDs and canonical document bodies were disjoint across the six folds. Both selectors used their historical development thresholds. The evidence spans cover whole annotated paragraphs, so dropping part of a cited paragraph can change complete coverage. [QASPER dataset](https://huggingface.co/datasets/allenai/qasper)",""]
result_table("external")
e=extra["compositions"]["windows"]["pairs"][primary+" vs plain512"]["default"]
lines+=[f"On those papers, the trained scorer gained {e['gained'][2]} and lost {e['lost'][2]} budgeted reranked outcomes against ordinary 512. It gained {e['gained'][0]} and lost {e['lost'][0]} first-hit outcomes. The small paper set is reported separately from the historical result.",""]
lines+=["## Development and computational cost","",
        f"The development index contained 66 sources and {selection['n']} scored questions. Four source-held-out fits supplied predictions for choosing the trained cutoff. The final head used all 12,996 development candidate examples, including 1,557 overlapping a cited span. Other units received weak negative labels. The head uses contextual sentence states, both attention directions, core cosine, length, distance and side. Raw attention uses the geometric mean of the two directional masses, averaged over heads and the eight global layers.",""]
rows=[]
for arm in [*(f"raw-{t}" for t in SPEC["rawThresholds"]),*(f"learned-{t}" for t in SPEC["learnedThresholds"])]:
    env=selection["development"]
    dense,default=env[arm+"/dense"],env[arm+"/default"]
    rows.append([arm,pct(dense[0]),pct(default[0]),pct(dense[5]),pct(default[5]),f"{default[4]:,.0f}"])
table(["Development cutoff","Dense @1","Reranked @1","Dense budgeted @5","Reranked budgeted @5","Reranked top-five tokens"],rows)
perf=data["model"]
secs=perf["inferenceSeconds"]
native=perf["nativeLengths"]
memory=perf.get("historicalWorker")
hardware=(f" The historical inference worker on the four-core Intel i5-1135G7 reached {memory['peakResidentBytes']/2**30:.2f} GiB peak resident memory." if memory else "")
lines+=[f"The INT8 encoder processed {perf['inputs']:,} distinct per-source windows and {perf['positions']:,} native token positions. Forward calls took {secs/60:,.1f} minutes in total, averaging {perf['positions']/secs:,.0f} native tokens/second and {secs/perf['inputs']:.2f} seconds/window. This timing covers the ONNX calls."+hardware,"",
        f"The input and output budgets use the chunker's cl100k tokens. The actual model inputs ranged from {native['min']:,} to {native['max']:,} ModernBERT positions, including special tokens. Their median was {native['median']:,.0f}. The pinned 151,074,463-byte INT8 graph uses the base model's native 8,192-position context. [Model authors' description](https://huggingface.co/blog/modernbert)","",
        f"The retrieval embedding service reported {data['newEmbeddingUsage']['apiInputTokens']:,} newly embedded tokens across {data['newEmbeddingUsage']['apiRequests']:,} requests, including the ordinary controls and the additional paper indexes. Previously computed vectors were reused by exact input text. ModernBERT ran locally during indexing.","",
        "## Reproduction","",
        "Run from the repository root with the historical corpus and embedding caches built by the earlier studies. This run used NumPy 2.5.5, ONNX 1.23.2, ONNX Runtime 1.32.0 and tokenizers 0.22.2. Uncached retrieval keys use the same text-embedding-3-small provider and 1,536 dimensions as the controls.","",
        "```powershell",
        "$python = 'benchmarks/.cache/attention-refine/python/Scripts/python.exe'",
        "$bench = 'benchmarks/modernbert-context'",
        "$folds = @('development','confirmation','fresh','holdout','replication')",
        "foreach ($fold in $folds) { node \"$bench/geometry.mjs\" $fold }",
        "node \"$bench/external.mjs\"",
        "& $python \"$bench/model.py\" setup",
        "& $python \"$bench/model.py\" score @folds external",
        "& $python \"$bench/fit.py\" train confirmation fresh holdout replication external",
        "node \"$bench/retrieve.mjs\" development",
        "& $python \"$bench/grade.py\" select",
        "foreach ($fold in @('confirmation','fresh','holdout','replication','external')) { node \"$bench/retrieve.mjs\" $fold }",
        "node \"$bench/cases.mjs\"",
        "& $python \"$bench/grade.py\" report",
        "& $python \"$bench/report.py\"",
        "node --test \"$bench/pack.test.mjs\"",
        "```","",
        "The frozen protocol gives the success margins, fallback rules and selection order. The data file includes per-domain scores, first-hit evidence F1, token use, reference comparisons and paired intervals for both indexes. [Protocol](../modernbert-context/protocol.json) · [Measurements](2026-12-03-modernbert-base-int8.json)",""]
stem=BENCH/"results/2026-12-03-modernbert-base-int8"
write_json(stem.with_suffix(".json"),data)
stem.with_suffix(".md").write_text("\n".join(lines),encoding="utf8")
print("Published",stem.with_suffix(".md"))
