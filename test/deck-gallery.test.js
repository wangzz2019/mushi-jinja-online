'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {build}=require('../deck-gallery');
const {typeOf}=require('../deck-search');
const catalog=require('../mushi_cards/cards.json');

test('display all 20 saved positions and count both copies without modifying the deck',()=>{
  const cards=catalog.slice(0,10);
  const cardIds=Object.freeze(cards.flatMap(c=>[c.card_id,c.card_id]).reverse());
  const deck=Object.freeze({name:'確認用',cardIds});
  const {slots,counts,kinds}=build(deck,catalog,typeOf);
  assert.deepEqual(slots.map(c=>c.card_id),cardIds);
  assert.equal(slots.length,20);
  assert.equal(kinds,10);
  assert.equal(Object.values(counts).reduce((sum,n)=>sum+n,0),20);
});

test('use printed types for spell and enhancement cards and keep missing slots in place',()=>{
  const insect=catalog.find(c=>c.card_type==='虫');
  const equipment=catalog.find(c=>c.color==='強化');
  const spell=catalog.find(c=>c.color==='術');
  const deck={cardIds:[insect.card_id,equipment.card_id,'missing',spell.card_id,equipment.card_id]};
  const {slots,kinds,counts}=build(deck,catalog,typeOf);
  assert.deepEqual(slots,[insect,equipment,undefined,spell,equipment]);
  assert.equal(kinds,3);
  assert.deepEqual(counts,{'虫':1,'術':1,'強化':2,'不明':1});
});

test('the view resolves only the selected deck, independent of catalog order',()=>{
  const [one,two]=catalog;
  const snippet=[two,one];
  const first=build({cardIds:[one.card_id]},snippet,typeOf);
  const second=build({cardIds:[two.card_id]},snippet,typeOf);
  assert.deepEqual(first.slots,[one]);
  assert.deepEqual(second.slots,[two]);
  assert.deepEqual(snippet,[two,one]);
});
