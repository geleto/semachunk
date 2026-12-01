import { splitSpans } from './token-limit.js';
import { sentenceEnds, sentenceLocale } from './sentences.js';
import { lineChildren, sectionTree } from './hierarchy.js';
import { sentenceSizeLimit, sentenceSpans } from './sentence-limit.js';

const containers = new Set(['list', 'listItem', 'blockquote', 'footnoteDefinition', 'article', 'section']);
const inlineAtoms = new Set(['inlineCode', 'link', 'linkReference', 'image', 'imageReference', 'footnoteReference']);
const inlineFormatting = new Set(['emphasis', 'strong', 'delete']);
const barriers = new Set(['yaml', 'definition', 'thematicBreak']);

function omitted(node) {
    if (node.type === 'paragraph') return node.children.every(c => c.type === 'text' && !/\S/u.test(c.value));
    if (node.type === 'html') return !node.value.replace(/<!--[\s\S]*?(?:-->|$)/g, '').trim();
    return node.type === 'definition' || (node.type === 'footnoteDefinition' && !node.children.length);
}

function headingText(node) {
    if (node.type === 'html') return '';
    if (node.type === 'break') return ' ';
    return node.children ? node.children.map(headingText).join('') : node.alt ?? node.value ?? node.label ?? '';
}

// Most units are one source slice. Only continuations need a sequence of
// source ranges and generated strings. Generated positions have no source.
function raw(start, end, kind) {
    return { start, end, kind };
}

function partsText(source, parts) {
    return parts.map(p => typeof p === 'string' ? p : source.slice(...p)).join('');
}

export function structuredText(source, unit) {
    return unit.parts ? partsText(source, unit.parts) : source.slice(unit.start, unit.end);
}

export function structuredResult(source, unit) {
    const sourceRanges = [];
    let outputStart = 0;
    for (const part of unit.parts ?? [[unit.start, unit.end]]) {
        if (typeof part === 'string') outputStart += part.length;
        else {
            const [start, end] = part;
            if (end > start) sourceRanges.push({ start, end, outputStart });
            outputStart += end - start;
        }
    }
    return { text: structuredText(source, unit), sectionId: unit.sectionId, headingPath: [...unit.headingPath], sourceRanges };
}

export function readStructuredUnits(source, options, root, hierarchical, bom = 0, inherited = {}) {
    let {maxChunkSize = 500, fits, locale, excludeNonLetterSentences} = options;
    const sentenceLimit = 'sentenceLimit' in options ? options.sentenceLimit : sentenceSizeLimit(options);
    locale = sentenceLocale(locale);
    const offset = p => bom + p.offset;
    const lineStart = node => offset(node.position.start) + 1 - node.position.start.column;
    const within = text => !fits || fits(text);
    const wholeFits = (a, b) => b - a <= maxChunkSize && within(source.slice(a, b));

    function continuation(node) {
        return source.slice(lineStart(node), offset(node.position.start))
            .replace(/(?:\d+[.)]|[-+*]|\[\^[^\]]+\]:)(?=[ \t])/g, mark => ' '.repeat(mark.length));
    }

    function leaf(start, end, kind, prefix = '', protectedSpans = [], continuationStart = start) {
        function make(a, b) {
            const unit = raw(a, b, kind);
            if (prefix && a !== continuationStart && !/[\r\n]/.test(source[a - 1])) unit.parts = [prefix, [a, b]];
            return unit;
        }
        const check = (a, b) => within(structuredText(source, make(a, b)));
        if (check(start, end)) return [make(start, end)];
        const spans = splitSpans(source, start, end, check, { protectedSpans });
        if (prefix && spans.some(([a, b]) => !check(a, b))) return leaf(start, end, kind, '', protectedSpans);
        return spans.map(([a, b]) => make(a, b));
    }

    function sentences(node) {
        const a = offset(node.position.start), b = offset(node.position.end), atoms = [], hardBreaks = [], markers = [];
        function collect(child) {
            if (inlineAtoms.has(child.type)) atoms.push([offset(child.position.start), offset(child.position.end)]);
            else if (hierarchical && child.type === 'break') hardBreaks.push(offset(child.position.end));
            else if (child.children) {
                let closing;
                if (inlineFormatting.has(child.type)) {
                    const start = offset(child.position.start), end = offset(child.position.end);
                    const width = child.type === 'strong' || child.type === 'delete' && source.startsWith('~~',start) ? 2 : 1;
                    markers.push({start,end:start+width,opening:true});
                    closing = {start:end-width,end,opening:false};
                }
                const all = child.children;
                for (let i = 0; i < all.length; i++) {
                    if (all[i].position) { collect(all[i]); continue; }
                    // A GFM literal autolink transform can replace a run of text
                    // with positionless siblings. Protect its enclosing source gap.
                    const first = i;
                    while (i + 1 < all.length && !all[i + 1].position) i++;
                    if (all.slice(first, i + 1).some(n => inlineAtoms.has(n.type))) {
                        atoms.push([offset(all[first - 1]?.position.end ?? child.position.start),
                            offset(all[i + 1]?.position.start ?? child.position.end)]);
                    }
                }
                if (closing) markers.push(closing);
            }
        }
        collect(node);
        // Formatting is transparent when finding sentences, but the returned
        // slices and size checks still use the original Markdown. Keep closing
        // markers with the preceding text and opening markers with the next text.
        // Unlike links/code, a formatting wrapper may span several sentences.
        let markerIndex = 0;
        function* normalizedSentenceEnds(from, stop) {
            const parts = [], gaps = [];
            let cursor = from, removed = 0;
            while (markerIndex < markers.length && markers[markerIndex].start < stop) {
                const marker = markers[markerIndex++], width = marker.end-marker.start;
                parts.push(source.slice(cursor,marker.start));
                gaps.push({offset:marker.start-from-removed,width,opening:marker.opening});
                cursor = marker.end;
                removed += width;
            }
            parts.push(source.slice(cursor,stop));
            let gap = 0, shift = 0;
            for (const boundary of sentenceEnds(parts.join('').replace(/[\r\n]/g, ' '),locale)) {
                while (gap < gaps.length && (gaps[gap].offset < boundary ||
                        gaps[gap].offset === boundary && !gaps[gap].opening)) {
                    shift += gaps[gap++].width;
                }
                yield from+boundary+shift;
            }
        }
        const spans = [];
        let start = a, from = a, atom = 0;
        hardBreaks.push(b);
        for (const stop of hardBreaks) {
            for (const end of normalizedSentenceEnds(from,stop)) {
                while (atom < atoms.length && atoms[atom][1] <= end) atom++;
                if (atom < atoms.length && atoms[atom][0] < end) continue;
                if (node.contentEnd !== undefined) {
                    const raw = source.slice(start,end);
                    const a = start + raw.length-raw.trimStart().length, b = start+raw.trimEnd().length;
                    if (b>a) spans.push([a,b]);
                } else spans.push([start, end]);
                start = end;
            }
            from = stop;
        }
        const protectedSpans=[...atoms,...markers.map(m=>[m.start,m.end])].sort((a,b)=>a[0]-b[0]);
        const skipped=new Set();
        const bounded=spans.flatMap(([a,b])=>{
            const parts=sentenceSpans(source,a,b,sentenceLimit,protectedSpans);
            // Filtering concerns the original sentence. A forced numeric or
            // punctuation-only fragment must not disappear from otherwise kept prose.
            if (excludeNonLetterSentences && !/\p{L}/u.test(source.slice(a,b))) {
                for (const [start] of parts) skipped.add(start);
            }
            return parts;
        });
        return {spans:bounded, atoms, skipped};
    }

    // A fitting container can stay verbatim unless it contains something we
    // must skip. Never reintroduce a nested definition through a parent slice.
    const descend = new Set(), protectedBlocks = new Set(), headedContainers = new Set(), prose = new Map();
    function inspect(node) {
        if (omitted(node) || (hierarchical && barriers.has(node.type))) return true;
        if (node.type === 'table' || node.type === 'code') protectedBlocks.add(node);
        if (node.type === 'paragraph' && excludeNonLetterSentences) {
            const parsed = prose.get(node) ?? sentences(node);
            prose.set(node, parsed);
            if (parsed.skipped.size) descend.add(node);
        }
        if (containers.has(node.type)) {
            for (const child of node.children) {
                if (inspect(child)) descend.add(node);
                if (protectedBlocks.has(child)) protectedBlocks.add(node);
                if (child.type === 'heading' || headedContainers.has(child)) headedContainers.add(node);
            }
        }
        return descend.has(node);
    }

    function table(node, start, end) {
        const rows = node.children.slice(node.headerRows ?? 1).map(lineStart);
        if (!rows.length) return leaf(start, end, 'fragment');
        const headerEnd = rows[0], units = [];
        rows.push(end);
        function group(a, b) {
            return a === headerEnd ? raw(start, b, 'rows') :
                { ...raw(a, b, 'rows'), parts: [[start, headerEnd], [a, b]] };
        }
        for (let i = 0; i + 1 < rows.length;) {
            let j = i + 1;
            const a = rows[i];
            if (!within(structuredText(source, group(a, rows[j])))) {
                if (!i) for (const part of leaf(start, headerEnd, 'fragment')) units.push(part);
                for (const part of leaf(a, rows[j], 'fragment')) units.push(part);
            } else {
                while (j + 1 < rows.length && headerEnd - start + rows[j + 1] - a <= maxChunkSize &&
                    within(structuredText(source, group(a, rows[j + 1])))) j++;
                units.push(group(a, rows[j]));
            }
            i = j;
        }
        return units;
    }

    function code(node, start, end) {
        const mark = offset(node.position.start);
        const open = !node.verbatim && /^(`{3,}|~{3,})([^\r\n]*)(\r\n|\r|\n)/.exec(source.slice(mark, end));
        const bodyStart = open ? mark + open[0].length : start;
        let bodyEnd = end, closingMark, closingWidth;
        if (open) {
            const closeStart = offset(node.position.end) - node.position.end.column + 1;
            const closing = /^([>\t ]*)(~{3,}|`{3,})[\t ]*$/.exec(source.slice(closeStart, offset(node.position.end)));
            if (closeStart >= bodyStart && closing?.[2].startsWith(open[1]) &&
                node.position.end.line - node.position.start.line > (node.value ? node.value.split(/\r\n|[\r\n]/).length : 0)) {
                bodyEnd = closeStart;
                closingMark = closeStart + closing[1].length;
                closingWidth = closing[2].length;
            }
        }
        if (bodyStart >= bodyEnd) return leaf(start, end, 'fragment');
        const prefix = continuation(node), indent = node.verbatim ? '' : open ? prefix : source.slice(start, end).match(/^[>\t ]*/)[0];
        const eol = open?.[3];
        function fragment(a, b) {
            const parts = [];
            let fence;
            if (open) {
                const marker = open[1][0];
                let width = open[1].length;
                for (const run of source.slice(a, b).matchAll(marker === '~' ? /~{3,}/g : /`{3,}/g)) {
                    width = Math.max(width, run[0].length + 1);
                }
                fence = marker.repeat(width);
                if (a === bodyStart) parts.push([start, mark], fence.slice(open[1].length), [mark, bodyStart]);
                else parts.push(prefix + fence + open[2] + eol);
            }
            if (a !== bodyStart && !/[\r\n]/.test(source[a - 1])) parts.push(indent);
            parts.push([a, b]);
            if (open) {
                if (!/[\r\n]/.test(source[b - 1])) parts.push(eol);
                if (b === bodyEnd && end > bodyEnd) {
                    parts.push([bodyEnd, closingMark], fence.slice(closingWidth), [closingMark, end]);
                } else parts.push(prefix + fence);
            }
            return { ...raw(a === bodyStart ? start : a, b === bodyEnd ? end : b, 'fragment'), parts };
        }
        const units = [];
        const check = (a, b) => within(structuredText(source, fragment(a, b)));
        let group = bodyStart, line = bodyStart;
        for (const match of source.slice(bodyStart, bodyEnd).matchAll(/[^\r\n]*(?:\r\n|[\r\n]|$)/g)) {
            if (!match[0]) continue;
            const startOfLine = line;
            line += match[0].length;
            if (check(group, line)) continue;
            // Keep pending blank lines with the following code when splitting it.
            if (group < startOfLine && /\S/u.test(source.slice(group, startOfLine))) {
                units.push(fragment(group, startOfLine));
                group = startOfLine;
                if (check(group, line)) continue;
            }
            for (const [a, b] of splitSpans(source, group, line, check)) {
                if (!check(a, b)) return leaf(start, end, 'fragment');
                units.push(fragment(a, b));
            }
            group = line;
        }
        if (group < bodyEnd) units.push(fragment(group, bodyEnd));
        return units;
    }

    let run = 0;
    function* blocks(node, start, end) {
        if (omitted(node)) { run++; return; }
        const kind = protectedBlocks.has(node) ? (containers.has(node.type) ? 'container' : node.type) : 'prose';
        if (!descend.has(node) && (node.type === 'code' ? within(source.slice(start, end)) : wholeFits(start, end))) {
            yield raw(start, end, kind);
        } else if (containers.has(node.type)) {
            const children = node.children;
            for (let i = 0; i < children.length; i++) {
                yield* blocks(children[i], i ? lineStart(children[i]) : start,
                    children[i].contentEnd ?? (i + 1 < children.length ? lineStart(children[i + 1]) : end));
            }
        } else if (node.type === 'table') yield* table(node, start, end);
        else if (node.type === 'code') yield* code(node, start, end);
        else if (node.type === 'paragraph') {
            const { spans, atoms, skipped } = prose.get(node) ?? sentences(node);
            const prefix = continuation(node);
            for (const [i, [a, b]] of spans.entries()) {
                if (skipped.has(a)) { run++; continue; }
                yield* leaf(i ? a : start, i + 1 < spans.length ? b : end, 'prose', prefix, atoms, start);
            }
        } else yield* leaf(start, end, kind, continuation(node));
    }

    const units = [], headings = [], outline = [];
    const basePath = inherited.headingPath ?? [], baseSection = inherited.sectionId ?? null;
    const inheritedHeadings = inherited.leading ?? [];
    let headingPath = basePath, sectionId = baseSection, pending = inheritedHeadings.slice();
    function attachHeadings(unit, leading) {
        let first = unit.start, adjacent = unit.start;
        for (let i = leading.length - 1; i >= 0; i--) {
            const h = leading[i];
            if ((!hierarchical && h.run !== run) || /\S/u.test(source.slice(h.end, adjacent))) break;
            adjacent = h.start;
            const body = () => source.slice(h.start, unit.start) + structuredText(source, unit);
            if (hierarchical && (unit.parts ? body().length : unit.end - h.start) > maxChunkSize) break;
            if (!fits || fits(body())) first = h.start;
        }
        if (first < unit.start) {
            unit.parts?.unshift([first, unit.start]);
            unit.start = first;
        }
        if (fits && !fits(structuredText(source, unit))) unit.kind = 'fragment';
        return unit;
    }

    for (const node of root.children) {
        const start = lineStart(node), end = offset(node.position.end);
        if (headings.at(-1)?.scopeEnd <= start) {
            while (headings.at(-1)?.scopeEnd <= start) headings.pop();
            while (pending.at(-1)?.scopeEnd <= start) pending.pop();
            headingPath = headings.at(-1)?.path ?? basePath;
            sectionId = headings.at(-1)?.id ?? baseSection;
        }
        if (node.type === 'heading') {
            while (headings.length && headings.at(-1).depth >= node.depth) headings.pop();
            // A local heading cannot close a heading outside its enclosing container.
            while (pending.length && !inheritedHeadings.includes(pending.at(-1)) && pending.at(-1).depth >= node.depth) pending.pop();
            const scopeEnd = node.scopeEnd ?? headings.at(-1)?.scopeEnd;
            const heading = { depth: node.depth, text: headingText(node).replace(/\s+/g, ' ').trim(), start, end, run, scopeEnd,
                id:offset(node.position.start) };
            headings.push(heading);
            headingPath = [...basePath,...headings.map(h => h.text)];
            heading.path = headingPath;
            sectionId = offset(node.position.start);
            if (hierarchical) outline.push({ start, end, headingEnd: end, depth: node.depth, scopeEnd, kind: 'section', sectionId, headingPath,
                leading: pending.slice(), children: [], omitWhenEmpty: true });
            pending.push(heading);
            continue;
        }
        if (hierarchical) {
            const skip = barriers.has(node.type) || omitted(node);
            outline.push({ node, start, end, sectionId, headingPath, kind: node.type, leading: pending,
                skip, blocked: skip || inspect(node) });
            pending = [];
        } else {
            if (barriers.has(node.type)) { pending = []; run++; continue; }
            inspect(node);
            if (node.contentEnd !== undefined && headedContainers.has(node)) {
                // Packing also needs the local outline now that semantic HTML
                // containers remain intact. Keep its heading and omission cuts.
                const nested = readStructuredUnits(source,{maxChunkSize,fits,locale,excludeNonLetterSentences,sentenceLimit},node,false,bom,
                    {headingPath,sectionId,leading:pending});
                for (const unit of nested) units.push({...unit,run:run+unit.run});
                run += (nested.at(-1)?.run ?? 0)+1;
                pending = [];
                continue;
            }
            for (const unit of blocks(node, start, end)) {
                units.push(Object.assign(attachHeadings(unit, pending), { headingPath, sectionId, run }));
                pending = [];
            }
        }
    }
    if (!hierarchical) return units;

    function children(entry) {
        if (entry.children || !entry.node) return entry.children;
        const { node, start, end, headingPath, sectionId } = entry;
        if (containers.has(node.type)) {
            // Outline headings inside their real container. Cache the children so
            // document metadata and both chunk layouts share identical ownership.
            const tree = readStructuredUnits(source,{maxChunkSize,fits,locale,excludeNonLetterSentences,sentenceLimit},node,true,bom,
                {headingPath,sectionId,leading:entry.leading});
            return entry.children = tree.roots;
        }
        // A split inside a quote or list paragraph may need generated continuation markers.
        // Its leaf renderer measures those markers together with the source text.
        if (node.type !== 'paragraph' || node.prefixedContainer || continuation(node)) return;
        const { spans, atoms, skipped } = prose.get(node) ?? sentences(node);
        return lineChildren(spans.map(([a, b], i) => ({
            start: i ? a : start, end: i + 1 === spans.length ? end : b, headingPath, sectionId, kind: 'prose', atoms,
            leading: i ? undefined : entry.leading, endsLine: /[\r\n][^\S\r\n]*$/u.test(source.slice(a, b)),
            skip: skipped.has(a)
        })));
    }
    function* splitLeaf(entry) {
        const pieces = entry.node ? blocks(entry.node, entry.start, entry.end) :
            leaf(entry.start, entry.end, 'prose', '', entry.atoms);
        let leading = entry.leading;
        for (const piece of pieces) {
            yield { ...piece, leading, headingPath: entry.headingPath, sectionId: entry.sectionId };
            leading = undefined;
        }
    }
    const render = unit => structuredResult(source, attachHeadings(unit, (unit.firstChild ?? unit).leading ?? []));
    const renderUnits = units => units.map(render);
    const roots = sectionTree(outline);
    function standaloneHeadings() {
        const result = [], stack = [...roots].reverse();
        while (stack.length) {
            const entry = stack.pop();
            if (entry.depth) result.push(...leaf(entry.start,entry.headingEnd,'heading')
                .map(u => structuredResult(source,{...u,headingPath:entry.headingPath,sectionId:entry.sectionId})));
            const nested = children(entry);
            if (nested) for (let i=nested.length-1; i>=0; i--) stack.push(nested[i]);
        }
        return result;
    }
    return {roots,children,splitLeaf,render,renderUnits,standaloneHeadings};
}
