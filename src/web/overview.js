import * as THREE from './three.module.min.js';
import {writeTerrainTint} from './world.js';

const side=9;
const samples=side*side;
const surfaceOffset=5+samples*7;

async function overviewRecords(response,sectorBytes,onProgress,onPartial) {
  const count=Number(response.headers.get('X-DBO-Field-Count'))||0;
  const fields=new Map();
  let failures=0,complete=false,tail='';
  let preview=onPartial&&count>256?new Map():null;
  const reader=response.body.pipeThrough(new TextDecoderStream()).getReader();
  function receive(line){
    if(!line)return;
    const record=JSON.parse(line);
    if(record.data) {
      const bytes=Uint8Array.fromBase64?Uint8Array.fromBase64(record.data):
        Uint8Array.from(atob(record.data),ch=>ch.charCodeAt(0));
      if(bytes.length%sectorBytes)throw new Error('Niekompletny podgląd terenu.');
      fields.set(record.field,bytes);
      if(preview&&preview.size<12){
        for(let offset=0;offset<bytes.length;offset+=sectorBytes){
          if(!(bytes[offset]&0x80)){preview.set(record.field,bytes);break;}
        }
      }
    }else{
      if(Number.isInteger(record.failed)){failures=record.failed;complete=record.done===count;}
      onProgress(record.done,count);
      if(preview?.size&&fields.size>=12&&!complete){
        onPartial(preview);
        preview=null;
      }
    }
  }
  try{
    while(true){
      const {value,done}=await reader.read();
      if(done)break;
      const lines=(tail+value).split('\n');
      tail=lines.pop();
      for(const line of lines)receive(line);
    }
    receive(tail);
  }finally{reader.releaseLock();}
  if(!complete)throw new Error('Odczyt całego terenu został przerwany.');
  return {fields,failures};
}

export async function makeOverview(config,response,onProgress,onPartial) {
  const tileSize=Number(response.headers.get('X-DBO-Terrain-Tile'));
  if(![1,2,4,8,16,32].includes(tileSize))throw new Error('Niekompletny podgląd terenu.');
  const sectorBytes=surfaceOffset+tileSize*tileSize*3;
  const {fields,failures}=await overviewRecords(response,sectorBytes,onProgress,onPartial&&
    (preview=>onPartial(buildOverview(config,preview,0,tileSize,sectorBytes))));
  return buildOverview(config,fields,failures,tileSize,sectorBytes);
}

function buildOverview(config,fields,failures,tileSize,sectorBytes){
  if(!fields.size)throw new Error('W polach GWP nie znaleziono terenu ani rozmieszczonych obiektów.');
  let terrainCount=0,objectSectorCount=0;
  for(const bytes of fields.values()){
    for(let i=0;i<bytes.length;i+=sectorBytes){
      if(bytes[i]&0x80)objectSectorCount++;
      else terrainCount++;
    }
  }
  const objectsOnly=terrainCount===0;
  const {fieldSize,fieldsAcross,halfSize,sectorSize}=config;
  const maskSize=fieldsAcross*2;
  const sectorCount=objectsOnly?objectSectorCount:terrainCount;
  const position=new Float32Array(sectorCount*samples*3);
  const color=new Float32Array(position.length);
  const fieldUV=new Float32Array(sectorCount*samples*2);
  const uv=objectsOnly?null:new Float32Array(fieldUV.length);
  const tilesAcross=Math.ceil(Math.sqrt(sectorCount));
  const atlasWidth=tilesAcross*tileSize,atlasHeight=Math.ceil(sectorCount/tilesAcross)*tileSize;
  const pixels=objectsOnly?null:new Uint8Array(atlasWidth*atlasHeight*4);
  const indices=new (sectorCount*samples>65535?Uint32Array:Uint16Array)(sectorCount*(side-1)**2*6);
  const centers=new Map();
  let vertex=0,face=0,terrainFields=0;
  for(const [id,bytes] of fields){
    const col=id%fieldsAcross,row=Math.floor(id/fieldsAcross);
    const left=col*fieldSize-halfSize,top=row*fieldSize-halfSize;
    const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
    let centerY=0,objects=0,hasTerrain=false;
    for(let start=0;start<bytes.length;start+=sectorBytes){
      objects+=view.getUint32(start+1,true);
      centerY+=view.getFloat32(start+5+(samples>>1)*4,true);
      const objectSector=Boolean(bytes[start]&0x80);
      if(!objectsOnly&&objectSector)continue;
      hasTerrain ||= !objectSector;
      const sector=bytes[start]&3;
      const east=left+(sector%2+1)*sectorSize,north=top+(sector>>1)*sectorSize;
      const slot=vertex/samples,atlasX=(slot%tilesAcross)*tileSize,atlasY=Math.floor(slot/tilesAcross)*tileSize;
      if(pixels){
        let source=start+surfaceOffset;
        for(let y=0;y<tileSize;y++){
          let target=((atlasY+y)*atlasWidth+atlasX)*4;
          for(let x=0;x<tileSize;x++){
            pixels[target++]=bytes[source++];
            pixels[target++]=bytes[source++];
            pixels[target++]=bytes[source++];
            pixels[target++]=255;
          }
        }
      }
      for(let z=0;z<side;z++)for(let x=0;x<side;x++){
        const point=z*side+x,v=vertex+point;
        position[v*3]=east-x*sectorSize/(side-1);
        position[v*3+1]=view.getFloat32(start+5+point*4,true);
        position[v*3+2]=north+z*sectorSize/(side-1);
        writeTerrainTint(color,v*3,bytes,start+5+samples*4+point*3);
        if(uv){
          // Clamp filtering to the texel centers at each sector's border.
          uv[v*2]=(atlasX+.5+x*(tileSize-1)/(side-1))/atlasWidth;
          uv[v*2+1]=(atlasY+.5+z*(tileSize-1)/(side-1))/atlasHeight;
        }
        fieldUV[v*2]=(col*2+(sector&1)+.5)/maskSize;
        fieldUV[v*2+1]=(row*2+(sector>>1)+.5)/maskSize;
        if(x<side-1&&z<side-1){
          indices.set([v,v+1,v+side,v+1,v+side+1,v+side],face);
          face+=6;
        }
      }
      vertex+=samples;
    }
    if(hasTerrain)terrainFields++;
    // Fields with objects alone still need streaming and selection.
    centers.set(id,{point:new THREE.Vector3(left+fieldSize/2,centerY/(bytes.length/sectorBytes),top+fieldSize/2),objects,hasTerrain});
  }
  const geometry=new THREE.BufferGeometry();
  geometry.setAttribute('position',new THREE.BufferAttribute(position,3));
  geometry.setAttribute('color',new THREE.BufferAttribute(color,3));
  geometry.setAttribute('dboFieldUV',new THREE.BufferAttribute(fieldUV,2));
  if(uv)geometry.setAttribute('uv',new THREE.BufferAttribute(uv,2));
  geometry.setIndex(new THREE.BufferAttribute(indices,1));
  geometry.computeVertexNormals();
  geometry.computeBoundingBox();
  geometry.computeBoundingSphere();

  const maskBytes=new Uint8Array(maskSize**2);
  const mask=new THREE.DataTexture(maskBytes,maskSize,maskSize,THREE.RedFormat);
  mask.needsUpdate=true;
  const material=new THREE.MeshStandardMaterial({vertexColors:true,side:THREE.DoubleSide,roughness:1});
  if(pixels){
    const atlas=new THREE.DataTexture(pixels,atlasWidth,atlasHeight);
    atlas.colorSpace=THREE.SRGBColorSpace;
    atlas.minFilter=atlas.magFilter=THREE.LinearFilter;
    atlas.needsUpdate=true;
    material.map=atlas;
  }
  material.userData.layerTextures=[mask];
  material.onBeforeCompile=shader=>{
    shader.uniforms.dboFieldMask={value:mask};
    shader.vertexShader='attribute vec2 dboFieldUV; varying vec2 vDboFieldUV;\n'+shader.vertexShader.replace(
      '#include <begin_vertex>','#include <begin_vertex>\nvDboFieldUV=dboFieldUV;');
    shader.fragmentShader='uniform sampler2D dboFieldMask; varying vec2 vDboFieldUV;\n'+shader.fragmentShader.replace(
      '#include <clipping_planes_fragment>','#include <clipping_planes_fragment>\nif(texture2D(dboFieldMask,vDboFieldUV).r>.5)discard;');
  };
  material.customProgramCacheKey=()=> 'dbo-world-overview';
  const mesh=new THREE.Mesh(geometry,material);
  const center=geometry.boundingBox.getCenter(new THREE.Vector3());
  const span=geometry.boundingBox.getSize(new THREE.Vector3());
  let startingField=null,bestScore=Infinity;
  for(const [id,entry] of centers){
    if(!objectsOnly&&!entry.hasTerrain)continue;
    const score=Math.hypot((entry.point.x-center.x)/Math.max(span.x,1),
      (entry.point.z-center.z)/Math.max(span.z,1))-(entry.objects?0.17:0);
    if(score<bestScore){startingField=id;bestScore=score;}
  }
  function hideField(id,hidden,sectors=15){
    const first=Math.floor(id/fieldsAcross)*2*maskSize+(id%fieldsAcross)*2;
    for(let i=0;i<4;i++){
      if(!(sectors&(1<<i)))continue;
      const offset=first+(i>>1)*maskSize+(i&1);
      const value=hidden?255:0;
      if(maskBytes[offset]===value)continue;
      maskBytes[offset]=value;
      mask.needsUpdate=true;
    }
  }
  return {mesh,centers,startingField,sectorCount,terrainFields,failures,hideField,objectsOnly};
}
