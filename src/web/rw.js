import * as THREE from './three.module.min.js';

const STRUCT=1, STRING=2, TEXTURE=6, MATERIAL=7, MATERIALS=8, FRAMES=14,
  GEOMETRY=15, CLUMP=16, ATOMIC=20, GEOMETRIES=26;

class Reader {
  constructor(buffer) { this.view=new DataView(buffer); }
  u16(p) { return this.view.getUint16(p,true); }
  u32(p) { return this.view.getUint32(p,true); }
  i32(p) { return this.view.getInt32(p,true); }
  f32(p) {
    const value=this.view.getFloat32(p,true);
    if (!Number.isFinite(value)) throw new Error('Nieprawidłowa współrzędna w modelu.');
    return value;
  }
  text(p,end) {
    const bytes=new Uint8Array(this.view.buffer,p,end-p);
    const zero=bytes.indexOf(0);
    return new TextDecoder().decode(zero<0?bytes:bytes.subarray(0,zero));
  }
  chunks(start,end,allowed) {
    const list=[];
    const containers=new Set([3,6,7,8,9,10,11,14,15,16,20,26]);
    for (let p=start;p+12<=end;) {
      const kind=this.u32(p),size=this.u32(p+4),streamVersion=this.u32(p+8);
      let next=p+12+size;
      if(kind===MATERIALS&&allowed?.has(9)&&allowed.has(10)){
        next=this.bspMaterialEnd(p+12,next,end,streamVersion);
      }
      if(kind===GEOMETRIES&&allowed?.has(ATOMIC)&&list[0]?.kind===STRUCT&&list[0].end-list[0].start>=4){
        next=this.geometryListEnd(p+12,next,end,streamVersion,this.u32(list[0].start));
      }
      const plausible=offset=>offset+12<=end&&allowed.has(this.u32(offset))&&this.u32(offset)!==STRUCT&&
        this.u32(offset+8)===streamVersion&&offset+12+this.u32(offset+4)<=end+4096;
      const lastExtension=kind===3&&allowed?.has(STRUCT)&&next>end&&next-end<=4096;
      const legacyClump=!allowed&&start===0&&kind===CLUMP&&end-next===28&&
        this.u32(end-12)===3&&this.u32(end-8)===0&&this.u32(end-4)===streamVersion;
      if(lastExtension||legacyClump)next=end;
      else if(containers.has(kind)&&next!==end){
        // Some client files omit four bytes per material while retaining the exported lengths.
        if(allowed&&!plausible(next)){
          if(kind===GEOMETRY&&allowed.size===2&&allowed.has(GEOMETRY)){
            for(let offset=next+4;offset<=Math.min(end-24,next+64);offset+=4){
              if(plausible(offset)&&this.u32(offset)===GEOMETRY&&this.u32(offset+12)===STRUCT){
                next=offset;
                break;
              }
            }
          }
          if(kind===MATERIALS&&allowed.has(STRUCT)&&allowed.has(3)){
            for(let offset=next+4;offset<=Math.min(end-12,next+64);offset+=4){
              if(plausible(offset)&&this.u32(offset)===3&&offset+12+this.u32(offset+4)===end){
                next=offset;
                break;
              }
            }
          }
          const earliest=Math.max(p+12,next-4096);
          if(!plausible(next)){
            for(let offset=Math.min(next-4,end-12);offset>=earliest;offset-=4){
              if(plausible(offset)){next=offset;break;}
            }
          }
        }
        if(next>end&&next-end<=4096)next=end;
      }
      if(next>end)throw new Error('Niekompletna sekcja RenderWare.');
      list.push({kind,start:p+12,end:next,version:streamVersion});
      p=next;
    }
    return list;
  }
  bspMaterialEnd(start,declaredEnd,end,streamVersion) {
    // Some DBO worlds include four extra bytes per material in the containing sizes.
    if(start+16>end||this.u32(start)!==STRUCT||this.u32(start+8)!==streamVersion)return declaredEnd;
    const count=this.u32(start+12);
    const length=this.u32(start+4);
    let p=start+12+length;
    if(!count||length!==4+count*4||p>end||p>declaredEnd)return declaredEnd;
    let unique=0;
    for(let i=0;i<count;i++)if(this.i32(start+16+i*4)<0)unique++;
    const candidate=declaredEnd-4*unique;
    if(!unique||candidate<p||candidate+12>end||
      ![9,10].includes(this.u32(candidate))||this.u32(candidate+8)!==streamVersion||
      candidate+12+this.u32(candidate+4)>end)return declaredEnd;
    for(let i=0;i<unique;i++){
      if(p+12>candidate||this.u32(p)!==MATERIAL||this.u32(p+8)!==streamVersion)return declaredEnd;
      const size=this.u32(p+4);
      if(size<4)return declaredEnd;
      p+=12+size-4;
    }
    return p===candidate?candidate:declaredEnd;
  }
  geometryListEnd(start,declaredEnd,end,streamVersion,atomics) {
    if(!atomics||atomics>(end-start)/32)return declaredEnd;
    // Exported material lengths can place the nominal end inside an atomic.
    // Accept a corrected boundary only if every atomic declared in the clump follows.
    const earliest=Math.max(start,declaredEnd-4096),latest=Math.min(end-32,declaredEnd+4096);
    const atomicsFollow=candidate=>{
      let p=candidate,count=0;
      while(count<atomics&&p+32<=end&&this.u32(p)===ATOMIC&&this.u32(p+8)===streamVersion&&
        this.u32(p+12)===STRUCT&&this.u32(p+16)>=8&&this.u32(p+20)===streamVersion){
        const next=p+12+this.u32(p+4);
        if(next<p+32||next>end)break;
        p=next;
        count++;
      }
      return count===atomics&&(p===end||p+12<=end&&this.u32(p)===3&&
        this.u32(p+8)===streamVersion&&p+12+this.u32(p+4)===end);
    };
    for(let candidate=declaredEnd;candidate>=earliest;candidate-=4){
      if(atomicsFollow(candidate))return candidate;
    }
    // Some length corrections move the first atomic forward instead.
    for(let candidate=declaredEnd+4;candidate<=latest;candidate+=4){
      if(atomicsFollow(candidate))return candidate;
    }
    return declaredEnd;
  }
  children(chunk,kinds) { return this.chunks(chunk.start,chunk.end,kinds&&new Set(kinds)); }
  need(p,length,end) {
    if (p<0 || length<0 || p+length>end) throw new Error('Niekompletna geometria RenderWare.');
  }
}

function version(word) {
  return word&0xffff0000 ? (((word>>>14)&0x3ff00)+0x30000)|((word>>>16)&63) : word<<8;
}

function materialUvAnimations(reader,extension) {
  for(let offset=extension.start;offset+12<=extension.end;){
    const start=offset+12,end=start+reader.u32(offset+4);
    if(end>extension.end)break;
    if(reader.u32(offset)===0x135&&end-start>=16&&reader.u32(start)===STRUCT){
      const slots=reader.u32(start+12),names=[];
      let p=start+16;
      for(let slot=0;slot<8&&p+32<=end;slot++)if(slots&(1<<slot)){
        names.push(reader.text(p,p+32));
        p+=32;
      }
      return names;
    }
    offset=end;
  }
  return [];
}

function readMaterial(reader, material) {
  const sections=reader.children(material,[STRUCT,TEXTURE,3]);
  const structure=sections.find(x=>x.kind===STRUCT);
  const texture=sections.find(x=>x.kind===TEXTURE);
  let name='';
  if (texture) {
    const string=reader.children(texture,[STRUCT,STRING,3]).find(x=>x.kind===STRING);
    if (string) name=reader.text(string.start,string.end);
  }
  const bytes=structure?.end-structure?.start>=16
    ? new Uint8Array(reader.view.buffer,structure.start+4,4) : [255,255,255,255];
  const extension=sections.find(x=>x.kind===3);
  const uvAnimations=extension?materialUvAnimations(reader,extension):[];
  return {name,color:new THREE.Color().setRGB(bytes[0]/255,bytes[1]/255,bytes[2]/255,THREE.SRGBColorSpace),
    opacity:bytes[3]/255,uvAnimations};
}

function materialList(reader, section) {
  if (!section) return [];
  const children=reader.children(section,[STRUCT,MATERIAL]);
  const structure=children.find(x=>x.kind===STRUCT);
  if (!structure) return [];
  const count=reader.u32(structure.start);
  reader.need(structure.start+4,count*4,structure.end);
  const unique=children.filter(x=>x.kind===MATERIAL);
  const materials=[];
  let next=0;
  for (let i=0;i<count;i++) {
    const reference=reader.i32(structure.start+4+i*4);
    if (reference>=0) materials.push(materials[reference]);
    else materials.push(unique[next]?readMaterial(reader,unique[next++]):undefined);
  }
  return materials;
}

function floats(reader,p,count,end) {
  reader.need(p,4*count,end);
  const result=new Float32Array(count);
  for (let i=0;i<count;i++) result[i]=reader.f32(p+i*4);
  return result;
}

function restoreBlackPrelight(colors,colorSize,indices,definitions) {
  const corrected=new Set();
  for(const [index,values] of indices){
    if(!definitions[index]?.name)continue;
    if(values.every(vertex=>{
      const start=vertex*colorSize;
      return colors[start]===0&&colors[start+1]===0&&colors[start+2]===0;
    }))corrected.add(index);
  }
  if(!corrected.size)return corrected;

  // Keep the vertex colors of other materials that share the same geometry.
  if(corrected.size!==indices.size){
    const owner=new Uint32Array(colors.length/colorSize);
    const shared=new Set();
    for(const [index,values] of indices){
      for(const vertex of values){
        const previous=owner[vertex];
        if(previous&&previous!==index+1){
          shared.add(previous-1);
          shared.add(index);
        }
        owner[vertex]=index+1;
      }
    }
    for(const index of shared)corrected.delete(index);
  }
  for(const index of corrected)for(const vertex of indices.get(index)){
    const start=vertex*colorSize;
    colors[start]=colors[start+1]=colors[start+2]=1;
  }
  return corrected;
}

function readGeometry(reader,clump,effect,problems) {
  const parts=reader.children(clump,[STRUCT,MATERIALS,3]);
  const structure=parts.find(x=>x.kind===STRUCT);
  if (!structure) throw new Error('Model nie zawiera danych geometrii.');
  let p=structure.start;
  reader.need(p,16,structure.end);
  const flags=reader.u32(p), triangles=reader.u32(p+4), vertices=reader.u32(p+8), morphs=reader.u32(p+12);
  if (flags&0x01000000) throw new Error('Ten model używa natywnej geometrii GPU RenderWare.');
  if (!vertices || vertices>1_000_000 || triangles>2_000_000 || !morphs) throw new Error('Nieobsługiwana liczba wierzchołków lub trójkątów.');
  p+=version(structure.version)<0x34000?28:16;
  let colors,colorSize=3,vertexAlpha=false;
  if (flags&8) {
    reader.need(p,vertices*4,structure.end);
    const rgba=new Uint8Array(reader.view.buffer,p,vertices*4);
    vertexAlpha=effect&&rgba.some((value,index)=>index%4===3&&value!==255);
    colorSize=vertexAlpha?4:3;
    colors=new Float32Array(vertices*colorSize);
    for(let i=0;i<vertices;i++) for(let c=0;c<colorSize;c++) colors[i*colorSize+c]=rgba[i*4+c]/255;
    p+=vertices*4;
  }
  const numUV=(flags>>>16&255)||((flags&128)?2:(flags&4)?1:0);
  let uv;
  if (numUV) {
    reader.need(p,numUV*vertices*8,structure.end);
    uv=new Float32Array(vertices*2);
    let invalid=false;
    for(let i=0;i<uv.length;i++){
      const value=reader.view.getFloat32(p+i*4,true);
      if(!Number.isFinite(value))invalid=true;
      const coordinate=Number.isFinite(value)?value:0;
      uv[i]=(i&1)?1-coordinate:coordinate;
    }
    if(invalid)problems.push('Nieprawidłowe współrzędne UV uzupełniono zerem.');
    p+=numUV*vertices*8;
  }
  reader.need(p,triangles*8+24,structure.end);
  const indices=new Map();
  for(let i=0;i<triangles;i++,p+=8) {
    const b=reader.u16(p), a=reader.u16(p+2), material=reader.u16(p+4), c=reader.u16(p+6);
    if(Math.max(a,b,c)>=vertices) throw new Error('Nieprawidłowy indeks wierzchołka.');
    if(a===b||b===c||a===c)continue;
    if(!indices.has(material))indices.set(material,[]);
    indices.get(material).push(a,b,c);
  }
  if(!reader.u32(p+16)) throw new Error('Brak pozycji wierzchołków.');
  const hasNormals=reader.u32(p+20)!==0;
  p+=24;
  const positions=floats(reader,p,vertices*3,structure.end);
  let normals=null;
  if(hasNormals){
    const start=p+vertices*12;
    reader.need(start,vertices*12,structure.end);
    normals=Float32Array.from({length:vertices*3},(_,i)=>reader.view.getFloat32(start+i*4,true));
    if(!normals.every(Number.isFinite)){
      normals=null;
      problems.push('Odtworzono nieprawidłowe normalne z trójkątów modelu.');
    }
  }
  const geometry=new THREE.BufferGeometry();
  geometry.setAttribute('position',new THREE.BufferAttribute(positions,3));
  if(normals)geometry.setAttribute('normal',new THREE.BufferAttribute(normals,3));
  if(uv)geometry.setAttribute('uv',new THREE.BufferAttribute(uv,2));
  if(colors)geometry.setAttribute('color',new THREE.BufferAttribute(colors,colorSize));

  const definitions=materialList(reader,parts.find(x=>x.kind===MATERIALS));
  const corrected=uv&&colors?restoreBlackPrelight(colors,colorSize,indices,definitions):null;
  const allIndices=new (vertices>65535?Uint32Array:Uint16Array)([...indices.values()].reduce((sum,array)=>sum+array.length,0));
  const materials=[];
  let offset=0;
  for(const [index,values] of indices) {
    const d=definitions[index];
    const transparent=Boolean(vertexAlpha)||(d?.opacity??1)<1;
    const properties={color:d?.color??0xaebed0,side:THREE.DoubleSide,
      vertexColors:Boolean(colors),opacity:d?.opacity??1,transparent};
    const material=effect?new THREE.MeshBasicMaterial({...properties,depthWrite:!transparent}):
      new THREE.MeshStandardMaterial({...properties,roughness:.8});
    material.userData.textureName=d?.name??'';
    if(corrected?.has(index))material.userData.blackPrelight=true;
    if(d?.uvAnimations.length)material.userData.uvAnimations=d.uvAnimations;
    allIndices.set(values,offset);
    geometry.addGroup(offset,values.length,materials.length);
    materials.push(material);
    offset+=values.length;
  }
  if(!offset) throw new Error('Geometria modelu nie zawiera trójkątów.');
  geometry.setIndex(new THREE.BufferAttribute(allIndices,1));
  if(!normals) geometry.computeVertexNormals();
  return {geometry,materials};
}

function readFrames(reader,frames,problems) {
  if(!frames)return [];
  const sections=reader.children(frames);
  const structure=sections.find(x=>x.kind===STRUCT);
  if(!structure)return [];
  const count=reader.u32(structure.start);
  let p=structure.start+4;
  if(count>20000)throw new Error('Model zawiera zbyt wiele węzłów.');
  reader.need(p,count*56,structure.end);
  const list=[];
  const extensions=sections.filter(section=>section.kind===3);
  for(let i=0;i<count;i++,p+=56) {
    const v=Array.from({length:12},(_,i)=>reader.view.getFloat32(p+i*4,true));
    const matrix=new THREE.Matrix4();
    if(v.every(Number.isFinite)){
      matrix.set(v[0],v[3],v[6],v[9], v[1],v[4],v[7],v[10], v[2],v[5],v[8],v[11],0,0,0,1);
    }else{
      problems.push('Węzeł '+i+' miał nieprawidłową macierz. Użyto macierzy jednostkowej.');
    }
    const extension=extensions[i];
    list.push({matrix,parent:reader.i32(p+48),extension,name:readFrameName(reader,extension)});
  }
  const resolving=new Set();
  function world(id) {
    const item=list[id];
    if(item.world)return item.world;
    if(resolving.has(id))throw new Error('Błędna hierarchia węzłów modelu.');
    resolving.add(id);
    item.world=list[item.parent]?world(item.parent).clone().multiply(item.matrix):item.matrix.clone();
    resolving.delete(id);
    return item.world;
  }
  for(let i=0;i<list.length;i++)world(i);
  return list;
}

function readFrameName(reader,extension){
  if(!extension)return '';
  try{
    const plugins=reader.children(extension);
    const direct=plugins.find(chunk=>chunk.kind===0x253f2fe);
    if(direct)return reader.text(direct.start,direct.end).trim().toLowerCase();
    const userData=plugins.find(chunk=>chunk.kind===0x11f);
    if(!userData)return '';
    const {end}=userData;
    let p=userData.start;
    const integer=()=>{
      reader.need(p,4,end);
      const value=reader.u32(p);
      p+=4;
      return value;
    };
    const string=()=>{
      const length=integer();
      reader.need(p,length,end);
      const value=reader.text(p,p+length);
      p+=length;
      return value;
    };
    const arrays=integer();
    if(arrays>256)return '';
    for(let i=0;i<arrays;i++){
      const key=string(),type=integer(),count=integer();
      if(count>4096)break;
      if(type===3){
        for(let j=0;j<count;j++){
          const value=string();
          if(key.toLowerCase()==='name'&&value)return value.trim().toLowerCase();
        }
      }else if(type===1||type===2){
        reader.need(p,count*4,end);
        p+=count*4;
      }else break;
    }
  }catch{}
  return '';
}

function frameNodes(frames,root){
  const nodes=frames.map((frame,i)=>{
    const bone=new THREE.Bone();
    bone.name='rw_frame_'+i;
    frame.matrix.decompose(bone.position,bone.quaternion,bone.scale);
    return bone;
  });
  for(const [index,node] of nodes.entries())(nodes[frames[index].parent]??root).add(node);
  return nodes;
}

function readRig(reader,frames,clump){
  const byID=new Map();
  let hierarchy;
  for(const [index,frame] of frames.entries()){
    if(!frame.extension)continue;
    const plugins=reader.children(frame.extension);
    const plugin=plugins.find(chunk=>chunk.kind===0x11e);
    if(!plugin||plugin.end-plugin.start<12||reader.u32(plugin.start)!==0x100)continue;
    byID.set(reader.i32(plugin.start+4),index);
    const count=reader.u32(plugin.start+8);
    if(count&&count<=256&&plugin.start+20+count*12<=plugin.end)hierarchy={plugin,count};
  }
  if(!hierarchy)return null;
  const {plugin,count}=hierarchy;
  const ids=Array.from({length:count},(_,i)=>reader.i32(plugin.start+20+i*12));
  const indices=ids.map(id=>byID.get(id));
  if(indices.includes(undefined)||new Set(indices).size!==indices.length)return null;
  const nodes=frameNodes(frames,clump);
  const bones=indices.map(index=>nodes[index]);
  const named=new Map(frames.flatMap((frame,index)=>frame.name?[[frame.name,nodes[index]]]:[]));
  return {nodes,bones,ids,named};
}

function skinMesh(reader,section,data,rig){
  const extension=reader.children(section,[STRUCT,MATERIALS,3]).find(chunk=>chunk.kind===3);
  const skin=extension&&reader.children(extension).find(chunk=>chunk.kind===0x116);
  if(!skin)return null;
  reader.need(skin.start,4,skin.end);
  const count=reader.view.getUint8(skin.start),used=reader.view.getUint8(skin.start+1);
  if(count!==rig.bones.length||used>count)return null;
  const legacy=used===0;
  const vertices=data.geometry.getAttribute('position').count;
  let p=skin.start+4+used;
  const matrixStride=legacy?68:64;
  reader.need(p,vertices*20+count*matrixStride,skin.end);
  const indices=new Uint8Array(reader.view.buffer,p,vertices*4).slice();
  p+=vertices*4;
  const weights=floats(reader,p,vertices*4,skin.end);
  p+=vertices*16;
  for(let i=0;i<indices.length;i++)if(indices[i]>=count){
    if(weights[i]>0)return null;
    indices[i]=0;
  }
  const inverse=[];
  for(let i=0;i<count;i++,p+=matrixStride){
    const matrix=p+(legacy?4:0);
    // RwMatrix contains flags and padding in each fourth word.
    // Only the 12 transform components are floating-point values.
    const m=Array.from({length:12},(_,j)=>reader.f32(matrix+(j+Math.floor(j/3))*4));
    inverse.push(new THREE.Matrix4().set(m[0],m[3],m[6],m[9],m[1],m[4],m[7],m[10],m[2],m[5],m[8],m[11],0,0,0,1));
  }
  data.geometry.setAttribute('skinIndex',new THREE.BufferAttribute(indices,4));
  data.geometry.setAttribute('skinWeight',new THREE.BufferAttribute(weights,4));
  const mesh=new THREE.SkinnedMesh(data.geometry,data.materials);
  mesh.normalizeSkinWeights();
  mesh.bind(new THREE.Skeleton(rig.bones,inverse),new THREE.Matrix4());
  mesh.frustumCulled=false;
  return mesh;
}

export function parseDff(buffer,{animation=false,effect=false,showFrames=false}={}) {
  const reader=new Reader(buffer);
  const clumps=reader.chunks(0,buffer.byteLength).filter(x=>x.kind===CLUMP);
  if(!clumps.length) throw new Error('Plik nie zawiera modelu RenderWare DFF.');
  const result=new THREE.Group(), problems=[];
  result.modelFrames=new Map();
  let animated=null,framePreview=null;
  for(const clump of clumps) {
    const sections=reader.children(clump,[STRUCT,FRAMES,GEOMETRIES,ATOMIC,3]);
    const frames=readFrames(reader,sections.find(x=>x.kind===FRAMES),problems);
    for(const frame of frames)if(frame.name)result.modelFrames.set(frame.name,frame.world);
    const list=sections.find(x=>x.kind===GEOMETRIES);
    const geometrySections=list?reader.children(list,[STRUCT,GEOMETRY]):[];
    const records=geometrySections.filter(x=>x.kind===GEOMETRY);
    const geometries=records.map(section=>{
      try { return readGeometry(reader,section,effect,problems); }
      catch(error) { problems.push(error.message);return null; }
    });
    const root=new THREE.Group();
    let rig=null;
    if(animation&&!animated){
      try{rig=readRig(reader,frames,root);}
      catch(error){problems.push(error.message);}
    }
    let atomics=0;
    const atomicSections=sections.filter(x=>x.kind===ATOMIC);
    for(const atomic of atomicSections) {
      const children=reader.children(atomic,[STRUCT,GEOMETRY,3]);
      const structure=children.find(x=>x.kind===STRUCT);
      if(!structure||structure.end-structure.start<8){
        problems.push('Brak konfiguracji elementu RenderWare ATOMIC.');
        continue;
      }
      const frame=reader.i32(structure.start);
      const embedded=children.find(x=>x.kind===GEOMETRY);
      const index=reader.i32(structure.start+4);
      let data=geometries[index];
      if(embedded)try{data=readGeometry(reader,embedded,effect,problems);}
      catch(error){problems.push(error.message);}
      if(!data){
        problems.push('Brak odczytanej siatki dla elementu o indeksie '+index+'.');
        continue;
      }
      let skin=null;
      if(rig){
        try{skin=skinMesh(reader,embedded??records[index],data,rig);}
        catch(error){problems.push(error.message);}
      }
      const mesh=skin??new THREE.Mesh(data.geometry,data.materials);
      if(!skin&&rig?.nodes[frame]){
        rig.nodes[frame].add(mesh);
      }else if(!skin&&frames[frame]){
        mesh.matrix.copy(frames[frame].world);
        mesh.matrixAutoUpdate=false;
        root.add(mesh);
      }else{
        root.add(mesh);
      }
      atomics++;
    }
    if(!atomics) for(const data of geometries) if(data){root.add(new THREE.Mesh(data.geometry,data.materials));atomics++;}
    if(atomics){
      result.add(root);
      if(rig)animated=rig;
    }else if(showFrames&&!framePreview&&frames.length&&!records.length){
      const clumpInfo=sections.find(x=>x.kind===STRUCT);
      const geometryInfo=geometrySections.find(x=>x.kind===STRUCT);
      const empty=chunk=>chunk&&chunk.end-chunk.start>=4&&reader.u32(chunk.start)===0;
      if(empty(clumpInfo)&&empty(geometryInfo)&&!atomicSections.length){
        framePreview={root,rig,frames};
      }
    }
  }
  if(!result.children.length&&framePreview&&!problems.length){
    const {root,rig,frames}=framePreview;
    const nodes=rig?.nodes??frameNodes(frames,root);
    const bounds=new THREE.Box3();
    const point=new THREE.Vector3();
    for(const frame of frames)bounds.expandByPoint(point.setFromMatrixPosition(frame.world));
    const axes=new THREE.AxesHelper(Math.max(.04,bounds.getSize(point).length()*.055));
    axes.material.depthTest=false;
    axes.material.depthWrite=false;
    for(const node of nodes)node.add(new THREE.LineSegments(axes.geometry,axes.material));
    result.add(root);
    result.userData.referenceFrames=nodes.length;
    animated=rig;
  }
  if(!result.children.length) throw new Error(problems[0]??'Model nie zawiera geometrii do wyświetlenia.');
  result.userData.warnings=[...new Set(problems)];
  if(animated){
    result.animationRig=animated;
    result.updateMatrixWorld(true);
  }
  return result;
}

function bspLightMapName(reader,sectorParts) {
  const extension=sectorParts.find(part=>part.kind===3);
  if(!extension)return '';
  const lightMap=reader.children(extension).find(part=>part.kind===0x114);
  if(!lightMap||lightMap.end-lightMap.start<56||reader.u32(lightMap.start)!==0x114||
    reader.u32(lightMap.start+4)!==44)return '';
  return reader.text(lightMap.start+24,lightMap.start+56);
}

export function parseBsp(buffer) {
  const reader=new Reader(buffer);
  const world=reader.chunks(0,buffer.byteLength).find(x=>x.kind===11);
  if(!world)throw new Error('Plik nie zawiera świata RenderWare BSP.');
  const result=new THREE.Group();
  const parts=reader.children(world,[STRUCT,MATERIALS,9,10,3]);
  const structure=parts.find(x=>x.kind===STRUCT);
  if(!structure||structure.end-structure.start<40)throw new Error('Brak konfiguracji świata BSP.');
  const flags=reader.u32(structure.start+36);
  if(flags&0x01000000)throw new Error('Świat używa natywnej geometrii RenderWare.');
  const textureSets=(flags>>>16&255)||((flags&128)?2:(flags&4)?1:0);
  const materials=materialList(reader,parts.find(x=>x.kind===MATERIALS));
  function visit(sector,depth) {
    if(depth>100)throw new Error('Zbyt głęboka hierarchia sektorów BSP.');
    const children=reader.children(sector,[STRUCT,9,10,3]);
    if(sector.kind===10){
      for(const child of children)if(child.kind===9||child.kind===10)visit(child,depth+1);
      return;
    }
    const chunk=children.find(x=>x.kind===STRUCT);
    if(!chunk)return;
    let p=chunk.start;
    reader.need(p,44,chunk.end);
    const base=reader.u32(p),triangles=reader.u32(p+4),vertices=reader.u32(p+8);
    if(!triangles||!vertices)return;
    if(vertices>1_000_000||triangles>2_000_000)throw new Error('Nieprawidłowy rozmiar sektora BSP.');
    p+=44;
    const positions=floats(reader,p,vertices*3,chunk.end);
    p+=vertices*12;
    if(flags&16)p+=vertices*4;
    let colors;
    if(flags&8){
      reader.need(p,vertices*4,chunk.end);
      colors=new Float32Array(vertices*3);
      for(let i=0;i<vertices;i++)for(let c=0;c<3;c++)colors[i*3+c]=reader.view.getUint8(p+i*4+c)/255;
      p+=vertices*4;
    }
    let uv,uvLight;
    if(textureSets){
      uv=floats(reader,p,vertices*2,chunk.end);
      for(let i=1;i<uv.length;i+=2)uv[i]=1-uv[i];
      if(textureSets>=2){
        uvLight=floats(reader,p+vertices*8,vertices*2,chunk.end);
        for(let i=1;i<uvLight.length;i+=2)uvLight[i]=1-uvLight[i];
      }
      p+=vertices*8*textureSets;
    }
    reader.need(p,triangles*8,chunk.end);
    const perMaterial=new Map();
    for(let i=0;i<triangles;i++,p+=8){
      const a=reader.u16(p),b=reader.u16(p+2),c=reader.u16(p+4),mat=base+reader.u16(p+6);
      if(Math.max(a,b,c)>=vertices)throw new Error('Nieprawidłowy indeks wierzchołka BSP.');
      if(!perMaterial.has(mat))perMaterial.set(mat,[]);
      perMaterial.get(mat).push(a,b,c);
    }
    const geometry=new THREE.BufferGeometry();
    geometry.setAttribute('position',new THREE.BufferAttribute(positions,3));
    if(uv)geometry.setAttribute('uv',new THREE.BufferAttribute(uv,2));
    if(uvLight)geometry.setAttribute('uv1',new THREE.BufferAttribute(uvLight,2));
    if(colors)geometry.setAttribute('color',new THREE.BufferAttribute(colors,3));
    const corrected=uv&&colors?restoreBlackPrelight(colors,3,perMaterial,materials):null;
    const indices=new (vertices>65535?Uint32Array:Uint16Array)(triangles*3), sectorMaterials=[];
    let offset=0;
    for(const [index,list] of perMaterial){
      const d=materials[index];
      const material=new THREE.MeshStandardMaterial({color:d?.color??0xcbc8bc,side:THREE.DoubleSide,
        vertexColors:Boolean(colors),opacity:d?.opacity??1,transparent:(d?.opacity??1)<1,roughness:.8});
      material.userData.textureName=d?.name??'';
      if(corrected?.has(index))material.userData.blackPrelight=true;
      indices.set(list,offset);
      geometry.addGroup(offset,list.length,sectorMaterials.length);
      sectorMaterials.push(material);
      offset+=list.length;
    }
    geometry.setIndex(new THREE.BufferAttribute(indices,1));
    geometry.computeVertexNormals();
    const mesh=new THREE.Mesh(geometry,sectorMaterials);
    if(uvLight){
      // Some old sectors lack optional plugins, but their base mesh is usable.
      try{
        const name=bspLightMapName(reader,children);
        if(name)mesh.userData.lightMapName=name;
      }catch{}
    }
    result.add(mesh);
  }
  for(const sector of parts)if(sector.kind===9||sector.kind===10)visit(sector,0);
  if(!result.children.length)throw new Error('Świat BSP nie zawiera geometrii do wyświetlenia.');
  result.userData.warnings=[];
  return result;
}
