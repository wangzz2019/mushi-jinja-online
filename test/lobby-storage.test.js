'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { create } = require('../lobby-storage');

const decksKey = 'mushi-jinja-decks-v1';
const nameKey = 'mushi-jinja-player-name-v1';
const cards = Array.from({length:20}, (_,i)=>'card-'+Math.floor(i/2));
function storage() {
  const data = new Map();
  return {
    getItem: key=>data.get(key) ?? null,
    setItem: (key,value)=>data.set(key,String(value))
  };
}

test('legacy data survives migration and typing only restores the latest input', ()=>{
  const db=storage();
  const old={id:'deck-123',name:'初代',cardIds:cards};
  db.setItem(decksKey,JSON.stringify([old]));
  db.setItem(nameKey,'赤組');
  const first=create(db);
  assert.deepEqual(first.names(),['赤組']);
  first.setName('青');
  first.setName('青組');
  const next=create(db);
  assert.equal(next.lastName(),'青組');
  assert.deepEqual(next.names(),['赤組']);
  next.setName(' 青組 ',true);
  next.setName('青組',true);
  assert.deepEqual(create(db).names(),['赤組','青組']);
  assert.equal(next.deleteName('青組'),'赤組');
  assert.equal(next.deleteName('赤組'),'蟲主');
  assert.deepEqual(create(db).names(),[]);
  assert.deepEqual(create(db).selectedDeck(),old);
});

test('creating, editing, and copying decks keep other decks and names intact', ()=>{
  const db=storage(), lobby=create(db);
  lobby.setName('カブト',true);
  const first=lobby.saveDeck('赤',cards);
  const second=lobby.saveDeck('緑',cards);
  const changed=['new',...cards.slice(1)];
  const edited=lobby.saveDeck('青',changed,second);
  assert.equal(edited.id,second.id);
  const copy=lobby.saveDeck('別デッキ',cards,edited,true);
  assert.equal(new Set([first.id,edited.id,copy.id]).size,3);
  assert.deepEqual(create(db).decks(),[first,edited,copy]);
  assert.deepEqual(create(db).selectedDeck(),copy);
  lobby.selectDeck(edited.id);
  assert.deepEqual(create(db).selectedDeck(),edited);
  assert.deepEqual(lobby.deleteDeck(first.id),edited);
  assert.deepEqual(lobby.deleteDeck(edited.id),copy);
  assert.equal(lobby.deleteDeck(copy.id),null);
  assert.deepEqual(create(db).decks(),[]);
  assert.equal(create(db).lastName(),'カブト');
});

test('copying without renaming gives each copy a unique name within 24 characters', ()=>{
  const lobby=create(storage());
  const first=lobby.saveDeck('虫'.repeat(24),cards);
  lobby.saveDeck(first.name,cards,first,true);
  lobby.saveDeck('',cards,first,true);
  const names=lobby.decks().map(deck=>deck.name);
  assert.equal(new Set(names).size,3);
  assert.ok(names.every(name=>name.length<=24));
});

test('invalid deck sizes, third copies and duplicate names leave saved data unchanged', ()=>{
  const lobby=create(storage());
  const deck=lobby.saveDeck('本命',cards);
  for(const ids of [cards.slice(1),[...cards,'extra'],[cards[1],...cards.slice(0,19)]])
    assert.throws(()=>lobby.saveDeck('編集',ids,deck));
  assert.throws(()=>lobby.saveDeck(' 本命 ',cards));
  assert.deepEqual(lobby.decks(),[deck]);
});

test('two tabs can add to the same library without silently overwriting stale edits', ()=>{
  const db=storage(), a=create(db), b=create(db);
  const original=a.saveDeck('赤',cards);
  const other=b.saveDeck('緑',cards);
  const updated=a.saveDeck('赤改',cards,original);
  assert.throws(()=>b.saveDeck('旧版',cards,original));
  const copy=b.saveDeck('旧版',cards,original,true);
  assert.deepEqual(a.decks(),[updated,other,copy]);
  b.deleteDeck(updated.id);
  assert.throws(()=>a.saveDeck('復元',cards,updated));
});

test('blocked storage and quota failures retain session choices without reporting persistence', ()=>{
  const denied=()=>{throw new Error('storage unavailable')};
  for(const db of [{getItem:denied,setItem:denied},{...storage(),setItem:denied}]){
    const lobby=create(db);
    lobby.setName('青',true);
    const deck=lobby.saveDeck('緑',cards);
    assert.equal(lobby.persistent,false);
    assert.deepEqual(lobby.names(),['青']);
    assert.deepEqual(lobby.selectedDeck(),deck);
  }
});

test('invalid stored JSON is preserved while a temporary deck remains usable', ()=>{
  const db=storage();
  db.setItem(decksKey,'{bad json');
  const lobby=create(db);
  const deck=lobby.saveDeck('仮',cards);
  assert.deepEqual(lobby.selectedDeck(),deck);
  assert.equal(lobby.persistent,false);
  assert.equal(db.getItem(decksKey),'{bad json');
});
