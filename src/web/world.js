import * as THREE from './three.module.min.js';

export function matchingBsp(item,entries){
  if(!/\.gwp$/i.test(item.path))return null;
  const folder=item.path.toLowerCase().split('/').slice(0,-1).join('/');
  const path=folder+'/'+folder.split('/').at(-1)+'.bsp';
  return entries.find(entry=>entry.group==='map'&&entry.path.toLowerCase()===path)??null;
}

class FieldData {
  constructor(buffer) {this.view=new DataView(buffer);this.bytes=new Uint8Array(buffer);}
  u32(p){return this.view.getUint32(p,true);}
  f32(p){return this.view.getFloat32(p,true);}
  v3(p){return [this.f32(p),this.f32(p+4),this.f32(p+8)];}
  fixedName(p,size){
    if(p+size>this.bytes.length)return '';
    const end=this.bytes.subarray(p,p+size).indexOf(0);
    return this.text(p,end<0?size:end);
  }
  text(p,n){
    if(n<1||n>128||p+n>this.bytes.length)return '';
    let text='';
    for(let i=p;i<p+n;i++){
      const b=this.bytes[i];
      if(!(b>=48&&b<=57||b>=65&&b<=90||b>=97&&b<=122||b===95||b===45||b===46))return '';
      text+=String.fromCharCode(b);
    }
    return text;
  }
}

export function readWorldConfig(data) {
  const r=new FieldData(data);
  if(data.byteLength<74)throw new Error('Niekompletna konfiguracja świata GWP.');
  const version=r.fixedName(0,10);
  if(version!=='1.1'&&version!=='1.4')throw new Error('Nieobsługiwana wersja konfiguracji świata GWP: '+(version||'0x'+[...r.bytes.subarray(0,10)].map(b=>b.toString(16).padStart(2,'0')).join('')));
  const tileSize=r.u32(14),tiles=r.u32(18),sectorSize=r.u32(26),fieldSize=r.u32(46),fieldsAcross=r.u32(50),halfSize=r.u32(62);
  if(tiles<2||tiles>128||tileSize<1||tileSize>256||sectorSize!==tileSize*tiles||
    fieldSize!==sectorSize*2||fieldsAcross<1||fieldsAcross>512||halfSize*2!==fieldSize*fieldsAcross) {
    throw new Error('Nieprawidłowe wymiary terenu w GWP.');
  }
  return {version,tileSize,tiles,sectorSize,fieldSize,fieldsAcross,halfSize};
}

function materialAt(r,at,tiles,legacy) {
  const texture=legacy?r.fixedName(at,32):r.text(at+4,r.u32(at));
  if(!texture)return null;
  let p=at+(legacy?32:4+texture.length);
  if(p+133>r.bytes.length)return null;
  const transform=textureTransform(r,p);
  p+=133;
  const layers=[];
  for(let i=0;i<5;i++){
    const exists=r.u32(p);p+=4;
    if(exists>1)return null;
    if(!exists)continue;
    const name=legacy?r.fixedName(p,32):r.text(p+4,r.u32(p));
    if(!name)return null;
    p+=legacy?32:4+name.length;
    const hasMask=r.u32(p);p+=4;
    if(hasMask>1)return null;
    if(legacy&&hasMask)p+=32;
    const mask=hasMask?r.bytes.slice(p,p+tiles*tiles):null;
    if(hasMask)p+=tiles*tiles;
    if(p+133>r.bytes.length)return null;
    if(mask?.some(value=>value!==0))layers.push({name,mask,transform:textureTransform(r,p)});
    p+=133;
  }
  return {heightOffset:p,texture,transform,layers};
}

function textureTransform(r,p){
  // The second RenderWare texture matrix includes tiling and rotation.
  const m=[64,68,80,84,96,100].map(offset=>r.f32(p+offset));
  if(m.every((value,i)=>Math.abs(value)<=(i<4?64:4096))&&Math.abs(m[0]*m[3]-m[1]*m[2])>.0001)return m;
  const repeat=Math.abs(r.f32(p));
  const scale=repeat>=1&&repeat<=64?repeat:1;
  return [scale,0,0,scale,0,0];
}

function sectorAt(r,at,config,x,z,legacy){
  const n=config.tiles+1,count=n*n;
  const m=materialAt(r,at,config.tiles,legacy);
  if(!m)return null;
  const p=m.heightOffset;
  const position=legacy?p+4:p+12,stride=legacy?12:4;
  const colorsAt=legacy?p+count*12:position+count*4;
  const objectsAt=colorsAt+count*4;
  if(objectsAt+4>r.bytes.length)return null;
  const actualX=r.f32(p),actualZ=r.f32(p+8);
  if(actualX!==x||actualZ!==z)return null;
  const heights=new Float32Array(count);
  for(let i=0;i<count;i++){
    const height=r.f32(position+i*stride);
    if(!Number.isFinite(height)||Math.abs(height)>50000)return null;
    if(legacy&&(r.f32(p+i*12)!==x-i%n*config.tileSize||
      r.f32(p+i*12+8)!==z+Math.floor(i/n)*config.tileSize))return null;
    heights[i]=height;
  }
  const objects=r.u32(objectsAt);
  if(objects>20000)return null;
  return {...m,heights,x,z,colors:r.bytes.slice(colorsAt,objectsAt),objectsAt,objects,legacy};
}

function waterAt(r,p,limit){
  if(p+48>limit||r.u32(p)!==1)return null;
  const height=r.f32(p+4),src=r.u32(p+12),dst=r.u32(p+16),depth=r.u32(p+28),depthMap=r.u32(p+44);
  if(!Number.isFinite(height)||Math.abs(height)>50000||src<1||src>13||dst<1||dst>13||
    depth>2048||depthMap>1||depthMap&&p+48+depth*depth>limit)return null;
  const rgb=r.bytes.slice(p+8,p+11);
  return {height,color:new THREE.Color().setRGB(rgb[0]/255,rgb[1]/255,rgb[2]/255,THREE.SRGBColorSpace),
    end:p+48+(depthMap?depth*depth:0)};
}

function sectorShadow(r,at,limit){
  if(at+4>limit)return {next:limit};
  const flag=r.u32(at);
  if(flag!==1)return {next:flag===0?at+4:limit};
  if(at+80>limit)return {next:limit};
  const size=r.u32(at+76),window=r.f32(at+8);
  if(!size||size>512||!Number.isFinite(window)||window<=0)return {next:limit};
  const start=at+80;
  const validEnd=end=>end+4<=limit&&r.u32(end)<=512;
  const rgbEnd=start+3*size*size,rgbaEnd=start+4*size*size;
  const channels=validEnd(rgbEnd)?3:validEnd(rgbaEnd)?4:0;
  if(!channels)return {next:limit};
  const next=channels===3?rgbEnd:rgbaEnd;
  const right=r.v3(at+12),up=r.v3(at+28),origin=r.v3(at+60);
  if(![...right,...up,...origin].every(Number.isFinite))return {next};
  return {next,size,channels,pixels:r.bytes.subarray(start,next),right,up,origin,window};
}

function sectorEffects(r,at,limit,effects){
  if(at+4>limit)return [];
  const count=r.u32(at);
  if(!count||count>512)return [];
  at+=4;
  const placements=[];
  for(let i=0;i<count;i++){
    if(at+4>limit)return [];
    const length=r.u32(at);
    const fixed=length>128;
    const nameAt=fixed?at:at+4;
    const p=fixed?at+128:nameAt+length;
    if(p+40>limit)return [];
    const terminator=fixed?r.bytes.subarray(at,p).indexOf(0):length;
    if(terminator<1)return [];
    const name=r.text(nameAt,terminator);
    const scale=r.v3(p),rotation=r.v3(p+12),position=r.v3(p+24),distance=r.f32(p+36);
    if(![...scale,...rotation,...position,distance].every(Number.isFinite)||distance<0||distance>50000)return [];
    const effect=effects.get(name.toLowerCase());
    if(effect)placements.push({effect,scale,rotation,position});
    at=p+40;
  }
  return placements;
}

function regularObjects(r,sector,limit,models,layout) {
  const placements=[];
  let at=sector.objectsAt+4;
  for(let i=0;i<sector.objects;i++){
    const offset=at;
    if(at+44>limit)return null;
    const length=r.u32(at),name=r.text(at+4,length).toLowerCase();
    if(!name||at+44+length>limit)return null;
    const p=at+4+length;
    const scale=r.v3(p),rotation=r.v3(p+12),position=r.v3(p+24),type=r.u32(p+36);
    if(type!==0 || ![...scale,...rotation,...position].every(Number.isFinite))return null;
    at=p+40;
    const visibility=r.f32(at+layout.distance);
    if(!(visibility>=0&&visibility<=50000))return null;
    at+=layout.meta;
    if(at+12>limit)return null;
    const shadows=r.u32(at);at+=4;
    if(shadows>64)return null;
    for(let j=0;j<shadows;j++){
      at+=100;
      if(at+4>limit)return null;
      const size=r.u32(at);
      if(size>2048)return null;
      at+=4+4*size*size;
    }
    if(at+8>limit)return null;
    const mile=r.u32(at);at+=4;
    if(mile>1)return null;
    if(mile)at+=4;
    if(at+4>limit||r.u32(at)!==0)return null;
    at+=4;
    if(layout.extra){
      if(at+4>limit||r.u32(at)!==0)return null;
      at+=4;
    }
    const model=models.get(name.replace(/\.dff$/,''));
    if(model)placements.push({model,scale,rotation,position,offset});
  }
  if(at+4>limit||r.u32(at)>1)return null;
  const water=waterAt(r,at,limit);
  if(r.u32(at)===1&&!water)return null;
  return {placements,water,effectsAt:water?.end??at+4};
}

function populateSector(r,sector,limit,models,config,effects){
  const {sectorSize}=config,{legacy}=sector;
  let parsed=null;
  try{
    if(!legacy||!sector.objects)parsed=regularObjects(r,sector,limit,models,{distance:12,meta:20,extra:true})??
      regularObjects(r,sector,limit,models,{distance:8,meta:36,extra:false});
  }catch(error){if(!(error instanceof RangeError))throw error;}
  sector.placements=parsed?.placements??listObjects(r,sector,limit,models,sectorSize,legacy);
  sector.water=parsed?.water;
  const shadow=parsed?sectorShadow(r,parsed.effectsAt,limit):null;
  sector.shadow=shadow?.pixels?shadow:null;
  sector.effects=shadow&&effects?.size?sectorEffects(r,shadow.next,limit,effects):[];
  const dojos=legacy?[]:sectorDojos(r,sector,limit,models,sectorSize);
  sector.dojoCount=dojos.length;
  for(const placement of dojos)if(placement.model)sector.placements.push(placement);
}

function sectorDojos(r,sector,end,models,sectorSize){
  // The GWP 1.4 sector ends with dojo records. Each has a transform and
  // eight sets of model, upgrade effect and downgrade effect names.
  const levels=8,maxRecords=8,transformBytes=48;
  const minRecordBytes=transformBytes+levels*3*4;
  const first=Math.max(sector.objectsAt+4,end-4-maxRecords*(transformBytes+levels*3*(4+128)));
  function read(start,count){
    let p=start;
    const records=[];
    for(let i=0;i<count;i++){
      if(p+minRecordBytes>end)return null;
      const offset=p,scale=r.v3(p),rotation=r.v3(p+12),position=r.v3(p+24);
      if(scale.some(v=>!Number.isFinite(v)||Math.abs(v)<.005||Math.abs(v)>1000)||
        rotation.some(v=>!Number.isFinite(v)||Math.abs(v)>10000)||
        position.some(v=>!Number.isFinite(v)||Math.abs(v)>50000)||
        position[0]<sector.x-sectorSize-2||position[0]>sector.x+2||
        position[2]<sector.z-2||position[2]>sector.z+sectorSize+2||
        ![r.f32(p+40),r.f32(p+44)].every(v=>v>=0&&v<=600))return null;
      p+=transformBytes;
      let base='',named=false;
      for(let j=0;j<levels*3;j++){
        if(p+4>end)return null;
        const size=r.u32(p);
        p+=4;
        if(size>128||p+size>end)return null;
        if(j%3===0&&size){
          const name=r.text(p,size);
          if(!name)return null;
          if(j===0)base=name.toLowerCase().replace(/\.dff$/,'');
          named=true;
        }
        p+=size;
      }
      if(!named)return null;
      if(base)records.push({model:models.get(base),scale,rotation,position,offset});
    }
    return p===end?records:null;
  }
  for(let at=end-4-minRecordBytes;at>=first;at--){
    const count=r.bytes[at];
    if(!count||count>maxRecords||r.bytes[at+1]||r.bytes[at+2]||r.bytes[at+3]||
      at+4+count*minRecordBytes>end)continue;
    const records=read(at+4,count);
    if(records)return records;
  }
  return [];
}

function listObjects(r,sector,limit,models,sectorSize,legacy) {
  const result=[];
  let found=0;
  for(let at=sector.objectsAt+4;at+45<=limit&&found<sector.objects;at++){
    const n=legacy?128:r.u32(at);
    const start=at+(legacy?0:4),p=start+n;
    if(n<1||n>128||p+40>limit)continue;
    const name=(legacy?r.fixedName(start,n):r.text(start,n)).toLowerCase();
    if(!name)continue;
    const model=models.get(name.replace(/\.dff$/,''));
    if(!model)continue;
    const scale=r.v3(p),rotation=r.v3(p+12),position=r.v3(p+24);
    if(scale.some(v=>!Number.isFinite(v)||Math.abs(v)<.005||Math.abs(v)>1000)||
      rotation.some(v=>!Number.isFinite(v)||Math.abs(v)>4000)||
      position.some(v=>!Number.isFinite(v)||Math.abs(v)>50000)||
      position[0]<sector.x-sectorSize-2||position[0]>sector.x+2||
      position[2]<sector.z-2||position[2]>sector.z+sectorSize+2||r.u32(p+36)>20)continue;
    result.push({model,scale,rotation,position,offset:at});
    found++;
    at=p+39;
  }
  return result;
}

export function readField(data,number,config,models,effects) {
  const r=new FieldData(data),{halfSize,fieldsAcross,fieldSize,sectorSize}=config;
  if(!Number.isInteger(number)||number<0||number>=fieldsAcross**2)return [];
  const left=number%fieldsAcross*fieldSize-halfSize,top=Math.floor(number/fieldsAcross)*fieldSize-halfSize;
  const sectors=[];
  let cursor=0;
  const firstLegacyLayer=32+133;
  const last=data.byteLength-(4+1+133+20+16+(config.tiles+1)**2*8);
  for(let i=0;i<4;i++){
    const x=left+(i%2+1)*sectorSize,z=top+(i>>1)*sectorSize;
    let sector=null;
    for(;cursor<=last;cursor++){
      const n=r.bytes[cursor];
      // Some GWP 1.1 worlds already use length-prefixed sector names.
      const legacy=!(n>=1&&n<=32&&!r.bytes[cursor+1]&&!r.bytes[cursor+2]&&!r.bytes[cursor+3]);
      if(legacy&&(config.version!=='1.1'||r.u32(cursor+firstLegacyLayer)>1||!r.text(cursor,1)))continue;
      try{sector=sectorAt(r,cursor,config,x,z,legacy);}
      catch(error){if(!(error instanceof RangeError))throw error;}
      if(sector)break;
    }
    if(!sector)break;
    if(sectors.length){
      const previous=sectors[sectors.length-1];
      populateSector(r,previous,cursor,models,config,effects);
    }
    sectors.push(sector);
    cursor=sector.objectsAt+4;
  }
  if(sectors.length){
    const previous=sectors[sectors.length-1];
    populateSector(r,previous,data.byteLength,models,config,effects);
  }
  return sectors;
}

export function writeTerrainTint(colors,at,source,offset){
  const r=Math.max(28,source[offset]),g=Math.max(28,source[offset+1]),b=Math.max(28,source[offset+2]);
  if(r+g+b<105)colors[at]=colors[at+1]=colors[at+2]=.58;
  else {
    colors[at]=r/255;
    colors[at+1]=g/255;
    colors[at+2]=b/255;
  }
}

export function terrainMesh(sector,config) {
  const tiles=config.tiles,n=tiles+1,positions=[],colors=[],uv=[],indices=[];
  for(let z=0;z<n;z++)for(let x=0;x<n;x++){
    const i=z*n+x;
    positions.push(sector.x-x*config.tileSize,sector.heights[i],sector.z+z*config.tileSize);
    uv.push(x/tiles,z/tiles);
    writeTerrainTint(colors,i*3,sector.colors,i*4);
    if(x<tiles&&z<tiles)indices.push(i,i+1,i+n,i+1,i+n+1,i+n);
  }
  const geometry=new THREE.BufferGeometry();
  geometry.setAttribute('position',new THREE.Float32BufferAttribute(positions,3));
  geometry.setAttribute('uv',new THREE.Float32BufferAttribute(uv,2));
  geometry.setAttribute('color',new THREE.Float32BufferAttribute(colors,3));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  const material=new THREE.MeshStandardMaterial({color:0x9cad85,side:THREE.DoubleSide,roughness:1,vertexColors:true});
  material.userData.textureName=sector.texture;
  return new THREE.Mesh(geometry,material);
}


export function waterMesh(sector,config){
  const size=config.sectorSize;
  const geometry=new THREE.PlaneGeometry(size,size);
  const material=new THREE.MeshStandardMaterial({color:sector.water.color,side:THREE.DoubleSide,
    opacity:.53,transparent:true,roughness:.5,depthWrite:false});
  const mesh=new THREE.Mesh(geometry,material);
  mesh.rotation.x=-Math.PI*.5;
  mesh.position.set(sector.x-size*.5,sector.water.height,sector.z+size*.5);
  return mesh;
}
