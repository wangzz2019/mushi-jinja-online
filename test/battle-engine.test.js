'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createEngine } = require('../battle-engine');
const catalog = require('../mushi_cards/cards.json');
const cards = new Map(catalog.map(c=>[c.card_id,c]));
const id = number => catalog.find(c=>c.card_no_all===number).card_id;
function setup() {
  const [p,q] = [0,1].map(i=>({
    id:i,name:'プレイヤー'+i,phase:'main',energy:10,deck:[],hand:[],
    field:[],feed:[],territory:[id(28),id(28),id(28)],discard:[]
  }));
  const room={players:[p,q],status:'playing',turn:0,turnNumber:3};
  const g=createEngine(room,cards,()=>{});
  const add=(player,number)=>g.summon(player,id(number));
  const attack=(u,x,skillIndex=1,extra={})=>g.act(p,{
    action:'attack',attackerId:u.instanceId,targetId:x?.instanceId,skillIndex,...extra
  });
  const next=()=>{
    assert.equal(g.waiting(),false);
    g.endEffects();
    room.turn=1-room.turn;
    room.turnNumber++;
    g.beginTurn();
  };
  return {room,g,p,q,add,attack,next};
}

test('turn attack history follows individual insects, even after refunds and rejected attacks',()=>{
  const {g,p,q,add,attack,next}=setup();
  const a=add(p,28), b=add(p,28), x=add(q,324);
  const check=(count,again)=>{
    for(const self of [true,false]){
      const [first,second]=g.view(p,self).field;
      assert.deepEqual([first.turnAttacks,first.canAttackAgain],[count,again]);
      assert.deepEqual([second.turnAttacks,second.canAttackAgain],[0,false]);
      if(!self)assert.equal(first.canAttack,false);
    }
  };
  check(0,false);
  assert.equal(attack(a,x),undefined);
  assert.ok(attack(a,x));
  check(1,false);
  p.hand=[id(115)]; // 蟷螂の構え
  assert.equal(g.act(p,{action:'playCard',cardId:id(115),targetId:a.instanceId}),undefined);
  assert.equal(a.attacks,0);
  check(1,true);
  assert.equal(attack(a,x),undefined);
  check(2,false);
  next();
  check(0,false);
  assert.equal(g.view(p,true).field[0].canAttack,false);
  next();
  assert.equal(g.view(p,true).field[0].canAttack,true);
  g.mod(b,{noAttack:1});
  assert.ok(attack(b,x));
  check(0,false);
  assert.equal(g.view(p,true).field[1].canAttack,false);
});

test('combo and equipment reattacks are visible to both players without exposing private options',()=>{
  for(const number of [7,28]){
    const {g,p,q,add,attack}=setup();
    const u=add(p,number),x=add(q,324);
    if(number===28)g.attach(p,u,id(359)); // 草薙の紅剣
    for(const n of [1,2]){
      assert.equal(attack(u,x),undefined);
      const own=g.view(p,true).field[0],other=g.view(p,false).field[0];
      assert.equal(own.turnAttacks,n);
      assert.equal(own.canAttack,n===1);
      assert.equal(own.canAttackAgain,n===1);
      assert.equal(other.turnAttacks,n);
      assert.equal(other.canAttackAgain,n===1);
      assert.equal(other.canAttack,false);
      assert.ok(other.skills.every(s=>!s.choices.length && s.error===undefined));
    }
  }
});

test('each copy has its own attacks and one-use skills across turns',()=>{
  const {g,p,q,add,attack,next}=setup();
  const a=add(p,8), b=add(p,8), x=add(q,324);
  assert.notEqual(a.instanceId,b.instanceId);
  assert.equal(attack(a,x,2),undefined);
  assert.equal(x.hp,1200);
  assert.ok(attack(a,x));
  assert.equal(g.view(p,true).field[1].skills[1].used,false);
  next(); next();
  assert.equal(x.hp,2000);
  assert.ok(attack(a,x,2));
  assert.equal(attack(b,x,2),undefined);
  assert.equal(attack(a,x),undefined);
  assert.equal(x.hp,700);
});

test('same printed skill name can carry ordinary or non-healing damage',()=>{
  const {p,q,add,attack,next}=setup();
  const a=add(p,513),b=add(p,513), x=add(q,324);
  assert.equal(attack(a,x),undefined);
  assert.equal(attack(b,x,2),undefined);
  assert.equal(x.hp,1600);
  next();
  assert.equal(x.hp,1800);
  assert.equal(x.permanent,200);
});

test('apply color advantage after variable skill power, ignoring face-down feed',()=>{
  const {p,q,add,attack}=setup();
  const a=add(p,21), x=add(q,536);
  p.feed=[id(28),'!'+id(28),id(8),id(61)];
  assert.equal(attack(a,x),undefined);
  assert.equal(x.hp,700);
});

test('zero attack remains zero, poison protection and first-hit shields respect skill effects',()=>{
  const {p,q,add,attack}=setup();
  const x=add(q,265), y=add(q,146);
  assert.equal(attack(add(p,273),x),undefined);
  assert.equal(attack(add(p,513),x,2),undefined);
  assert.equal(x.hp,x.maxHp);
  assert.equal(attack(add(p,441),y,2),undefined);
  assert.equal(y.hp,y.maxHp);
  assert.equal(y.poisoned,true);
  assert.equal(attack(add(p,28),y),undefined);
  assert.ok(!q.field.includes(y));
});

test('鳴く constrains legal targets until くちなし suppresses it',()=>{
  const {g,p,q,add,attack}=setup();
  const a=add(p,28), x=add(q,28), y=add(q,526);
  const choices=()=>g.view(p,true).field[0].skills[0].choices[0].options.map(o=>o.value);
  assert.deepEqual(choices(),[y.instanceId]);
  assert.ok(attack(a,x));
  assert.equal(a.attacks,0);
  const silence=add(p,288);
  assert.deepEqual(choices(),[x.instanceId,y.instanceId]);
  assert.equal(attack(a,x),undefined);
  g.leave(p,silence);
  assert.deepEqual(choices(),[y.instanceId]);
});

test('a sacrifice is required before attack cost and damage are committed',()=>{
  const {g,p,q,add,attack}=setup();
  g.buff(p,{attackTax:2});
  const a=add(p,7), b=add(p,28), x=add(q,324);
  assert.ok(attack(a,x,2,{sacrifice:a.instanceId}));
  assert.equal(p.energy,10);
  assert.equal(a.attacks,0);
  assert.equal(x.hp,2000);
  assert.equal(attack(a,x,2,{sacrifice:b.instanceId}),undefined);
  assert.equal(p.energy,8);
  assert.deepEqual(p.discard,[id(28)]);
  assert.equal(x.hp,1200);
});

test('a restricted extra attack cannot be exchanged for a different skill',()=>{
  const {p,q,add,attack}=setup();
  const a=add(p,7), b=add(p,28), x=add(q,324);
  assert.equal(attack(a,x),undefined);
  assert.ok(attack(a,x,2,{sacrifice:b.instanceId}));
  assert.equal(attack(a,x),undefined);
  assert.ok(attack(a,x));
  assert.equal(x.hp,1600);
});

test('double attacks require two distinct live targets and apply each color separately',()=>{
  const {p,q,add,attack}=setup();
  const a=add(p,151), x=add(q,28), y=add(q,324);
  assert.ok(attack(a,x,2,{secondTargetId:x.instanceId}));
  assert.equal(attack(a,x,2,{secondTargetId:y.instanceId}),undefined);
  assert.equal(a.turnAttacks,1);
  assert.equal(x.hp,100);
  assert.equal(y.hp,1900);
});

test('the defender chooses the victim of 盲目攻撃 and a timeout resolves mandatory choices',()=>{
  const {p,q,g,add,attack}=setup();
  const a=add(p,141), x=add(q,324), y=add(q,324);
  assert.ok(attack(a,x));
  assert.equal(attack(a),undefined);
  assert.equal(g.pending(p.id).waitingForChoice,true);
  const {id:promptId}=g.pending(q.id).prompt;
  const response={action:'resolveChoice',promptId,targetId:y.instanceId};
  assert.ok(g.act(p,response));
  assert.ok(g.act(q,{...response,promptId:'unknown'}));
  assert.equal(g.act(q,response),undefined);
  assert.equal(a.turnAttacks,1);
  assert.equal(x.hp,2000);
  assert.equal(y.hp,1500);
  assert.ok(g.act(q,response));
  assert.equal(attack(add(p,141)),undefined);
  g.expireChoices();
  assert.equal(x.hp,1500);
  assert.equal(g.waiting(),false);
});

test('素材集め spends the attacking insect for energy without selecting an enemy',()=>{
  const {p,q,g,add,attack}=setup();
  const a=add(p,524), x=add(q,28);
  assert.deepEqual(g.view(p,true).field[0].skills[1].choices,[]);
  assert.equal(attack(a,undefined,2),undefined);
  assert.equal(x.hp,300);
  assert.equal(p.energy,11);
  assert.deepEqual(p.discard,[id(524)]);
  assert.equal(q.territory.length,3);
});

test('territory draw count ignores deck draws, spent walls and blocked draws',()=>{
  const {p,q,g,next}=setup();
  p.deck.push(id(28));
  g.draw(p);
  p.territory.push('+'+id(105)); // 蜜蝋の壁
  assert.equal(g.territory(p),true);
  assert.deepEqual(p.discard,[id(105)]);
  g.mod(p,{noTerritory:1});
  assert.equal(g.territory(p),false);
  assert.equal(g.view(p,true).territoryDraws,0);
  next();
  assert.equal(g.territory(p),true);
  next();
  assert.equal(g.view(p,false).territoryDraws,1);
  assert.equal(g.view(q,true).territoryDraws,0);
});

test('霊体 replaces a lethal attack only after the defender agrees',()=>{
  for(const accept of [true,false]){
    const {p,q,g,add,attack}=setup();
    const a=add(p,502), x=add(q,404);
    assert.equal(attack(a,x),undefined);
    const {id:promptId}=g.pending(q.id).prompt;
    assert.equal(g.act(q,{action:'resolveChoice',promptId,skip:!accept}),undefined);
    assert.equal(q.field.includes(x),accept);
    assert.equal(q.territory.length,accept?1:2);
    assert.equal(g.view(q,true).territoryDraws,accept?2:1);
    if(accept) assert.equal(x.hp,x.maxHp);
  }
});

test('revival pays six and a repeated destruction sends the exact copy face down',()=>{
  const {g,p}=setup();
  const msg={action:'revive',index:0};
  p.discard.push(id(502));
  p.energy=5;
  assert.ok(g.act(p,msg));
  p.energy=6;
  assert.equal(g.act(p,msg),undefined);
  assert.equal(p.energy,0);
  g.destroy(p,p.field[0]);
  assert.deepEqual(p.discard,['!'+id(502)]);
  assert.equal(g.view(p,false).discard[0].card_id,null);
  p.energy=6;
  assert.ok(g.act(p,msg));
  assert.equal(p.energy,6);
});

test('皇帝 reduces summon cost and removes 王様 only while visible in feed',()=>{
  const {g,p}=setup();
  p.hand=[id(536)];
  p.feed=[id(540),'!'+id(540)];
  assert.equal(g.view(p,true).hand[0].playCost,4);
  assert.equal(g.act(p,{action:'playCard',cardId:id(536)}),undefined);
  assert.equal(p.energy,6);
  assert.equal(g.view(p,true).field[0].canAttack,true);
  g.flip(p,'feed',0);
  assert.equal(g.view(p,true).field[0].canAttack,false);
});

test('stale hand positions fail safely and a repeated card uses its own menu indexes',()=>{
  const {g,p}=setup();
  p.hand=[id(180),id(28),id(180)];
  const second=g.view(p,true).hand[2];
  assert.equal(second.handIndex,2);
  assert.equal(second.choices[0].options[0].value,'1');
  const msg={action:'playCard',cardId:id(180),handIndex:2,host:'1'};
  assert.ok(g.act(p,{...msg,handIndex:1}));
  assert.deepEqual(p.hand,[id(180),id(28),id(180)]);
  assert.equal(g.act(p,msg),undefined);
  assert.equal(p.field[0].card_id,id(28));
  assert.deepEqual(p.hand,[id(180)]);
});

test('an empty territory requires a separate direct attack for victory',()=>{
  const {p,q,g,room,add,attack}=setup();
  q.territory=[];
  const a=add(p,8), b=add(p,28), x=add(q,28);
  assert.equal(attack(a,x),undefined);
  assert.equal(room.status,'playing');
  assert.equal(attack(b),undefined);
  assert.equal(room.status,'finished');
  assert.equal(room.winner,p.id);
  assert.ok(g.act(p,{action:'playCard',cardId:id(28)}));
});

test('all printed cards build read-only previews and every active insect skill has a plan',()=>{
  for(const c of catalog){
    const {g,p,q,add}=setup();
    add(q,28);
    p.hand=[c.card_id,id(28)];
    const before=JSON.stringify(g.room);
    const preview=g.view(p,true).hand[0];
    assert.equal(preview.supported,true,c.name);
    assert.equal(JSON.stringify(g.room),before,c.name);
    assert.equal(g.view(p,false).hand,undefined);
    if(c.card_type!=='虫') continue;
    const u=g.summon(p,p.hand.shift());
    const shown=g.view(p,true).field.find(x=>x.instanceId===u.instanceId);
    if(!shown) continue; // A mandatory entry cost may destroy its own card.
    for(const skill of shown.skills){
      assert.equal(skill.supported,true,c.name+' '+skill.name);
      assert.ok(Number.isFinite(skill.damage),c.name+' '+skill.name);
    }
  }
});

test('a temporary attachment expiring cannot destroy a permanent copy with the same ID',()=>{
  const {g,p,add,next}=setup();
  const a=add(p,28);
  g.attach(p,a,id(100),{destroyAtEnd:true});
  g.attach(p,a,id(100));
  g.detach(p,a,0);
  next();
  assert.deepEqual(a.equipment,[id(100)]);
  assert.deepEqual(p.discard,[id(100)]);
});

test('亀虫の盾甲冑 protects one host across successive spell hits without canceling other targets',()=>{
  const {g,p,q,add}=setup();
  const protectedUnit=add(q,28), victim=add(q,28);
  g.attach(q,protectedUnit,id(232));
  q.feed.push(id(553));
  p.hand.push(id(560));
  p.discard.push(id(560));
  const reply=(player,values)=>g.act(player,{action:'resolveChoice',promptId:g.pending(player.id).prompt.id,...values});
  assert.equal(g.act(p,{action:'playCard',cardId:id(560),targetId:victim.instanceId}),undefined);
  assert.equal(reply(p,{targetId:protectedUnit.instanceId}),undefined);
  assert.equal(reply(q,{feedId:'0'}),undefined);
  assert.equal(reply(p,{targetId:victim.instanceId}),undefined);
  assert.equal(protectedUnit.damage,0);
  assert.equal(victim.damage,200);
  assert.equal(g.waiting(),false);
  assert.deepEqual(q.feed,['!'+id(553)]);
  assert.deepEqual(p.discard,[id(560),id(560)]);
});

test('耐性 checks an older copy of the opposing spell on every hit',()=>{
  const {g,p,q,add}=setup();
  const x=add(q,417);
  p.hand=[id(560),id(560)];
  q.discard.push(id(560));
  const play={action:'playCard',cardId:id(560),targetId:x.instanceId};
  assert.equal(g.act(p,play),undefined);
  assert.equal(x.damage,100);
  assert.equal(g.act(p,play),undefined);
  g.expireChoices();
  assert.equal(x.damage,100);
  assert.equal(g.waiting(),false);
});

function answer(g,player,values={}) {
  const prompt=g.pending(player.id).prompt;
  assert.ok(prompt);
  assert.equal(g.act(player,{action:'resolveChoice',promptId:prompt.id,...values}),undefined);
}

test('a revival response consumes the discard before 屍喰らい or 操り針 can select it again',()=>{
  for (const n of [450,137]) {
    const {g,p,q,add,attack}=setup();
    const u=add(p,n),target=add(q,484);
    if(n===137)g.attach(q,target,id(100));
    q.territory.push(id(363));
    assert.equal(attack(u,target,n===137?2:1),undefined);
    assert.equal(q.discard[0],id(484));
    answer(g,q,{host:'0'});
    assert.equal(g.waiting(),false);
    assert.deepEqual(q.deck,[]);
    assert.equal(p.field.length,1);
    assert.equal(q.field[0].card_id,id(484));
    assert.deepEqual(q.field[0].equipment,[id(363)]);
    assert.deepEqual(q.discard,n===137?[id(100)]:[]);
    assert.doesNotThrow(()=>g.view(q,true));
  }
});

test('激痛針 only offers the new hand after a territory insect has jumped',()=>{
  const {g,p,q,add,attack}=setup();
  q.hand=[id(28)];
  q.territory.push(id(510));
  assert.equal(attack(add(p,511),null,2),undefined);
  answer(g,q);
  const ch=g.pending(q.id).prompt.choices[0];
  assert.equal(ch.options.length,1);
  assert.equal(g.pending(q.id).prompt.optional,false);
  answer(g,q,{card:'0'});
  assert.deepEqual(q.hand,[]);
  assert.deepEqual(q.discard,[id(28)]);
  assert.equal(q.field[0].card_id,id(510));
});

test('no feed equipment is spent if an interception destroyed its intended host',()=>{
  const {g,p,q,add,attack}=setup();
  p.feed.push(id(100));
  q.territory.push(id(368));
  assert.equal(attack(add(p,475),null,2),undefined);
  answer(g,q);
  assert.equal(g.waiting(),false);
  assert.deepEqual(p.field,[]);
  assert.deepEqual(p.feed,[id(100)]);
});

test('a double kill selects fresh live targets for each 螳螂の大鎌 trigger',()=>{
  const {g,p,q,add,attack}=setup();
  const u=add(p,151),x=add(q,28),y=add(q,28);
  const extras=[add(q,61),add(q,61)];
  g.attach(p,u,id(297));
  g.attach(p,u,id(100));
  assert.equal(attack(u,x,2,{secondTargetId:y.instanceId}),undefined);
  for(let i=0;i<2;i++){
    const ch=g.pending(0).prompt.choices[0];
    assert.deepEqual(ch.options.map(o=>o.value),extras.slice(i).map(e=>e.instanceId));
    answer(g,p,{targetId:extras[i].instanceId});
  }
  assert.equal(q.field.length,0);
  assert.equal(q.territory.length,1);
});

test('地獄の番人 blocks 極楽羽化 without consuming the larva or its attack',()=>{
  const {g,p,q,add,attack}=setup();
  const larva=add(p,414),guard=add(q,483);
  p.discard.push(id(389));
  assert.ok(attack(larva,null,2,{adult:'0'}));
  assert.equal(larva.attacks,0);
  assert.deepEqual(p.discard,[id(389)]);
  g.destroy(q,guard);
  assert.equal(attack(larva,null,2,{adult:'0'}),undefined);
  assert.equal(p.field[0].card_id,id(389));
  assert.deepEqual(p.discard,[id(414)]);
});

test('花粉食い flips an optional feed immediately and cannot be reused next turn',()=>{
  const {g,p,q,add,attack,next}=setup();
  const u=add(p,269),x=add(q,324);
  q.feed=[id(28)];
  assert.ok(attack(u,x,2,{feedIndex:1}));
  assert.equal(attack(u,x,2,{feedIndex:0}),undefined);
  assert.deepEqual(q.feed,['!'+id(28)]);
  assert.equal(g.view(q,false).feed[0].card_id,null);
  next();next();
  assert.ok(attack(u,x,2));
});

test('猛毒のキバ waits for actual damage if the next hit is shielded',()=>{
  const {g,p,q,add,attack}=setup();
  const u=add(p,441),x=add(q,324);
  assert.equal(attack(u,x,2),undefined);
  g.mod(x,{shield:1});
  assert.equal(attack(add(p,28),x),undefined);
  assert.equal(x.hp,2000);
  assert.equal(attack(add(p,28),x),undefined);
  assert.equal(q.field.length,0);
});

test('かくれる hides only the chosen unit for the following opposing turn',()=>{
  const {g,p,q,add,attack,next}=setup();
  const u=add(p,396),other=add(p,396);
  assert.equal(attack(u,add(q,324),2),undefined);
  next();
  assert.deepEqual(g.view(p,false).field.map(x=>x.instanceId),[other.instanceId]);
  assert.equal(g.view(p,false).hiddenCount,1);
  next();
  assert.equal(g.view(p,false).field.length,2);
  assert.ok(attack(u,q.field[0],2));
});

test('declining 毒蛾の毛針 triggers the attack effect conditional on a territory draw',()=>{
  for(const skip of [true,false]){
    const {g,p,q,add,attack}=setup();
    assert.equal(attack(add(p,511),add(q,228),2),undefined);
    assert.match(g.pending(q.id).prompt.title,/毒蛾の毛針/);
    answer(g,q,{skip});
    assert.equal(g.waiting(),skip);
    if(skip){
      assert.equal(g.pending(q.id).prompt.title,'激痛針');
      answer(g,q,{card:'0'});
    }
    assert.equal(q.territory.length,skip?2:3);
  }
});

test('黄金蛹 cannot use a different card after 魔王のツノ discards its only legal target',()=>{
  const {g,p,q,add,attack}=setup();
  const u=add(p,416);
  p.hand=[id(180),id(502)];
  g.attach(p,u,id(100));
  assert.equal(attack(u,add(q,202),2),undefined);
  assert.equal(g.pending(p.id).prompt.title,'魔王のツノ');
  answer(g,p,{index:'0'});
  assert.equal(g.waiting(),false);
  assert.deepEqual(p.hand,[id(502)]);
  assert.deepEqual(p.discard,[id(180)]);
  assert.equal(p.field.length,1);
});

test('ドラゴン蟷螂拳 offers only cards that can be used on this particular attacker',()=>{
  const {g,p,add,attack}=setup();
  const u=add(p,374);
  p.hand=[id(100),id(560),id(360)];
  assert.equal(attack(u,null,2),undefined);
  assert.deepEqual(g.pending(p.id).prompt.choices[0].options.map(o=>o.value),['0']);
  answer(g,p,{index:'0'});
  answer(g,p,{targetId:u.instanceId});
  assert.deepEqual(u.equipment,[id(100)]);
  assert.deepEqual(p.hand,[id(560),id(360)]);
  assert.equal(p.energy,10);
});
