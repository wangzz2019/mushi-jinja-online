'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {readIndex,recognize}=require('../deck-import');
const catalog=require('../mushi_cards/cards.json');
const hashes=require('../mushi_cards/deck-index.json');

test('the bundled index covers the catalog without loading any card images',()=>{
  const index=readIndex(hashes,catalog);
  assert.equal(index.length,catalog.length);
  assert.equal(Object.keys(hashes.cards).length,index.length);
  assert.ok(index.every(c=>c.bits.length===32));
  assert.throws(()=>readIndex({version:0},catalog));
  assert.throws(()=>readIndex({version:1,cards:{}},catalog));
  assert.throws(()=>readIndex(hashes,[]));
});

// Synthetic two-colour block patterns with known hashes. No card artwork or
// private uploads are required to exercise the recognizer in a clean checkout.
function fixture(top,bottom){
  const width=500, h=100*422/300, height=Math.round(h*4)+top+bottom;
  const data=new Uint8ClampedArray(width*height*4);
  const ids=Array.from({length:20},(_,i)=>'test-'+(i%16));
  let seed=4;
  const bits={};
  for(const id of new Set(ids)){
    const pattern=Uint8Array.from({length:8},()=>{
      seed=(Math.imul(seed,1664525)+1013904223)>>>0;
      return seed>>>24;
    });
    bits[id]=Buffer.from([...pattern,...pattern,...pattern.map(v=>255-v),...pattern]);
  }
  ids.forEach((id,i)=>{
    const row=Math.floor(i/5), left=i%5*100, y0=Math.round(h*row);
    const tileHeight=Math.round(h*(row+1))-y0;
    for(let y=0;y<tileHeight;y++)for(let x=0;x<100;x++){
      const a=Math.floor((x+.5-5)*8/90);
      const b=Math.floor(((y+.5)/tileHeight-.18)*8/.48);
      if(a<0||a>7||b<0||b>7)continue;
      const on=bits[id][b]&(128>>a);
      const p=4*((top+y0+y)*width+left+x);
      data[p]=data[p+1]=on?225:25;
      data[p+2]=on?25:225;
      data[p+3]=255;
    }
  });
  const index=Object.entries(bits).map(([id,bits])=>({id,bits}));
  return {image:{width,height,data},index,ids};
}

test('5 by 4 order and duplicates survive variable headers and footers',()=>{
  for(const [top,bottom] of [[0,0],[48,56],[46,161],[155,10]]){
    const {image,index,ids}=fixture(top,bottom);
    const slots=recognize(image,index);
    assert.deepEqual(slots.map(s=>s.matches[0].id),ids);
    assert.equal(slots.filter(s=>s.uncertain).length,0);
    assert.ok(Math.abs(slots[0].y-top)<=1);
    assert.ok(slots.every(s=>s.x>=0 && s.y>=0 && s.x+s.width<=image.width && s.y+s.height<=image.height));
  }
});

test('ties and obscured cards are flagged for human review',()=>{
  const {image,index}=fixture(0,0);
  index.push({id:'similar',bits:index[0].bits});
  for(let y=0;y<139;y++)image.data.fill(0,(y*500+100)*4,(y*500+200)*4);
  const slots=recognize(image,index);
  assert.deepEqual(slots.flatMap((s,i)=>s.uncertain?[i]:[]),[0,1,16]);
});

test('reject blank, landscape and very small inputs',()=>{
  const {image}=fixture(0,0);
  const index=readIndex(hashes,catalog);
  image.data.fill(255);
  assert.throws(()=>recognize(image,index),/横5列/);
  assert.throws(()=>recognize({width:640,height:300},index),/横5列/);
  assert.throws(()=>recognize({width:240,height:320},index),/横5列/);
});
