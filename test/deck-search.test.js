'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { buildIndex, search } = require('../deck-search');
const catalog = require('../mushi_cards/cards.json');

const index = buildIndex(catalog);
const find = filters => search(index, filters);
const numbers = filters => find(filters).map(row => row.card.card_no_all).sort((a,b) => a-b);

test('empty filters keep every distinct card and the catalog order', () => {
  const all = find({});
  assert.deepEqual(all.map(row => row.card.card_id), catalog.map(c => c.card_id));
  assert.equal(find({query:'', type:'all', color:'', family:'', rarity:'', pack:'',
    cost:'', hp:'', attack:''}).length, 565);
  assert.equal(new Set(all.map(row => row.card.card_id)).size, 565);
  assert.equal(index.families.length, 130);
  assert.equal(index.packs.length, 31);
  assert.deepEqual([...index.rarities].sort(), ['LR','N','R','SR','UR']);
});

test('the pack menu covers the catalog once in starter and booster order', () => {
  assert.deepEqual(index.packOptions.map(p=>p.label), [
    'スターターセット','第1弾','第2弾','第3弾','第4弾','第5弾','第6弾','第7弾','第8弾'
  ]);
  const groups = index.packOptions.map(({value})=>numbers({pack:value}));
  assert.deepEqual(groups.map(cards=>cards.length), [24,106,55,60,64,64,64,64,64]);
  assert.deepEqual(groups.map(cards=>cards[0]), [6,1,131,186,246,310,374,438,502]);
  assert.deepEqual(groups.flat().sort((a,b)=>a-b), numbers({}));
});

test('type, color and rarity use the catalog values without double-counting reprints', () => {
  for (const [key, values] of Object.entries({
    type:{虫:423, 術:80, 強化:62},
    color:{赤:135, 青:138, 緑:138, 無:12},
    rarity:{N:227, R:165, SR:120, LR:38, UR:15}
  })) {
    for (const [value, count] of Object.entries(values)) {
      assert.equal(find({[key]:value}).length, count, key+' '+value);
    }
  }
  assert.equal(find({type:'術', cost:0}).length, 30);
  assert.equal(find({type:'強化', cost:'0'}).length, 26);
  assert.deepEqual(numbers({type:'虫', cost:0}), [213]);
  assert.deepEqual(find({type:'強化', color:'無'}), []);
});

test('family handles irregular punctuation, partial kana, and exact names ending in 科', () => {
  // #274 has a space after the family. #38 puts it in the second sentence.
  const longhorns = numbers({family:'カミキリムシ科'});
  assert.equal(longhorns.length, 20);
  assert.ok(longhorns.includes(274));
  const stags = numbers({family:'くわがた'});
  assert.equal(stags.length, 35);
  assert.ok(stags.includes(38));
  const ants = find({family:'あり科'});
  assert.equal(ants.length, 13);
  assert.ok(ants.every(row => row.family==='アリ科'));
  assert.ok(find({family:'アリ'}).some(row => row.family==='アリバチ科'));
});

test('all six search criteria combine with keyword, type and pack, including skill 2', () => {
  const filters = {query:'バグイーター', type:'虫', color:'赤', cost:'1',
    family:'カマキリモドキ科', rarity:'N', hp:100, pack:'蟲神器　ブースターパック7'};
  assert.deepEqual(numbers({...filters, attack:200}), [452]);
  assert.deepEqual(numbers({...filters, attack:'400'}), [452]);
  assert.deepEqual(find({...filters, attack:300}), []);
  assert.deepEqual(find({...filters, hp:200}), []);
  assert.deepEqual(find({...filters, rarity:'R'}), []);
});

test('cost and HP accept exact values and inclusive lower, upper and paired bounds', () => {
  assert.equal(find({cost:0, costMode:'eq'}).length, 57);
  assert.equal(find({cost:5, costMode:'min'}).length, 100);
  assert.equal(find({cost:'1', costMode:'max'}).length, 168);
  assert.equal(find({cost:0, costMode:'range', costMax:'1'}).length, 168);
  assert.equal(find({cost:'', costMode:'range', costMax:'1'}).length, 168);
  assert.equal(find({cost:5, costMode:'range', costMax:''}).length, 100);
  assert.deepEqual(numbers({hp:2000}), [324]);
  assert.equal(find({hp:500, hpMode:'range', hpMax:800}).length, 125);
  assert.equal(find({hp:'500', hpMode:'max'}).length, 223);
  assert.deepEqual(find({hp:0}), []);
  assert.deepEqual(find({hp:0, hpMode:'min', type:'術'}), []);
});

test('zero is a real attack, but nulls and passive-only attacks are not', () => {
  assert.equal(find({attack:0}).length, 51);
  assert.deepEqual(numbers({attack:'0', color:'無'}), [289]);
  assert.equal(find({attack:0, attackMode:'min'}).length, 421);
  assert.deepEqual(find({attack:0, type:'術'}), []);
  assert.deepEqual(find({attack:0, query:'トラツリアブ'}), []);
  assert.deepEqual(find({attack:0, query:'シロオビアワフキ'}), []);
});

test('one attack must satisfy both bounds, with either active skill eligible', () => {
  const hits = numbers({attack:'300', attackMode:'range', attackMax:'500'});
  assert.equal(hits.length, 182);
  assert.ok(hits.includes(452)); // 技1 = 200, 技2 = 400
  assert.ok(!hits.includes(441)); // 技1 = 900, 技2 = 0
  assert.equal(find({attack:100, attackMode:'max'}).length, 97);
  assert.equal(find({attack:1400, attackMode:'min'}).length, 6);
  assert.deepEqual(find({attack:4000}).map(row => row.card.name), ['オオエンマハンミョウ']);
});

test('different same-name cards stay separate while every reprint finds its original card', () => {
  const beetles = find({query:'カブトムシ'}).filter(row => row.card.name==='カブトムシ');
  assert.equal(beetles.length, 2);
  const original = beetles.find(row => row.card.card_no_all===40);
  assert.deepEqual(original.rarities, ['SR']);
  assert.equal(original.packs.length, 6);
  for (const {pack_name} of JSON.parse(original.card.records_json)) {
    const matches = find({pack:pack_name, rarity:'SR'}).filter(row => row.card.name==='カブトムシ');
    assert.deepEqual(matches.map(row => row.card.card_no_all), [40]);
  }
  assert.ok(numbers({query:'カブトムシ', rarity:'UR'}).includes(457));
});

test('keyword search keeps reading, skill text and spell text and normalizes character width', () => {
  assert.deepEqual(numbers({query:'タマユラノウゴメキ', type:'術', cost:0, rarity:'R'}), [125]);
  assert.deepEqual(numbers({query:'MUSHI1', type:'術', cost:0, pack:'蟲神器　ブースターパック'})
    .filter(n=>n>=125),[125,126,128,130]);
  assert.deepEqual(numbers({query:'カゲロウノヒラメキ'}), [123]);
  assert.deepEqual(numbers({query:'ｷｶﾏｷﾘﾓﾄﾞｷ'}), [452]);
  assert.deepEqual(numbers({query:'  きかまきりもどき　バグイーター  '}), [452]);
  assert.deepEqual(numbers({query:'アレクサンドラトリバネアゲハ(幼虫)'}), [162,546]);
  assert.ok(numbers({query:'ダメージは回復しない'}).includes(502));
  assert.ok(numbers({query:'ターン終了時にそれを破壊する', type:'術'}).includes(123));
  assert.deepEqual(find({query:'検索に一致しない文字列'}), []);
});

test('rarity and pack must match one printing and missing metadata does not hide a card', () => {
  const records = [{pack_name:'第1弾',rarity:'N'}, {pack_name:'第2弾',rarity:'SR'}];
  const small = buildIndex([
    {...catalog[0], records_json:JSON.stringify(records)},
    {...catalog[1], records_json:null, description:null},
    {...catalog[2], records_json:'invalid'}
  ]);
  assert.equal(search(small).length, 3);
  assert.equal(search(small,{pack:'第2弾',rarity:'SR'}).length, 1);
  assert.deepEqual(search(small,{pack:'第1弾',rarity:'SR'}), []);
  assert.deepEqual(search(small,{rarity:'N'})[0].rarities, ['N','SR']);
});
