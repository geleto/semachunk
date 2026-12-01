// Parsers provide nodes in source order. A bounded outline ends at its enclosing element.
// Compute subtree spans and propagate omissions once, before a size budget is applied.
export function sectionTree(blocks) {
    const root = {children:[]}, headings = [];
    for (const block of blocks) {
        while (headings.at(-1)?.scopeEnd <= block.start) headings.pop();
        if (block.depth) {
            while (headings.length && headings.at(-1).depth >= block.depth) headings.pop();
        }
        (headings.at(-1) ?? root).children.push(block);
        if (block.depth) headings.push(block);
    }
    for (let i = blocks.length - 1; i >= 0; i--) {
        const node = blocks[i];
        if (!node.children) continue;
        if (node.children.length) node.end = node.children.at(-1).end;
        if (node.omitWhenEmpty && node.children.every(child => child.skip)) node.skip = true;
        if (node.children.some(child => child.skip || child.blocked)) node.blocked = true;
    }
    return root.children;
}

// Authored sections and articles own their content independently of the size budget.
// A null mergeScope means a subtree contains several scopes, so even a fitting
// ancestor must descend. Heading labels may accompany the first content scope.
export function markMergeScopes(roots, children = node => node.children) {
    const parents = [], stack = roots.map(node=>({node,scope:0}));
    let nextScope = 1;
    while (stack.length) {
        let {node,scope} = stack.pop();
        if (node.kind==='section' || node.kind==='article') scope = nextScope++;
        node.mergeScope = scope;
        const nested = children(node);
        if (!nested?.length) continue;
        node.children = nested;
        parents.push(node);
        for (let i=nested.length-1; i>=0; i--) stack.push({node:nested[i],scope});
    }
    for (let i=parents.length-1; i>=0; i--) {
        const node = parents[i], content = node.children.filter(c=>!c.skip && c.kind!=='heading');
        if (!content.length) continue;
        const first = content[0].mergeScope;
        if (first !== null) for (const child of node.children) if (child.kind==='heading') child.mergeScope = first;
        node.mergeScope = content.every(c=>c.mergeScope===first) ? first : null;
    }
}

// Structural merging and splitting share one chunk budget and are interleaved in this traversal.
// Keep fitting single-scope nodes whole; merge consecutive whole siblings in that scope;
// descend into oversized original nodes or ancestors containing several scopes.
// A successful merge is emitted directly, never split again. Roots remain independent.
export function mergeAndSplitStructure(source, roots, { maxChunkSize, fits, children = node => node.children, splitLeaf }) {
    return traverseStructure(source,roots,{maxChunkSize,fits,children,splitLeaf},true);
}

// Semantic cuts, scopes and omissions cause descent. Size alone never breaks an
// original block; the budget only limits grouping whole siblings after descent.
export function mergeStructure(source, roots, options) {
    return traverseStructure(source,roots,options,false);
}

function traverseStructure(source, roots, {maxChunkSize, fits, children = node => node.children, splitLeaf}, splitOversized) {
    function within(start, end) {
        // Count the complete candidate, including separators and (through fits) its prefix.
        return end-start <= maxChunkSize && (!fits || fits(source.slice(start,end)));
    }
    const output = [], stack = [{ nodes: roots, index: 0 }];
    let pending;
    function flush() {
        if (!pending) return;
        const { first, last, parent } = pending;
        output.push(first === last ? first : { ...parent, start: first.start, end: last.end, firstChild: first,
            mergeScope:first.mergeScope });
        pending = undefined;
    }
    while (stack.length) {
        const frame = stack.at(-1);
        if (frame.index === frame.nodes.length) {
            flush();
            stack.pop();
            continue;
        }
        const node = frame.nodes[frame.index++], parent = frame.parent;
        if (!node.skip && !node.blocked && node.mergeScope !== null && (!splitOversized || within(node.start, node.end))) {
            // Structural merging: whole siblings must share both their immediate parent and content scope.
            if (pending && parent && pending.parent === parent && !parent.separateChildren && !node.breakBefore &&
                pending.first.mergeScope === node.mergeScope &&
                within(pending.first.start, node.end)) {
                pending.last = node;
            } else {
                flush();
                pending = { first: node, last: node, parent };
            }
            continue;
        }
        flush();
        if (node.skip) continue;
        // Structural splitting follows oversized original nodes only when requested.
        // Both traversals descend for authored scopes, semantic cuts and omissions;
        // their leaf renderer preserves the format when a blocked leaf needs rendering.
        // Flushing first prevents fragments from different parents from being merged afterward.
        const nested = children(node);
        if (nested?.length) stack.push({ nodes: nested, parent: node, index: 0 });
        else for (const part of splitLeaf(node)) output.push({...part,mergeScope:node.mergeScope});
    }
    return output;
}

// A line ending is a stronger cut when it also ends a sentence or an explicit hard break.
// Sentence spans already protect abbreviations, inline markup and wrapped prose.
export function lineChildren(sentences) {
    if (!sentences.some((s, i) => s.endsLine && i + 1 < sentences.length)) return sentences;
    const lines = [];
    let first = 0;
    for (let i = 0; i < sentences.length; i++) {
        if (!sentences[i].endsLine && i + 1 < sentences.length) continue;
        const children = sentences.slice(first, i + 1);
        lines.push(first === i ? sentences[i] : { ...sentences[first], end: sentences[i].end, children,
            skip: children.every(s => s.skip), blocked: children.some(s => s.skip) });
        first = i + 1;
    }
    return lines;
}
