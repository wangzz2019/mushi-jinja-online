'use strict';

// Continuous effects are pure functions of visible cards. Recalculate after
// each change of zone so losing a prerequisite also removes its modifier.
const faceUp = (g,ids) => ids.filter(id=>!id.startsWith('!')).map(g.card);
const family = c => c.description?.split('。')[0] || '';
const count = (items,fn) => items.filter(fn).length;
const feedColors = (g,p) => faceUp(g,p.feed).filter(c=>g.kind(c)==='insect')
  .map(c=>g.any('相変異')?'無':g.value(p,'feedColor')||c.color);
const feeds = (g,p,color) => count(feedColors(g,p),x=>x===color);
const tricolor = colors => ['赤','緑','青'].every(c=>colors.includes(c));
const effectOf = (c,name) => c.skill1_name==='＜'+name+'＞'?c.skill1_text:c.skill2_text;

function modifiers(g,p,u) {
  const has=n=>g.has(u,n);
  const c=g.creature(u),field=g.units(p);
  let hp=0,attack=0;
  const both=n=>{hp+=n;attack+=n;};
  if(has('コロニー')) both(count(p.discard,id=>id.startsWith('!'))*200);
  if(has('白筋模様')) both(count(p.feed,id=>id.startsWith('!'))*100);
  if(has('好物')) both(count(faceUp(g,p.feed),c=>family(c).endsWith('アブラムシ科'))*100);
  if(has('スマトラ大自然') && tricolor(feedColors(g,p))) attack+=800;
  if(has('セミ宿り') && field.some(x=>family(g.creature(x))==='セミ科')) both(100);
  if(has('死骸あさり') && tricolor(faceUp(g,p.discard).map(c=>c.color))) both(200);
  if(has('一文字') && field.length===1) attack+=Number(effectOf(c,'一文字').match(/([0-9]+)増やす/)[1]);
  if(has('巨大昆虫') && p.feed.length>=8) both(500);
  if(has('巨大甲虫') && p.feed.length>=8) both(1000);
  if(has('キノコパワー') && u.equipment.length) both(100);
  if(has('血の対価')) both(-100*p.territory.length);
  for(const name of ['紋章','黄翅','紅翅']) {
    if(!has(name)) continue;
    const [,partner,bonus]=effectOf(c,name).match(/自分の場に(.+?)がいるとき、この虫の攻撃力を(\d+)/);
    if(field.some(x=>g.creature(x).name===partner)) attack+=Number(bonus);
  }
  return {hp,attack};
}

function plan(g,p,c) {
  const opponent=g.other(p);
  const has=n=>g.printed(c,n);
  const ownFeed=faceUp(g,p.feed), discard=faceUp(g,p.discard);
  let cost=c.cost;
  if(has('水生昆虫') || has('樹液酒場')) cost-=Math.floor(feeds(g,p,'青')/2);
  if(has('相変異')) cost-=Math.floor(feeds(g,p,'緑')/2);
  if(has('川渡り') && feeds(g,opponent,'青')>=3) cost--;
  if(has('水生幼虫')) cost-=Math.floor(feeds(g,opponent,'青')/3);
  if(has('色彩の加護')) cost-=new Set(feedColors(g,p)).size;
  if(has('生きた化石')) cost-=count(discard,d=>g.printed(d,'生きた化石'));
  if(has('赤とんぼ') && g.units(p).some(u=>g.creature(u).name==='アキアカネ')) cost--;
  if(has('露の恵み')) cost-=count(discard,d=>g.kind(d)==='equipment');
  if(has('夜間飛行') && !g.units(p).length) cost--;
  if(has('王様')) cost-=count(ownFeed,d=>g.printed(d,'皇帝'));
  if(has('ヤマト紫')) cost-=Math.floor(count(p.feed,id=>id.startsWith('!'))/2);
  if(has('漆塗り') || has('鴉塗り')) cost-=Math.floor(count(opponent.feed,id=>id.startsWith('!'))/2);
  if(c.skill1_name && c.skill2_name) cost+=count(g.all(),u=>g.has(u,'威圧の大角'));
  if(/^ムカシ(トンボ|ヤンマ)科$/.test(family(c))) cost-=count(discard,d=>d.name==='古の蜻蛉切');
  const choices=[];
  if(has('悪魔召喚') || has('食い破る') || has('エサにする')) {
    const filter=x=>has('悪魔召喚') ? x.equipment.length : has('食い破る') ? g.creature(x).name.includes('（幼虫）') : true;
    const first=g.fieldChoice(p,'offer','代わりに破壊する虫',filter,true);
    if(first.options.length>=(has('エサにする')?2:1)) {
      choices.push(first);
      if(has('エサにする')) choices.push({...first,key:'offer2',label:'代わりに破壊する2体目'});
    }
  }
  if(has('単為生殖') && g.units(p).some(u=>g.has(u,'単為生殖'))) {
    choices.push({key:'free',label:'単為生殖',optional:true,options:[{value:'yes',label:'コストなしで場に出す（攻撃不可）'}]});
  }
  return {
    choices, cost: choices.length ? v=>v.offer || v.free ? 0:cost : cost,
    validate(v) {
      if(has('エサにする') && (!!v.offer!==!!v.offer2 || (v.offer && v.offer===v.offer2))) return '別の虫を2体選んでください';
    },
    run(v) {
      for(const id of [v.offer,v.offer2]) if(id) g.destroy(p,g.unit(p,id),{source:'skill',owner:p});
      g.summon(p,c.card_id,{paid:!v.offer && !v.free && g.paid,noAttack:!!v.free});
    }
  };
}
module.exports={plan,modifiers,feeds};
