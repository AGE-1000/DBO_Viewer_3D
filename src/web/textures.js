import * as THREE from './three.module.min.js';

function rgb565(num) {
  return [Math.round((num>>11)*255/31),Math.round((num>>5&63)*255/63),Math.round((num&31)*255/31),255];
}

function ddsHeader(data) {
  const r=new DataView(data);
  const tag=p=>String.fromCharCode(...new Uint8Array(data,p,4));
  if(data.byteLength<128||tag(0)!=='DDS '||r.getUint32(4,true)!==124)throw new Error('Nieprawidłowy nagłówek DDS.');
  const h=r.getUint32(12,true),w=r.getUint32(16,true);
  if(!w||!h||w*h>16_777_216)throw new Error('Tekstura DDS poza obsługiwanym rozmiarem.');
  const flags=r.getUint32(80,true);
  let kind='',start=128;
  if(flags&4){
    kind=tag(84);
    if(kind==='DX10'){
      if(data.byteLength<148)throw new Error('Niekompletny nagłówek DDS DX10.');
      kind=({71:'DXT1',72:'DXT1',74:'DXT3',75:'DXT3',77:'DXT5',78:'DXT5'})[r.getUint32(128,true)]??'';
      start=148;
    }
  }
  return {r,w,h,flags,kind,start};
}

function decodeDDS(data,header) {
  const {r,w,h,flags,start}=header;
  let kind=header.kind;
  const pixels=new Uint8Array(w*h*4);
  let hasAlpha=false;
  if(!(flags&4)) {
    const bits=r.getUint32(88,true), bytes=bits/8;
    if(bits!==16&&bits!==24&&bits!==32)throw new Error('Nieobsługiwany format RGB tekstury DDS.');
    const masks=[92,96,100,104].map(p=>r.getUint32(p,true));
    const channels=masks.map((mask,i)=>{
      if(!mask)return ()=>i===3?255:0;
      const shift=31-Math.clz32(mask&-mask), maximum=mask>>>shift;
      return value=>Math.round(((value&mask)>>>shift)*255/maximum);
    });
    const headerFlags=r.getUint32(8,true);
    const pitch=(headerFlags&8)?r.getUint32(20,true):w*bytes;
    if(pitch<w*bytes||128+pitch*h>data.byteLength)throw new Error('Niekompletna tekstura DDS.');
    for(let y=0;y<h;y++)for(let x=0;x<w;x++){
      const p=128+y*pitch+x*bytes;
      let value=r.getUint16(p,true);
      if(bytes===3)value|=r.getUint8(p+2)<<16;
      if(bytes===4)value=r.getUint32(p,true);
      const out=(y*w+x)*4;
      for(let i=0;i<4;i++)pixels[out+i]=channels[i](value);
      hasAlpha ||= pixels[out+3]<255;
    }
    return {pixels,w,h,hasAlpha};
  }
  if(kind==='DXT2')kind='DXT3';
  if(kind==='DXT4')kind='DXT5';
  if(!['DXT1','DXT3','DXT5'].includes(kind))throw new Error('Nieobsługiwany format DDS.');
  const stride=kind==='DXT1'?8:16;
  const wx=Math.ceil(w/4),hy=Math.ceil(h/4);
  if(start+wx*hy*stride>data.byteLength)throw new Error('Niekompletna tekstura DDS.');
  for(let by=0,p=start;by<hy;by++)for(let bx=0;bx<wx;bx++,p+=stride){
    const c=p+stride-8,a=r.getUint16(c,true),b=r.getUint16(c+2,true);
    const palette=[rgb565(a),rgb565(b)];
    const opaque=kind!=='DXT1'||a>b;
    const mix=(weight,div)=>palette[0].map((v,i)=>Math.round((v*weight+palette[1][i]*(div-weight))/div));
    palette.push(opaque?mix(2,3):mix(1,2),opaque?mix(1,3):[0,0,0,0]);
    const codes=r.getUint32(c+4,true);
    const alpha=[];
    let alphaCodes=0;
    if(kind==='DXT5'){
      const a0=r.getUint8(p),a1=r.getUint8(p+1);
      alpha.push(a0,a1);
      const span=a0>a1?7:5;
      for(let i=1;i<span;i++)alpha.push(Math.round(((span-i)*a0+i*a1)/span));
      if(span===5)alpha.push(0,255);
      for(let i=0;i<6;i++)alphaCodes+=r.getUint8(p+2+i)*2**(8*i);
    }
    for(let i=0;i<16;i++){
      const x=bx*4+i%4,y=by*4+(i>>2);
      if(x>=w||y>=h)continue;
      const rgba=palette[codes>>>(i*2)&3], out=(y*w+x)*4;
      pixels.set(rgba,out);
      if(kind==='DXT3')pixels[out+3]=((r.getUint8(p+(i>>1))>>((i&1)*4))&15)*17;
      if(kind==='DXT5')pixels[out+3]=alpha[Math.floor(alphaCodes/2**(i*3))&7];
      hasAlpha ||= pixels[out+3]<255;
    }
  }
  return {pixels,w,h,hasAlpha};
}

function compressedTexture(data,{r,w,h,kind,start}) {
  const formats={DXT1:THREE.RGBA_S3TC_DXT1_Format,DXT3:THREE.RGBA_S3TC_DXT3_Format,DXT5:THREE.RGBA_S3TC_DXT5_Format};
  if(!formats[kind])return null;
  const maxLevels=1+Math.floor(Math.log2(Math.max(w,h)));
  const count=Math.max(1,Math.min(maxLevels,r.getUint32(28,true)));
  const blockBytes=kind==='DXT1'?8:16;
  const mipmaps=[];
  let width=w,height=h,offset=start;
  for(let i=0;i<count;i++){
    const length=Math.ceil(width/4)*Math.ceil(height/4)*blockBytes;
    if(offset+length>data.byteLength){
      if(i===0)return null;
      break;
    }
    mipmaps.push({width,height,data:new Uint8Array(data,offset,length)});
    offset+=length;
    width=Math.max(width>>1,1);
    height=Math.max(height>>1,1);
  }
  const texture=new THREE.CompressedTexture(mipmaps,w,h,formats[kind]);
  texture.repeat.y=-1;
  texture.offset.y=1;
  texture.minFilter=mipmaps.length===maxLevels?THREE.LinearMipmapLinearFilter:THREE.LinearFilter;
  texture.magFilter=THREE.LinearFilter;
  texture.userData.compressedDDS=true;
  const last=start+mipmaps[0].data.byteLength;
  let hasAlpha=kind!=='DXT1';
  for(let p=start;!hasAlpha&&p<last;p+=8){
    if(r.getUint16(p,true)<=r.getUint16(p+2,true)){
      const codes=r.getUint32(p+4,true);
      hasAlpha=Boolean(codes&(codes>>>1)&0x55555555);
    }
  }
  texture.userData.hasAlpha=hasAlpha;
  return texture;
}

function ddsTexture(data,gpuDDS) {
  const header=ddsHeader(data);
  const direct=gpuDDS?compressedTexture(data,header):null;
  if(direct)return direct;
  const {pixels,w,h,hasAlpha}=decodeDDS(data,header);
  const texture=new THREE.DataTexture(pixels,w,h);
  texture.flipY=true;
  texture.generateMipmaps=true;
  texture.minFilter=THREE.LinearMipmapLinearFilter;
  texture.magFilter=THREE.LinearFilter;
  texture.userData.hasAlpha=hasAlpha;
  return texture;
}

export async function makeTexture(response,gpuDDS=false,inspectAlpha=false) {
  const extension=response.headers.get('X-Asset-Name');
  let texture;
  if(extension==='.dds')texture=ddsTexture(await response.arrayBuffer(),gpuDDS);
  else {
    const bitmap=await createImageBitmap(await response.blob(),{imageOrientation:'flipY'});
    texture=new THREE.Texture(bitmap);
    texture.flipY=false;
    texture.userData.hasAlpha=extension==='.png'||extension==='.tga';
  }
  texture.colorSpace=THREE.SRGBColorSpace;
  texture.wrapS=texture.wrapT=THREE.RepeatWrapping;
  if(inspectAlpha){
    let pixels=texture.image.data;
    if(!pixels&&texture.userData.hasAlpha){
      const {width,height}=texture.image;
      const canvas=document.createElement('canvas');
      canvas.width=width;
      canvas.height=height;
      const context=canvas.getContext('2d',{willReadFrequently:true});
      context.drawImage(texture.image,0,0);
      pixels=context.getImageData(0,0,width,height).data;
    }
    let min=255,max=pixels?0:255;
    for(let i=3;pixels&&i<pixels.length;i+=4){
      min=Math.min(min,pixels[i]);
      max=Math.max(max,pixels[i]);
    }
    texture.userData.alphaRange=[min,max];
  }
  texture.needsUpdate=true;
  return texture;
}


export function textureBytes(texture){
  if(texture.mipmaps.length)return texture.mipmaps.reduce((total,mip)=>total+(mip.data?.byteLength??0),0);
  return texture.image?.data?.byteLength??((texture.image?.width??0)*(texture.image?.height??0)*4);
}
