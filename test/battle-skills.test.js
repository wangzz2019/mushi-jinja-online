'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const { createEngine }=require('../battle-engine');
const catalog=require('../mushi_cards/cards.json');
const cards=new Map(catalog.map(c=>[c.card_id,c]));
const id=n=>catalog.find(c=>c.card_no_all===n).card_id;

// Set up a fresh board with legal costs and targets for each printed attack.
// 危険察知 suppresses unrelated entry reactions, tested independently.
function prepare(c,skillName) {
  const players=[0,1].map(i=>({
    id:i,name:'P'+i,energy:10,phase:'main',field:[],deck:[id(28)],hand:[id(28),id(100)],
    feed:[id(484),id(484),id(484),id(100)],territory:[id(28),id(28),id(28)],
    discard:[id(389),id(28),id(28),id(484),id(484)]
  }));
  const room={players,status:'playing',turn:0,turnNumber:1};
  const [p,q]=players;
  const g=createEngine(room,cards,()=>{});
  const add=(player,n)=>g.summon(player,id(n));
  add(p,250);
  if(skillName==='ウマオイコンボ')add(p,c.card_no_all===193?194:193);
  if(skillName==='合唱')add(p,52);
  const u=g.summon(p,c.card_id);
  const x=add(q,['ギロチンバサミ','ホークアイ'].includes(skillName)?324:487);
  add(q,487);
  g.attach(p,u,id(100));
  g.attach(q,x,id(100));
  g.expireChoices(); // Decline optional on-attach damage so both targets survive.
  room.turnNumber=3;
  g.beginTurn();
  g.damage(q,x,100,{source:'skill',owner:p});
  return {g,p,q,u};
}
function select(choices) {
  const values={};
  for(const ch of choices) {
    if(ch.optional)continue;
    const option=ch.options.find(o=>ch.key!=='secondTargetId'||o.value!==values.targetId);
    values[ch.key]=option?.value;
  }
  return values;
}

test('a missing attack prerequisite is visible before a player or AI chooses the skill',()=>{
  const players=[0,1].map(id=>({
    id, phase:'main', energy:1, hand:[], field:[], feed:[], discard:[], territory:[], deck:[]
  }));
  const g=createEngine({players,status:'playing',turn:0,turnNumber:1},cards,()=>{});
  const [p]=players;
  for(const [number,reason] of [[459,/相手の場/],[379,/捨て札/],[327,/セミ科/],[392,/強化カード/],[193,/ハタケノウマオイ/]]){
    const u=g.summon(p,id(number));
    const skill=()=>g.view(p,true).field.find(x=>x.instanceId===u.instanceId).skills.find(s=>s.index===2);
    const message=skill().error;
    assert.match(message,reason);
    assert.equal(g.act(p,{action:'attack',attackerId:u.instanceId,skillIndex:2}),message);
    assert.equal(u.attacks,0);
    if(number===193){
      g.summon(p,id(194));
      assert.ok(!skill().error);
    }
  }
});

test('each of the 533 printed active skills can resolve on an eligible board',()=>{
  const failures=[];
  let count=0;
  for(const c of catalog) for(const index of [1,2]){
    const name=c['skill'+index+'_name'];
    if(!name||/^[＜<]/.test(name))continue;
    const label=c.card_no_all+' '+name;
    const {g,p,q,u}=prepare(c,name);
    const preview=g.view(p,true).field.find(x=>x.instanceId===u.instanceId)?.skills.find(s=>s.index===index);
    assert.ok(preview?.supported,label);
    const error=preview?.error || g.act(p,{action:'attack',attackerId:u.instanceId,skillIndex:index,...select(preview?.choices||[])});
    if(error){failures.push(label+' '+error);continue;}
    for(let i=0;g.waiting() && i<20;i++){
      const who=g.pending(p.id).prompt?p:q;
      const ch=g.pending(who.id).prompt;
      assert.equal(g.act(who,{action:'resolveChoice',promptId:ch.id,...select(ch.choices)}),undefined,label);
    }
    assert.equal(g.waiting(),false,label);
    for(const player of [p,q]){
      const view=g.view(player,true);
      assert.ok(view.field.every(x=>Number.isFinite(x.hp)&&x.hp>0),label);
      assert.ok(view.hand.every(x=>x.card_id),label);
    }
    count++;
  }
  assert.deepEqual(failures,[]);
  assert.equal(count,533);
});
