const rdfHeader=1;
const layouts={npcs:{table:'table_npc_data.rdf',stride:500},mobs:{table:'table_mob_data.rdf',stride:584}};

function table(buffer,stride){
  const view=new DataView(buffer);
  if(!view.byteLength||view.getUint8(0)!==rdfHeader||(view.byteLength-1)%stride){
    throw new Error('Nieobsługiwany układ tabeli RDF.');
  }
  return view;
}
function nameAt(view,offset,length,wide=false){
  let name='';
  const unit=wide?2:1;
  for(let i=0;i<length;i++){
    const char=wide?view.getUint16(offset+i*unit,true):view.getUint8(offset+i);
    if(!char)break;
    if(char<32||char>126)return '';
    name+=String.fromCharCode(char);
  }
  return name;
}

export function worldSpawnNames(world,buffer){
  const fallback=Object.fromEntries(Object.keys(layouts).map(group=>[group,
    'spawn_'+(group==='npcs'?'npc':'mob')+'_'+world.replace(/^dbo_/,'')+'.rdf']));
  if(!buffer)return fallback;
  const view=table(buffer,1108);
  for(let i=1;i<view.byteLength;i+=1108){
    if(nameAt(view,i+4,33).toLowerCase()!==world)continue;
    return {mobs:nameAt(view,i+124,65,true).toLowerCase()+'.rdf',
      npcs:nameAt(view,i+254,65,true).toLowerCase()+'.rdf'};
  }
  return fallback;
}

export function readActors(group,buffer){
  const {stride}=layouts[group];
  const view=table(buffer,stride),models=new Map();
  for(let i=1;i<view.byteLength;i+=stride){
    const id=view.getUint32(i,true);
    const model=nameAt(view,i+150,40);
    if(id&&/^[a-z0-9_.-]+$/i.test(model))models.set(id,model);
  }
  if(view.byteLength>1&&!models.size)throw new Error('Nie rozpoznano kodów modeli w tabeli postaci.');
  return models;
}

export function readSpawns(group,buffer,actors){
  const stride=84,view=table(buffer,stride),result=[];
  let missing=0;
  for(let i=1;i<view.byteLength;i+=stride){
    const id=view.getUint32(i,true),actor=view.getUint32(i+4,true);
    const model=actors.get(actor);
    if(!model){missing++;continue;}
    const position=[8,12,16].map(offset=>view.getFloat32(i+offset,true));
    const dx=view.getFloat32(i+20,true),dz=view.getFloat32(i+28,true);
    if(![...position,dx,dz].every(Number.isFinite)||position.some(value=>Math.abs(value)>1e6))continue;
    result.push({group,id,actor,model,position,yaw:Math.atan2(dx,dz)*180/Math.PI});
  }
  return {rows:result,missing};
}

export async function collectRdfSpawns(world,available,read){
  const worldTable=available.get('table_world_data.rdf');
  let names=worldSpawnNames(world);
  if(worldTable){
    try{names=worldSpawnNames(world,await read(worldTable));}
    catch(error){console.info('Tabela świata:',error.message);}
  }
  const collected=await Promise.all(Object.entries(layouts).map(async ([group,{table}])=>{
    const spawn=available.get(names[group]),actors=available.get(table);
    if(!spawn||!actors)return null;
    const [positions,models]=await Promise.all([read(spawn),read(actors)]);
    return readSpawns(group,positions,readActors(group,models));
  }));
  return collected.filter(Boolean);
}
