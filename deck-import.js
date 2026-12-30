// The index is built offline by tools/build-deck-index.py. Only the browser sees
// the player's image. Coordinates below refer to the decoded, scaled image.
const DeckImport = (function(){
  const columns=5, rows=4;
  const popcount=new Uint8Array(256);
  for(let i=1;i<256;i++)popcount[i]=popcount[i>>1]+(i&1);

  function readIndex(index,catalog){
    if(index?.version!==1 || !catalog.length)throw new Error('カードの照合データを読み込めません。');
    return catalog.map(({card_id:id})=>{
      const bytes=atob(index.cards[id]||'');
      if(bytes.length!==32)throw new Error('カードの照合データが一致しません。ページを更新してください。');
      return {id,bits:Uint8Array.from(bytes,c=>c.charCodeAt(0))};
    });
  }

  // 8×8 blocks inside the illustration. Compare each RGB channel with its
  // card-wide mean, then red with blue. Titles, frames and footer vary by print.
  function signature(image,rect){
    const {width,data}=image;
    const rgb=new Float64Array(64*3), mean=[0,0,0];
    for(let j=0;j<8;j++){
      const y0=rect.y+Math.round(rect.height*(.18+.48*j/8));
      const y1=rect.y+Math.round(rect.height*(.18+.48*(j+1)/8));
      for(let i=0;i<8;i++){
        const x0=rect.x+Math.round(rect.width*(.05+.90*i/8));
        const x1=rect.x+Math.round(rect.width*(.05+.90*(i+1)/8));
        let r=0,g=0,b=0;
        for(let y=y0;y<y1;y++){
          let p=4*(y*width+x0);
          for(let x=x0;x<x1;x++,p+=4){
            r+=data[p];g+=data[p+1];b+=data[p+2];
          }
        }
        const n=(x1-x0)*(y1-y0), k=(j*8+i)*3;
        mean[0]+=rgb[k]=r/n;
        mean[1]+=rgb[k+1]=g/n;
        mean[2]+=rgb[k+2]=b/n;
      }
    }
    const bits=new Uint8Array(32);
    for(let i=0;i<64;i++){
      const row=i>>3, bit=128>>(i%8);
      for(let c=0;c<3;c++){
        if(rgb[i*3+c]>mean[c]/64)bits[8*c+row]|=bit;
      }
      if(rgb[i*3]>rgb[i*3+2])bits[24+row]|=bit;
    }
    return bits;
  }

  function nearest(bits,index,count){
    const best=[];
    for(const card of index){
      let distance=0;
      for(let k=0;k<32;k++)distance+=popcount[bits[k]^card.bits[k]];
      if(best.length===count && distance>=best[count-1].distance)continue;
      best.push({id:card.id,distance});
      best.sort((a,b)=>a.distance-b.distance);
      if(best.length>count)best.pop();
    }
    return best;
  }

  function recognize(image,index){
    const {width,height}=image;
    const formatError='カード20枚が横5列・縦4段で並び、左右に余白のない画像を選んでください。';
    if(width<300 || height<width*1.09 || height>width*1.75 || !index.length){
      throw new Error(formatError);
    }
    const w=width/columns, h=Math.min(w*422/300,height/rows);
    function rect(i,top){
      const col=i%columns, row=Math.floor(i/columns);
      const x=Math.round(col*w), y=Math.round(row*h);
      return {x,y:top+y,width:Math.round((col+1)*w)-x,height:Math.round((row+1)*h)-y};
    }

    // Search for the grid below a variable-height heading. Sample all rows,
    // then refine the most likely offset to within a pixel.
    const last=height-Math.round(rows*h), step=Math.max(2,Math.round(h/24));
    let best=[], score=Infinity;
    function measure(y){
      let sum=0;
      for(const i of [0,4,7,12,15,19]){
        const d=nearest(signature(image,rect(i,y)),index,1)[0].distance;
        sum+=Math.min(d,70);
      }
      if(sum<score){score=sum;best=[]}
      if(sum===score)best.push(y);
    }
    for(let y=0;y<last;y+=step)measure(y);
    measure(last);
    // A header or footer taller than one card can make three perfectly
    // aligned rows beat four slightly misaligned rows in the coarse search.
    const coarse=best[0];
    score=Infinity;
    for(const shift of [-1,0,1]){
      const center=Math.round(coarse+shift*h);
      const end=Math.min(center+step,last);
      for(let y=Math.max(0,center-step);y<=end;y++)measure(y);
    }

    // Several adjacent positions can be indistinguishable at low resolutions.
    const top=best[Math.floor(best.length/2)];
    const slots=Array.from({length:columns*rows},(_,i)=>{
      const area=rect(i,top);
      const matches=nearest(signature(image,area),index,4);
      const [first,second]=matches;
      const uncertain=first.distance>32 || !!(second && second.distance-first.distance<10);
      return {...area,matches,uncertain};
    });
    // A photo or unrelated screenshot must not silently create a deck.
    if(slots.filter(s=>s.matches[0].distance<=46).length<8)throw new Error(formatError);
    return slots;
  }
  return {readIndex,recognize};
})();
if(typeof module!=='undefined')module.exports=DeckImport;
