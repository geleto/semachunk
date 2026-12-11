import assert from 'node:assert/strict';
import test from 'node:test';
import {join} from 'node:path';
import {context,here,readJSON} from './attention-context-common.mjs';
import {adapter,dot,searchOptions} from './attention-context-adapter.mjs';
import {unitCover,edgeWindow} from './attention-context-units.mjs';
import {selectorTokenizer,pairScore,boundaryScore} from './attention-context-runtime/model.mjs';
import {fixtureWindows,fixtureVerdict} from './attention-context-fixtures.mjs';
import {calibrate,thresholdMask,matchedCosineMask,randomMask} from './attention-context-gates.mjs';

const ctx=await context(),tokenizer=await selectorTokenizer(ctx.protocol);
const embedBatch=async texts=>texts.map(t=>t.includes('Different')?[0,1,.1]:[1,0,.1]);
async function document(raw,options={}) {
    return ctx.api.chunk(raw,{strategy:'semantic',index:true,sourceId:'fixture',maxChunkSize:8,
        maxPassageSize:200,embedBatch,...options});
}
function cover(texts) {
    const text=texts.join('\n\n');let at=0;
    return {text,units:texts.map((s,id)=>{const start=at;at+=s.length+2;return{id,start,end:start+s.length};})};
}

test('WordPiece masking keeps meaningful operators and removes punctuation and specials',()=>{
    for(const s of ['%','‰','-','*','/','&','#','@','_',':','!','?','$','=','<','>']) {
        const ids=tokenizer.encode(s);
        assert.ok(ids.length&&ids.some(id=>tokenizer.scoreable(id)),s);
    }
    for(const s of ['.',',',';', '(',')'])assert.ok(tokenizer.encode(s).every(id=>!tokenizer.scoreable(id)),s);
    for(const id of tokenizer.tokenizer.all_special_ids)assert.equal(tokenizer.scoreable(id),false);
});
test('token membership fails loudly when slice boundaries split a WordPiece',()=>{
    assert.throws(()=>tokenizer.assemble([{text:'un',unit:0},{text:'believable',unit:1}]),/tokenization mismatch/);
});
test('mixed Markdown units preserve markers, Unicode, internal headings, code and tables',async()=>{
    const raw='# Scope\n\nText with café and an emoji 🧪. Another sentence.\n\n- First item.\n- Second item.\n\n> A quoted paragraph.\n\n## Details\n\n~~~js\nconst x = 1;\n~~~\n\n| A | B |\n| - | - |\n| 1 | 2 |';
    const doc=await document(raw,{format:'markdown',maxChunkSize:2000,maxPassageSize:2000});
    const types=new Set();
    for(const c of doc.chunks.filter(c=>c.layout==='semantic')) {
        const cover=unitCover(doc,c);
        assert.ok(cover.units.length);
        assert.equal(cover.slices.map(s=>s.text).join(''),c.text);
        const w=tokenizer.assemble(cover.slices,10000);
        assert.deepEqual(w.ids,tokenizer.tokenizer.encode(c.text,{add_special_tokens:true}));
        for(const u of cover.units)types.add(u.type);
    }
    for(const t of ['sentence','paragraph','heading','code','table'])assert.ok(types.has(t),t);
});
test('HTML entities and non-BMP text retain full-input tokenization parity',async()=>{
    const doc=await document('<h1>Title</h1><p>Caf&eacute; &amp; tea 🧪. A second line.</p><pre>x &lt; y</pre>',
        {format:'html',maxChunkSize:1000});
    for(const c of doc.chunks.filter(c=>c.layout==='semantic')) {
        const covered=unitCover(doc,c),w=tokenizer.assemble(covered.slices,10000);
        assert.deepEqual(w.ids,tokenizer.tokenizer.encode(c.text,{add_special_tokens:true}));
    }
});
test('edge sampling keeps an oversized pair unscorable and never skips a blocked unit',()=>{
    const left=cover(['Far away.','large '.repeat(80),'Near.']),right=cover(['Other.','More.']);
    const w=edgeWindow(left,right,tokenizer,24);
    assert.ok(w.window.fits);
    assert.ok(!w.window.text.includes('Far away'));
    assert.ok(w.window.text.includes('More.'));
    assert.equal(edgeWindow(cover(['large '.repeat(80)]),right,tokenizer,24).reason,'edge-pair-too-long');
});
test('uniform attention scores one, with symmetric pooling and maximum over unit pairs',()=>{
    const W=4,output={};
    for(let l=0;l<6;l++)output['attentions.'+l]={data:new Float32Array(12*W*W).fill(1/W)};
    assert.equal(pairScore(output,W,[1],[2],[0,1,2,3,4,5]),1);
    output['attentions.0'].data[1*W+2]=.5;
    const a=pairScore(output,W,[1],[2],[0]),b=pairScore(output,W,[2],[1],[0]);
    assert.equal(a,b);assert.ok(a>1);
    assert.equal(boundaryScore(output,{ids:[0,1,2,3],groups:{a:[1],b:[2],c:[3]}},['a'],['b','c'],[0]),a);
});
test('frozen fixtures are balanced with exactly matched candidate and input lengths',async()=>{
    const spec=await readJSON(join(here,'attention-context-fixtures.json')),fixtures=fixtureWindows(spec,tokenizer);
    assert.equal(fixtures.length,24);
    for(const family of ['antecedent','definition','exception']) {
        const rows=fixtures.filter(f=>f.family===family);assert.equal(rows.length,8);
        assert.equal(rows.filter(f=>f.coreFirst).length,4);
        assert.equal(rows.filter(f=>f.band==='<=128').length,4);
    }
});
test('the relation gate rejects an overall passing score when one family fails',async()=>{
    const fixtures=fixtureWindows(await readJSON(join(here,'attention-context-fixtures.json')),tokenizer);
    const counts={antecedent:7,definition:8,exception:3};
    const rows=fixtures.map(f=>({...f,relevant:counts[f.family]-->0?2:0,distractor:1}));
    const verdict=fixtureVerdict(rows,ctx.protocol);
    assert.equal(verdict.wins,18);assert.equal(verdict.pass,false);
});
test('physical neighbour occurrences survive text interning; all-identical sides stay suppressed',async()=>{
    const doc=await document('Repeat.\n\nRepeat.\n\nDifferent.');
    const a=await adapter(ctx,{doc,source:{id:'fixture'}});
    const semantic=a.entries.filter(e=>e.chunk.layout==='semantic');
    assert.deepEqual(semantic.map(e=>e.chunk.text),['Repeat.','Repeat.','Different.']);
    assert.equal(semantic[0].sides,undefined);
    const middle=a.contributions.get(semantic[1]);
    assert.equal(middle.length,2);assert.equal(middle[0].key,semantic[1].key);
    assert.deepEqual(middle.map(n=>n.weight),[.15,.15]);
    assert.deepEqual(a.boundaries.map(b=>b.weights),[[0,.15],[.15,.3]]);
});
test('one-sided eligibility is preserved for oversized semantic cores',async()=>{
    const doc=await document('Alpha starts. More alpha. More alpha. More alpha. More alpha.\n\nDifferent.',
        {maxChunkSize:25,maxPassageSize:32});
    const a=await adapter(ctx,{doc,source:{id:'fixture'}});
    assert.ok(a.boundaries.some(b=>b.weights[0]===0&&b.weights[1]===.3));
});
test('every gate mask matches direct weighted-vector scoring without reallocating a removed weight',async()=>{
    const doc=await document('Repeat.\n\nRepeat.\n\nDifferent.');
    const a=await adapter(ctx,{doc,source:{id:'fixture'}});
    const q=ctx.index.unit([.3,.8,.2],3),ids=a.boundaries.map(b=>b.id);
    for(let bits=0;bits<1<<ids.length;bits++) {
        const keep=id=>!!(bits&(1<<ids.indexOf(id))),rows=a.wrapper(keep).rank(q,searchOptions,0);
        for(const {e,score,best} of rows) {
            const ns=a.contributions.get(e).filter(n=>keep(n.boundary));
            let v=a.vectors[e.key];
            if(ns.length)v=ctx.index.unit(Array.from(v,(x,j)=>.7*x+ns.reduce((s,n)=>s+n.weight*a.vectors[n.key][j],0)),3);
            const center=dot(q,v),base=best?.5*(center+dot(q,a.vectors[best.key])):center;
            const expected=.85*base+.15*(e.sectionKey===undefined?base:dot(q,a.vectors[e.sectionKey]));
            assert.ok(Math.abs(score-expected)<1e-12,'Mask '+bits+' chunk '+e.chunkIndex);
        }
    }
});
test('single-survivor policies match direct fusion with and without query caching',async()=>{
    const doc=await document('Repeat.\n\nRepeat.\n\nDifferent.');
    const a=await adapter(ctx,{doc,source:{id:'fixture'}});
    const raw=[.3,.8,.2],q=ctx.index.unit(raw,3),ids=a.boundaries.map(b=>b.id);
    for(const policy of ctx.protocol.singleSurvivor)for(let bits=0;bits<1<<ids.length;bits++) {
        const keep=id=>!!(bits&(1<<ids.indexOf(id))),wrapper=a.wrapper(keep,policy);
        a.prime([1,1,1]); // Force the non-cached path for every policy and mask.
        const uncached=wrapper.rank(q,searchOptions,0);
        a.prime(raw);
        const rows=wrapper.rank(q,searchOptions,0);
        assert.deepEqual(rows,uncached);
        for(const {e,score,best} of rows) {
            const original=a.contributions.get(e),ns=original.filter(n=>keep(n.boundary));
            const changed=original.length===2&&ns.length===1;
            const core=changed?policy.core:.7;
            let v=a.vectors[e.key];
            if(ns.length)v=ctx.index.unit(Array.from(v,(x,j)=>core*x+
                ns.reduce((s,n)=>s+(changed?policy.neighbor:n.weight)*a.vectors[n.key][j],0)),3);
            const center=dot(q,v),base=best?.5*(center+dot(q,a.vectors[best.key])):center;
            const expected=.85*base+.15*(e.sectionKey===undefined?base:dot(q,a.vectors[e.sectionKey]));
            assert.ok(Math.abs(score-expected)<1e-12,policy.name+' mask '+bits);
        }
    }
});
test('calibration does not split score ties and keeps more on an equal-distance target',()=>{
    const b=[1,1,2,2].map((attention,i)=>({id:String(i),attention,cosine:attention,scorable:true}));
    const c=calibrate(b,'attention',.25);
    assert.equal(c.dropped,0);assert.equal(c.threshold,1);
    const mask=thresholdMask([...b,{id:'unknown',scorable:false}],'attention',2);
    assert.deepEqual([...mask.values()],[false,false,true,true,true]);
});
test('random masks preserve ordered endpoint strata, unscorable boundaries and determinism',()=>{
    const b=[];
    for(const source of ['a','b'])for(const weights of [[0,.3],[.3,0],[.15,.15]])
        for(let i=0;i<6;i++)b.push({id:source+weights.join(':')+i,source,weights,scorable:true});
    b.push({id:'unscorable',source:'a',weights:[.3,.3],scorable:false});
    const mask=new Map(b.map((x,i)=>[x.id,!x.scorable||i%3===0]));
    const a=randomMask(b,mask,1),again=randomMask(b,mask,1),other=randomMask(b,mask,2);
    assert.deepEqual(a,again);assert.notDeepEqual(a.mask,other.mask);
    assert.equal(a.mask.get('unscorable'),true);
    for(const source of ['a','b'])for(const weights of [[0,.3],[.3,0],[.15,.15]]) {
        const stratum=b.filter(x=>x.source===source&&JSON.stringify(x.weights)===JSON.stringify(weights));
        assert.equal(stratum.filter(x=>mask.get(x.id)).length,stratum.filter(x=>a.mask.get(x.id)).length);
    }
});
test('rate-matched cosine uses no labels and matches attention drop counts through ties',()=>{
    const b=Array.from({length:7},(_,i)=>({id:String(i),cosine:i<4?.2:.5,scorable:i!==6}));
    const attention=new Map(b.map((x,i)=>[x.id,i>=3]));
    const matched=matchedCosineMask(b,attention);
    assert.equal([...matched.values()].filter(v=>!v).length,3);
    assert.equal(matched.get('6'),true);
    assert.deepEqual(matched,matchedCosineMask(b,attention));
});
