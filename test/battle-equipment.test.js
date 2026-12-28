'use strict';

const {test} = require('node:test');
const assert = require('node:assert/strict');
const {createEngine} = require('../battle-engine');
const gear = require('../battle-equipment');
const catalog = require('../mushi_cards/cards.json');
const cards = new Map(catalog.map(c => [c.card_id,c]));
const byNo = n => catalog.find(c => c.card_no_all===n);
const id = n => byNo(n).card_id;

function setup() {
  const players = [0,1].map(i => ({
    id:i, name:String(i), field:[], hand:[], deck:[], discard:[], feed:[],
    territory:[], mods:[], phase:'main', energy:20
  }));
  const room = {players, turn:0, turnNumber:1, status:'playing'};
  const g = createEngine(room,cards,()=>{});
  return {g,room,p:players[0],q:players[1]};
}

test('every attachment in the catalog can be used from hand on a legal target', () => {
  const all = catalog.filter(c => c.color==='強化');
  assert.equal(all.length,62);
  for (const c of all) {
    const {g,p,q} = setup();
    for (const n of [547,313,329,199,345,287,513,407]) g.summon(p,id(n));
    g.summon(q,id(547));
    g.attach(p,p.field[0],id(107));
    p.hand = [c.card_id,id(547)];
    p.discard = [id(547),id(547)];
    const {choices,supported,error} = g.view(p,true).hand[0];
    assert.ok(supported && !error,c.name);
    const msg = {action:'playCard',cardId:c.card_id};
    for (const ch of choices) {
      if (ch.optional) continue;
      const pick = ch.options.find(opt => opt.value!==msg.targetId && opt.value!==msg.host);
      assert.ok(pick,c.name+' '+ch.label);
      msg[ch.key] = pick.value;
    }
    assert.ok(!g.act(p,msg),c.name);
    assert.equal(p.energy,20-c.cost,c.name);
    assert.ok(!p.hand.includes(c.card_id),c.name);
    assert.ok(p.field.some(u=>u.equipment.includes(c.card_id)),c.name);
  }
});

test('stacked equipment applies only to its host and is discarded on return to hand', () => {
  const {g,p} = setup();
  const host = g.summon(p,id(547));
  const duplicate = g.summon(p,id(547));
  g.attach(p,host,id(232));
  g.attach(p,host,id(107));
  assert.equal(host.maxHp,600);
  assert.equal(host.attackBonus,500);
  assert.equal(duplicate.maxHp,400);
  assert.equal(duplicate.attackBonus,0);
  g.leave(p,host,'hand');
  assert.deepEqual(p.hand,[id(547)]);
  assert.deepEqual(p.discard.sort(),[id(232),id(107)].sort());
});

test('check color, effective stats, family, number of attachments and per-host cost', () => {
  const {g,p} = setup();
  const green = g.summon(p,id(547));
  const blue = g.summon(p,id(205));
  const discounted = g.summon(p,id(393));
  assert.equal(gear.eligible(g,p,green,byNo(359)),false);
  assert.equal(gear.eligible(g,p,green,byNo(361)),true);
  assert.equal(gear.eligible(g,p,blue,byNo(490)),false);
  assert.equal(gear.eligible(g,p,green,byNo(490)),true);
  const family = catalog.find(c=>c.description?.startsWith('カミキリムシ科'));
  assert.equal(gear.eligible(g,p,g.summon(p,family.card_id),byNo(425)),true);
  assert.equal(gear.eligible(g,p,green,byNo(425)),false);
  const spec = gear.plan(g,p,byNo(422));
  assert.equal(spec.cost({targetId:discounted.instanceId}),0);
  assert.equal(spec.cost({targetId:green.instanceId}),4);
  g.attach(p,blue,id(100));
  assert.equal(blue.attackBonus,1000);
  assert.equal(gear.eligible(g,p,blue,byNo(100)),false);
  g.attach(p,green,id(361));
  assert.equal(green.attackBonus,400);
  p.feed=Array(6).fill(id(547));
  g.refresh();
  assert.equal(green.attackBonus,800);
});

test('choosing a color, copying two distinct buffs and losing only the referenced copy', () => {
  const {g,p} = setup();
  const source = g.summon(p,id(547));
  const host = g.summon(p,id(547));
  gear.plan(g,p,byNo(101)).run({targetId:host.instanceId,color:'赤'});
  assert.equal(host.color,'赤');
  g.attach(p,source,id(100));
  g.attach(p,source,id(103));
  for (const index of [0,1]) {
    gear.plan(g,p,byNo(298)).run({targetId:host.instanceId,copy:source.instanceId+'#'+index});
  }
  assert.equal(host.attackBonus,500);
  assert.equal(host.maxHp,1200);
  g.detach(p,source,0);
  assert.equal(host.attackBonus,0);
  assert.equal(host.maxHp,1200);
  g.detach(p,source,0);
  assert.equal(host.maxHp,400);
  assert.deepEqual(host.equipment,[id(101)]);
});

test('a revived pair is bound to its own attachment, including two identical cards', () => {
  const {g,p} = setup();
  p.discard = [id(547),id(547)];
  const spec = gear.plan(g,p,byNo(233));
  assert.ok(spec.validate({host:'0',partner:'0'}));
  assert.ok(!spec.validate({host:'0',partner:'1'}));
  spec.run({host:'0',partner:'1'});
  assert.equal(p.field.length,2);
  assert.ok(p.field.every(u=>u.noPassive));
  assert.equal(p.discard.length,0);
  g.detach(p,p.field[0],0);
  assert.equal(p.field.length,0);
  assert.deepEqual(p.discard.sort(),[id(547),id(547),id(233)].sort());
});

test('hand entry blocks attacks for one enemy turn unless an entry effect discards the cocoon', () => {
  const {g,p,room} = setup();
  p.hand = [id(547),id(390)];
  gear.plan(g,p,byNo(180)).run({host:'0'});
  const host = p.field[0];
  assert.ok(gear.flags(g,p,host).noAttack);
  gear.plan(g,p,byNo(180)).run({host:'0'});
  assert.deepEqual(p.field[1].equipment,[]);
  assert.equal(p.field[1].attackBonus,300);
  assert.equal(p.field[1].maxHp,2000);
  gear.endTurn(g,p,host);
  assert.equal(host.equipment.length,1);
  room.turn=1;
  room.turnNumber++;
  gear.endTurn(g,p,host);
  assert.equal(host.equipment.length,0);
  assert.ok(!gear.flags(g,p,host).noAttack);
});

test('damage prevention and replacement keep the original creature and spend only the shield', () => {
  const {g,p,q} = setup();
  const u = g.summon(p,id(547));
  const ctx = {source:'attack',owner:q};
  g.attach(p,u,id(177));
  g.attach(p,u,id(102));
  assert.equal(g.damage(p,u,500,ctx),0);
  assert.deepEqual(u.equipment,[id(102)]);
  g.damage(p,u,500,ctx);
  assert.equal(u.hp,400);
  assert.deepEqual(u.equipment,[]);
  assert.deepEqual(p.field,[u]);
  assert.ok(!ctx.destroyed);
});

test('optional feed discount does not let a player use the same face-up card twice', () => {
  const {g,p} = setup();
  const host = g.summon(p,id(547));
  p.feed=[id(547),'!'+id(547),id(547)];
  const spec = gear.plan(g,p,byNo(488));
  const v = {targetId:host.instanceId,flip0:'0',flip2:'2'};
  assert.deepEqual(spec.choices.slice(1).map(c=>c.key),['flip0','flip2']);
  assert.ok(spec.validate({...v,flip2:'0'}));
  assert.equal(spec.cost(v),3);
  p.hand = [id(488)];
  assert.ok(!g.act(p,{action:'playCard',cardId:id(488),...v}));
  assert.ok(p.feed.every(card=>card.startsWith('!')));
  assert.equal(host.attackBonus,1000);
});

function resolve(g,p,values) {
  const prompt = g.pending(p.id).prompt;
  assert.ok(prompt);
  assert.equal(g.act(p,{action:'resolveChoice',promptId:prompt.id,...values}),undefined);
}

test('a defender can spend a face-up armor in the feed area against a targeted spell', () => {
  const {g,p,q} = setup();
  const target = g.summon(q,id(547));
  g.attach(q,target,id(232));
  q.feed.push(id(553));
  p.hand.push(id(124));
  assert.ok(!g.act(p,{action:'playCard',cardId:id(124),targetId:target.instanceId}));
  assert.ok(g.pending(p.id).waitingForChoice);
  assert.equal(p.energy,19);
  resolve(g,q,{feedId:'0'});
  assert.deepEqual(q.feed,['!'+id(553)]);
  assert.equal(target.hp,600);
  assert.deepEqual(p.discard,[id(124)]);
  p.hand.push(id(124));
  assert.ok(!g.act(p,{action:'playCard',cardId:id(124),targetId:target.instanceId}));
  assert.equal(g.waiting(),false);
  assert.equal(q.field.length,0);
});

test('damage on attachment can destroy a creature without claiming territory', () => {
  const {g,p,q} = setup();
  const host = g.summon(p,id(547));
  const target = g.summon(q,id(547));
  q.territory.push(id(547));
  p.hand.push(id(492));
  assert.ok(!g.act(p,{action:'playCard',cardId:id(492),targetId:host.instanceId}));
  assert.equal(host.maxHp,700);
  resolve(g,p,{targetId:target.instanceId});
  assert.deepEqual(q.field,[]);
  assert.deepEqual(q.discard,[id(547)]);
  assert.deepEqual(q.territory,[id(547)]);
});

test('an attachment hides its target only until that copy leaves play', () => {
  const {g,p,q} = setup();
  const host = g.summon(p,id(547));
  const target = g.summon(q,id(547));
  p.hand.push(id(548));
  assert.ok(!g.act(p,{action:'playCard',cardId:id(548),targetId:host.instanceId}));
  resolve(g,p,{targetId:target.instanceId});
  assert.equal(g.units(q).length,0);
  g.detach(p,host,0);
  assert.deepEqual(g.units(q),[target]);
});

test('territory revival is optional, costs no energy, and expires this turn', () => {
  const {g,q} = setup();
  q.territory.push(id(363));
  q.discard.push(id(547));
  q.energy=0;
  assert.ok(g.territory(q));
  resolve(g,q,{host:'0'});
  assert.equal(q.field.length,1);
  assert.ok(q.field[0].noPassive);
  assert.deepEqual(q.field[0].equipment,[id(363)]);
  assert.deepEqual(q.hand,[]);
  g.endEffects();
  assert.deepEqual(q.field,[]);
  assert.deepEqual(q.discard.sort(),[id(363),id(547)].sort());
});

test('copying a creature changes combat stats, but the physical card never changes', () => {
  const {g,p} = setup();
  const source = g.summon(p,id(329));
  const host = g.summon(p,id(547));
  p.hand.push(id(552));
  const msg = {action:'playCard',cardId:id(552),targetId:host.instanceId};
  assert.ok(g.act(p,{...msg,otherId:host.instanceId}));
  assert.equal(p.energy,20);
  assert.deepEqual(p.hand,[id(552)]);
  assert.ok(!g.act(p,{...msg,otherId:source.instanceId}));
  assert.equal(g.creature(host).card_id,id(329));
  assert.ok(gear.flags(g,p,host).taunt);
  assert.equal(host.maxHp,source.maxHp);
  g.leave(p,source,'hand');
  assert.equal(g.creature(host).card_id,id(547));
  assert.equal(host.maxHp,400);
  assert.deepEqual(host.equipment,[]);
  assert.deepEqual(p.discard,[id(552)]);
});
