import * as THREE from './three.module.min.js';

const offsets=[[1,0],[-1,0],[0,1],[0,-1]];
const floorSlope=.65;

export function makeMeshNavigation(roots,referenceY=0,solid=placement=>!placement?.technical) {
  const bounds=new THREE.Box3();
  for(const root of roots){
    root.updateWorldMatrix(true,true);
    bounds.expandByObject(root);
  }
  const size=bounds.getSize(new THREE.Vector3());
  const cellSize=Math.max(4,size.x/80,size.z/80);
  const width=1+Math.ceil(size.x/cellSize);
  const cells=new Map(),wide=[],floors=[];
  const cellX=x=>Math.floor((x-bounds.min.x)/cellSize);
  const cellZ=z=>Math.floor((z-bounds.min.z)/cellSize);
  const depth=1+Math.ceil(size.z/cellSize);
  const a=new THREE.Vector3(),b=new THREE.Vector3(),c=new THREE.Vector3(),edgeA=new THREE.Vector3(),edgeB=new THREE.Vector3();
  const normal=new THREE.Vector3();

  const identity=new THREE.Matrix4(),instanceMatrix=new THREE.Matrix4();
  function addGeometry(geometry,matrix){
    const local=geometry.attributes.position,index=geometry.index?.array;
    if(!local)return;
    let position=local;
    if(!matrix.equals(identity)){
      position=new THREE.BufferAttribute(new Float32Array(local.count*3),3);
      for(let i=0;i<local.count;i++){
        a.fromBufferAttribute(local,i).applyMatrix4(matrix);
        position.setXYZ(i,a.x,a.y,a.z);
      }
    }
    for(let i=0;i+2<(index?.length??position.count);i+=3){
      const ia=index?index[i]:i,ib=index?index[i+1]:i+1,ic=index?index[i+2]:i+2;
      a.fromBufferAttribute(position,ia);
      b.fromBufferAttribute(position,ib);
      c.fromBufferAttribute(position,ic);
      normal.crossVectors(edgeA.subVectors(b,a),edgeB.subVectors(c,a));
      const area=normal.length();
      if(!Number.isFinite(area)||area<1e-6)continue;
      const walkable=normal.y>=area*floorSlope;
      const face={position,a:ia,b:ib,c:ic,walkable};
      if(walkable)floors.push(face);
      const left=cellX(Math.min(a.x,b.x,c.x)),right=cellX(Math.max(a.x,b.x,c.x));
      const front=cellZ(Math.min(a.z,b.z,c.z)),back=cellZ(Math.max(a.z,b.z,c.z));
      if((right-left+1)*(back-front+1)>128){
        wide.push(face);
        continue;
      }
      for(let z=front;z<=back;z++)for(let x=left;x<=right;x++){
        const key=z*width+x;
        if(!cells.has(key))cells.set(key,[]);
        cells.get(key).push(face);
      }
    }
  }
  for(const root of roots)root.traverseVisible(mesh=>{
    if(!mesh.isMesh||mesh.isSkinnedMesh)return;
    if(!mesh.isInstancedMesh){
      let owner=mesh;
      while(owner!==root&&!owner.userData.placement)owner=owner.parent;
      if(solid(owner.userData.placement))addGeometry(mesh.geometry,mesh.matrixWorld);
      return;
    }
    for(let i=0;i<mesh.count;i++){
      if(!solid(mesh.userData.instances?.[i]))continue;
      mesh.getMatrixAt(i,instanceMatrix);
      instanceMatrix.premultiply(mesh.matrixWorld);
      addGeometry(mesh.geometry,instanceMatrix);
    }
  });

  const hit=new THREE.Vector3(),direction=new THREE.Vector3();
  const ray=new THREE.Ray();
  function intersect(face){
    a.fromBufferAttribute(face.position,face.a);
    b.fromBufferAttribute(face.position,face.b);
    c.fromBufferAttribute(face.position,face.c);
    return ray.intersectTriangle(a,b,c,false,hit);
  }
  function ground(x,z,y,rise=.15) {
    const ix=cellX(x),iz=cellZ(z);
    if(ix<0||iz<0||ix>=width||iz>=depth)return null;
    ray.origin.set(x,Math.min(bounds.max.y+1,y+rise),z);
    ray.direction.set(0,-1,0);
    let height=-Infinity;
    for(const faces of [cells.get(iz*width+ix)??[],wide]){
      for(const face of faces)if(face.walkable&&intersect(face)&&hit.y>height)height=hit.y;
    }
    return height===-Infinity?null:{height,waterDepth:0};
  }
  function trace(from,to,wallsOnly=false){
    const length=direction.subVectors(to,from).length();
    if(length<1e-6)return null;
    ray.origin.copy(from);
    ray.direction.copy(direction).multiplyScalar(1/length);
    const checked=new Set();
    let closest=length;
    function check(faces){
      for(const face of faces){
        if(checked.has(face)||wallsOnly&&face.walkable)continue;
        checked.add(face);
        if(!intersect(face))continue;
        const distance=hit.distanceTo(from);
        if(distance>.005&&distance<closest)closest=distance;
      }
    }
    check(wide);
    const left=Math.max(0,cellX(Math.min(from.x,to.x))),right=Math.min(width-1,cellX(Math.max(from.x,to.x)));
    const front=Math.max(0,cellZ(Math.min(from.z,to.z))),back=Math.min(depth-1,cellZ(Math.max(from.z,to.z)));
    for(let z=front;z<=back;z++)for(let x=left;x<=right;x++)check(cells.get(z*width+x)??[]);
    return closest<length?closest:null;
  }
  function spawn(preferred) {
    const target=preferred??bounds.getCenter(new THREE.Vector3());
    const feet=new THREE.Vector3(),head=new THREE.Vector3();
    let point=null,best=Infinity;
    function consider(x,z,y){
      const score=Math.hypot(x-target.x,z-target.z)+(preferred?2:1)*Math.abs(y-(preferred?.y??referenceY));
      if(score>=best)return;
      if(!offsets.every(([dx,dz])=>{
        const sample=ground(x+dx,z+dz,y,.75);
        return sample&&Math.abs(sample.height-y)<=.75;
      }))return;
      feet.set(x,y+.12,z);
      head.set(x,y+1.85,z);
      if(trace(feet,head)!==null)return;
      point=new THREE.Vector3(x,y,z);
      best=score;
    }
    const nearby=ground(target.x,target.z,preferred?.y??referenceY,preferred ? .9 : 2);
    if(nearby)consider(target.x,target.z,nearby.height);
    if(best===0)return point;
    for(const face of floors){
      a.fromBufferAttribute(face.position,face.a);
      b.fromBufferAttribute(face.position,face.b);
      c.fromBufferAttribute(face.position,face.c);
      consider((a.x+b.x+c.x)/3,(a.z+b.z+c.z)/3,(a.y+b.y+c.y)/3);
    }
    return point;
  }
  return {ground,trace,spawn};
}

export function makeTerrainNavigation(config,objectsAt,terrainGround){
  const {halfSize,fieldSize,fieldsAcross}=config;
  const cell=value=>Math.max(0,Math.min(fieldsAcross-1,Math.floor((value+halfSize)/fieldSize)));
  const walkable=placement=>!placement?.technical&&!/(?:^|[_/.-])(?:grass|reed|flower|leaf|waterfall|spray|effect)\d*(?=[_/.-])/i.test(placement?.model.path??'');
  function* nearby(x,z,tx=x,tz=z){
    // Include neighbouring fields for meshes that overlap a field boundary.
    const margin=config.tileSize;
    const left=cell(Math.min(x,tx)-margin),right=cell(Math.max(x,tx)+margin);
    const front=cell(Math.min(z,tz)-margin),back=cell(Math.max(z,tz)+margin);
    for(let row=front;row<=back;row++)for(let col=left;col<=right;col++){
      const root=objectsAt(row*fieldsAcross+col);
      if(!root?.visible||!root.children.length)continue;
      root.walkNavigation??=makeMeshNavigation([root],0,walkable);
      yield root.walkNavigation;
    }
  }
  function ground(x,z,y,rise){
    const terrain=terrainGround(x,z);
    let result=terrain;
    for(const navigation of nearby(x,z)){
      const surface=navigation.ground(x,z,y,rise);
      if(surface&&(!result||surface.height>result.height)){
        if(terrain?.waterDepth)surface.waterDepth=Math.max(0,terrain.height+terrain.waterDepth-surface.height);
        result=surface;
      }
    }
    return result;
  }
  function trace(from,to,wallsOnly){
    let closest=null;
    for(const navigation of nearby(from.x,from.z,to.x,to.z)){
      const hit=navigation.trace(from,to,wallsOnly);
      if(hit!=null&&(closest==null||hit<closest))closest=hit;
    }
    return closest;
  }
  return {ground,trace};
}
