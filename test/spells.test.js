'use strict';

const {test} = require('node:test');
const assert = require('node:assert/strict');
const {createEngine} = require('../battle-engine');
const catalog = require('../mushi_cards/cards.json');
const cards = new Map(catalog.map(c=>[c.card_id,c]));
const id = name => catalog.find(c=>c.name===name).card_id;
const insect = id('オオキバウスバカミキリ');
const armor = id('兜虫の甲冑');
const jaw = id('天牛の大顎');
const larva = id('オニヤンマ（幼虫）');
const adult = id('オニヤンマ');

function setup() {
  const [p,q] = [0,1].map(i=>({
    id:i,name:'Player '+i,field:[],hand:[],deck:[insect],feed:[],territory:[insect,insect,insect],
    discard:[],phase:'main',energy:12
  }));
  const room = {players:[p,q],turn:0,turnNumber:3,status:'playing'};
  const g = createEngine(room,cards,()=>{});
  function use(name,values={}) {
    const cardId=id(name);
    p.hand.push(cardId);
    return g.act(p,{action:'playCard',cardId,...values});
  }
  function resolve(who,values={}) {
    const prompt=g.pending(who.id).prompt;
    assert.ok(prompt);
    assert.equal(g.act(who,{action:'resolveChoice',promptId:prompt.id,...values}),undefined);
  }
  return {p,q,g,use,resolve};
}

function inventory(g) {
  return g.room.players.flatMap(p=>[
    ...p.hand,...p.feed,...p.deck,...p.discard,...p.territory,
    ...p.field.flatMap(u=>[u.card_id,...u.equipment])
  ]).map(id=>g.card(id).card_id).sort();
}

test('all 75 spell cards can be played through the public selection API without losing or duplicating cards',()=>{
  const spells=catalog.filter(c=>c.color==='術');
  assert.equal(spells.length,75);
  for (const c of spells) {
    const {p,q,g}=setup();
    const unit=g.summon(p,id('ヒアリ'));
    g.attach(p,unit,jaw);
    unit.attacks=1;
    g.summon(p,larva);
    g.summon(p,adult);
    const target=g.summon(q,insect);
    target.permanent=100;
    p.feed=[adult,adult,armor,'!'+jaw,larva];
    q.feed=[insect];
    p.discard=[armor,adult,larva,id('ニホンカワトンボ')];
    p.hand=[c.card_id,adult,id('セイヨウオオマルハナバチ'),armor,jaw,insect];
    q.hand=Array(6).fill(insect);
    const start=inventory(g);
    const view=g.view(p,true).hand[0];
    assert.ok(view.supported,c.name);
    assert.equal(view.error,null,c.name);
    const values={};
    for(const ch of view.choices) {
      if(ch.optional) continue;
      const nth=ch.key==='selection1' || (c.name==='螻蛄の七芸' && ch.key==='targetId') ? 1:0;
      values[ch.key]=ch.options[nth].value;
    }
    assert.equal(g.act(p,{action:'playCard',cardId:c.card_id,...values}),undefined,c.name);
    g.expireChoices();
    g.endEffects();
    g.expireChoices();
    assert.deepEqual(inventory(g),start,c.name);
    assert.ok(Number.isFinite(p.energy) && p.energy>=0,c.name);
    assert.ok(g.all().every(x=>Number.isFinite(x.hp)),c.name);
  }
});

test('a rejected target leaves energy and hand unchanged; two same-ID units can be distinguished',()=>{
  const {g,p,q,use}=setup();
  const a=g.summon(q,insect), b=g.summon(q,insect);
  const spell='塵芥虫の爆熱弾';
  assert.ok(use(spell,{targetId:'missing'}));
  assert.deepEqual(p.hand,[id(spell)]);
  assert.equal(p.energy,12);
  assert.equal(g.act(p,{action:'playCard',cardId:id(spell),targetId:b.instanceId}),undefined);
  assert.equal(a.hp,a.maxHp);
  assert.equal(b.hp,b.maxHp-600);
  assert.equal(p.energy,11);
  assert.deepEqual(p.discard,[id(spell)]);
  assert.equal(q.territory.length,3);
});

test('蜉蝣の閃き moves a chosen feed insect, which is destroyed at end of turn',()=>{
  const {g,p,use}=setup();
  p.feed=[insect,adult];
  assert.equal(use('蜉蝣の閃き',{index:'1'}),undefined);
  assert.deepEqual(p.feed,[insect]);
  assert.equal(p.field[0].card_id,adult);
  assert.equal(p.energy,11);
  g.endEffects();
  assert.equal(p.field.length,0);
  assert.deepEqual(p.discard,[id('蜉蝣の閃き'),adult]);
  assert.equal(p.territory.length,3);
});

test('temporary attack and health modifiers expire separately',()=>{
  const {g,p,use}=setup();
  const unit=g.summon(p,insect);
  assert.equal(use('金色の腕',{targetId:unit.instanceId}),undefined);
  assert.equal(use('飛蝗の凶相'),undefined);
  assert.equal(unit.attackBonus,200);
  assert.equal(unit.hp,2500);
  g.endEffects();g.room.turnNumber++;g.beginTurn();
  assert.equal(unit.attackBonus,0);
  assert.equal(unit.hp,2500);
  g.endEffects();g.room.turnNumber++;g.beginTurn();
  assert.equal(unit.hp,1700);
});

test('火花の嵐 selects a new live target for each repeated hit',()=>{
  const {g,p,q,use,resolve}=setup();
  p.discard.push(id('火花の嵐'));
  const a=g.summon(q,insect), b=g.summon(q,insect);
  assert.equal(use('火花の嵐',{targetId:a.instanceId}),undefined);
  assert.equal(g.pending(q.id).prompt,null);
  assert.equal(g.pending(q.id).waitingForChoice,true);
  resolve(p,{targetId:b.instanceId});
  resolve(p,{targetId:b.instanceId});
  assert.equal(a.damage,100);
  assert.equal(b.damage,200);
  assert.equal(g.waiting(),false);
});

test('basic cost and extra cost cannot exceed available energy',()=>{
  const {g,p,q,use}=setup();
  const t=g.summon(q,insect);
  p.energy=1;
  g.buff(p,{spellTax:1});
  assert.ok(use('息吹の解放',{spend:'1',targetId:t.instanceId}));
  p.feed.push(id('ニホンカワトンボ'));
  assert.ok(use('宿命の影写し',{index:'0'}));
  assert.equal(p.energy,1);
  assert.equal(p.field.length,0);
  assert.equal(t.damage,0);
});

test('the optional territory jump is private; normal jump cannot duplicate an active jumper',()=>{
  const {g,p,q,resolve}=setup();
  const jumper=id('ミンミンゼミ');
  p.territory=[jumper,jumper];
  assert.ok(g.territory(p));
  assert.equal(g.pending(q.id).prompt,null);
  resolve(p);
  assert.equal(p.field.length,1);
  assert.equal(p.hand.length,0);
  assert.ok(g.territory(p));
  assert.deepEqual(p.hand,[jumper]);
  assert.equal(g.waiting(),false);
});

test('territory gear, intercept and temporary guardian resolve for defender only',()=>{
  const {g,p,q,resolve}=setup();
  const host=g.summon(p,insect), attacker=g.summon(q,insect);
  p.territory=[id('カヤキリ'),id('燻煙の迎撃'),id('黄金虫の甲冑')];
  const ctx={source:'attack',attacker,owner:q};
  g.territory(p,ctx); resolve(p,{targetId:host.instanceId});
  assert.equal(host.maxHp,1900);
  g.territory(p,ctx); resolve(p);
  assert.equal(attacker.damage,400);
  g.territory(p,ctx); resolve(p);
  assert.equal(g.value(p.field[1],'taunt'),1);
  g.endEffects();
  assert.deepEqual(p.hand,[id('カヤキリ')]);
  assert.equal(p.field.length,1);
});

test('enter damage, no territory for effect kills, attack death returns attacker',()=>{
  const {g,p,q,resolve}=setup();
  const t=g.summon(q,id('アオオニグモ'));
  g.summon(p,id('アカスジキンカメムシ'));
  resolve(p,{targetId:t.instanceId});
  assert.equal(q.field.length,0);
  assert.equal(q.territory.length,3);
  const card=catalog.find(c=>c.skill2_name==='＜毒霧噴射＞');
  const defender=g.summon(q,card.card_id);
  const a=g.summon(p,insect);
  g.destroy(q,defender,{source:'attack',owner:p,attacker:a});
  assert.ok(p.hand.includes(insect));
  assert.ok(!p.field.includes(a));
});

test('the alternate payment for 刺蠅の血盟 must be distinct and remains paid on counter',()=>{
  const {p,q,g,use}=setup();
  const t=g.summon(q,insect);
  g.buff(p,{counterSpell:1});
  p.energy=0;
  p.territory=[jaw,armor,larva];
  const spell=id('刺蠅の血盟');
  const v={targetId:t.instanceId,territory1:'0',territory2:'0'};
  assert.ok(use('刺蠅の血盟',v));
  assert.deepEqual(p.territory,[jaw,armor,larva]);
  assert.equal(g.act(p,{action:'playCard',cardId:spell,...v,territory2:'2'}),undefined);
  assert.deepEqual(p.territory,[armor]);
  assert.deepEqual(p.discard,[jaw,larva,spell]);
  assert.equal(p.energy,0);
  assert.ok(q.field.includes(t));
  assert.equal(g.value(p,'counterSpell'),0);
});

test('四柱の間引き prompts each player privately and triggers 襲来 for an opposing discard',()=>{
  const {p,q,g,use,resolve}=setup();
  const ambush=id('セスジアカムカデ');
  p.hand=[insect,insect,insect,insect,ambush];
  q.hand=p.hand.slice();
  assert.equal(use('四柱の間引き'),undefined);
  assert.equal(g.pending(q.id).prompt,null);
  resolve(p,{index:'4'});
  assert.equal(p.field.length,0);
  assert.ok(p.discard.includes(ambush));
  assert.equal(g.pending(p.id).prompt,null);
  resolve(q,{index:'4'});
  resolve(q);
  assert.equal(q.field[0].card_id,ambush);
  assert.equal(q.discard.length,0);
  assert.equal(p.hand.length,4);
  assert.equal(q.hand.length,4);
  assert.equal(g.waiting(),false);
});

test('毒霧防御 replaces only one territory draw and expires on its own at turn end',()=>{
  const {p,g,resolve}=setup();
  const defense=id('オオキンカメムシ');
  p.territory=[insect,defense,defense];
  g.territory(p); resolve(p);
  g.territory(p);
  assert.deepEqual(p.territory,[insect,defense]);
  assert.deepEqual(p.hand,[]);
  assert.deepEqual(p.discard,[defense]);
  g.territory(p); resolve(p);
  g.endEffects();
  assert.deepEqual(p.territory,[insect]);
  assert.deepEqual(p.discard,[defense,defense]);
});

test('a card put into feed by 蜜をためる still triggers 黄金虫 without producing energy',()=>{
  const {p,g,resolve}=setup();
  const beetle=id('オオセンチコガネ');
  p.hand=[beetle];
  p.discard=[adult];
  g.summon(p,id('ミツツボアリ'));
  resolve(p,{index:'0'});
  resolve(p,{index:'0'});
  assert.deepEqual(p.feed,[adult]);
  assert.deepEqual(p.discard,[beetle]);
  assert.equal(p.energy,12);
});

test('はらぺこ rebuilds its discard list after a territory insect jumps onto the field',()=>{
  const {p,q,g,resolve}=setup();
  const attacker=g.summon(q,id('ヨナグニサン（幼虫）'));
  q.feed=Array(6).fill(insect);
  p.territory=[adult,id('ミンミンゼミ')];
  g.territory(p,{source:'attack',owner:q,attacker});
  resolve(p);
  const choices=g.pending(p.id).prompt.choices[0].options;
  assert.equal(choices.length,1);
  assert.equal(choices[0].label,'縄張り 1');
  resolve(p,{from:choices[0].value});
  assert.deepEqual(p.discard,[adult]);
  assert.equal(p.field.length,1);
  assert.equal(p.territory.length,0);
});

test('危険察知 suppresses an entry skill including a bonus from 白夜の羽化',()=>{
  const {p,q,g,use}=setup();
  const juvenile=id('アカボシゴマダラ（幼虫）');
  const butterfly=id('アカボシゴマダラ');
  const blocker=g.summon(q,id('コロギス'));
  for (const bonus of [0,400]) {
    const young=g.summon(p,juvenile);
    p.hand.push(butterfly);
    assert.equal(use('白夜の羽化',{pair:young.instanceId+'|0'}),undefined);
    assert.equal(p.field.at(-1).maxHp,g.card(butterfly).hp+bonus);
    assert.equal(p.field.at(-1).attackBonus,bonus);
    if (!bonus) g.leave(q,blocker);
  }
});
