import { DEFAULT_CONFIG } from '../config.js';
import { tokenBudget } from './token-limit.js';

export function sentenceSizeLimit({maxSentenceSize = DEFAULT_CONFIG.MAX_SENTENCE_SIZE, countTokens,
    sizeUnit = countTokens ? 'tokens' : 'characters'} = {}) {
    if (maxSentenceSize !== Infinity && (!Number.isSafeInteger(maxSentenceSize) || maxSentenceSize < 1)) {
        throw new RangeError('maxSentenceSize must be a positive safe integer or Infinity.');
    }
    if (!['characters','tokens'].includes(sizeUnit)) throw new TypeError('Invalid sentence sizeUnit.');
    if (maxSentenceSize === Infinity) return;
    if (sizeUnit === 'tokens' && typeof countTokens !== 'function') throw new TypeError('Token sentence sizing requires countTokens.');
    return {size:maxSentenceSize,characters:sizeUnit === 'tokens' ? Infinity : maxSentenceSize,
        fits:sizeUnit === 'tokens' ? tokenBudget(maxSentenceSize,countTokens,'') : text=>text.length<=maxSentenceSize};
}

// Subdivide an already recognized sentence. Preserve source offsets and attach
// punctuation to the left piece; surrounding whitespace does not consume its budget.
// These are parsing units, not mandatory chunk boundaries: later stages may merge them.
export function sentenceSpans(source, start, end, limit, protectedSpans = []) {
    if (!limit) return [[start,end]];
    const fits = (a,b)=>limit.fits(source.slice(a,b).trim());
    if (fits(start,end)) return [[start,end]];
    const protectedUnits = protectedSpans.filter(([a,b])=>a<end && b>start && fits(a,b));
    const inside = position=>protectedUnits.find(([a,b])=>a<position && position<b);
    const previous = position=>position-(source.codePointAt(position-2)>0xffff ? 2 : 1);
    const next = position=>position+(source.codePointAt(position)>0xffff ? 2 : 1);
    function boundary(position) {
        return position>start && source.codePointAt(position-1)>0xffff ? position-1 : position;
    }
    function prefixEnd(a,b) {
        if (limit.characters !== Infinity) return boundary(Math.min(b,a+limit.characters));
        // Token counts need not be additive. Check each actual candidate rather
        // than estimating tokens from words or summing separately tokenized pieces.
        // Grow a local probe rather than repeatedly tokenizing the entire
        // remaining suffix of a very long sentence.
        let lo=a, hi=boundary(Math.min(b,a+limit.size));
        if (hi===a) hi=next(a);
        while (fits(a,hi)) {
            lo=hi;
            if (hi===b) return hi;
            hi=boundary(Math.min(b,a+2*(hi-a)));
        }
        while (hi-lo>1) {
            const mid=boundary(lo+Math.floor((hi-lo)/2));
            if (mid<=lo) break;
            if (fits(a,mid)) lo=mid;
            else hi=mid;
        }
        return lo;
    }
    const spans=[];
    let a=start;
    while (a<end) {
        let content=a;
        while (content<end && /\s/u.test(source[content])) content++;
        if (content===end) { spans.push([a,end]); break; }
        let bound=prefixEnd(content,end);
        const atom=inside(bound);
        if (atom) bound=atom[0]>content ? atom[0] : fits(content,atom[1]) ? atom[1] : bound;
        while (bound<end && /\s/u.test(source[bound]) && !inside(bound+1)) bound++;
        if (bound===end) { spans.push([a,end]); break; }
        let cut;
        // Prefer any punctuation separator over whitespace, even when the space
        // would produce a fuller piece. Formatting and fitting links/code stay whole.
        for (const punctuation of [true,false]) {
            for (let i=bound; i>content;) {
                const stop=i;
                i=previous(i);
                const character=source.slice(i,stop);
                if (!(punctuation ? /\p{P}/u : /\s/u).test(character)) continue;
                if (protectedUnits.some(([from,to])=>from<=i && i<to) || !fits(content,stop)) continue;
                cut=stop;
                break;
            }
            if (cut!==undefined) break;
        }
        // One Unicode code point is indivisible, even when its UTF-16 width or
        // tokenizer cost exceeds the requested limit. Never emit half a surrogate.
        cut ??= bound>content ? bound : next(content);
        while (cut<end && /\s/u.test(source[cut]) && !inside(cut+1)) cut++;
        spans.push([a,cut]);
        a=cut;
    }
    return spans;
}
