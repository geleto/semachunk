import assert from 'node:assert/strict';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {context,here,hash,readJSON,freezeJSON,writeJSON,withinLimits} from './attention-context-common.mjs';
import {selectorTokenizer,attentionModel,boundaryScore,attentionDiagnostics} from './attention-context-runtime/model.mjs';

export function fixtureWindows(spec,tokenizer) {
    const fixtures=[];
    for(const c of spec.cases)for(const target of spec.lengthTargets) {
        assert.equal(tokenizer.encode(c.relevant).length,tokenizer.encode(c.distractor).length,'Unmatched candidate lengths: '+c.id);
        const padding=[];
        for(const p of spec.padding) {
            const n=tokenizer.encode([...padding,p,c.core,c.relevant].join('\n\n')).length+2;
            if(n>target)break;
            padding.push(p);
        }
        const make=candidate=>{
            const core=[...padding.map((text,i)=>({text,unit:'padding'+i})),{text:c.core,unit:'core'}];
            if(!c.coreFirst)core.reverse();
            const context={text:candidate,unit:'candidate'};
            const ordered=c.coreFirst?[...core,context]:[context,...core];
            const slices=ordered.flatMap((s,i)=>i?[{text:'\n\n'},s]:[s]);
            const w=tokenizer.assemble(slices);
            return {...w,left:c.coreFirst?core.map(s=>s.unit):['candidate'],
                right:c.coreFirst?['candidate']:core.map(s=>s.unit)};
        };
        const relevant=make(c.relevant),distractor=make(c.distractor);
        assert.ok(relevant.fits&&distractor.fits);
        assert.equal(relevant.ids.length,distractor.ids.length);
        const band=target<=128?'<=128':'129-256';
        assert.ok(band==='<=128'?relevant.ids.length<=128:relevant.ids.length>128);
        fixtures.push({id:c.id+'-'+target,family:c.family,coreFirst:c.coreFirst,band,relevant,distractor});
    }
    return fixtures;
}
export function fixtureVerdict(rows,protocol) {
    const wins=rows.filter(r=>r.relevant>r.distractor);
    const by=key=>Object.fromEntries([...new Set(rows.map(r=>r[key]))].map(k=>
        [k,{wins:wins.filter(r=>r[key]===k).length,total:rows.filter(r=>r[key]===k).length}]));
    const families=by('family'),bands=by('band'),orders=by('coreFirst'),gate=protocol.fixtureGate;
    return {wins:wins.length,total:rows.length,families,bands,orders,
        pass:rows.length===gate.count&&wins.length>=gate.minimumWins&&
            Object.values(families).every(x=>x.wins>=gate.minimumFamilyWins)&&
            Object.values(bands).every(x=>x.wins>x.total/2)};
}
export async function runFixtures() {
    const ctx=await context(),tokenizer=await selectorTokenizer(ctx.protocol);
    const spec=await readJSON(join(here,'attention-context-fixtures.json')),fixtures=fixtureWindows(spec,tokenizer);
    const frozen={specHash:hash(JSON.stringify(spec)),model:ctx.protocol.selector,fixtures};
    await freezeJSON(join(ctx.directory,'fixtures-inputs.json'),frozen);
    console.log('Frozen fixture inputs:',hash(JSON.stringify(frozen)));
    // Require the tokenizer/corpus census to have completed before loading the model.
    const census=await readJSON(join(ctx.directory,'census-development.json'));
    assert.ok(census.eligibleBoundaries>0);
    const started=performance.now(),model=await attentionModel(ctx.protocol),rows=[];
    try {
        const contract=await model.contract(tokenizer.assemble([{text:'The lamp is on. The switch is red.',unit:'contract'}]));
        await writeJSON(join(ctx.directory,'model-contract.json'),contract);
        console.log('Attention output contract passed.');
        for(const f of fixtures) {
            const row={id:f.id,family:f.family,band:f.band,coreFirst:f.coreFirst,tokens:f.relevant.ids.length};
            for(const variant of ['relevant','distractor']) {
                const w=f[variant],result=await model.forward(w);
                try {
                    row[variant]=boundaryScore(result.output,w,w.left,w.right,ctx.protocol.selector.layers);
                    row[variant+'Upper']=boundaryScore(result.output,w,w.left,w.right,ctx.protocol.selector.fallbackLayers);
                    row[variant+'Diagnostics']=attentionDiagnostics(result.output,w,w.left,w.right,ctx.protocol.selector.layers);
                    assert.ok(Number.isFinite(row[variant])&&Number.isFinite(row[variant+'Upper']));
                }finally{result.dispose();}
            }
            rows.push(row);withinLimits(started,ctx.protocol);
        }
        const all=fixtureVerdict(rows,ctx.protocol);
        const upper=fixtureVerdict(rows.map(r=>({...r,relevant:r.relevantUpper,distractor:r.distractorUpper})),ctx.protocol);
        const selected=all.pass?ctx.protocol.selector.layers:upper.pass?ctx.protocol.selector.fallbackLayers:null;
        const output={fixtureHash:hash(JSON.stringify(frozen)),allLayers:all,
            upperLayers:all.pass?{notNeeded:true}:upper,selectedLayers:selected,rows,
            stats:model.stats(),elapsedSeconds:(performance.now()-started)/1000};
        await freezeJSON(join(ctx.directory,'fixture-selection.json'),{fixtureHash:output.fixtureHash,selectedLayers:selected});
        await writeJSON(join(ctx.directory,'fixture-results.json'),output);
        console.log(JSON.stringify({...output,rows:undefined},null,2));
        if(!selected)console.log('STOP: both prespecified layer pools failed the frozen relation gate.');
    }finally{await model.close();}
}
if(process.argv[1]&&fileURLToPath(import.meta.url)===process.argv[1])await runFixtures();
