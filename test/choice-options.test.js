'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {createEngine} = require('../battle-engine');
const catalog = require('../mushi_cards/cards.json');
const cards = new Map(catalog.map(c=>[c.card_id,c]));
const id = n => catalog.find(c=>c.card_no_all===n).card_id;
const options = (plan,key) => plan.choices.find(c=>c.key===key).options;

function setup() {
  const players = [0,1].map(id=>({
    id,name:'P'+id,phase:'main',energy:10,hand:[],field:[],feed:[],discard:[],territory:[],deck:[]
  }));
  const g = createEngine({players,status:'playing',turn:0,turnNumber:3},cards,()=>{});
  return {g,p:players[0],q:players[1]};
}

test('field choices identify the exact copy on each side even for identical cards',()=>{
  const {g,p,q} = setup();
  const attacker = g.summon(p,id(20));
  const ally = g.summon(p,id(66));
  const a = g.summon(q,id(66)), b = g.summon(q,id(66));
  g.damage(q,a,100,{source:'skill',owner:p});
  const view = g.view(p,true);
  const skill = view.field.find(u=>u.instanceId===attacker.instanceId).skills.find(s=>s.index===2);
  const field = [...view.field,...g.view(q,false).field];
  const targets = key=>options(skill,key).map(o=>field.find(u=>u.instanceId===o.value));
  assert.deepEqual(targets('targetId').map(u=>[u.ownerId,u.hp]),[[q.id,a.hp],[q.id,b.hp]]);
  assert.deepEqual(targets('sacrifice').map(u=>u.instanceId),[ally.instanceId]);
  assert.equal(g.act(p,{action:'attack',attackerId:attacker.instanceId,skillIndex:2,
    targetId:b.instanceId,sacrifice:ally.instanceId}),undefined);
  assert.ok(q.field.includes(a));
  assert.ok(!p.field.includes(ally));
});

test('visible zone previews preserve slot values, including duplicates and face-down gaps',()=>{
  const {g,p} = setup();
  p.hand = [id(28),id(125),id(28),id(123),id(233)];
  p.feed = ['!'+id(66),id(28)];
  p.discard = [id(28),'!'+id(66),id(28)];
  const view = g.view(p,true);
  const slots = opts => opts.map(({value,cardId,zone,ownerId})=>[value,cardId,zone,ownerId]);
  assert.deepEqual(slots(options(view.hand[1],'index')),[['0',id(28),'hand',0],['1',id(28),'hand',0]]);
  assert.deepEqual(slots(options(view.hand[3],'index')),[['1',id(28),'feed',0]]);
  assert.deepEqual(slots(options(view.hand[4],'host')),[['0',id(28),'discard',0],['2',id(28),'discard',0]]);
  assert.ok(!JSON.stringify(view).includes(id(66)));
  const play = {action:'playCard',cardId:id(125),handIndex:1};
  assert.ok(g.act(p,{...play,index:id(28)}));
  assert.equal(g.act(p,{...play,index:'1'}),undefined);
  assert.equal(p.field[0].card_id,id(28));
});

test('swap and attachment choices identify the exact field unit and the other card',()=>{
  const {g,p,q} = setup();
  const host = g.summon(p,id(93));
  const enemy = g.summon(q,id(66));
  g.attach(p,host,id(107));
  g.attach(q,enemy,id(107));
  p.hand = [id(126),id(28),id(128),id(298)];
  const {hand,field} = g.view(p,true);
  const check = (opt,value,u,n,zone) => {
    const {cardId,unitId,ownerId}=opt;
    assert.deepEqual([opt.value,unitId,cardId,opt.zone,ownerId],[value,u.instanceId,id(n),zone,u.ownerId]);
  };
  check(options(hand[0],'pair')[0],host.instanceId+'|0',host,28,'hand');
  check(options(hand[2],'gear')[0],enemy.instanceId+'|0',enemy,107,'equipment');
  check(options(hand[3],'copy')[0],host.instanceId+'#0',host,107,'equipment');
  check(options(field[0].skills.find(s=>s.name==='おんぶ'),'item')[0],host.instanceId+':0',host,107,'equipment');
  g.mod(enemy,{hidden:1});
  assert.deepEqual(options(g.view(p,true).hand[2],'gear'),[]);
});

test('private reaction previews stay with the chooser and blind hand choices stay anonymous',()=>{
  const {g,p,q} = setup();
  q.hand = [id(107)];
  const host = g.summon(q,id(376),{paid:true});
  const prompt = g.pending(q.id).prompt;
  const [opt] = options(prompt,'pair');
  assert.deepEqual([opt.cardId,opt.zone,opt.ownerId,opt.unitId],[id(107),'hand',1,host.instanceId]);
  assert.deepEqual(g.pending(p.id),{prompt:null,waitingForChoice:true});
  assert.ok(!JSON.stringify(g.view(q,false)).includes(id(107)));
  g.expireChoices();
  g.summon(p,id(252));
  const skill = g.view(p,true).field[0].skills.find(s=>s.name==='盗賊の大腕');
  assert.deepEqual(options(skill,'blind'),[{value:'0',label:'手札 1'}]);
});
