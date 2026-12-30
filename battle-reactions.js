'use strict';

const gear = require('./battle-equipment');
const insect = c => c.card_type === '虫';
const equip = c => c.color === '強化';
const family = c => c.description?.split('。')[0] || '';
const grasshopper = c => /(バッタ|イナゴ)科$/.test(family(c));
const visible = id => !id.startsWith('!');
const option = (value,label) => ({value:String(value),label});
const colors = list => ({key:'color',label:'色を指定',options:list.map(s => option(s,s))});
const skill = owner => ({source:'skill',owner});

// A pending effect can outlive the card that created it. Refer to units by
// instance and re-check any movable card before removing it from a zone.
function chooseZone(g,p,title,where,label,filter,apply,owner=p,optional=true) {
  const ch = g.zoneChoice(owner,where,'index',label,filter);
  const cards = owner[where].slice();
  if (!ch.options.length) return;
  g.prompt(p,title,[ch],optional,v => {
    if (!v) return;
    const id=cards[v.index];
    const i=owner[where][v.index]===id ? Number(v.index) : owner[where].indexOf(id);
    if (i>=0 && filter(g.card(id))) apply(i,id);
  });
}

function enter(g,p,u,opts={}) {
  const q=g.other(p), card=g.creature(u);
  const alive=() => g.units(p).includes(u);
  const has=name => g.has(u,name);
  if (g.any('危険察知')) return;
  if (/羽化/.test(opts.spellName || opts.skillName || '')) {
    if (has('転生強化')) g.mod(u,{hp:400,attack:400},Infinity);
    if (has('伝承羽化') && opts.spellName) g.mod(u,{hp:500,attack:500},Infinity);
  }
  for (const x of g.units(p)) {
    if (x!==u && g.has(x,'にげる')) g.destroy(p,x,skill(p));
  }
  if (!alive()) return;
  const from = (title,where,filter,apply) => chooseZone(g,p,title,where,'カードを選ぶ',filter,apply);
  const put = (title,where,filter,extra={}) => {
    if (where==='discard' && !g.canRevive()) return;
    from(title,where,filter,(i,id) => {
      if (where==='discard' && !g.canRevive()) return;
      p[where].splice(i,1);
      g.summon(p,id,{source:'skill',skillName:title,...extra});
    });
  };
  const recover = (title,filter) => from(title,'discard',filter,i => p.hand.push(p.discard.splice(i,1)[0]));
  const pick = (title,who,filter,apply) => {
    const ch=g.fieldChoice(who,'targetId','対象の虫',filter);
    g.prompt(p,title,[ch],true,v => {
      const x=v && g.unit(who,v.targetId);
      if (x && g.units(who).includes(x)) apply(x);
    });
  };
  const hit = (title,amount) => pick(title,q,()=>true,x => {
    const n=g.damage(q,x,amount,skill(p));
    g.log(title+'で'+g.creature(x).name+'に'+n+'ダメージ');
  });
  if (opts.paid) {
    if (has('かがやく糸')) recover('かがやく糸',c=>equip(c) && c.name.includes('糸'));
    if (has('ファランクス'))
      put('ファランクス','hand',c=>insect(c) && g.printed(c,'ファランクス') && c.cost<=card.cost);
    if (has('バグハンター'))
      pick('バグハンター',q,x=>g.creature(x).cost<=2,x=>g.destroy(q,x,skill(p)));
    if (has('蛇の目'))
      chooseZone(g,p,'蛇の目','feed','裏向きにする相手のエサ',
        c=>!g.any('相変異') && ['赤','青','緑'].includes(g.value(q,'feedColor')||c.color),
        i=>g.flip(q,'feed',i),q);
    if (has('成虫招き'))
      put('成虫招き','hand',c=>insect(c) && c.name===card.name.replace('（幼虫）',''));
    if (has('極楽還り')) put('極楽還り','discard',c=>c.name==='ゴクラクトリバネアゲハ');
    if (has('強化甲殻'))
      from('強化甲殻','discard',c=>equip(c) && c.cost<=3 && g.canAttach(p,u,c.card_id),
        (i,id)=>{p.discard.splice(i,1);g.attach(p,u,id);});
    if (has('軍配団扇')) {
      const pairs=[];
      p.hand.forEach((id,i) => {
        const eq=g.card(id);
        if (!equip(eq) || eq.cost>4) return;
        for (const x of g.units(p)) if (g.canAttach(p,x,id)) {
          pairs.push({id,i,x,label:eq.name+' → '+g.creature(x).name+' #'+x.instanceId});
        }
      });
      const options=pairs.map((a,i)=>g.cardOption(i,a.label,p,'hand',a.id,a.x));
      g.prompt(p,'軍配団扇',[{key:'pair',label:'強化カードと虫',options}],true,v=>{
        if (!v) return;
        const {id,i,x}=pairs[v.pair];
        if (p.hand[i]!==id || !g.canAttach(p,x,id)) return;
        p.hand.splice(i,1);
        g.attach(p,x,id);
      });
    }
  }
  const change = (name,list) => {
    if (has(name)) g.prompt(p,name,[colors(list)],true,v=>{
      if (v && alive()) g.mod(u,{color:v.color});
    });
  };
  change('翡翠色',['青','緑']);
  change('色彩変化',['赤','緑']);
  change('青頭',['青']);
  if (has('七色反射')) g.prompt(p,'七色反射',[colors(['赤','青','緑'])],true,v=>{
    if (v) g.buff(p,{feedColor:v.color});
  });
  if (has('獰猛化緑')) {
    for (const x of g.units(p)) if (x.color==='緑') g.mod(x,{attack:200});
  }
  if (has('塩辛')) pick('塩辛',p,x=>x!==u && /(トンボ|ヤンマ)科$/.test(family(g.creature(x))),
    x=>g.mod(x,{attack:300}));
  if (has('毒霧拡散') && g.units(q).length) {
    g.prompt(p,'毒霧拡散（相手のすべての虫に200ダメージ）',[],true,v=>{
      if (!v) return;
      for (const x of g.units(q)) g.damage(q,x,200,skill(p));
      g.log('毒霧拡散を使用');
    });
  }
  if (has('毒霧散布')) {
    const text=card.skill1_name==='＜毒霧散布＞' ? card.skill1_text : card.skill2_text;
    const amount=Number(text.match(/(\d+)ダメージ/)?.[1]);
    if (amount) hit('毒霧散布',amount);
  }
  if (has('爆熱充填') && p.discard.some(id=>visible(id) && g.card(id).name.includes('爆熱'))) hit('爆熱充填',600);
  if (has('イナゴの収穫')) recover('イナゴの収穫',c=>equip(c) && c.cost===0);
  if (has('セミの帝王')) put('セミの帝王','discard',c=>insect(c) && family(c)==='セミ科',{noAttack:true});
  if (has('糞食')) chooseZone(g,p,'糞食','discard','相手の捨て札の虫',insect,
    i=>q.deck.push(q.discard.splice(i,1)[0]),q);
  if (has('血の取引') && q.territory.length>=2) {
    g.prompt(q,'血の取引（縄張りを2枚引き、'+card.name+'を破壊）',[],true,v=>{
      if (v && alive() && q.territory.length>=2 && g.territory(q) && g.territory(q)) g.destroy(p,u,skill(q));
    });
  }
  if (has('供物') || has('狂暴化')) {
    const offering=has('供物'), where=offering?'hand':'feed';
    const ch=g.zoneChoice(p,where,'index',offering?'捨てる手札の虫':'破壊するエサ',offering?insect:()=>true);
    if (!ch.options.length) { g.destroy(p,u,skill(p)); return; }
    const ids=p[where].slice();
    g.prompt(p,(offering?'供物':'狂暴化')+'（見送ると'+card.name+'を破壊）',[ch],true,v=>{
      if (!alive()) return;
      const i=v ? p[where].indexOf(ids[v.index]) : -1;
      if (i<0) g.destroy(p,u,skill(p));
      else p.discard.push(p[where].splice(i,1)[0]);
    });
  }
  const setFeed=(title,n) => from(title,'hand',()=>true,i=>{
    g.feed(p,p.hand.splice(i,1)[0]);
    if (n>1) setFeed(title,n-1);
  });
  if (has('春風') && q.feed.length>=p.feed.length+2) setFeed('春風',2);
  if (has('蜜をためる')) setFeed('蜜をためる',1);
  if (has('黒紋')) {
    const options=[];
    for (let i=0;i<p.feed.length;i++) for (let j=i+1;j<p.feed.length;j++) {
      if (visible(p.feed[i]) && visible(p.feed[j])) options.push(option(i+'-'+j,
        g.card(p.feed[i]).name+' #'+(i+1)+' ＋ '+g.card(p.feed[j]).name+' #'+(j+1)));
    }
    g.prompt(p,'黒紋',[{key:'pair',label:'裏向きにするエサ2枚',options}],true,v=>{
      if (!v || !alive()) return;
      const ids=v.pair.split('-').map(Number);
      if (!ids.every(i=>p.feed[i] && visible(p.feed[i]))) return;
      for (const i of ids) g.flip(p,'feed',i);
      g.mod(u,{hp:100,attack:100},Infinity);
    });
  }
  if (has('光る') || has('きらめき')) {
    const shining=has('きらめき');
    const byColor=new Map();
    p.feed.forEach((id,i) => {
      const c=g.card(id);
      if (visible(id) || (shining && !insect(c))) return;
      const key=shining ? c.color : 'エサ';
      if (!byColor.has(key)) byColor.set(key,[]);
      byColor.get(key).push(option(i,'エサ '+(i+1)+' ・ '+c.name));
    });
    if (byColor.size) {
      const choices=[...byColor].map(([color,options])=>({
        key:color,label:'表向きにする'+color,options,optional:shining
      }));
      g.prompt(p,shining?'きらめき':'光る',choices,true,v=>{
        if (!v) return;
        for (const i of Object.values(v)) if (p.feed[i]?.startsWith('!')) g.flip(p,'feed',Number(i));
      });
    }
  }
  if (has('モフモフ')) g.prompt(p,'モフモフ',[colors(['赤','青','緑','無'])],false,v=>{
    for (const who of [p,q]) who.feed.forEach((id,i)=>{
      const c=g.card(id);
      if (!visible(id) || !insect(c)) return;
      const color=g.any('相変異')?'無':g.value(who,'feedColor') || c.color;
      if (color===v.color) g.flip(who,'feed',i);
    });
  });
}

// Return the destination synchronously, then dispatch effects that need the
// dead insect (or its equipment) to have actually reached the discard pile.
function death(g,p,u,ctx={}) {
  const q=g.other(p), attack=ctx.source==='attack';
  const card=g.creature(u), attachments=u.equipment.slice(), attacker=ctx.attacker;
  const active = new Set([1,2].map(i=>card['skill'+i+'_name']).filter(n=>/^[＜<]/.test(n))
    .map(n=>n.slice(1,-1)).filter(n=>!g.value(u,'noDeathSkill') && g.has(u,n)));
  const has=name=>active.has(name);
  const predators=g.units(p).filter(x=>x!==u && g.has(x,'捕食'));
  const target=attack && ctx.returnKillToDeck ? {zone:'deck',faceDown:true}
    : has('トンボ返り') && attachments.length ? {zone:'hand'}
    : attack && has('宝石昆虫') ? {zone:'feed'} : {};
  if (has('とびでる') && attack) {
    ctx.jumpFamily=card.name==='ノミバッタ' ? 'grasshopper' : 'cicada';
  }
  if (has('毒蛾の毛針') && attack && p.territory.length &&
      !(attacker && g.equipped(attacker,'草薙の紅剣'))) {
    ctx.skipTerritory=true;
    g.prompt(p,'毒蛾の毛針（縄張りを引かない）',[],true,v=>{
      if (!v && g.territory(p,ctx) && ctx.outcome) ctx.outcome.drew=true;
    });
  }
  const takeBack=(id,destination) => {
    const index=p.discard.lastIndexOf(id);
    if (index>=0) p[destination].push(p.discard.splice(index,1)[0]);
  };
  return {...target,run() {
    if (has('転生羽化') && ctx.owner===q)
      chooseZone(g,p,'転生羽化','hand','場に出す成虫',c=>insect(c) && c.name===card.name.replace('（幼虫）',''),
        (i,id)=>{p.hand.splice(i,1);g.summon(p,id,{source:'skill',skillName:'転生羽化'});});
    if (!attack) return;
    for (const x of predators) if (p.field.includes(x)) g.territory(q);
    if (attacker && q.field.includes(attacker)) {
      if (has('毒霧噴射')) g.leave(q,attacker,'hand');
      if (has('トウワタ毒')) g.destroy(q,attacker,skill(p));
      if (has('自爆粘液')) attacker.poisoned=true;
      if (has('毒の泡')) g.mod(attacker,{fragile:1},g.room.turnNumber+1,g.room.turnNumber+1);
    }
    if (has('巴紋') || has('眼状紋')) {
      const flip=n=>chooseZone(g,p,has('巴紋')?'巴紋':'眼状紋','feed','裏向きにする相手のエサ',()=>true,i=>{
        g.flip(q,'feed',i);
        if (n>1) flip(n-1);
      },q);
      flip(has('巴紋')?2:1);
    }
    if (has('地蜂の巣') && attachments.length) {
      chooseZone(g,p,'地蜂の巣','discard','手札に戻す強化カード',c=>attachments.includes(c.card_id),
        i=>p.hand.push(p.discard.splice(i,1)[0]));
    }
    if (has('尺取り'))
      chooseZone(g,p,'尺取り','discard','手札に戻す強化カード',equip,i=>p.hand.push(p.discard.splice(i,1)[0]));
    if (has('魔王のツノ') || (has('蠅取り') && q.hand.length>=5)) {
      chooseZone(g,q,has('蠅取り')?'蠅取り':'魔王のツノ','hand','捨てる手札',()=>true,
        i=>discardByOpponent(g,q,i),q,false);
    }
    if (target.zone || !p.discard.includes(u.card_id)) return;
    if (has('亡霊送り')) chooseZone(g,p,'亡霊送り','hand','捨てる虫',insect,i=>{
      if (!p.discard.includes(u.card_id)) return;
      p.discard.push(p.hand.splice(i,1)[0]);
      takeBack(u.card_id,'hand');
    });
    if (g.value(p,'killToFeed')) g.prompt(p,'宝石虫の置き土産（'+card.name+'をエサ場に置く）',[],true,
      v=>{if(v) takeBack(u.card_id,'feed');});
  }};
}

function discardByOpponent(g,p,i) {
  const id=p.hand.splice(i,1)[0];
  if (!id) return;
  const card=g.card(id), q=g.other(p);
  if (g.printed(card,'襲来')) {
    g.prompt(p,'襲来（'+card.name+'を場に出す）',[],true,v=>{
      if (v) g.summon(p,id,{source:'skill'});
      else p.discard.push(id);
    });
    return;
  }
  p.discard.push(id);
  if (g.printed(card,'毒触角'))
    chooseZone(g,q,'毒触角','hand','捨てる手札',()=>true,j=>discardByOpponent(g,q,j),q,false);
}

function territory(g,p,id,ctx={}) {
  const c=g.card(id), q=g.other(p), attacker=ctx.attacker;
  const printed=name=>g.printed(c,name);
  const inHand=()=>p.hand.lastIndexOf(id);
  const remove=() => {
    const i=inHand();
    if (i<0) return false;
    p.hand.splice(i,1);
    return true;
  };
  const hungry=attacker && g.has(attacker,'はらぺこ') && q.feed.length>=6;
  let pending=false;
  const offer=(title,apply,choices=[]) => {
    if (choices.some(ch=>!ch.optional && !ch.options.length)) return;
    pending=true;
    g.prompt(p,c.name+' ・ '+title,choices,true,v=>{
      if (v && inHand()>=0) {
        apply(v);
        g.log(p.name+' が '+c.name+' の'+title+'を使用');
      }
      if (hungry) hungerDiscard();
    });
  };
  if (g.room.turn!==p.id) {
    for(const u of g.units(p)) if(g.has(u,'トゲ擬態')) g.mod(u,{attack:300},Infinity);
  }
  const hasJump = card=>g.printed(card,'とびだす') || (g.value(p,'grasshopperJump') && grasshopper(card));
  const jumpAllowed=()=>!g.units(p).some(u=>g.has(u,'とびだす') ||
    (g.value(p,'grasshopperJump') && grasshopper(g.creature(u))));
  const special=ctx.jumpFamily==='cicada' ? family(c)==='セミ科' : ctx.jumpFamily==='grasshopper' && grasshopper(c);
  if (special || (ctx.allowJump!==false && hasJump(c) && jumpAllowed())) {
    offer(special?'とびでる':'とびだす',()=>{
      if ((special || jumpAllowed()) && remove()) g.summon(p,id,{source:'skill'});
    });
  } else if (printed('かばう')) {
    offer('かばう',()=>{
      if (!remove()) return;
      const u=g.summon(p,id,{source:'skill'});
      g.mod(u,{taunt:1});
      u.returnAtEnd=true;
    });
  } else if (printed('エメラルドフラッシュ') && ctx.source==='attack' && p.territory.length) {
    offer('エメラルドフラッシュ',()=>g.territory(p));
  } else if (printed('木回り')) {
    offer('木回り',()=>{ if (remove()) p.feed.push(id); });
  } else if (printed('月光')) {
    offer('月光',()=>{ if (remove()) {p.discard.push(id);g.buff(p,{noTerritory:1});} });
  } else if (printed('毒霧防御')) {
    offer('毒霧防御',()=>{ if (remove()) p.territory.unshift('+'+id); });
  } else if (attacker && q.field.includes(attacker) &&
      (printed('毒汁噴出') || c.name==='燻煙の迎撃' || c.name==='稲妻の迎撃')) {
    const poison=printed('毒汁噴出');
    const amount=c.name==='燻煙の迎撃'?400:800;
    offer(poison?'毒汁噴出':'迎撃',()=>{
      if (!q.field.includes(attacker) || !remove()) return;
      g.damage(q,attacker,amount,{source:poison?'skill':'spell',owner:p});
      p.discard.push(id);
    });
  } else if (equip(c) && /＜装着\s*＞/.test(c.spell_text)) {
    const ch=g.fieldChoice(p,'targetId','強化する虫',u=>g.canAttach(p,u,id));
    offer('装着',v=>{
      const u=g.unit(p,v.targetId);
      if (g.canAttach(p,u,id) && remove()) g.attach(p,u,id);
    },[ch]);
  } else if (c.name==='黒銀蜘蛛の糸' && g.canRevive()) {
    const spec=gear.plan(g,p,c);
    const hosts=p.discard.slice();
    offer('特殊装着',v=>{
      if (!g.canRevive() || spec.validate?.(v)) return;
      const host=hosts[v.host];
      const index=p.discard[v.host]===host?Number(v.host):p.discard.indexOf(host);
      if (index>=0 && insect(g.card(host)) && remove()) spec.run({host:index},{fromTerritory:true});
    },spec.choices);
  }
  // The card just drawn may leave the hand via a reaction. Build this
  // forced selection afterwards so a stale choice cannot evade the discard.
  if (hungry && !pending) hungerDiscard();
  function hungerDiscard() {
    const opts=[];
    for (const zone of ['hand','feed','territory']) p[zone].forEach((cardId,i)=>{
      if (!visible(cardId)) return;
      const name=zone==='territory' ? '縄張り '+(i+1)+(cardId.startsWith('+')?' '+g.card(cardId).name:'') :
        (zone==='hand'?'手札':'エサ')+' ・ '+g.card(cardId).name;
      opts.push({name,zone,cardId,i});
    });
    g.prompt(p,'はらぺこ',[{key:'from',label:'捨てるカード',options:opts.map((x,i)=>option(i,x.name))}],false,v=>{
      const {zone,cardId,i}=opts[v.from];
      const index=p[zone][i]===cardId?i:p[zone].indexOf(cardId);
      if (index<0) return hungerDiscard();
      if (zone==='hand') discardByOpponent(g,p,index);
      else p.discard.push(g.card(p[zone].splice(index,1)[0]).card_id);
    });
  }
}

module.exports={enter,death,territory,discardByOpponent};
