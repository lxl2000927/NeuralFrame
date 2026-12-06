'use strict';
const {crc32}=require('node:zlib');

function zip(entries) {
  const local=[], central=[];
  let offset=0;
  for (const [name,bytes,mode=0] of entries) {
    const filename=Buffer.from(name), data=Buffer.from(bytes), crc=crc32(data);
    const header=Buffer.alloc(30);
    header.writeUInt32LE(0x04034b50); header.writeUInt16LE(20,4);
    header.writeUInt32LE(crc,14); header.writeUInt32LE(data.length,18); header.writeUInt32LE(data.length,22);
    header.writeUInt16LE(filename.length,26);
    local.push(header,filename,data);
    const item=Buffer.alloc(46);
    item.writeUInt32LE(0x02014b50); item.writeUInt16LE(0x0314,4); item.writeUInt16LE(20,6);
    item.writeUInt32LE(crc,16); item.writeUInt32LE(data.length,20); item.writeUInt32LE(data.length,24);
    item.writeUInt16LE(filename.length,28); item.writeUInt32LE((mode*65536)>>>0,38); item.writeUInt32LE(offset,42);
    central.push(item,filename);
    offset+=header.length+filename.length+data.length;
  }
  const directory=Buffer.concat(central),end=Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50); end.writeUInt16LE(entries.length,8); end.writeUInt16LE(entries.length,10);
  end.writeUInt32LE(directory.length,12); end.writeUInt32LE(offset,16);
  return Buffer.concat([...local,directory,end]);
}
module.exports={zip};
