export function resourceCache({limit,bytes,dispose,measure}){
  const entries=new Map();
  let total=0,closed=false;
  function remove(key,entry){
    if(entries.get(key)!==entry)return;
    entries.delete(key);
    total-=entry.size;
    if(entry.value)dispose(entry.value);
  }
  function prune(){
    if(!closed&&entries.size<=limit&&total<=bytes)return;
    for(const [key,entry] of entries){
      if(entry.ready&&!entry.users)remove(key,entry);
      if(!closed&&entries.size<=limit&&total<=bytes)break;
    }
  }
  async function acquire(key,load){
    if(closed)return null;
    let entry=entries.get(key);
    if(!entry){
      entry={users:0,ready:false,size:0,value:null};
      entry.result=Promise.resolve().then(load).then(value=>{
        entry.value=value;
        entry.size=value?measure(value):0;
        entry.ready=true;
        total+=entry.size;
        prune();
        return value;
      }).catch(error=>{
        entries.delete(key);
        throw error;
      });
    }else entries.delete(key);
    entries.set(key,entry);
    entry.users++;
    let returned=false;
    const drop=()=>{
      if(returned)return;
      returned=true;
      entry.users--;
      prune();
    };
    try{
      const value=await entry.result;
      if(closed||!value){drop();return null;}
      return {value,drop};
    }catch(error){drop();throw error;}
  }
  return {acquire,close(){closed=true;prune();}};
}
