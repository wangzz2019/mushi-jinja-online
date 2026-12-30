'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { encode, decode } = require('../deck-transfer');
const { create } = require('../lobby-storage');

const catalog=Array.from({length:10},(_,i)=>({card_id:'card-'+i}));
const cardIds=catalog.flatMap(c=>[c.card_id,c.card_id]);
const red={name:'極楽コントロール',cardIds};
const blue={name:'青のデッキ',cardIds:cardIds.slice().reverse()};
const names=decks=>decks.map(d=>d.name);
function storage(){
  const data=new Map();
  return {getItem:key=>data.get(key)??null,setItem:(key,value)=>data.set(key,String(value))};
}

test('single and full backups preserve Japanese names and card order without private metadata',()=>{
  for(const decks of [[red],[red,blue]]){
    const source=decks.map(d=>({...d,id:'local-id',playerName:'秘密',aiDifficulty:'easy'}));
    const text=encode(source);
    assert.deepEqual(JSON.parse(text),{format:'mushi-jinja-decks',version:1,decks});
    assert.deepEqual(decode('\uFEFF'+text),decks);
  }
});

test('reject malformed, unrelated, unsupported and empty files',()=>{
  const valid=JSON.parse(encode([red]));
  for(const value of [null,[red],{...valid,format:'other'},{...valid,version:2},
    {...valid,decks:[]},{...valid,decks:{}},{...valid,decks:Array(25001).fill(null)}]){
    assert.throws(()=>decode(JSON.stringify(value)));
  }
  assert.throws(()=>decode('{bad json'));
});

test('one deck can be restored from a larger file without importing the others',()=>{
  const db=storage(), store=create(db);
  const selected=[decode(encode([red,blue]))[1]];
  const preview=store.previewImport(selected,catalog);
  assert.deepEqual(preview,[blue]);
  assert.deepEqual(store.decks(),[]);
  const [added]=store.importDecks(selected,catalog,names(preview));
  assert.ok(added.id);
  assert.deepEqual(create(db).decks(),[{...blue,id:added.id}]);
});

test('batch import gives local and in-file conflicts unique names and fresh IDs',()=>{
  const db=storage(), store=create(db);
  const long='虫'.repeat(24);
  const first=store.saveDeck(long,cardIds);
  store.selectAiDeck(first.id);
  const incoming=[{...first},{...blue,name:long},red];
  const preview=store.previewImport(incoming,catalog);
  assert.deepEqual(names(preview),['虫'.repeat(22)+' 2','虫'.repeat(22)+' 3',red.name]);
  const added=store.importDecks(incoming,catalog,names(preview));
  assert.deepEqual(added.map(({name,cardIds})=>({name,cardIds})),preview);
  const saved=create(db);
  assert.deepEqual(saved.decks(),[first,...added]);
  assert.equal(new Set(saved.decks().map(d=>d.id)).size,4);
  assert.deepEqual(saved.selectedAiDeck(),first);
});

test('a bad entry blocks the entire batch and leaves existing decks intact',()=>{
  const db=storage(), store=create(db);
  const first=store.saveDeck('元のデッキ',cardIds);
  for(const bad of [null,{name:42},{name:'　 '},{name:'虫'.repeat(25)},
    {cardIds:null},{cardIds:cardIds.slice(1)},{cardIds:[...cardIds,'extra']},
    {cardIds:['unknown',...cardIds.slice(1)]},{cardIds:[...cardIds.slice(1),cardIds.at(-1)]}]){
    const batch=[red,bad && {...blue,...bad}];
    assert.throws(()=>store.previewImport(batch,catalog));
    assert.throws(()=>store.importDecks(batch,catalog,[red.name,blue.name]));
    assert.deepEqual(store.decks(),[first]);
    assert.deepEqual(create(db).decks(),[first]);
  }
});

test('a competing save cannot silently change the confirmed import names',()=>{
  const db=storage(), store=create(db);
  const preview=store.previewImport([red,blue],catalog);
  const other=create(db).saveDeck(blue.name,cardIds);
  assert.throws(()=>store.importDecks([red,blue],catalog,names(preview)));
  assert.deepEqual(store.decks(),[other]);
});

test('quota failure does not leave an in-memory or partially persisted batch',()=>{
  const db=storage(), store=create(db);
  const first=store.saveDeck('保存済み',cardIds);
  const preview=store.previewImport([red,blue],catalog);
  db.setItem=()=>{throw new Error('quota')};
  assert.throws(()=>store.importDecks([red,blue],catalog,names(preview)));
  assert.deepEqual(store.decks(),[first]);
  assert.deepEqual(create(db).decks(),[first]);
});

test('an unreadable local collection is preserved even if the backup is valid',()=>{
  const db=storage(), store=create(db);
  const key='mushi-jinja-decks-v1';
  db.setItem(key,'{broken');
  assert.throws(()=>store.importDecks([red],catalog,[red.name]));
  assert.equal(db.getItem(key),'{broken');
});
