const crcTable=new Uint32Array(256).map((_,index)=>{
  let value=index;
  for(let bit=0;bit<8;bit++)value=(value>>>1)^((value&1)?0xedb88320:0);
  return value;
});

function crc32(bytes){
  let crc=0xffffffff;
  for(const byte of bytes)crc=(crc>>>8)^crcTable[(crc^byte)&255];
  return (crc^0xffffffff)>>>0;
}

export async function makeZip(files,signal){
  if(files.length>65535)throw new Error('Zbyt wiele plików w ZIP.');
  const encoder=new TextEncoder(),parts=[],directory=[];
  let offset=0,directorySize=0;
  for(const {name,data} of files){
    signal.throwIfAborted();
    const path=encoder.encode(name);
    const bytes=typeof data==='string'?encoder.encode(data):
      data instanceof Blob?new Uint8Array(await data.arrayBuffer()):new Uint8Array(data);
    const size=bytes.byteLength,crc=crc32(bytes);
    if(path.length>65535||offset+size+30+path.length>0xffffffff)throw new Error('Paczka ZIP jest zbyt duża.');
    const local=new DataView(new ArrayBuffer(30));
    local.setUint32(0,0x04034b50,true);
    local.setUint16(4,20,true);
    local.setUint16(6,0x800,true); // UTF-8 filenames.
    local.setUint16(12,33,true); // 1980-01-01.
    local.setUint32(14,crc,true);
    local.setUint32(18,size,true);
    local.setUint32(22,size,true);
    local.setUint16(26,path.length,true);
    const central=new DataView(new ArrayBuffer(46));
    central.setUint32(0,0x02014b50,true);
    central.setUint16(4,20,true);
    central.setUint16(6,20,true);
    central.setUint16(8,0x800,true);
    central.setUint16(14,33,true);
    central.setUint32(16,crc,true);
    central.setUint32(20,size,true);
    central.setUint32(24,size,true);
    central.setUint16(28,path.length,true);
    central.setUint32(42,offset,true);
    parts.push(local.buffer,path,bytes);
    directory.push(central.buffer,path);
    offset+=local.byteLength+path.length+size;
    directorySize+=central.byteLength+path.length;
  }
  if(offset+directorySize+22>0xffffffff)throw new Error('Paczka ZIP jest zbyt duża.');
  const end=new DataView(new ArrayBuffer(22));
  end.setUint32(0,0x06054b50,true);
  end.setUint16(8,files.length,true);
  end.setUint16(10,files.length,true);
  end.setUint32(12,directorySize,true);
  end.setUint32(16,offset,true);
  return new Blob([...parts,...directory,end.buffer],{type:'application/zip'});
}
