'use strict';

// A plan is read both for the preview and immediately before an attack. Only
// before/after (and deferred prompt callbacks) may change the game.
const normal = text => (text || '').normalize('NFKC').replace(/\s/g, '');
const faceUp = id => !id.startsWith('!');
const insect = c => c.card_type === '虫';
const family = c => c.description?.split('。')[0] || '';
const option = (value, label) => ({value:String(value), label});
const colorChoice = colors => ({
  key:'color', label:'色を指定', options:colors.map(c => option(c,c))
});
function equipmentChoice(g, units, key='item') {
  const options = units.flatMap((x,i) => x.equipment.map((id,j) =>
    g.cardOption(x.instanceId + ':' + j, (i+1)+' · '+g.card(x.card_id).name+' / '+g.card(id).name,
      g.owner(x),'equipment',id,x)));
  return {key,label:'強化カードを選択',options};
}

function plan(g, p, u, s) {
  const t = normal(s.text), name = normal(s.name);
  if (!t) return {};
  const q = g.other(p), turn = g.room.turnNumber, next = turn+1;
  const self = () => g.units(p);
  const alive = () => self().includes(u);
  const enemy = () => g.units(q);
  const printed = x => g.creature(x);
  const discard = () => p.discard.filter(faceUp).map(g.card);
  const feed = () => p.feed.filter(faceUp).map(g.card).map(c=>({color:g.any('相変異')?'無':(g.value(p,'feedColor')||c.color)}));
  const own = {source:'skill', owner:p};
  const once = /1度(?:だけ|しか)使用でき/.test(t);
  const target = (test, message) => ({
    once, target:'enemy', accepts:test, validate(v, x) { if (!x || !test(x)) return message; }
  });
  const timed = (mod, n=next) => ({once, before(){ g.mod(u,mod,n,n); }});
  const ask = (player, choice, fn, optional=true) => {
    if (choice.options.length) g.prompt(player, s.name, [choice], optional, v=>{
      if (v) fn(v[choice.key]);
    });
  };
  const flipFeed = (who, filter, label, then) => {
    const ch = g.zoneChoice(who,'feed','feedIndex',label,filter);
    ask(p,ch,i=>{
      const c = g.card(who.feed[i]);
      g.flip(who,'feed',Number(i));
      if (then) then(c);
    });
  };
  const reveal = (zone, prop, fn, label) => {
    const opts = zone.flatMap((id,i)=>!faceUp(id) && prop(g.card(id)) ?
      [option(i, (i+1)+' · '+g.card(id).name)] : []);
    ask(p,{key:'index',label,options:opts},i=>fn(Number(i)));
  };
  const bonus = n => { if (alive()) g.mod(u, {attack:n,hp:n},Infinity); };
  const returnChoice = onlyInsects => g.zoneChoice(q,'discard','index','相手の捨て札を山札の下へ',
    c=>!onlyInsects || insect(c),true);
  function backToDeck(i) {
    if(i!=null && q.discard[i]) q.deck.push(q.discard.splice(i,1)[0]);
  }
  const equipFromZone = (zone, filter) => {
    if (!alive()) return;
    ask(p,g.zoneChoice(p,zone,'index','強化カードをつける',c=>g.kind(c)==='equipment' && filter(c) && g.canAttach(p,u,c.card_id)),
      i=>g.attach(p,u,p[zone].splice(i,1)[0]));
  };

  // There are several different attacks called 毒針, 吸血 and 首を鳴らす.
  // Match the specific printed variant rather than just the insect's name.
  if (/^このダメージは(?:ターン終了時に)?回復しない/.test(t)) return {permanent:true};
  if (/^(?:この技は|これは)1度だけ使用できる。?$/.test(t)) return {once:true};
  let m = t.match(/^次の相手のターン(?:の間)?、この虫の体力を(\d+)増やす/);
  if (m) return timed({hp:Number(m[1])});
  if (/^自分の赤のエサの数×/.test(t)) return {damage:feed().filter(c=>c.color==='赤').length * Number(t.match(/×(\d+)/)[1])};
  if (t.includes('強化カードがついた虫にしか') || t.includes('強化カードが付いた虫にしか'))
    return target(x=>x.equipment.length,'強化カードがついた虫を選んでください');
  if (t.includes('体力が減っている虫にしか'))
    return target(x=>x.hp<x.maxHp,'ダメージを受けている虫を選んでください');
  if (t.includes('この技により') && t.includes('相手が縄張りを引いたとき') && t.includes('攻撃力と体力を')) {
    const amount = Number(t.match(/体力を(\d+)/)[1]);
    return {after(v,x,r){ if (r.drew) bonus(amount); }};
  }
  switch(name) {
    // Variable power is computed before modifiers and color advantage.
    case 'アリの大群': return {damage:self().length*100};
    case '蟻の蹂躙': return {damage:self().filter(x=>family(printed(x))==='アリ科').length*200};
    case '熱殺蜂球': return {damage:self().filter(x=>family(printed(x)).endsWith('バチ科')).length*100};
    case 'モモブト蹴り': return {damage:self().filter(x=>x.color==='緑').length*300};
    case '死骸の山': return {damage:discard().length*100};
    case 'やけど虫': return {damage:discard().filter(c=>c.color==='赤').length*100};
    case '毒蝶':
    case '黒毒蝶': return {damage:discard().filter(c=>insect(c) && /毒/.test([c.skill1_name,c.skill2_name].join(''))).length*(name==='毒蝶'?200:300)};
    case 'オノバサミ': return {bonus:(v,x)=>x?.equipment.length ? 300 : 0};
    case '王者のツノ': return {once,double:true};
    case 'バグイーター': return target(x=>printed(x).cost<=1,'コスト1以下の虫を選んでください');
    case 'ギロチンバサミ': return target(x=>printed(x).cost>=5,'コスト5以上の虫を選んでください');
    case '軍神': return target(x=>x.color==='無','無色の虫を選んでください');
    case 'モノクロ針':
    case 'ツノ串刺し': return {
      ...(name==='モノクロ針' ? target(x=>x.color==='無','無色の虫を選んでください') : {once}),
      forceKill:(v,x)=>x.hp<x.maxHp
    };
    // A prerequisite that depends only on the board is already known to
    // both the action preview and the server when it rebuilds the plan.
    case 'テナガ強撃': return {error:enemy().length<2?'相手の場に虫が2体以上必要です':null};
    case 'テナガ攻撃':
    case 'フタマタバサミ':
    case 'みだれ突き': return {target:'enemy',secondTarget:true};
    case 'テナガ無双': return {
      target:'enemy',secondTarget:true,
      validate(v,x){ if (x?.color!==g.unit(q,v.secondTargetId)?.color) return '同じ色の虫を2体選んでください'; },
      bonus(v){ const a=g.unit(q,v.targetId),b=g.unit(q,v.secondTargetId);return a&&b&&printed(a).name===printed(b).name ? 500 : 0; }
    };
    case '肉食': return {error:discard().filter(insect).length<5?'捨て札に虫が5体必要です':null};
    case '合唱': return {error:self().filter(x=>family(printed(x))==='セミ科').length<2?'セミ科の虫が2体必要です':null};
    case 'ウマオイコンボ': {
      const partner=t.match(/自分の場に(.+?)がいる/)[1];
      return {error:self().some(x=>printed(x).name===partner)?null:partner+'が必要です'};
    }
    case '蟷螂蘭舞':
    case '神のカマ連撃':
    case 'カマ連撃':
    case 'デビルアイ':
    case '大顎二刀': return {
      error:t.includes('強化カード') && !u.equipment.length ? '強化カードが必要です' : null,
      after(v,x,r){
        if (name==='大顎二刀' && r.drew) g.territory(q);
        if (t.includes('攻撃後') && alive() && enemy().length && u.comboTurn!==turn) {
          u.comboTurn=turn; u.bonusSkill=s.index;
        }
      }
    };
    // Costs and conditions are resolved before combat. Invalid selections
    // must never spend the attack, an attachment or an extra insect.
    case '共食い': return {
      choices:[g.fieldChoice(p,'sacrifice','破壊する自分の虫',x=>x!==u)],
      before(v){ g.destroy(p,g.unit(p,v.sacrifice),own); }
    };
    case '草切り':
    case 'イナゴの大群': return {
      choices:[g.zoneChoice(p,'feed','feedIndex','破壊するエサ')],
      before(v){ p.discard.push(p.feed.splice(v.feedIndex,1)[0]); }
    };
    case 'ゆりかご落とし': return {
      choices:[equipmentChoice(g,self())],
      before(v){
        const pos=v.item.lastIndexOf(':');
        g.detach(p,g.unit(p,v.item.slice(0,pos)),Number(v.item.slice(pos+1)));
      }
    };
    case '素材集め': return {selfDestruct:true,before(){g.destroy(p,u,own);p.energy++;return false;}};
    case '決死の一撃': return {after(){if (alive()) g.destroy(p,u,own);}};
    case '極楽羽化': {
      const adult = printed(u).name.replace('（幼虫）','');
      return {
        error:g.canRevive()?null:'捨て札から虫を場に出せません',
        choices:[g.zoneChoice(p,'discard','adult','場に出す成虫',c=>insect(c)&&c.name===adult)],
        selfDestruct:true,
        before(v){
          const id=p.discard.splice(v.adult,1)[0];
          g.destroy(p,u,own);g.summon(p,id,{source:'skill',skillName:name});return false;
        }
      };
    }
    case 'ウイング・スラッピング':
    case 'ヘラクレス投げ': return {
      ...target(x=>name==='ヘラクレス投げ'||printed(x).cost<=1,'コスト1以下の虫を選んでください'),
      before(v,x){g.leave(q,x,'hand');return false;}
    };
    case 'すくい投げ': return {target:'enemy',before(v,x){g.mod(x,{hidden:1});return false;}};
    case '逆立ち返し': return {
      target:'enemy',choices:[g.zoneChoice(q,'feed','feedIndex','入れかえるエサ',insect)],
      before(v,x){const id=q.feed.splice(v.feedIndex,1)[0];g.leave(q,x,'feed');g.summon(q,id,{source:'skill'});return false;}
    };
    case 'ヒメカブト投げ': return {
      ...target(x=>x.equipment.length,'強化カードが必要です'),
      choices:[equipmentChoice(g,enemy())],
      validate(v,x){if (!x || !v.item.startsWith(x.instanceId+':')) return '攻撃対象の強化カードを選んでください';},
      before(v,x){g.detach(q,x,Number(v.item.split(':').pop()));}
    };
    case 'カブト戻し': return {after(v,x){
      if (!enemy().includes(x)) return;
      ask(p,equipmentChoice(g,[x]),id=>g.detach(q,x,Number(id.split(':').pop()),'hand'));
    }};
    case '虹色光沢': return {
      choices:[colorChoice(['赤','緑','青'])],
      before(v){for(const x of enemy()) g.mod(x,{color:v.color});}
    };
    case '擬態攻擊': return {
      once,choices:[{...colorChoice([...new Set(self().filter(x=>x!==u).map(x=>x.color))]),optional:true}],
      before(v){if(v.color)g.mod(u,{color:v.color});}
    };
    case '毒針': return t.includes('緑にする') ? {after(v,x){if(x)g.mod(x,{color:'緑'});}} : null;
    case 'かくれる': return {once,after(){if(alive())g.mod(u,{hidden:1},next);}};
    case '神隠し': return {once,after(){
      if(alive())ask(p,g.fieldChoice(p,'unit','裏向きにする虫'),id=>g.mod(g.unit(p,id),{hidden:1,requiresUnit:u.instanceId},next),false);
    }};
    case 'ギガスラッシャー': return timed({noAttack:1},turn+2);
    case 'アリ地獄':
    case '蜘蛛の糸':
    case '投げ縄': return {once,before(v,x){
      if(x)g.mod(x,{noAttack:1,...(name!=='投げ縄'?{requiresUnit:u.instanceId}:{})},next,next);
    }};
    case 'くさいツノ': return {target:'enemy',before(v,x){g.mod(x,{attack:-Number(t.match(/(\d+)下げ/)[1])},next,next);}};
    case '橋渡し': return timed({taunt:1});
    case 'かたくなる': return timed({noWeakness:1,noSpellTarget:1});
    case '蜘蛛の巣': return timed({shield:1});
    case '赤鬼の巣': return timed({attackShield:1});
    case '青鬼の巣': return timed({spellShield:1});
    case 'つよがる': return timed({hp:500});
    case 'あなを掘る': return timed({attack:300},turn+2);
    case 'シカツノバサミ': return timed({attack:400},turn+2);
    case '力のキバ': return {after(v,x,r){if(r.destroyed)bonus(200);}};
    case '神の大喰らい': return {after(){bonus(300);}};
    case 'コケまとい': return {
      damage:s.damage*(u.moss||1),
      after(){if(alive()){const n=u.moss||1;g.mod(u,{hp:n*printed(u).hp},Infinity);u.moss=n*2;}}
    };
    case '猛毒のキバ': return {after(v,x){if(enemy().includes(x))x.poisoned=true;}};
    case 'あおぐ': return {before(){g.buff(q,{spellTax:1},next,next);}};
    case 'シャチホコ威嚇': return {once,before(){g.buff(q,{firstSpellTax:2},next,next);}};
    case '黄金バサミ': return {blockJump:true};
    case '耳バサミ': return {after(v,x,r){if(r.drew&&q.territory.length>=5)p.energy++;}};
    case '魅惑の翅': return {once,after(){g.territory(p);g.endTurn();}};
    case '毒霧爆弾': return {after(){
      if(alive())g.destroy(p,u,own);
      ask(p,g.fieldChoice(q,'victim','ダメージを与える虫'),id=>g.damage(q,g.unit(q,id),Number(t.match(/(\d+)のダメージ/)[1]),own),false);
    }};
    case '激痛針':
    case '神経毒':
    case '超激痛針': return {once,after(v,x,r){
      const twice = name==='超激痛針';
      if(!r.drew || (twice && q.hand.length<6))return;
      function discardOne(more){
        ask(q,g.zoneChoice(q,'hand','card','捨てる手札'),i=>{
          g.discardByOpponent(q,Number(i));if(more)discardOne(false);
        },false);
      }
      discardOne(twice);
    }};
    case 'くらいつくす': return {after(v,x){
      if(!x)ask(q,g.zoneChoice(q,'feed','card','手札に戻すエサ'),i=>q.hand.push(q.feed.splice(i,1)[0]),false);
    }};
    case '花粉食い':
    case '弱毒針': return {
      once,choices:[g.zoneChoice(q,'feed','feedIndex','裏向きにする相手のエサ',()=>true,true)],
      before(v){if(v.feedIndex!=null)g.flip(q,'feed',Number(v.feedIndex));}
    };
    case 'シロガネタックル':
    case '樹液吸収': return {after(v,x,r){
      if(!r.drew)return;
      const blueOnly=t.includes('青の虫');
      flipFeed(q,c=>!blueOnly||c.color==='青','裏向きにする相手のエサ',c=>{
        if(name==='樹液吸収'&&c.color==='青')flipFeed(q,c=>c.color==='青','もう1枚裏向きにする青のエサ');
      });
    }};
    case '発光':
    case '赤咬み': return {after(v,x,r){
      if(!r.drew)return;
      const show=n=>reveal(p.feed,c=>name==='発光'||c.color==='赤',i=>{
        g.flip(p,'feed',i);if(n>1)show(n-1);
      },'表向きにするエサ');
      show(name==='赤咬み'?2:1);
    }};
    case '分解': return {after(){
      function hide(n){
        ask(p,g.zoneChoice(p,'discard','index','裏向きにする捨て札'),i=>{
          g.flip(p,'discard',Number(i));if(n>1)hide(n-1);
        });
      }
      hide(2);
    }};
    case 'フンコロガシ':
    case '盆トンボ': return {choices:[returnChoice(name==='盆トンボ')],before(v){backToDeck(v.index);}};
    case '屍喰らい': return {after(v,x,r){
      if(r.drew)ask(p,{...returnChoice(false),optional:false},backToDeck);
    }};
    case '産みつける': return {after(v,x,r){
      if(r.destroyed)ask(p,g.zoneChoice(p,'discard','index','手札に戻す虫',c=>insect(c)&&family(c).endsWith('バチ科')),
        i=>p.hand.push(p.discard.splice(i,1)[0]));
    }};
    case '神の産卵': return {after(){
      ask(p,g.zoneChoice(p,'feed','index','裏向きで場に出す虫',c=>insect(c)&&family(c).endsWith('バチ科')&&c.cost<=5),i=>{
        const x=g.summon(p,p.feed.splice(i,1)[0],{source:'skill'});if(x)g.mod(x,{hidden:1},next);
      });
    }};
    case '触角の鞭': return {once,after(){equipFromZone('feed',c=>c.cost<=3);}};
    case 'ホークアイ': return {
      ...target(x=>[1,2].some(i=>/^＜/.test(printed(x)['skill'+i+'_name'])),'＜＞の技を持つ虫を選んでください'),
      before(v,x){g.mod(x,{noDeathSkill:1});}
    };
    case '盲目攻撃': return {blind:true};
    case '操り針': return {after(v,x,r){
      if(!r.destroyed)return;
      const i=q.discard.lastIndexOf(x.card_id);
      if(i>=0 && g.canRevive()) g.summon(p,q.discard.splice(i,1)[0],{...own,destroyAtEnd:true,originalOwnerId:q.id});
    }};
    case '黄金蛹':
    case 'ドラゴン蟷螂拳': return {once,after(){
      const specific=name==='黄金蛹';
      if(!specific && !alive())return;
      const host=specific ? undefined : u.instanceId;
      const allowed=(c,i)=>(specific ? c.name==='口寄せの時蛹' : !insect(c)) &&
        g.canPlayFree(p,i,host);
      ask(p,g.zoneChoice(p,'hand','index','使用するカード',allowed),i=>{
        g.playFree(p,p.hand.splice(i,1)[0],host);
      });
    }};
    case 'おんぶ': return {
      choices:[equipmentChoice(g,[u]),g.fieldChoice(p,'otherId','つけかえる先',x=>x!==u)],
      validate(v){
        if(!g.canAttach(p,g.unit(p,v.otherId),u.equipment[Number(v.item.split(':').pop())]))return 'その虫にはつけられません';
      },
      before(v){
        const id=g.detach(p,u,Number(v.item.split(':').pop()),null);
        g.attach(p,g.unit(p,v.otherId),id);
      }
    };
    case '盗賊の大腕': return {once,choices:[{key:'blind',label:'相手の手札を1枚選ぶ',options:q.hand.map((_,i)=>option(i,'手札 '+(i+1)))}],
      before(v){const id=q.hand.splice(v.blind,1)[0];if(insect(g.card(id)))g.summon(q,id,own);else q.feed.push(id);}
    };
    default: return null;
  }
}
module.exports = {plan};
