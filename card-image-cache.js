'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const {randomUUID} = require('node:crypto');

const signature = Buffer.from('89504e470d0a1a0a','hex');
// Node 18 doesn't have zlib.crc32. Check each PNG chunk before saving it.
const crcTable = Uint32Array.from({length:256},(_,n)=>{
  for(let i=0;i<8;i++) n=(n>>>1)^((n&1) ? 0xedb88320 : 0);
  return n;
});

function crc32(data) {
  let crc=0xffffffff;
  for(const byte of data) crc=crcTable[(byte^crc)&255]^(crc>>>8);
  return (crc^0xffffffff)>>>0;
}

// Reject non-PNGs and incomplete files while a local collection is being copied.
function completePng(data) {
  if(data.length < 57 || !data.subarray(0,8).equals(signature) ||
     data.readUInt32BE(8)!==13 || data.toString('latin1',12,16)!=='IHDR' ||
     !data.readUInt32BE(16) || !data.readUInt32BE(20)) return false;
  let imageBytes=0, offset=8;
  while(offset+12 <= data.length) {
    const size=data.readUInt32BE(offset);
    const end=offset+size+8;
    if(end+4>data.length || crc32(data.subarray(offset+4,end))!==data.readUInt32BE(end)) return false;
    const type=data.toString('latin1',offset+4,offset+8);
    if(type==='IEND') return size===0 && end+4===data.length && imageBytes>0;
    if(type==='IDAT') imageBytes+=size;
    offset=end+4;
  }
  return false;
}

// Only the server operator can configure a source. Never take a path or URL
// from a client, and never write back into the source collection.
function createImageCache(root, source) {
  if(!source) return async ()=>null;
  const library=path.resolve(source);
  const directory=path.join(root,'mushi_cards','images');
  const pending=new Map();

  async function copy(id) {
    const name=id+'.png';
    const target=path.join(directory,name);
    const input=path.join(library,name);
    const info=await fs.lstat(input);
    if(!info.isFile() || info.size>16*1024*1024) return null;
    const data=await fs.readFile(input);
    if(data.length!==info.size || !completePng(data)) {
      console.warn('[images] invalid or incomplete PNG: '+name);
      return null;
    }

    try {
      const parent=path.dirname(directory);
      if(await fs.realpath(parent)!==parent) throw new Error('Unexpected card directory');
      await fs.mkdir(directory,{recursive:true});
      if(await fs.realpath(directory)!==directory) throw new Error('Unexpected image directory');
      const temp=path.join(directory,'.'+randomUUID()+'.tmp');
      // Publish only complete files. A concurrent manual replacement wins.
      const handle=await fs.open(temp,'wx');
      try {
        await handle.writeFile(data).finally(()=>handle.close());
        await fs.link(temp,target);
      } finally {
        await fs.unlink(temp).catch(err=>console.warn('[images] cleanup:',err.message));
      }
      console.log('[images] saved '+name);
    } catch (err) {
      if(err.code==='EEXIST') return fs.readFile(target);
      // The supplied image can still be displayed on a read-only server.
      console.warn('[images] could not save '+name+': '+err.message);
    }
    return data;
  }

  return function importImage(id) {
    if(!/^[A-F0-9]{32}$/.test(id)) return null;
    if(!pending.has(id)){
      pending.set(id,copy(id).catch(err=>{
        if(err.code!=='ENOENT') console.warn('[images] '+id+': '+err.message);
        return null;
      }).finally(()=>pending.delete(id)));
    }
    return pending.get(id);
  };
}

module.exports={createImageCache};
