'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {createEngine} = require('../battle-engine');
const {createAiDeck,chooseAiAction} = require('../battle-ai');
const catalog = require('../mushi_cards/cards.json');
const cards = new Map(catalog.map(c=>[c.card_id,c]));
const id = n => catalog.find(c=>c.card_no_all===n).card_id;

function setup() {
  const players = [0,1].map(id=>({
    id,name:'Player '+id,phase:'main',energy:1,hand:[],field:[],
    feed:[],discard:[],deck:[],territory:[]
  }));
  const [me,enemy] = players;
  const room = {players,status:'playing',turn:0,turnNumber:3};
  const g = createEngine(room,cards,()=>{});
  const state = () => ({
    status:room.status,turn:room.turn,turnNumber:room.turnNumber,you:g.view(me,true),
    opponent:g.view(enemy,false),...g.pending(me.id)
  });
  const choose = () => chooseAiAction(state(),cards);
  const play = () => {
    const msg = choose();
    assert.equal(g.act(me,msg),undefined,JSON.stringify(msg));
    return msg;
  };
  return {me,enemy,room,g,state,choose,play};
}

test('AI uses a fresh legal deck with all three colors, equipment and spells',()=>{
  const deck = createAiDeck(cards);
  assert.equal(deck.length,20);
  for (const card of deck) {
    assert.ok(cards.has(card));
    assert.ok(deck.filter(c=>c===card).length<=2);
  }
  assert.deepEqual(new Set(deck.map(c=>cards.get(c).color)),new Set(['赤','青','緑','強化','術']));
  deck.pop();
  assert.equal(createAiDeck(cards).length,20);
});

test('feeding preserves the one-cost counter and ignores hidden cards',()=>{
  const {me,enemy,g,state,choose} = setup();
  me.phase='set';
  me.hand=[id(28),id(37)];
  g.summon(enemy,id(96));
  const feed={action:'setFeed',cardId:id(37)};
  assert.deepEqual(choose(),feed);
  enemy.hand=[id(36),id(72)];
  enemy.territory=[id(83)];
  assert.deepEqual(choose(),feed);
  me.hand=[id(28)];
  me.feed=[id(37)];
  assert.deepEqual(choose(),{action:'startMain'});
  assert.equal(chooseAiAction({...state(),paused:true},cards),null);
});

test('the AI respects legal target lists, uses color advantage and avoids rejected moves',()=>{
  const {me,enemy,g,state,play,choose} = setup();
  const red=g.summon(me,id(28));
  g.summon(enemy,id(66));
  const green=g.summon(enemy,id(96));
  const msg=choose();
  assert.equal(msg.attackerId,red.instanceId);
  assert.equal(msg.targetId,green.instanceId);
  const other=chooseAiAction(state(),cards,new Set([JSON.stringify(msg)]));
  assert.notDeepEqual(other,msg);
  const guard=g.summon(enemy,id(16)); // 鳴く forces all attacks onto this unit.
  assert.equal(play().targetId,guard.instanceId);
  assert.deepEqual(choose(),{action:'endTurn'});
});

test('a direct winning hit takes priority over summoning and saves a one-use attack',()=>{
  const {me,g,room,play,choose} = setup();
  g.summon(me,id(22));
  me.hand=[id(28)];
  assert.equal(play().skillIndex,1);
  assert.equal(room.winner,me.id);
  assert.equal(choose(),null);
});

test('AI equips an eligible attacker and uses a damage spell when it can remove a blocker',()=>{
  const {me,enemy,g,play} = setup();
  me.hand=[id(28),id(107)];
  const blocker=g.summon(enemy,id(55));
  assert.equal(play().cardId,id(28));
  const gear=play();
  assert.equal(gear.cardId,id(107));
  assert.equal(gear.targetId,me.field[0].instanceId);
  assert.equal(play().targetId,blocker.instanceId);
  assert.equal(enemy.field.length,0);
  me.energy=1;
  me.hand=[id(124)];
  const target=g.summon(enemy,id(96));
  assert.equal(play().targetId,target.instanceId);
  assert.equal(enemy.field.length,0);
});

test('only prompts addressed to the AI are answered during a human turn',()=>{
  const {me,enemy,room,g,choose,play} = setup();
  room.turn=enemy.id;
  assert.equal(choose(),null);
  me.territory=[id(37)];
  g.territory(me);
  assert.equal(play().action,'resolveChoice');
  assert.equal(me.field[0].card_id,id(37));
  assert.equal(choose(),null);
  me.hand=[id(28),id(124)];
  let discarded;
  g.prompt(me,'四柱の間引き',[g.zoneChoice(me,'hand','index','捨てる手札')],false,v=>{discarded=v.index;});
  play();
  assert.equal(discarded,'1');
  room.turn=me.id;
  enemy.territory=[id(37)];
  g.territory(enemy);
  assert.equal(choose(),null);
});

test('a custom deck can reach six energy, summon, and use 奈落復活 only when permitted',()=>{
  const {me,enemy,g,choose,play} = setup();
  me.phase='set';
  me.feed=Array(5).fill(id(28));
  me.hand=[id(502),id(66)];
  assert.deepEqual(choose(),{action:'setFeed',cardId:id(66)});
  me.phase='main';
  me.energy=6;
  me.hand.pop();
  assert.equal(play().cardId,id(502));
  assert.equal(me.energy,0);
  g.destroy(me,me.field[0]);
  me.energy=6;
  const guard=g.summon(enemy,id(483));
  assert.equal(choose().action,'endTurn');
  g.destroy(enemy,guard);
  assert.equal(play().action,'revive');
  assert.equal(me.field[0].card_id,id(502));
});

test('an attack selects two distinct legal targets of the same color',()=>{
  const {me,enemy,g,play} = setup();
  g.summon(me,id(469)); // テナガ無双
  const a=g.summon(enemy,id(66));
  g.summon(enemy,id(28));
  const b=g.summon(enemy,id(66));
  const move=play();
  assert.equal(move.skillIndex,2);
  assert.deepEqual(new Set([move.targetId,move.secondTargetId]),new Set([a.instanceId,b.instanceId]));
  assert.equal(enemy.field.length,1);
});

test('equipment can pay a variable cost and use two distinct hosts from discard',()=>{
  const {me,enemy,g,play} = setup();
  const host=g.summon(me,id(28));
  g.summon(enemy,id(36));
  me.hand=[id(488)]; // 怨念の陣羽織
  me.energy=3;
  me.feed=[id(26),id(66),id(55)];
  assert.equal(play().targetId,host.instanceId);
  assert.equal(me.energy,0);
  assert.equal(me.feed.filter(x=>x.startsWith('!')).length,2);
  assert.equal(host.attackBonus,1000);
  host.attacks=1;
  me.hand=[id(233)]; // 白銀蜘蛛の糸
  me.energy=6;
  me.discard=[id(66),id(26)];
  const pair=play();
  assert.notEqual(pair.host,pair.partner);
  assert.equal(me.discard.length,0);
  assert.equal(me.field.length,3);
});

test('custom spells remove opposing gear, seal an attack and buff before attacking',()=>{
  const {me,enemy,g,play} = setup();
  const blocker=g.summon(enemy,id(36));
  g.attach(enemy,blocker,id(108));
  me.hand=[id(128),id(130)];
  assert.equal(play().gear,blocker.instanceId+'|0');
  assert.equal(blocker.equipment.length,0);
  assert.equal(play().targetId,blocker.instanceId);
  assert.ok(g.view(enemy,true).field[0].statuses.includes('次のターン攻撃不可'));
  me.hand=[id(122)];
  const u=g.summon(me,id(28));
  assert.equal(play().cardId,id(122));
  assert.equal(u.attackBonus,300);
});

test('hand choices for 玉響の蠢き and 繚乱の足掻き use the hand after casting',()=>{
  const {me,g,play} = setup();
  me.hand=[id(125),id(502)];
  assert.equal(play().index,'0');
  assert.equal(me.field[0].card_id,id(502));
  assert.equal(me.field[0].destroyAtEnd,true);
  g.endEffects();
  const old=g.summon(me,id(28));
  old.attacks=1;
  me.energy=0;
  me.hand=[id(126),id(66)];
  assert.equal(play().pair,old.instanceId+'|0');
  assert.equal(me.field[0].card_id,id(66));
  assert.deepEqual(me.hand,[id(28)]);
});

test('discarding and repeated selections use distinct cards, and a board wipe needs a benefit',()=>{
  const {me,enemy,g,play,choose}=setup();
  me.energy=9;
  me.hand=[id(366)]; // 腐葉の沃土
  me.discard=[id(28),id(66)];
  const v=play();
  assert.notEqual(v.selection0,v.selection1);
  assert.equal(me.feed.length,2);
  me.hand=[id(303)]; // 草薙の劫火
  assert.equal(choose().action,'endTurn');
  g.summon(enemy,id(66));
  assert.equal(play().cardId,id(303));
  assert.equal(enemy.field.length,0);
});

function decide(state,level,random,excluded) {
  return chooseAiAction({...state,aiDifficulty:level},cards,excluded,random);
}

test('easy sometimes picks a lower ranked legal play without skipping the only attack',()=>{
  const {me,enemy,g,state,choose}=setup();
  g.summon(me,id(28));
  const blue=g.summon(enemy,id(66));
  const green=g.summon(enemy,id(96));
  const normal=choose();
  assert.equal(normal.targetId,green.instanceId);
  assert.deepEqual(decide(state(),'normal',()=>0),normal);
  assert.deepEqual(decide(state(),'easy',()=>0.99),normal);
  const easy=decide(state(),'easy',()=>0);
  assert.equal(easy.targetId,blue.instanceId);
  assert.deepEqual(decide(state(),'easy',()=>0,new Set([JSON.stringify(easy)])),normal);
  assert.equal(g.act(me,easy),undefined);
  assert.deepEqual(decide(state(),'easy',()=>0),{action:'endTurn'});
});

test('hard saves the only attacker that beats blue, clearing both blockers in two moves',()=>{
  const {me,enemy,g,state,choose}=setup();
  me.deck=[id(28)];
  enemy.deck=[id(66)];
  const grasshopper=g.summon(me,id(77)), dragonfly=g.summon(me,id(25));
  const green=g.summon(enemy,id(88)), blue=g.summon(enemy,id(65));
  assert.equal(choose().attackerId,grasshopper.instanceId);
  assert.equal(choose().targetId,green.instanceId);
  const before=state(), attack=decide(before,'hard');
  assert.deepEqual(before,state());
  assert.equal(attack.targetId,attack.attackerId===dragonfly.instanceId ? green.instanceId : blue.instanceId);
  assert.equal(g.act(me,attack),undefined);
  assert.equal(g.act(me,decide(state(),'hard')),undefined);
  assert.equal(enemy.field.length,0);
});

test('hard removes a lethal counterattacker, ignoring a less dangerous higher-HP target',()=>{
  const {me,enemy,g,state,choose}=setup();
  enemy.deck=[id(37)];
  g.summon(me,id(25)); // 300 red HP. Blue would hit for 400 on its turn.
  const green=g.summon(enemy,id(90)), blue=g.summon(enemy,id(66));
  assert.equal(choose().targetId,green.instanceId);
  const hard=decide(state(),'hard');
  assert.equal(hard.targetId,blue.instanceId);
  assert.equal(decide(state(),'hard',null,new Set([JSON.stringify(hard)])).targetId,green.instanceId);
  g.mod(blue,{noAttack:1},4,4);
  assert.equal(decide(state(),'hard').targetId,green.instanceId);
});

test('hard uses a spell to clear the way for a direct win and never mutates the live game',()=>{
  const {me,enemy,g,state,room,choose}=setup();
  me.hand=[id(124)];
  enemy.deck=[id(28)];
  g.summon(me,id(25));
  g.summon(enemy,id(66));
  assert.equal(choose().action,'attack');
  const before=structuredClone(room);
  const next=decide(state(),'hard');
  assert.deepEqual(room,before);
  assert.equal(next.cardId,id(124));
  assert.equal(g.act(me,next),undefined);
  assert.equal(g.act(me,decide(state(),'hard')),undefined);
  assert.equal(room.winner,me.id);
});

test('hard uses public information only and still respects turn ownership and prompts',()=>{
  const {me,enemy,g,room,state}=setup();
  const actor=g.summon(me,id(25));
  g.summon(enemy,id(90));g.summon(enemy,id(66));
  enemy.deck=[id(37)];enemy.hand=[id(28)];enemy.territory=[id(37)];
  me.deck=[id(66)];me.territory=[id(25)];
  const move=decide(state(),'hard');
  enemy.deck=[id(28)];enemy.hand=[id(96)];enemy.territory=[id(28)];
  me.deck=[id(37)];me.territory=[id(37)];
  assert.deepEqual(decide(state(),'hard'),move);
  assert.equal(actor.attacks,0);
  assert.equal(decide({...state(),paused:true},'hard'),null);
  room.turn=enemy.id;
  assert.equal(decide(state(),'hard'),null);
  g.prompt(me,'反応',[],false,()=>{});
  for (const level of ['easy','normal','hard']) {
    assert.equal(decide(state(),level,()=>0).action,'resolveChoice');
  }
  assert.equal(g.act(me,decide(state(),'hard')),undefined);
  g.prompt(enemy,'相手の選択',[],false,()=>{});
  assert.equal(decide(state(),'hard'),null);
});
