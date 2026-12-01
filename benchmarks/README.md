# Running the chunking benchmarks

The quality suite scores short-answer retrieval and editorial boundaries. The RAG suite searches complete contracts, research papers and collections of related and distracting passages. The Node performance suite measures batching and library time on large documents. Each run writes a new JSON file under `benchmarks/results/`. [Results and change log](LOG.md)

For chunking comparisons through the public API, pass `{ rerank: false }` to `search` or `index.search` for **every** strategy. Keep the embedding model, search pool, reading budget and overlap filtering fixed. To isolate the placement of boundaries, apply the same passage scoring rule to both layouts. Evaluate strategy-specific ranking and the default BM25 blend separately as retrieval experiments. [Passage ranking study](results/2026-11-28-passage-reranking.md)

For semantic chunking, prioritize how often the first five passages **together** cover all cited evidence. Inspect questions where blocks and semantic differ to see whether each extra passage supplies missing evidence or repeats material already retrieved. Report first-hit coverage, passage length and evidence F1 alongside the top-five result.

The standalone `blocks` study compares section scoring, adjacent-chunk vectors and reading windows on the same 256-token structural chunks. It also measures the selected reader inside the combined `semantic` index. [Results and reproduction](results/2026-11-28-blocks-retrieval.md)

The [headed-scope comparison](results/2026-11-30-headed-scopes.md) measures three frozen runtimes: the committed implementation at `6109b95`, HTML ownership fixes alone, and ownership fixes with strict authored merge scopes. Its [protocol](headed-scopes-protocol.json) fixes 256/512-token structural chunks, 512-token semantic chunks, a 512-token reading limit, identical questions and both dense and default scoring. No new size selection is performed. The ownership arm also outlines headings locally inside Markdown containers through the shared parser.

```sh
node benchmarks/headed-scopes-freeze.mjs
node benchmarks/headed-scopes.mjs --arm=before
node benchmarks/headed-scopes.mjs --arm=ownership
node benchmarks/headed-scopes.mjs --arm=scoped
python benchmarks/headed-scopes.py
```

The freeze command reconstructs all three runtimes under `.cache/headed-scopes` from the baseline commit and the two checked-in patches, then verifies their source fingerprints. It leaves the active source checkout unchanged and refuses to overwrite an incomplete or altered runtime. The runner verifies the runtime, protocol, source citations and size budgets; it reuses the existing corpus and exact-text embedding caches described below. By default no new embedding tokens are allowed; `--new-tokens=N` supplies a per-process ceiling. Optional fold names, `--config=blocks256-scoped` and `--smoke` narrow a run. Python requires NumPy. Scores, top-five passages, geometry and provider-usage logs checkpoint under `.cache/headed-scopes`; the grader writes the dated JSON report and saves paired examples in the cache.

The [larger-chunk follow-up](results/2026-11-30-headed-chunk-sizes.md) compares 512, 768 and 1,024-token chunk targets at a shared 1,024-token passage ceiling. Its [protocol](headed-chunk-sizes-protocol.json) reuses the preceding study's 512/512 references and the same scoped runtime. The 512/1,024 control isolates changes in reading windows and eligible index keys from changes in core geometry. The semantic companion stays at 256 tokens. All profiles are prespecified; production defaults are not changed by this experiment.

```sh
node benchmarks/headed-scopes.mjs --study=chunk-sizes
python benchmarks/headed-chunk-sizes.py
```

Prepare the frozen runtimes and the preceding `before` and `scoped` checkpoints first. The follow-up reads its reference checkpoints directly and verifies their protocol and source fingerprints. Its new checkpoints and usage logs live under `.cache/headed-chunk-sizes`. The same `--new-tokens=N`, fold, `--strategy`, `--config` and `--smoke` options apply; for example, `--study=chunk-sizes --config=semantic1024-read1024 development`. The grader reports per-layout size distributions and checks which questions lost after scope isolation are recovered by each larger-budget configuration.

The [semantic threshold follow-up](results/2026-11-30-headed-thresholds.md) sweeps eight cutoffs from 0.05 to 0.55 at chunk targets 512, 768 and 1,024, with a shared 1,024-token passage ceiling. Its [protocol](headed-thresholds-protocol.json) selects two non-default thresholds per size on development: one for first-hit coverage and another for top-five coverage. The 0.15 incumbent remains a reference at every size. Freeze this selection before evaluating the remaining folds.

```sh
node benchmarks/headed-scopes.mjs --study=thresholds development --verify-references
python benchmarks/headed-thresholds.py select
node benchmarks/headed-scopes.mjs --study=thresholds confirmation fresh holdout replication --selected --verify-references
python benchmarks/headed-thresholds.py report
```

Run all configurations for a fold in one process when creating new embeddings. Separate processes can generate the same new input in different batches, yielding different vector bytes. The threshold grader checks shared input vectors across configurations, including references. `--verify-references` rebuilds the 0.15 references and requires their core geometry, returned passages and rankings to match the preceding size study exactly. `--new-tokens=N` supplies a bounded allowance when the cache needs filling; it defaults to zero. `--chunk-size=N` narrows a run, and `--selected` verifies the frozen development selection before running its finalists. Checkpoints, selection, inspected cases and execution logs live under `.cache/headed-thresholds`.

The [semantic merging study](results/2026-11-30-semantic-merge-only.md) removes size-forced splitting from the semantic layout and makes `maxPassageSize` independent of chunk construction. Its [protocol](semantic-merge-only-protocol.json) tests 256, 512, 1,024 and 2,048-token merge targets at eight thresholds. Development selects first-hit and top-five nominees, plus a practical nominee whose mean and p95 first-passage lengths remain within 110% of the capped baseline. All first results and top-five unions are graded from the actual returned text, including whole cores larger than the passage expansion target.

Validation did not justify adopting the development-selected 256/0.20 nominee. The implementation keeps the existing 512/0.15 defaults; no replacement was chosen from validation scores.

```sh
node benchmarks/semantic-merge-only-freeze.mjs
node benchmarks/headed-scopes.mjs --study=merge-only development --new-tokens=2500000
python benchmarks/semantic-merge-only.py select
node benchmarks/headed-scopes.mjs --study=merge-only --selected development confirmation fresh holdout replication --new-tokens=5000000
python benchmarks/semantic-merge-only.py report
```

The freezer reconstructs the measured implementation from the scoped runtime plus a checked-in patch and verifies its source fingerprint. Explicit benchmark settings remain fixed even if production defaults are subsequently retuned. Existing capped references retain their original checkpoints and source hashes. The selected run also evaluates the practical nominee and the unchanged 512/0.15 settings at the production passage expansion target of 512. Keep all configurations of a fold in one process when creating embeddings; different folds can run independently. Checks cover exact structural companion geometry, shared vector bytes, source and question identities, citations, and expansion behavior. The callback pools pieces of inputs beyond the encoder's input limit; no chunk text is clipped for retrieval or grading.

The [structural merge budget comparison](results/2026-11-29-structural-merge-budget.md) tests the same traversal with `maxStructuralMergeSize: 256` and with `Infinity`, at matched chunk budgets. It runs both `rerank: false` and the default retrieval behavior at the time. The [protocol](structural-merge-budget-protocol.json) fixes the configurations, evidence metrics and development selection rule. It reuses the frozen question vectors and corpora under `.cache/passage-reranking/corpus`, plus earlier embedding caches. Python requires NumPy; this workspace already has it in `.cache/semantic-python/Scripts/python.exe`.

The separate structural budget was removed on November 30. These studies and earlier scripts that set `maxStructuralMergeSize` retain their historical settings. Before replaying them, prepare a **separate checkout** at commit `44e5346` and restore the measured runtime with the [replay patch](baselines/2026-11-30-separate-merge-budget.patch):

```sh
git -c core.autocrlf=false apply --ignore-space-change benchmarks/baselines/2026-11-30-separate-merge-budget.patch
```

The merge-budget/sizes runner verifies the frozen source fingerprint before loading corpus data or requesting embeddings, allowing only checkout line-ending differences. Published reports, protocols and checkpoint identifiers remain unchanged; current chunk construction uses `maxChunkSize` for both structural merging and splitting.

```sh
node benchmarks/structural-merge-budget.mjs development
python benchmarks/structural-merge-budget.py select
node benchmarks/structural-merge-budget.mjs confirmation fresh holdout replication
python benchmarks/structural-merge-budget.py report
```

The runner defaults to zero new embedding tokens and checkpoints each complete configuration. If rebuilding missing vectors is intended, pass `--new-tokens=N` to set an explicit per-process ceiling. `--smoke` checks the first source; `--config=blocks512-single` runs one configuration. Generated passages, source citations, geometry and query results are kept under `.cache/structural-merge-budget`.

The [merge-size sweep](results/2026-11-30-structural-merge-sizes.md) varies only `maxStructuralMergeSize` across 128, 192, 256, 320, 384, 448 and 512 tokens while holding the chunk and passage budgets at 512. It reuses the preceding study's 256 and unrestricted endpoints after checking their configuration and implementation fingerprints. The [sweep protocol](structural-merge-sizes-protocol.json) selects two new limits per strategy on development before validation; the full development curve and the frozen finalists are reported separately.

```sh
node benchmarks/structural-merge-budget.mjs --study=sizes development
python benchmarks/structural-merge-sizes.py select
node benchmarks/structural-merge-budget.mjs --study=sizes confirmation fresh holdout replication --selected
python benchmarks/structural-merge-sizes.py report
```

Use `--strategy=blocks` or `--strategy=semantic` to run one family. The sweep checkpoints results under `.cache/structural-merge-sizes`; its `executions` directory records provider usage, including bounded runs that stop early. The protocol was frozen on November 29; the follow-up report is dated November 30.

### Replaying results for the retired flat strategy

Historical studies label the flat priority merger `semantic` and the hierarchical splitter `semantic-blocks`. The measured results and cached scores keep those names. To regenerate flat-strategy indexes or run the historical comparisons, prepare a **separate checkout** of this revision. In that checkout, the following commands restore the flat implementation from Git and its integration with the citable document API. [Replay patch](baselines/2026-11-27-flat-semantic.patch)

```sh
git restore --source=24318fe -- src/merge.js src/embeddings.js src/markdown-merge.js benchmarks/chunking.mjs benchmarks/quality.mjs benchmarks/rag.mjs benchmarks/merge-performance.mjs benchmarks/cache-memory.mjs
git apply --ignore-space-change benchmarks/baselines/2026-11-27-flat-semantic.patch
```

## Compare semantic sentence groups, contextual embeddings and partial matching

The context study uses 140 complete documents, including 46 narrative stories, six spoken meetings and four board meetings. It ranks original or context-enriched keys and scores only the source ranges actually displayed. The follow-up ranks identical structural passages by their own text and a contained sentence or semantic group. [Study, results and reader examples](results/2026-11-27-context-retrieval.md) · [Source manifest](results/2026-11-27-context-retrieval-manifest.json)

Prepare the reviewed prose corpus and its initial fixed-threshold indexes using the commands below. The context data script also fetches pinned narrative and spoken-meeting data and the four public board records. Use Node, Python with NumPy, and the configured benchmark embedding provider. Each index checkpoints complete documents under `benchmarks/.cache/context-retrieval`. The parent experiment reuses all embeddings.

```powershell
python benchmarks/context-retrieval-data.py --legacy-fiction
$contextShards = node benchmarks/context-retrieval-index.mjs list
foreach ($shard in $contextShards) {
    node benchmarks/context-retrieval-index.mjs $shard
    if ($LASTEXITCODE) { throw "Index failed for $shard" }
    python benchmarks/context-retrieval-score.py $shard
    if ($LASTEXITCODE) { throw "Scoring failed for $shard" }
}
python benchmarks/context-retrieval-report.py select
python benchmarks/context-retrieval-report.py report
node benchmarks/context-parent-atoms.mjs
foreach ($shard in $contextShards) {
    python benchmarks/context-retrieval-score.py $shard --parent
    if ($LASTEXITCODE) { throw "Parent scoring failed for $shard" }
}
python benchmarks/context-retrieval-report.py select-parent
python benchmarks/context-retrieval-report.py report-parent
python benchmarks/context-retrieval-report.py inspect psf-2012/2 sentence55/base sentence55/adjacent/embed/expanded
```

## Compare fixed thresholds on the reviewed prose corpus

Use the revised prose edition for new comparisons of papers, manuals, government pages and text questions on financial filings. It contains 1,302 questions, corrected reference alternatives, four clarified questions and two repaired source conversions. The earlier published results remain reproducible from their pinned input hashes. [Study findings](results/2026-11-27-prose-threshold-study.md) · [Review decisions](prose-citations.json) · [Revised source manifest](results/2026-11-27-prose-reviewed-data.json)

After preparing the audited corpus described below, these commands regenerate the fixed-threshold study. The local index cache stores the full text and source ranges of every passage. `inspect` prints all five whole hits for a question and method. The two selection commands use only development questions.

```sh
node benchmarks/prose-reviewed-data.mjs
node benchmarks/prose-threshold-index.mjs
node benchmarks/prose-threshold-score.mjs
python benchmarks/prose-threshold-report.py select
node benchmarks/prose-threshold-index.mjs --low
node benchmarks/prose-threshold-score.mjs --low
python benchmarks/prose-threshold-report.py select-low
python benchmarks/prose-threshold-report.py report
python benchmarks/prose-threshold-report.py inspect vue-30 ordinary/256/blocks sections/256/0.4
```

Add a shard prefix such as `faq-development` to either Node index or score command to run a subset. The optional `plot` action of the report uses Matplotlib. [Experiment protocol and deferred post-chunk context comparison](prose-threshold-protocol.json) · [Low-cutoff extension](prose-low-threshold-protocol.json)

## Compare three limits with whole-passage retrieval

The three indexes use `blocks` at 256 tokens and `semantic-blocks` at 512 tokens and unlimited size. Both semantic thresholds target each document's structural passage count. The main measure is whether the first five dense hits together cover a complete citation. Every hit is returned in full. The report also records first-hit coverage and the actual tokens returned. Government questions contribute one observation averaged across the three formats. Each of the four domains receives equal weight. [Protocol](whole-passage-audited-protocol.json) · [Results](results/2026-11-27-whole-passage-audited.json)

| Domain | Search scope | What counts as evidence |
|---|---|---|
| FinanceBench | The entire specified filing or earnings release. The 84 reports cover 32 issuers across nine sectors. | Reviewed PDF lines and table rows, including references across pages. There are 141 scored questions out of 150. |
| Doc2Dial government services | All distinct pages for the agency in that fold. The same page is rendered as HTML, text and Markdown. | A complete source quotation on the cited page or a reviewed equivalent page. The audit records duplicate pages, restored titles and excluded questions. |
| Software FAQs | All three development manuals or all six confirmation manuals, with their published headings, examples and code. | Independently worded questions cite selected lines in the original Markdown. Each alternative gives a complete answer. |
| QASPER research papers | The full text and captions supplied for the specified paper. The folds contain 64 distinct papers each. | All the highlighted spans of any one text-supported annotator answer. Image-dependent and unresolved citations are excluded. |

The source manifest records each PDF's publisher URL, an immutable copy in the FinanceBench release and its SHA-256. Downloaded PDFs stay in `benchmarks/.cache/financebench/pdfs/`. The same manifest pins the government archive, QASPER release and nine original manuals. Finance citations use one-based physical PDF pages and extracted lines. FAQ citations use one-based lines in the pinned Markdown file. [Source manifest](results/2026-11-27-audited-data.json) · [Finance citations](financebench-citations.json) · [Government citation review](government-citations.json) · [FAQ citations](faq-citations.json)

Run `python benchmarks/whole-passage.py report` to regenerate the comparison offline from the committed outcomes. To rebuild the nonfinancial documents and remeasure retrieval, use the hierarchical chunker implementation, its Node dependencies and the configured benchmark embedding provider.

```powershell
python benchmarks/tree-corpus.py government
node benchmarks/audited-data.mjs
python benchmarks/whole-passage.py all --workers 4
```

The audited report verifies and reuses the finance outcomes from the full-filing comparison. To rebuild those inputs and measure the finance indexes independently, run the following from the repository root. The builder verifies the PDF files and extracted documents against their pinned hashes. All 84 filings contribute to index-size statistics, including one with no scored question. [Full-filing manifest](results/2026-11-27-full-filings-data.json) · [FinanceBench dataset card](https://huggingface.co/datasets/PatronusAI/financebench)

```powershell
python -m venv benchmarks/.cache/financebench/venv
& benchmarks/.cache/financebench/venv/Scripts/python.exe -m pip install PyMuPDF==1.26.7
& benchmarks/.cache/financebench/venv/Scripts/python.exe benchmarks/financebench-data.py build
python benchmarks/whole-passage.py all --filings --workers 4
```

Use `--filings` to reproduce the first full-filing comparison and `--legacy` with the historical settings-study inputs for the one-page FinQA comparison. [Full-filing results](results/2026-11-27-whole-passage-filings.json) · [Archived FinQA results](results/2026-11-27-whole-passage.json)

## Compare uncapped semantic passages at a matched count

For each source, count the passages returned by `blocks` at 256 tokens. Set both size limits to `Infinity` for `semantic-blocks` and fit a separate cosine cutoff to that passage count. Increasing the cutoff can introduce several boundaries when a nested branch opens. The runner finds the closest attainable count over the distinct edge scores and verifies the selected texts and source ranges against the public API. Cutoff selection reads only the source and the structural count. Three deterministic permutations of the same scores test what the similarity ranking contributes on the same tree. [Protocol](matched-count-protocol.json)

With the settings-study documents prepared, run `python benchmarks/matched-count.py all --workers 4`. The runner replays both folds with the original encoder, questions and candidate pools. It reports full evidence in the first hit, in five hits, and after the five hits share 512 or 1,024 tokens. It checks the structural layouts and per-question baseline scores against the archived experiment. `python benchmarks/matched-count.py report` regenerates the report from completed local shards. [Results](results/2026-11-26-matched-count.json)

## Search thresholds against the shared-root baseline

The settings study runs the public `blocks`, `pack`, `semantic` and `semantic-blocks` entry points. Each semantic family gets ten fixed cosine cutoffs from −1 through 0.65 and document calibration. Additional candidates protect fitting paragraphs or move a boundary between two already necessary chunks. The latter may move whole siblings when both resulting chunks fit and each reaches half the cap. One control selects the more balanced lengths without embeddings. The semantic variant selects the lowest local cosine, handling disjoint pairs in document order and preserving the passage count. [Selection and uncertainty protocol](semantic-settings-protocol.json)

The primary retrieval profile uses `text-embedding-3-small`, a 256-token chunk limit, five hits and 512 delivered tokens. The government questions use their original agency pools. Papers and financial questions search the source document supplied with the question. Each FAQ query searches its publisher cohort. A government question contributes one averaged observation across its HTML, text and Markdown renderings. The domain average gives equal weight to government, masked FAQs, financial pages and papers. Confirmation uses 64 financial reports with issuers disjoint from development, 64 other research papers, and three extra FAQ publishers alongside the earlier confirmation sources. FinQA includes all mapped questions on each sampled report, irrespective of which evidence type answers them. [Corpus manifest](results/2026-11-26-semantic-settings-data.json) · [FinQA](https://github.com/czyssrs/FinQA) · [QASPER](https://huggingface.co/datasets/allenai/qasper)

Run the following from the repository root after preparing the document-tree corpus described below. Development freezes one nominee from each semantic family and one alternative. Size selection uses development outcomes at 128, 256 and 512 tokens. It retains 256 when that configuration falls within one percentage point of the best for the same method. The report includes matched comparisons with the large encoder, exact article and meeting topic transitions, unclipped top-five coverage, and the effect of the delivery budget. It also checks earlier results against the same questions. Jobs resume from local checkpoints.

```powershell
node benchmarks/semantic-settings-data.mjs
python benchmarks/semantic-settings-run.py development
python benchmarks/semantic-settings-run.py sizes
python benchmarks/semantic-settings-run.py confirmation
python benchmarks/semantic-settings-run.py topics
foreach ($datasetName in @('squad','wikisection','finqa','qasper','cuad','hotpotqa','friendsqa','qmsum')) {
    node benchmarks/semantic-settings-regression.mjs $datasetName
    if ($LASTEXITCODE -ne 0) { throw "Regression failed for $datasetName" }
}
python benchmarks/semantic-settings-report.py
```

## Compare semantic cuts on the document tree

The benchmark has two separate outcomes. Retrieval measures whether five dense-search hits deliver every cited part of an answer within 512 or 1,024 tokens. Segmentation measures exact agreement with independently labeled topic changes. The primary chunk limit is 256 tokens. A second pass uses a common 1,024-character target in every format. [Corpus manifest](results/2026-11-26-tree-corpus.json) · [Question and evidence exclusions](results/2026-11-26-tree-labels.json)

Run the following from the repository root with Node, Python 3, the project dependencies and the embedding provider configured. The first three commands reproduce the source files and validate the frozen manifests. Jobs checkpoint one file per retrieval pool or boundary shard under `benchmarks/.cache/tree-corpus`. The runner resumes completed shards. The following commands use PowerShell.

```powershell
python benchmarks/tree-corpus.py
node benchmarks/tree-dataset.mjs
python benchmarks/tree-labels.py
python benchmarks/tree-study.py --workers 3
foreach ($datasetName in @('squad','wikisection','finqa','qasper','cuad','hotpotqa','friendsqa','qmsum')) {
    node benchmarks/tree-regression.mjs $datasetName
    if ($LASTEXITCODE -ne 0) { throw "Regression failed for $datasetName" }
}
foreach ($embeddingModel in @('text-embedding-3-small','text-embedding-3-large')) {
    $env:SEMACHUNK_BENCHMARK_MODEL = $embeddingModel
    node benchmarks/tree-edges.mjs
    if ($LASTEXITCODE -ne 0) { throw "Edge replay failed for $embeddingModel" }
}
Remove-Item Env:SEMACHUNK_BENCHMARK_MODEL
python benchmarks/tree-report.py
```

The controls are the shipped `blocks` and `semantic` strategies and a shared document root with every scoreable pair allowed to merge. The last control retains all size guards. The three fixed cutoffs are 0.05, 0.15 and 0.30. The fitting-paragraph candidate uses 0.15 between siblings and considers internal sentence boundaries only when the paragraph exceeds the active size limit. `semantic` runs on the primary retrieval profile. [Experimental policies](tree-policy.mjs)

Doc2Dial uses annotated solutions and preconditions from opening exchanges. Each query searches its agency’s pages in its own fold. Other versions of its target page family are removed from that query’s search pool. Each gold span must occur uniquely and round-trip through all three input representations. The publisher’s FAQ headings can reproduce the query verbatim. Each manual runs once with its published headings and once with its question headings replaced by `FAQ`. FAQ evidence is the whole published answer body, including code and subordinate passages. The six Casai queries have source spans selected by the assistant who wrote the queries for this study. [Doc2Dial](https://aclanthology.org/2020.emnlp-main.652/) · [Pinned manuals and file digests](results/2026-11-26-tree-corpus.json)

WikiSection uses the original article body without injecting the reference headings. QMSum uses speaker-attributed turns separated by blank lines. Only turn boundaries with one human-labeled topic on each side contribute to meeting precision and recall. Both datasets retain the original text for validating offsets. A new or removed cut is a physical chunk boundary relative to the shared-root control, so segmentation results include the effect of repacking downstream passages. [WikiSection](https://github.com/sebastianarnold/WikiSection) · [QMSum](https://aclanthology.org/2021.naacl-main.472/)

The small encoder covers all new retrieval sets in both sizing modes and both full topic cohorts in token mode. The large encoder repeats the SSA pages in three formats, all manuals and the Casai cases. Both sensitivity profiles use the same 32 development articles and 12 development meetings, selected by a hash of source ID. Both encoders use 1,536 dimensions. Paired intervals resample source families or complete documents 2,000 times. The labeled edge replay records node role, depth capped at three, document tokens below or above 2,048, local size in quarters of the active token limit, cosine band and mean, and independently labeled topic status where available.

## Compare JSON record layouts

Node runs the JSON study’s scoring, nomination, report and tests. Preparing the pinned HotpotQA, WikiSQL and FinQA datasets requires Python 3. The release protocol requires `text-embedding-3-small` at 1,536 dimensions and five hits sharing 512 delivered tokens. Scoring rejects a conflicting `SEMACHUNK_BENCHMARK_MODEL` override. The first three scoring runs use development data. Freeze the candidate sequence and generic reference before scoring the independent confirmation questions.

```sh
node benchmarks/json-string-study.mjs --verify-runtime
node benchmarks/json-record-study.mjs prepare
node benchmarks/json-record-study.mjs score hotpot
node benchmarks/json-record-study.mjs score wikisql
node benchmarks/json-record-study.mjs score finqa
node benchmarks/json-record-report.mjs nominate hotpot benchmarks/results/local-json-record-nominees.json
node benchmarks/json-record-study.mjs score confirmation --freeze benchmarks/results/local-json-record-nominees.json
node benchmarks/json-record-report.mjs report benchmarks/results/local-json-record-nominees.json hotpot wikisql finqa confirmation benchmarks/results/local-json-records
node benchmarks/json-record-study.mjs verify hotpot --layout packed
```

`inventory hotpot --batches 1` in place of `score hotpot` counts inputs and tokens for 32 pools without calling the provider. Each completed batch can be resumed or replayed from the ignored benchmark cache. Use `--start` and `--batches` for disjoint batch ranges. If several complete runs exist, pass the printed score directory in place of its corpus name. The report includes logical indexing costs, provider usage recorded by completed batches, peak process memory and paired completion after clipping. In the compressed question file, each line contains the corpus, pool ID, question IDs with token counts and a map of renderings. Each rendering stores its subgroup and variants with their layout names, answer bits, costs and title-only outcomes.

`verify` compares the public text, pointers and source ranges with the independent benchmark layout, using the same corpus and size settings without embeddings. Repeat it with `confirmation`, `wikisql` or `finqa`. The report’s `qualifiedLayout` is the last candidate to pass the statistical rules. The maintainer selected sibling packing after reviewing the cost of repetition. `pairedFileSHA256` identifies the gzip file produced by that run. Compare decompressed JSONL bytes when replaying with a different compressor. [Release decision](LOG.md#2026-11-26--choosing-the-json-record-layout)

## Run the quality suite

Use Node 20.12 or newer. WikiSection and QASPER also use the system `tar` command on PATH to read their published archives. Set `OPENAI_API_KEY` in your environment or in the repository's Git-ignored `.env`. To read the key directly from another project, pass `--env-file path/to/.env` after npm's argument separator. The runner reads only `OPENAI_API_KEY` from that file. From the repository root run

```sh
npm ci
npm test
npm run benchmark
```

On a cold run the benchmark verifies the pinned public datasets and sends candidate passages and questions to the OpenAI embeddings API. Each completed batch is cached with a checksum under `benchmarks/.cache/openai-embeddings/`. Replaying the same inputs works offline once the datasets and all batches are cached. The API client and tokenizer are development dependencies. Unit tests and the synthetic performance benchmarks use local fixtures.

To score another checkout with its own JavaScript dependencies installed, use the same harness and cache. The output path must be new.

```sh
npm run benchmark -- --implementation ../semachunk-reference --output benchmarks/results/reference.json
```

### Retrieval with SQuAD 1.1

The suite takes every third article of the public development set and the first eight paragraphs of each selected article. It alternates articles between calibration and held-out evaluation, with eight articles per split. Every question needs at least one annotation that matches the original passage at its stated offset. Each query searches all chunks from all eight articles in its split. [SQuAD data and authors](https://rajpurkar.github.io/SQuAD-explorer/)

Chunks are ranked by OpenAI embedding cosine similarity, with source order breaking ties. A hit requires one retrieved chunk to contain a complete annotated answer span at the correct source position. Each query gets 256 `cl100k_base` tokens. A clipped chunk contributes only its visible prefix, ending at the last complete Unicode character. The report records hits, question count and hits in the first chunk. The official SQuAD task evaluates generated answers.

### Topic boundaries with WikiSection

The suite uses the English city corpus. From each official validation and test partition it takes eight complete articles at indices `floor(i × partitionSize / 8)` for `i = 0…7`. The validation articles serve as calibration. Section headings supply the reference offsets and are excluded from the input. Both source annotations and chunk boundaries are aligned to the chunker's sentence text after whitespace normalization. [WikiSection dataset and authors](https://github.com/sebastianarnold/WikiSection)

Exact boundary precision, recall and F1 pool counts across articles in each split. Document endpoints are excluded. Word-based WindowDiff compares how many boundaries fall between words `i` and `i+k`, with `k` equal to half the mean reference section length, rounded to the nearest word (minimum one). The report averages the error rate across articles. Higher F1 and lower WindowDiff are better. A size limit can force cuts inside a long editorial section, so compare semantic merging with packing at the same size. [WindowDiff definition](https://aclanthology.org/J02-1002/)

### Settings, costs and repeatability

- The semantic-blocks grid crosses maximum sizes of 250, 500 and 1,000 UTF-16 code units with the default cutoff, fixed cutoffs of 0.3, 0.4, 0.5, 0.6, 0.7 and a per-document cutoff. Each task selects its own setting on calibration, maximizing answer hits or exact boundary F1. Ties favor fewer indexed chunks, then the first setting in the listed grid order. Held-out results are reported for every setting.
- The suite also measures the public default, individual sentences, and explicit block, packing and semantic layouts at all three sizes.
- To compare structural and semantic boundaries on the same sentence-normalized inputs, run `node benchmarks/run.mjs quality --methods blocks-500 semantic-blocks-500 --new-tokens 0`.
- All methods use `text-embedding-3-small` at its full 1,536 dimensions. The runner precomputes the union of contiguous chunks up to the largest candidate size, individual long sentences and queries. It sends up to 256 inputs per request, checks the 8,192-token input limit and the 300,000-token request limit, and preserves the provider's row indices. [OpenAI embeddings](https://developers.openai.com/api/docs/guides/embeddings) · [API limits](https://developers.openai.com/api/reference/resources/embeddings/methods/create)
- The runner imports the checkout's `chunkText` directly. Costs count its actual provider calls, input texts and single-item calls, including final indexing. Greedy packing makes one indexing call per document. Offline precomputation and query encoding are excluded from these counts.
- Each report records the embedding model, tokenizer, dimensions, sample IDs and hashes of the ordered inputs and vector bytes. Per-dataset `precomputation` records successful live requests, inputs, API-reported input tokens and batches read from cache. Compare vector hashes when reproducing a run. Older reports record their original model and token budgets.
- Both quality datasets use English Wikipedia and a single embedding model. Small differences can depend on the articles, context budget and retriever. The reports retain per-split sample identities, raw counts, settings, runtime versions, and hashes of the implementation, scoring harness, assets and vectors.

## Run the RAG evidence benchmark

The [semantic-blocks dataset audit](LOG.md#2026-11-26--dataset-audit-for-semantic-blocks) records which source types and topic boundaries the current suite covers. Run `python benchmarks/semantic-blocks-corpus-audit.py` to verify the proposed WikiSection, QMSum and Doc2Dial sources and reproduce the Doc2Dial page-family splits.

To compare a single `semantic-blocks` cutoff across document types, run `node benchmarks/semantic-blocks-cutoffs.mjs cutoffs.json`. It tests fixed cosines of 0, 0.05, 0.15, 0.3 and 0.5 and a cutoff calculated per document. Each retrieval dataset has equal weight in the calibration score. The seven datasets are CUAD, QASPER, FinQA, HotpotQA, QMSum, FriendsQA and SQuAD. The score averages HotpotQA's two search pools within the dataset. QMSum measures the fraction of annotated evidence delivered, and the other datasets measure complete evidence or answer hits. WikiSection measures editorial boundary F1 separately. The report includes independent results for every setting and a further check on four document datasets at the public character targets. The runner reuses cached embeddings and saves a checkpoint after each dataset.

To reproduce the historical comparison between the flat and hierarchical semantic strategies, use the [flat-strategy replay checkout](#replaying-results-for-the-retired-flat-strategy) and run `node benchmarks/semantic-blocks-study.mjs`. The default uses the QASPER confirmation sample as Markdown, 256-token chunks, and up to five passages sharing 512 or 1,024 delivered tokens. The comparison runs the former `semantic` strategy alongside `semantic-blocks` and `blocks`. The report includes complete-evidence hits, paired gains and losses, document-group confidence intervals and cold indexing tokens. Use `--task cuad` or `--task finqa` for contracts or financial reports, `--format text` for the plain-text parser and `--chars 500` for a character target. It reuses cached vectors by default. `--new-tokens N` permits up to N new provider input tokens. `--output file.json` saves the result.

After `npm ci`, run

```sh
npm run benchmark:rag
```

To run one dataset, use `npm run benchmark:rag -- --task cuad` with a task name of `cuad`, `qasper` or `hotpotqa`. The three pinned data files total about 72 MB. CUAD and HotpotQA use checksummed JSON mirrors of the original splits. A cache from the ZIP/Parquet loader needs one download per changed dataset. The sample IDs, texts and gold evidence are identical. Each report records sample IDs, lengths in `cl100k_base` tokens, exclusions, indexing costs and source ranges for example queries.

Use `--methods default semantic-blocks-500 semantic-blocks-500-document` to compare blocks with fixed and document-calibrated hierarchical semantic cuts alongside the token window. Include `flat-semantic-blocks-500` to compare the same splitter on a flattened control.

| Task | What the retriever can search | What constitutes complete evidence |
|---|---|---|
| CUAD | One full commercial contract per query, sampled at eight evenly spaced indices of the official test set. | All highlighted clause spans for an answerable clause-review question. The report counts questions with no annotated clause separately. [CUAD authors and data](https://www.atticusprojectai.org/cuad/) |
| QASPER | One full paper per query, sampled at 16 evenly spaced indices of the official test set. Input includes the title, abstract, section headings, paragraphs and available captions. | All annotated paragraphs from any one answerer. An annotation that requires a figure or lacks uniquely mappable text is excluded as a whole. Questions without a usable textual reference are counted. [QASPER paper](https://aclanthology.org/2021.naacl-main.365/) · [Authors’ dataset](https://huggingface.co/datasets/allenai/qasper) |
| HotpotQA, distractors | A question's ten supplied Wikipedia passages, with the title at the start of each passage. We take 32 bridge and 32 comparison questions at evenly spaced indices within their validation categories. | Every annotated supporting sentence from both source articles. [HotpotQA dataset and evaluation](https://hotpotqa.github.io/) |
| HotpotQA, pooled search | All distinct passages from those same 64 cases in one index. Each question searches the entire index with the same ranking rules and evidence labels. | The same supporting sentences. This is a local pooled-corpus experiment. The official full-wiki task searches a much larger collection. |

The suite evaluates the public default and fixed controls with two rankers. It compares individual sentences, blocks, greedy packing and semantic merging at 500 UTF-16 units, priority merging at 250/0.5 and 500/0.3, 0.5 and 0.7, and 128-token windows with a 32-token overlap. Window edges move to complete Unicode characters if necessary. Four additional size-500 configurations measure a flattened-input control, the document-relative cutoff, a strict 256-token chunk budget, and a ceiling of two priority passes.

CUAD passes the original contract whitespace to the chunker. QASPER supplies headings, paragraphs and captions as blocks. HotpotQA separates article titles from passage bodies. The flat control receives the same words and labels with whitespace normalized. All methods share the vectors for identical strings. One `cl100k_base` tokenizer supplies the synchronous chunk budget and source offsets. The dense ranker uses OpenAI cosine similarity. BM25 uses lowercased Unicode word counts and document frequencies over the query's pool, with `k1=1.2` and `b=0.75`. Both break ties by source order.

Each ranked context gets **256, 512 or 1,024 source tokens** from the document's `cl100k_base` encoding. A standalone separator token between adjacent chunks is charged to the following chunk. The last chunk is clipped to the remaining budget. Overlapping windows spend budget again for repeated tokens. A gold token earns credit once, at its actual position in its source document. Evidence split over multiple retrieved chunks counts toward the same answer.

For a disjoint chunking policy, the scorer checks that every source token belongs to exactly one output chunk. It reports an error if a boundary cuts through a source token. All sampled source documents passed this check. A chunk that exceeds a hard token cap still occupies its source position. Only eligible chunks count toward index costs and retrieval scores. A pool with no eligible chunks delivers zero tokens and earns zero evidence credit.

- **Evidence recall** is the fraction of annotated evidence tokens delivered, averaged over questions. **Context precision** is the number of distinct gold tokens delivered divided by all delivered tokens, also averaged over questions. With multiple answerers, the scorer chooses one answerer's reference by highest recall and breaks ties by precision.
- **Complete** counts questions for which the context contains every token of a valid reference. **Budget feasible** counts questions where at least one reference could fit if every selected token were useful. Whole-paragraph requirements can make complete coverage difficult even when a reader could infer the answer from a shorter excerpt.
- The examples include the governing-law query in the longest sampled contract that has one, the first paper question requiring multiple annotated paragraphs from every answerer, and the first bridge and comparison questions. Their logged document indices and half-open token ranges show what the default dense retriever actually delivered.
- The provider counts describe building the chunk index with output embeddings. BM25 reuses the same chunk text for lexical ranking. The overlapping-window baseline models one dense indexing batch per document.

Retrieval benchmarks such as BEIR also use rank-based metrics including nDCG and Recall@k. A token budget makes comparisons across chunk sizes meaningful here. LegalBench-RAG measures overlap with cited source spans. End-to-end benchmarks such as RAGBench additionally evaluate how faithfully a generated response uses the supplied context. This suite measures the evidence a generator would receive. [BEIR evaluation](https://github.com/beir-cellar/beir) · [LegalBench-RAG](https://github.com/zeroentropy-ai/legalbenchrag) · [RAGBench metrics](https://arxiv.org/html/2407.11005v2)

### Tune the priority merge cutoff

The first command sweeps fixed cutoffs on the two historical cohorts and writes the chosen settings. The second scores those settings, the historical 0.5 control and greedy packing on new sources. Run both from the repository root with fresh output paths.

```sh
node benchmarks/cutoff-study.mjs calibrate benchmarks/.cache/cutoff-calibration.json
node benchmarks/cutoff-study.mjs confirm benchmarks/.cache/cutoff-calibration.json benchmarks/results/cutoff-confirmation.json
```

### Compare centroid passes and pair order

The centroid experiments are archived. Apply the study patch with `git apply` in a disposable checkout of `0bc7e8f`. In its `benchmarks/results/` directory, place the frozen cutoff report and Markdown sample manifest under their original names with LF line endings. The study hashes their exact bytes. Run `npm ci`, make the cached vectors available under `benchmarks/.cache`, then run the commands below from that checkout. [Study patch](baselines/2026-11-24-centroid-passes.patch) · [Frozen cutoff report](results/2026-11-24-retrieval-budget-cutoffs.json) · [Markdown sample manifest](results/2026-11-23-markdown-samples.json)

```sh
node benchmarks/centroid-pass-study.mjs benchmarks/results/centroid-sweeps.json
node benchmarks/centroid-pass-study.mjs benchmarks/results/centroid-pair-order.json --pairs
```

The first command compares sequential sweeps with full-text priority rounds. The second compares leftmost-first with highest-cosine-first centroid pairs. Both replay the frozen vectors. Each character in a `hits` string records one question's complete-evidence outcome in the cutoff report's order.

To confirm the selected leftmost-first schedule on new sources, run the following command. It includes contracts outside the earlier CUAD test partition, fresh papers and two fresh multi-hop indexes. It uses the usual embedding credentials on a cold run and reuses checksummed batches on replay.

```sh
node benchmarks/centroid-pass-study.mjs benchmarks/results/centroid-fresh.json --confirm
```

## Compare Markdown retrieval

The Markdown study uses fresh group-disjoint samples, checked against the source and annotation hashes in the frozen manifest. It selects the common body budget on plain sentence packing, then compares section-aware packing with fixed-boundary and rescored merges. The next run measures context on the selected bodies. The final run evaluates the frozen shortlist alongside the plain-text defaults, matched token controls and overlapping windows.

```sh
node benchmarks/markdown-study.mjs size size.json
node benchmarks/markdown-study.mjs compare comparison.json size.json
node benchmarks/markdown-study.mjs context context.json comparison.json
node benchmarks/markdown-study.mjs final final.json context.json
node benchmarks/markdown-study.mjs confirm confirmation.json final.json fixed-document
node benchmarks/markdown-study.mjs context fixed-context.json comparison.json fixed-document
```

Each command takes a new output path. The study uses the same model, tokenizer, credentials and provider limits as the historical RAG suite. It records the literal inputs alongside each checksummed vector batch and verifies the model, dimension and input order against the batch key on replay. Different merge orders and batch compositions can reuse individual texts. Logical cold indexing costs count each policy's own calls, including singleton batches and repeated scoring inputs. Provider usage records paid cache misses separately. Peak RSS is the process high-water mark through that measurement. Timing includes retrieval, replay and any API calls.

The confirmation command evaluates the already-selected original-boundary strategy at both the public character setting and the matched token setting on a third, group-disjoint sample. The final context command reuses its calibration bodies for the predeclared heading comparison.

To reproduce the automatic policy comparison, run calibration first and pass its report to the independent fourth split.

```sh
node benchmarks/markdown-study.mjs rules rules.json
node benchmarks/markdown-study.mjs validate-rules rule-validation.json rules.json
node benchmarks/markdown-study.mjs replicate-rules rule-replication.json rules.json
```

The six primary settings are 500, 1,024 and 2,048 characters and 128, 256 and 512 tokens. The runner scores the actual document layouts selected by each rule, including mixed-policy HotpotQA pools. Budget-only rules reuse the corresponding full-policy measurement at each setting. The JSON grid identifies those measurements. Bootstrap draws keep a question's outcomes across all six settings in the same independent group. Both validation reports also include two mixed-cap diagnostics. The larger replication uses the frozen shortlist, report-disjoint FinQA test data and four independent 32-question multi-hop pools.

In a six-setting comparison, a question counts as a win if the rule recovered its complete evidence at more settings than the control. The paired difference and interval use the magnitude of each question's change.

The external comparison runs the public API, reference recursive splitters, sentence packing and overlapping token windows on the same 676 questions. It reports dense, BM25 and hybrid retrieval. Alongside the fixed token budgets, `top3` and `top5` measure evidence in whole ranked chunks and record their actual token cost, including separators. Install the pinned reference implementation in the ignored benchmark cache and pass a new output path.

```sh
npm install --prefix benchmarks/.cache/reference --no-save --package-lock=false --ignore-scripts @langchain/textsplitters@1.0.2 @langchain/core@1.5.0
node --max-old-space-size=6144 benchmarks/markdown-study.mjs baselines retrieval-baselines.json
```

The semantic comparison uses the same recursive installation and the published Python splitter. It evaluates the 676 retrieval questions and all span-annotated specific queries from the QMSum test meetings, first with their source layout and then with whitespace collapsed. On Windows run

```powershell
python -m venv benchmarks/.cache/semantic-python
.\benchmarks\.cache\semantic-python\Scripts\python.exe -m pip install langchain-experimental==0.4.2 langchain-community==0.4.2 langchain-core==1.8.4 numpy==2.5.5
node --max-old-space-size=4096 benchmarks/semantic-study.mjs semantic-formatting.json .\benchmarks\.cache\semantic-python\Scripts\python.exe
```

On macOS and Linux use the environment's `bin/python` in both commands. Python 3.14 was used for the recorded run. The native splitter receives the same cached OpenAI vectors that the Node benchmark uses. Its default and requested-chunk-count configurations retain their original passage lengths. A third configuration subdivides only passages that exceed 256 tokens. [Semantic splitter](https://github.com/langchain-ai/langchain-experimental/blob/main/libs/experimental/langchain_experimental/text_splitter.py) · [Meeting annotations](https://github.com/Yale-LILY/QMSum)

All arms search the same sources. QASPER uses the paper's heading hierarchy. FinQA includes pre-table prose, the table and post-table prose with offsets keyed by the annotation IDs. A financial hit requires every annotated row and prose span. The primary score averages the four dataset complete-evidence rates at 512 delivered tokens with pooled HotpotQA. The diagnostic shortlist searches each question's supplied articles. Each report also records scores at 256 and 1,024 delivered tokens, per-question outcomes at 512 tokens and paired group bootstrap intervals. [Frozen sample IDs](results/2026-11-23-markdown-samples.json)

### Replay the Markdown review

Apply the study patch in a disposable checkout of `7b3d07a`. Install dependencies and use the same embedding cache as the Markdown study. The first three commands use the historical parser. The remaining commands take the absolute path of the updated parser in a second checkout. The results include source checksums, individual question outcomes, paired intervals and delivered token counts. Revision `7b3d07a` also retains the original QASPER sentence-unit experiment. [Study patch](baselines/2026-11-24-markdown-review.patch) · [Recorded results](results/2026-11-24-markdown-review.json)

```powershell
node benchmarks/review-controls.mjs review-results.json
node benchmarks/review-controls.mjs review-extra.json extra
node benchmarks/review-turns.mjs review-turns.json
$env:REVIEW_MARKDOWN_PARSER = (Resolve-Path ../updated/src/markdown.js).Path
node benchmarks/review-controls.mjs review-updated.json updated
foreach ($split in 'confirmation', 'rules-test', 'replication') {
    node benchmarks/review-controls.mjs "public-$split.json" public $split
}
node benchmarks/review-summary.mjs markdown-review.json
```

### Compare chunking modes and retrieval limits

Use the same vector cache and pinned recursive reference as the Markdown baseline. Run each command with a new result path.

```sh
node --max-old-space-size=6144 benchmarks/mode-study.mjs chunking-modes.json
node --max-old-space-size=4096 benchmarks/paragraph-study.mjs paragraph-modes.json
node --max-old-space-size=4096 benchmarks/strategy-sizes.mjs strategy-sizes.json
```

The first command exercises the public Markdown strategies and zero-overlap recursion. It compares packing with zero overlap and with a whole-unit overlap target of 25% of the body-token limit. It also tests rules that know the retriever's hit and token limits. Development replays the 676 review questions. Two additional samples use new contracts, papers, financial reports and multi-hop article pools. Mixed document policies rerank each pool as a single index. The report retains per-query hits, delivered tokens, cold indexing work and paired source-group intervals. [Markdown results](results/2026-11-24-chunking-modes.json) · [FinQA source revision](https://github.com/czyssrs/FinQA/tree/0f16e2867befa6840783e58be38c9efb9229d742)

The second command compares blank-line paragraphs, individual sentences, greedy packing, semantic merging and recursion on plain contracts and meeting transcripts. The first two commands run the native recursive reference and repeat it with a hard token cap on any oversized output. [Plain-text results](results/2026-11-24-paragraph-modes.json) · [Findings and mode recommendation](LOG.md#results-and-recommended-modes)

The third command compares 500 and 1,024 UTF-16 code units **per chunk**, with no hard token cap and zero overlap. It holds the hit count and total token budget **per query** fixed within each comparison. It reuses the two Markdown samples and evaluates plain contracts and meeting transcripts separately. The report includes per-question outcomes, cold indexing work and paired source-group intervals. [Size results and default decisions](LOG.md#2026-11-24--character-targets-for-the-public-strategies)

### Audit automatic strategy and size selection

Run the development, confirmation and historical comparisons from the repository root. Use fresh output filenames. The first command freezes one fixed strategy and size per format. The second searches new source groups at all twelve combinations and tests four source-only rules. It scores the original SQuAD and WikiSection objectives separately. The third replays the five earlier Markdown samples, the confirmation sample, original and flattened sources, and the published recursive and semantic controls at their measured token budgets.

```sh
node --max-old-space-size=4096 benchmarks/auto-study.mjs development auto-dev.json
node --max-old-space-size=4096 benchmarks/auto-study.mjs confirmation auto-confirm.json auto-dev.json
node --max-old-space-size=3072 benchmarks/auto-history.mjs auto-history.json auto-dev.json
```

For the model-transfer check, use the same development file with the larger encoder. The following PowerShell commands can run in a separate shell. Both encoders use 1,536 dimensions. Cache entries are keyed by model, dimension and exact input. Each study compares the public default of the checkout under test. Explicit `pack/500` (Markdown) and `semantic/500` (text) reproduce the former defaults. [Results and release decision](LOG.md#2026-11-24--auditing-automatic-strategy-and-size-selection)

```powershell
$env:SEMACHUNK_BENCHMARK_MODEL = 'text-embedding-3-large'
node --max-old-space-size=3072 benchmarks/auto-study.mjs transfer auto-transfer.json auto-dev.json
```

Run `node benchmarks/auto-history.mjs auto-limits.json auto-dev.json limits` with either encoder to compare the same Markdown character target with and without an additional hard token cap and replay the older structural mode rule. With the default encoder, `node benchmarks/auto-history.mjs auto-unused.json auto-dev.json unused` compares the public Markdown default with packing at 500 and 2,048 characters after excluding the source IDs from the archived studies and both audit splits. The transfer report identifies the confirmation sources. JSON delivery limits of `null` mean unlimited hits or tokens.

Run `node benchmarks/dialogue-size.mjs dialogue.json` with either encoder for the independent transcript check. It joins scenes within each episode, verifies all answer offsets from the pinned FriendsQA release and retrieves within that episode. The primary profile is five hits sharing 512 delivered tokens. [Source and annotations](https://github.com/emorynlp/FriendsQA)

### Compare overlap after Markdown merging

The context-expansion study is archived. Its runner and commands are in revision `0bc7e8f` under `benchmarks/README.md`. For the original same-round fallback runs, use `0e78990` for overlapping passages and `5261906` for expanded embedding inputs. [Document results](results/2026-11-24-expansion-settings.json) and [independent meeting results](results/2026-11-24-expansion-meetings.json)

## Run the large-document benchmark

Run `node benchmarks/markdown-performance.mjs` for the public Markdown entry point. An optional output path saves a new JSON report. A second argument sets the character target, for example `node benchmarks/markdown-performance.mjs performance.json 1024`. Each workload runs in its own process with one warmup and three timed iterations. The inputs include repeated and unique paragraphs, fenced code and tables in either one long section or 2,048 short sections.

```sh
npm run benchmark:merge
npm run benchmark:merge -- --compare ../semachunk-reference --output benchmarks/results/merge-comparison.json
```

This benchmark runs the public API on 2,048 and 16,384 unique sentences with eight-dimensional vectors and on 4,096 sentences with dense 384-dimensional vectors. One workload changes topic every eight sentences and another changes topic at every sentence. Deterministic topic vectors make provider latency negligible. Each case records seven timed runs after warm-up, their median, provider call and input counts, and a checksum of the output boundaries. With a reference checkout, the runner alternates implementation order. Run it on an idle machine and compare medians for each workload.

### Uncapped semantic groups and neighbor weighting

The [study](results/2026-11-27-context-mixtures.md) compares structural blocks, semantic hierarchy and adjacent-sentence groups on whole source documents. Run from the repository root with the reviewed source collections from the preceding studies, Node dependencies, Python with NumPy, and the benchmark's embedding credentials. The blind reader uses the same provider account. Source assets and restartable per-document indexes live under `benchmarks/.cache`. The result archives retain the development selections, the full macro sweep, per-question outcomes for the finalists, citation corrections, and the independent reader assessments.

```powershell
$env:OPENBLAS_NUM_THREADS = "1"
python benchmarks/mixture-data.py
python benchmarks/mixture-data.py --curated
python benchmarks/mixture-run.py index --jobs 2
python benchmarks/mixture-run.py score --fold development
python benchmarks/mixture-analysis.py freeze
python benchmarks/mixture-run.py score --fold confirmation
python benchmarks/mixture-run.py score --fold fresh
python benchmarks/mixture-analysis.py freeze --check
python benchmarks/mixture-analysis.py summarize
python benchmarks/mixture-run.py trace --fold fresh
python benchmarks/mixture-reader.py --grounded
python benchmarks/mixture-placebo.py
python benchmarks/mixture-audit.py
python benchmarks/mixture-run.py audit --fold fresh
python benchmarks/mixture-reader.py --grounded --audited
python benchmarks/mixture-findings.py
python benchmarks/mixture-verify.py
```

The historical context-retrieval command uses `--legacy-fiction` to reproduce the earlier importer. The new study verifies the corrected story text against the published historical hashes. Embedding replay, immutable source checksums, frozen model snapshots for the readers and cached prompt responses support repeated scoring. Live model requests can still vary on a cold cache.

### Paragraph and section boundaries and finer weights

The [follow-up](results/2026-11-27-scope-weights.md) uses the preceding study's full mixture indexes and audited replication citations. From the repository root run the commands below with NumPy available. Generating the chart additionally uses Matplotlib. The boundary experiment embeds newly formed passages on cache misses.

```powershell
$env:OPENBLAS_NUM_THREADS = "1"
python benchmarks/scope-weights-source.py
node benchmarks/scope-weights-wrap.mjs
python benchmarks/scope-weights.py weights --jobs 4
python benchmarks/scope-weights.py scopes --jobs 3
python benchmarks/scope-weights-report.py
python benchmarks/scope-weights-report.py verify
python benchmarks/scope-weights-report.py plot
```

The query follow-up runs two SQLite vector searches, checks which passages can contain complete answers, and tests joins between adjacent paragraphs in the same section. It includes a pooled search across all 69 replication documents. [Results and reproduction commands](results/2026-11-27-query-parents.md)

The hierarchy follow-up compares paragraph, sentence and multilevel retrieval keys, counts distinct stored vectors, randomizes cuts at sentence ends, and tests list and section context. [Results and reproduction commands](results/2026-11-27-hierarchy-probes.md)

The document retrieval follow-up scores complete paragraphs, enclosing multi-paragraph sections and whole documents. It also runs the public parser, index and citation renderer on all replication sources. [Results and reproduction commands](results/2026-11-27-document-routing.md)

The bounded passage study tests hard ceilings on complete reading passages, including neighboring text. It measures whole-source coverage, compares neighbor scoring weights and counts the vectors required for paragraph, individual sentence and grouped sentence keys. [Results and reproduction commands](results/2026-11-27-bounded-passages.md)

The structural-limit study sizes upper tree branches separately from within-paragraph merges. It selects compact defaults on development and compares all four strategies and the combined index on identical questions and reading limits. [Mode comparison and reproduction commands](results/2026-11-27-structural-limits.md)

The paragraph ranking study retunes both hierarchical strategies and tests whether neighboring paragraphs improve retrieval. It compares single and combined indexes on 58 new documents and measures how often a second layout finds evidence missed by the first. [Scores, example hits and reproduction commands](results/2026-11-27-paragraph-ranking.md)

The neighbor threshold study crosses hierarchical split cutoffs with vector weighting, joint re-embedding, retrieval through a structural parent, and the number of neighboring chunks a reader sees. [Results and reproduction](results/2026-11-27-neighbor-threshold.md)

The passage placement study sweeps 16 cutoffs with a 512-token reading budget and compares semantic centres with equally many evenly spaced centres. [Cutoff curves and matched placement results](results/2026-11-27-passage-placement.md)

The Mastra comparison measures native chunk retrieval, then tests paragraph scoring, neighbour context and two-layout search against the Semachunk combined index on the same questions. [Head-to-head results and reproduction](results/2026-11-27-mastra-comparison.md)

The government HTML experiment compares the same pages before and after Turndown conversion in both systems and isolates the effect of paragraph scoring. [HTML versus Markdown results](results/2026-11-28-html-markdown.md)

The native HTML follow-up tests heading passages, grouping short sections and ranking their returned text. It reports the full validation scores with each HTML change and the Semachunk–Mastra comparison with raw HTML excluded. [HTML handling and overall scores](results/2026-11-28-html-handling.md)

The production parser study measures HTML and Markdown through their shared chunking pipeline with the original ranking weights. It includes an independent four-site search and a replay of all non-HTML validation layouts. [Parser results and reproduction](results/2026-11-28-html-parser.md)

The retrieval finalists were rerun on 1,759 questions with the current parser and heading-aware paragraph scoring available to both systems. [Semachunk and Mastra retrieval results](results/2026-11-28-mastra-finalists.md)

## Measure embedding cache memory

`npm run benchmark:memory` compares the default cache with a 256-vector cache on 4,096 sentences and 1,536-dimensional Float32 embeddings. Each policy runs in its own Node process. The report records live ArrayBuffer bytes above baseline after garbage collection at provider entry, the number of texts embedded and the output boundary checksum. These samples measure vector storage between batches. Allocations inside a batch and other JavaScript heap objects also contribute to process memory.
