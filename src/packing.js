import { createJoinCheck, sentenceTokenLimit, splitSpans } from './token-limit.js';
import { collapseRuns } from './offsets.js';
import { sentenceSpans } from './sentence-limit.js';

// The inclusive endpoints refer to original units. Each new chunk must take
// at least one new unit, even if the requested overlap fills the previous chunk.
export function* packedRanges(count, canAppend, fitsOverlap) {
    let first = 0;
    for (let next = 1; next < count; next++) {
        if (canAppend(first, next)) continue;
        yield [first, next - 1];
        if (fitsOverlap) {
            first++;
            while (first < next && !(fitsOverlap(first, next - 1) && canAppend(first, next))) first++;
        } else first = next;
    }
    if (first < count) yield [first, count - 1];
}

export function packSentences(sentences, maxChunkSize, fits, fitsOverlap, record, sentenceLimit) {
    const source = sentences.join(' '), spans=[];
    let position=0;
    for (const sentence of sentences) {
        for (const [a,b] of sentenceSpans(source,position,position+sentence.length,sentenceLimit)) {
            const raw=source.slice(a,b), text=raw.trim();
            if (text) {
                const start=a+raw.length-raw.trimStart().length;
                spans.push([start,start+text.length]);
            }
        }
        position+=sentence.length+1;
    }
    if (!spans.length) return [];
    const bodies=spans.map(([a,b])=>source.slice(a,b));
    const limit = sentenceTokenLimit(bodies, fits);
    const canJoin = createJoinCheck(maxChunkSize,limit);
    const span = (first, last) => source.slice(spans[first][0], spans[last][1]);
    const ranges = packedRanges(spans.length,
        (first, next) => {
            // A forced cut can be inside a word. Rejoin using the original gap,
            // rather than inserting the space used between natural sentences.
            return canJoin(span(first,next-1),bodies[next],source.slice(spans[next-1][1],spans[next][0]));
        },
        fitsOverlap && ((first, last) => fitsOverlap(span(first, last))));
    const chunks = [];
    for (const [first,last] of ranges) {
        const body = span(first,last);
        let offset = 0;
        for (const part of limit?.oversized.get(body) ?? [body]) {
            chunks.push(part);
            if (record) {
                const start = body.indexOf(part,offset);
                record(spans[first][0]+start,spans[first][0]+start+part.length);
                offset = start+part.length;
            }
        }
    }
    return chunks;
}

function forEachDelimiterEnd(text, delimiter, emit) {
    if (delimiter.length > text.length) return;
    // These literals cannot start or end inside a surrogate pair.
    if (!/^[\uDC00-\uDFFF]|[\uD800-\uDBFF]$/.test(delimiter)) {
        for (let i = text.indexOf(delimiter); i >= 0; i = text.indexOf(delimiter, i + delimiter.length)) {
            emit(i + delimiter.length);
        }
        return;
    }
    // KMP over complete code points. On a mismatch, reuse the longest matched
    // suffix that is also a prefix, even for runs of identical lone surrogates.
    const pattern = [...delimiter], prefixLength = new Uint32Array(pattern.length);
    function advance(matched, point) {
        while (matched && pattern[matched] !== point) matched = prefixLength[matched - 1];
        return pattern[matched] === point ? matched + 1 : 0;
    }
    for (let i = 1; i < pattern.length; i++) prefixLength[i] = advance(prefixLength[i - 1], pattern[i]);
    let matched = 0, end = 0;
    for (const point of text) {
        end += point.length;
        matched = advance(matched, point);
        if (matched === pattern.length) {
            emit(end);
            matched = 0;
        }
    }
}

export function chunkDelimited(source, separator, { strategy, maxChunkSize, fits, fitsOverlap }) {
    const { text, sourceOffset } = collapseRuns(source, /\r\n/g, '\n');
    const delimiter = separator.replaceAll('\r\n', '\n');
    const records = [], split = new Map();
    function record(a, b) {
        const raw = source.slice(a, b), body = raw.trim();
        if (!body) return;
        const start = b - raw.trimStart().length, end = start + body.length;
        if (fits && !fits(body)) {
            split.set(records.length, splitSpans(source, start, end, (i, j) => fits(source.slice(i, j))));
        }
        records.push([start, end]);
    }
    let cursor = 0;
    forEachDelimiterEnd(text, delimiter, end => {
        record(cursor, sourceOffset(end - delimiter.length));
        cursor = sourceOffset(end);
    });
    record(cursor, source.length);

    const body = (i, j) => source.slice(records[i][0], records[j][1]);
    const ranges = packedRanges(records.length, (i, j) => strategy === 'pack' &&
        records[j][1] - records[i][0] <= maxChunkSize && !split.has(i) && !split.has(j) &&
        (!fits || fits(body(i, j))), fitsOverlap && ((i, j) => fitsOverlap(body(i, j))));
    const chunks = [];
    for (const [i, j] of ranges) {
        for (const [start, end] of split.get(i) ?? [[records[i][0], records[j][1]]]) {
            chunks.push({ text: source.slice(start, end), sourceRanges: [{ start, end, outputStart: 0 }] });
        }
    }
    return chunks;
}
