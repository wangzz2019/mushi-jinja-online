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
    status:room.status,turn:room.turn,you:g.view(me,true),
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
