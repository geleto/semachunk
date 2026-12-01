export async function exerciseChunker(chunk,createDocumentIndex,search) {
    const sentences = { strategy: 'pack', maxChunkSize: 0 };
    const embedBatch = async texts=>texts.map(t=>[t.length,1]);
    const document = await chunk('<h2>A</h2><p>First &amp; second.</p><p>Third.</p>',{
        format:'html',sourceId:'browser',strategy:'semantic',index:true,embedBatch,returnEmbedding:false,maxChunkSize:15
    });
    const index = await createDocumentIndex([document],embedBatch,{includeDocuments:true});
    const sized = await chunk('One. Two. Three.\n\nFour. Five.',{
        sizeUnit:'tokens',countTokens:s=>s.length,maxChunkSize:18,maxPassageSize:24,
        index:true,embedBatch,returnEmbedding:false
    });
    const groups = await createDocumentIndex([sized],async ts=>ts.map(t=>[t.length,1]),{
        sentenceGrouping:{maxSentences:2,minSimilarity:0}
    });
    const largeCore = await chunk('Rotate the access keys. Revoke the old access keys.',{
        strategy:'semantic',sizeUnit:'tokens',countTokens:s=>s.length,maxChunkSize:12,maxPassageSize:8,
        index:true,embedBatch,returnEmbedding:false
    });
    const expandedTarget = await chunk('Rotate the access keys. Revoke the old access keys.',{
        strategy:'semantic',sizeUnit:'tokens',countTokens:s=>s.length,maxChunkSize:12,maxPassageSize:200,
        index:true,embedBatch,returnEmbedding:false
    });
    if (JSON.stringify(largeCore.chunks) !== JSON.stringify(expandedTarget.chunks)) throw new Error('Passage target changed chunks');
    const largeCoreHits = await search(JSON.parse(JSON.stringify(largeCore)),[40,1],{countTokens:s=>s.length,distinct:false});
    if (!largeCoreHits.some(h=>h.chunk.layout==='semantic' && h.passage.text===largeCore.chunks.at(-1).text)) {
        throw new Error('Large semantic core was not searchable intact');
    }
    return {
        sentencePunctuation:await chunk('alpha: beta gamma delta epsilon',{...sentences,maxSentenceSize:20}),
        sentenceUnicode:await chunk('ab\ud83c\udf0dcdefghij',{maxChunkSize:8,maxSentenceSize:3}),
        sentenceMarkdown:await chunk('**alpha: beta gamma delta epsilon**',{format:'markdown',maxChunkSize:0,maxSentenceSize:20}),
        sentenceTokens:await chunk('alpha, beta gamma delta epsilon zeta',{sizeUnit:'tokens',countTokens:s=>s.trim().split(/\s+/u).length,
            maxChunkSize:Infinity,maxSentenceSize:3}),
        largeCore, largeCoreHits,
        document, search:await search(document,'second'), sections:await index.searchNodes('first'),
        collection:await search(JSON.parse(JSON.stringify([document,sized])),[6,1],{countTokens:s=>s.length}),
        bounded:await groups.search('five'), sentenceGroups:await groups.searchNodes('one',{types:['sentenceGroup']}),
        english: await chunk('Dr. Silva left. then Ana spoke.', { ...sentences, logging: true }),
        spanish: await chunk('Hable con la Sra. García. Vuelva luego.', { ...sentences, locale: 'es' }),
        html: await chunk('<h2>A &amp; B</h2><p>One <em>paragraph</em>.</p>', {
            format: 'html', strategy: 'blocks'
        }),
        inlineHtml: await chunk('<p><span><strong>First.</strong></span><br><em>Second.</em></p><p>Third.</p>', {
            format:'html',maxChunkSize:1
        }),
        inlineMarkdown: await chunk('**First.** *Second.* ~~Third.~~',{format:'markdown',
            strategy:'semantic',sizeUnit:'tokens',maxChunkSize:12,countTokens:s=>s.length,embedBatch,returnEmbedding:false}),
        htmlScopes: await chunk('<h1>Guide</h1><section><h2>Setup</h2><p>Inside.</p></section>' +
            '<p>Outside.</p><article><p>Another article.</p></article>',{format:'html',strategy:'semantic',
            sizeUnit:'tokens',maxChunkSize:300,countTokens:s=>s.length,embedBatch,returnEmbedding:false}),
        htmlStructure: await chunk('<section><h2>Mass</h2><table><tr><th>Fruit</th><th>Weight</th></tr>' +
            '<tr><td>Lime</td><td>130 g</td></tr><tr><td>Pear</td><td>200 g</td></tr></table>' +
            '<pre>  x &lt; y\n    z</pre></section>',{
            format:'html',sizeUnit:'tokens',maxChunkSize:7,countTokens:t=>t.trim().split(/\s+/u).length
        }),
        markdown: await chunk('# A &amp; B\n\nFirst. Next.\n\n| X | Y |\n|---|---|\n| 1 | 2 |', {
            format: 'markdown', strategy: 'blocks'
        }),
        json: await chunk('[{"price":3},{"price":5}]', { format: 'json' }),
        delimited: await chunk('red\r\nblue', { separator: '\n', strategy: 'blocks' }),
        semanticText: await chunk('One. Two. Three.', { embedBatch:async texts => texts.map(text => [text.length, 1]),
            strategy: 'semantic', maxChunkSize: 10
        }),
        semanticMarkdown: await chunk('# Keys\n\nRotate keys.\n\n# Tokens\n\nIssue tokens.', { embedBatch:async texts => texts.map(() => [1]),
            format: 'markdown', strategy: 'semantic', returnEmbedding: false
        })
    };
}
