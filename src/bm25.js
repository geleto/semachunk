export function words(text) {
    return text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
}

function standardize(scores) {
    const mean = scores.reduce((sum, score) => sum + score, 0) / scores.length;
    let squared = 0;
    for (const score of scores) squared += (score - mean) ** 2;
    const scale = Math.max(1e-9, Math.sqrt(squared / scores.length));
    for (let i = 0; i < scores.length; i++) scores[i] = (scores[i] - mean) / scale;
}

// Distinct structural windows supply the corpus statistics. Each candidate keeps
// its own position even when several candidates display exactly the same text.
export function createBM25Index(passages) {
    const texts = new Map(), reference = new Set();
    const passageIds = new Uint32Array(passages.length);
    for (const [i, {text, structural}] of passages.entries()) {
        if (!texts.has(text)) texts.set(text, texts.size);
        const id = texts.get(text);
        passageIds[i] = id;
        if (structural) reference.add(id);
    }

    const textCount = texts.size;
    const referenceCount = reference.size || textCount;
    const lengths = new Uint32Array(textCount);
    const postings = new Map();
    let referenceLength = 0;
    for (const [text, id] of texts) {
        const tokens = words(text);
        lengths[id] = tokens.length;
        const inReference = !reference.size || reference.has(id);
        if (inReference) referenceLength += tokens.length;
        const counts = new Map();
        for (const term of tokens) counts.set(term, (counts.get(term) ?? 0) + 1);
        for (const [term, count] of counts) {
            let posting = postings.get(term);
            if (!posting) {
                posting = {documentFrequency: 0, matches: []};
                postings.set(term, posting);
            }
            if (inReference) posting.documentFrequency++;
            posting.matches.push(id, count);
        }
    }

    // Store each term's weight once, interleaved with its passage ID.
    const averageLength = referenceLength / referenceCount || 1;
    for (const {documentFrequency, matches} of postings.values()) {
        const idf = Math.log1p((referenceCount - documentFrequency + 0.5) / (documentFrequency + 0.5));
        for (let i = 0; i < matches.length; i += 2) {
            const count = matches[i + 1];
            const norm = 1.2 * (0.25 + 0.75 * lengths[matches[i]] / averageLength);
            matches[i + 1] = idf * 2.2 * count / (count + norm);
        }
    }

    return function blend(ranking, terms) {
        const byText = new Float64Array(textCount);
        for (const term of new Set(terms)) {
            const posting = postings.get(term);
            if (!posting) continue;
            const {matches} = posting;
            for (let i = 0; i < matches.length; i += 2) byText[matches[i]] += matches[i + 1];
        }
        const lexical = Float64Array.from(passageIds, id => byText[id]);
        if (lexical.every(score => score === lexical[0])) return;
        const dense = Float64Array.from(ranking, hit => hit.score);
        standardize(dense);
        standardize(lexical);
        for (let i = 0; i < ranking.length; i++) ranking[i].score = 0.85 * dense[i] + 0.15 * lexical[i];
    };
}
