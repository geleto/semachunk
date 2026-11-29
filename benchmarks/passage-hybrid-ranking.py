"""Fuse BM25 over the entire candidate pool before citation overlap suppression."""
import collections
import json
import runpy
import sys
import time
from pathlib import Path

import numpy as np

HERE = Path(__file__).resolve().parent
REPORT = runpy.run_path(str(HERE / 'passage-reranking-report.py'))
STUDY, WORK = REPORT['STUDY'], REPORT['WORK']
BENCH, PRIOR, FINAL = STUDY['BENCH'], STUDY['PRIOR'], STUDY['FINAL']
LAYOUTS = ['blocks', 'semantic', 'pairs20', 'pairs']


def word_scores(pool, candidates):
    block_views = candidates['blocks'][1]
    lexicon = REPORT['Lexical']({pool.views[v]['text'] for v in block_views})
    ids = np.unique(np.concatenate([v for _, v in candidates.values()]))
    texts = {v: pool.views[v]['text'] for v in ids}
    queries = [set(REPORT['WORD'].findall(q['text'].casefold())) for _, q in pool.qs]
    vocabulary = set.union(*queries)
    postings = collections.defaultdict(list)
    prepared = lexicon.prepare(texts)
    for col, view in enumerate(ids):
        terms, length = prepared[view]
        k = 1.2 * (.25 + .75 * length / lexicon.avg)
        for term in terms.keys() & vocabulary:
            tf = terms[term]
            idf = lexicon.idf.get(term, lexicon.unseen)
            postings[term].append((col, idf * 2.2 * tf / (tf + k)))
    index = {t: (np.array([c for c, _ in rows]), np.array([s for _, s in rows])) for t, rows in postings.items()}
    scores = np.zeros((len(queries), len(ids)))
    for row, query in enumerate(queries):
        for term in sorted(query & index.keys()):
            cols, values = index[term]
            scores[row, cols] += values
    return {name: scores[:, np.searchsorted(ids, views)] for name, (_, views) in candidates.items()}


def transform(scores, method):
    if method == 'z':
        return (scores - scores.mean(axis=1, keepdims=True)) / np.maximum(1e-9, scores.std(axis=1, keepdims=True))
    k = 5 if method == 'rrf5' else 60
    # Equal scores get the same rank. Array order cannot turn a lexical tie into a lexical preference.
    return np.stack([1 / (k + 1 + len(row) - np.searchsorted(np.sort(row), row, side='right')) for row in scores])


def evaluate(scope, configs, joins):
    groups, _ = STUDY['load'](scope)
    rows = collections.defaultdict(list)
    questions = []
    for docs in groups:
        if not any(d['ix']['qs'] for d in docs):
            continue
        pool = BENCH['LIB']['Pool'](docs, accept_shared_holdout_citations=scope == 'shared-holdout', stream_vectors=True)
        blocks, offer = STUDY['arrays'](pool)
        candidates = {'blocks': blocks, 'semantic': STUDY['semantic_scores'](pool),
                      'pairs20': offer(STUDY['REFERENCE']), 'pairs': offer(joins)}
        lexical = word_scores(pool, candidates)
        questions.extend((d['domain'], d['id'], q['id']) for d, q in pool.qs)
        for name, (original, views) in candidates.items():
            prepared = {}
            for method, share in configs:
                if method == 'dense':
                    scores = original
                    label = 'dense'
                else:
                    if method not in prepared:
                        words = transform(lexical[name], method)
                        if method != 'z':
                            words[lexical[name] == 0] = 0
                        prepared[method] = (transform(original, method), words)
                    dense, words = prepared[method]
                    scores = (1 - share) * dense + share * words
                    label = f'{method}/{share}'
                hits = PRIOR['top_views'](pool, scores, views)
                rows[name + '@' + label].extend(pool.grade(i, h)[:4] for i, h in enumerate(hits))
        PRIOR['matrix'].cache_clear()
    domains = BENCH['groups_for'](questions)
    values = {k: np.asarray(v) for k, v in rows.items()}
    rates = {k: BENCH['macro'](v, domains) for k, v in values.items()}
    # Match every first-stage result to the independent public-shortlist measurement.
    baseline = REPORT['evaluate'](scope, [], None)
    assert [tuple(q) for q in baseline['questions']] == questions
    for name in LAYOUTS:
        np.testing.assert_allclose(values[name + '@dense'], baseline['values'][name + '@dense'], rtol=0, atol=1e-12)
    return dict(rates=rates, values=values, questions=questions, oracle={})


def test_first_stage(joins):
    methods = ['rrf5', 'rrf60', 'z']
    grid = [('dense', 0), *((m, w) for m in methods for w in [.15, .30, .50, .70, 1])]
    dev = evaluate('development', grid, joins)
    def objective(cfg):
        method, w = cfg
        mode = 'dense' if method == 'dense' else f'{method}/{w}'
        return float(np.mean([dev['rates'][l + '@' + mode][:2] for l in ['blocks', 'semantic', 'pairs']]))
    highest = max(map(objective, grid))
    eligible = [c for c in grid if objective(c) >= highest - .0015]
    chosen = min(eligible, key=lambda c: (['dense', *methods].index(c[0]), -objective(c)))
    print('Full-pool hybrid development nominee', chosen, round(100 * objective(chosen), 2), flush=True)
    checks = list(dict.fromkeys([('dense', 0), chosen]))
    if len(checks) == 1:
        checks.append(max(grid[1:], key=objective))
    scopes = [*FINAL['SCOPES'], *REPORT['REPLICATION']]
    data = {s: evaluate(s, checks, joins) for s in scopes}
    def summarize(scopes, blend):
        return REPORT['comparisons'](scopes, {s: data[s] for s in scopes}, blend)
    output = dict(chosen=chosen, checked=checks, development={str(c):objective(c) for c in grid},
                  historical=summarize(FINAL['SCOPES'], FINAL['combined']),
                  replication=summarize(REPORT['REPLICATION'], lambda d:(d['replication']+d['shared-replication'])/2),
                  scopes={s:{k:v.tolist() for k,v in d['rates'].items()} for s,d in data.items()})
    STUDY['BASE']['pack'](WORK / 'full-pool-lexical.json.gz', output)


def export_shortlists(joins, directory):
    frozen = PRIOR['zipped'](WORK / 'full-pool-lexical.json.gz')
    method, share = frozen['checked'][-1]
    def rerank(pool, candidates):
        main = {name:candidates[name] for name in ['blocks', 'semantic']}
        lexical = word_scores(pool, main)
        results = {}
        for name, (dense, views) in main.items():
            words = transform(lexical[name], method)
            if method != 'z':
                words[lexical[name] == 0] = 0
            results[name] = ((1-share)*transform(dense, method) + share*words, views)
        return results
    directory.mkdir(parents=True, exist_ok=True)
    for scope in ['development', *REPORT['REPLICATION'], *FINAL['SCOPES']]:
        STUDY['shortlist'](scope, joins, reorder=rerank, directory=directory)


def test_second_stage(directory):
    published = PRIOR['zipped'](WORK / 'full-pool-lexical.json.gz')
    method, share = published['checked'][-1]
    full = tuple(json.loads((WORK / 'rerank-selection.json').read_bytes())['chosen'])
    # Keep the previously selected cross-encoder share in both combinations.
    neural_only = ('mini', full[1], full[2]/2, full[3])
    configs = [full, neural_only]
    lex = REPORT['Lexical']()
    scopes = ['development', *FINAL['SCOPES'], *REPORT['REPLICATION']]
    data = {}
    for scope in scopes:
        d = REPORT['evaluate'](scope, configs, lex, directory=directory)
        original = REPORT['evaluate'](scope, configs, lex)
        assert d['questions'] == original['questions']
        for layout in ['blocks','semantic']:
            if scope != 'development':
                np.testing.assert_allclose(d['rates'][layout+'@dense'], published['scopes'][scope][f'{layout}@{method}/{share}'],
                                           rtol=0, atol=1e-12)
            for target, src in [('plain', 'dense'), ('previousRerank', REPORT['identifier'](full)),
                                ('previousNeuralOnly', REPORT['identifier'](neural_only))]:
                for key in ['rates','values']:
                    d[key][layout+'@'+target] = original[key][layout+'@'+src]
        data[scope] = d
    def summarize(scopes, blend):
        return REPORT['comparisons'](scopes, {s:data[s] for s in scopes}, blend,
                                     extra_refs=['plain','previousRerank','previousNeuralOnly'])
    out = dict(firstStage=[method,share], secondStage=configs,
               historical=summarize(FINAL['SCOPES'], FINAL['combined']),
               replication=summarize(REPORT['REPLICATION'], lambda d:(d['replication']+d['shared-replication'])/2),
               scopes={s:{k:v.tolist() for k,v in d['rates'].items()} for s,d in data.items()},
               perDomain={s:{dom:{k:v[ids].mean(axis=0).tolist() for k,v in d['values'].items()}
                             for dom,ids in BENCH['groups_for'](d['questions']).items()} for s,d in data.items()})
    STUDY['BASE']['pack'](WORK / 'hybrid-neural.json.gz', out)


def lexical_latency():
    groups, _ = STUDY['load']('shared-holdout')
    pool = BENCH['LIB']['Pool'](groups[0], accept_shared_holdout_citations=True, stream_vectors=True)
    blocks, _ = STUDY['arrays'](pool)
    layouts = {'blocks': blocks, 'semantic': STUDY['semantic_scores'](pool)}
    lex = REPORT['Lexical']({pool.views[v]['text'] for v in blocks[1]})
    by_domain = BENCH['groups_for']([(d['domain'], d['id'], q['id']) for d, q in pool.qs])
    rng = np.random.default_rng(58431)
    sample = [i for ids in by_domain.values() for i in rng.choice(ids, size=min(12,len(ids)), replace=False)]
    results = {}
    for name, (original, views) in layouts.items():
        all_texts = [pool.views[v]['text'] for v in views]
        ids = {t:i for i,t in enumerate(dict.fromkeys(all_texts))}
        candidates = np.array([ids[t] for t in all_texts])
        postings = collections.defaultdict(list)
        for i, (terms, length) in lex.prepare(dict(enumerate(ids))).items():
            k = 1.2 * (.25 + .75 * length / lex.avg)
            for term, tf in terms.items():
                score = lex.idf.get(term,lex.unseen) * 2.2 * tf / (tf+k)
                postings[term].append((i,score))
        index = {t:(np.array([i for i,_ in p],dtype=np.uint32), np.array([s for _,s in p],dtype=np.float64))
                 for t,p in postings.items()}
        samples = []
        for iq in [sample[0], *sample]:
            start = time.perf_counter()
            for _ in range(10):
                query = pool.qs[iq][1]['text']
                scores = np.zeros(len(ids))
                for t in sorted(set(REPORT['WORD'].findall(query.casefold())) & index.keys()):
                    ix, values = index[t]
                    scores[ix] += values
                combined = .85*transform(original[iq:iq+1], 'z') + .15*transform(scores[candidates][None,:], 'z')
            samples.append(100*(time.perf_counter()-start))
            assert np.isfinite(combined).all()
        results[name] = dict(questions=len(sample), candidates=len(views), distinctTexts=len(ids), terms=len(index),
                             postingBytes=sum(a.nbytes+b.nbytes for a,b in index.values()),
                             medianMs=float(np.median(samples[1:])), p95Ms=float(np.quantile(samples[1:],.95)))
    (WORK / 'full-pool-latency.json').write_text(json.dumps(results, indent=2))
    print('Warm lexical and fusion cost on every candidate', results, flush=True)


if __name__ == '__main__':
    joins = tuple(json.loads((WORK / 'pairs-selection.json').read_bytes())['chosen'])
    directory = WORK / 'hybrid-shortlists'
    command = sys.argv[1] if len(sys.argv) == 2 else 'first-stage'
    if command == 'first-stage':
        test_first_stage(joins)
    elif command == 'shortlists':
        export_shortlists(joins, directory)
    elif command == 'second-stage':
        test_second_stage(directory)
    elif command == 'latency':
        lexical_latency()
    else:
        raise ValueError(f'Unknown command {command}')
