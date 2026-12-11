import assert from 'node:assert/strict';
import test from 'node:test';
import {literal,sliceView,sourceSpans} from '../../src/citations.js';
import {pack} from './pack.mjs';

test('one absolute cutoff may admit none, some or all, keeping citations and source order',()=>{
    const wide=literal('Early. Middle! Late.'),core=sliceView(wide,7,14);
    const anchor={range:{start:7,end:14},units:[{start:0,end:6},{start:15,end:20}]};
    const result=pack(wide,core,anchor,[.2,.8],[.1,.5,.9],100,t=>t.length);
    assert.equal(result.get(.9).view.text,'Middle!');
    assert.equal(result.get(.5).view.text,'Middle! Late.');
    assert.equal(result.get(.1).view.text,wide.text);
    assert.deepEqual(sourceSpans(result.get(.5).view),[[7,20]]);
});
test('an oversized high-scoring unit leaves room for a later short one',()=>{
    const wide=literal('Core. A really long thing. Yes.'),core=sliceView(wide,0,5);
    const anchor={range:{start:0,end:5},units:[{start:6,end:26},{start:27,end:31}]};
    const count=t=>t.length;
    const result=pack(wide,core,anchor,[.9,.6],[.5,.8],11,count);
    assert.equal(result.get(.8).view.text,'Core.');
    assert.equal(result.get(.5).view.text,'Core.\n\nYes.');
    assert.deepEqual(sourceSpans(result.get(.5).view),[[0,5],[27,31]]);
    assert.equal(result.get(.5).admitted,2);
    assert.deepEqual([...pack(wide,core,anchor,[.9,.6],[.5],11,count).get(.5).kept],[1]);
});
