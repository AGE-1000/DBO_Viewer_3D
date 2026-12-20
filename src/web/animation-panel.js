import * as THREE from './three.module.min.js';
import {matchingAnimations,readHAnim} from './animation.js';
import {bindText,t} from './i18n.js';

const $=id=>document.getElementById(id);
export function createAnimationPanel(view,load,status){
  let model=null,mixer=null,action=null,clip=null,request=0,files=[];
  let uv=null,uvTime=0,uvOnly=false,imported=null,embedded=[];
  const list=$('animation-list'),time=$('animation-time'),play=$('animation-play');
  const loop=$('animation-loop');
  function display(){
    time.value=String(action?.time??0);
    $('animation-seconds').textContent=clip?(action.time.toFixed(2)+' / '+clip.duration.toFixed(2)+' s'):'';
    bindText(play,action&&!action.paused?'Pauza':'Odtwórz');
  }
  function stop(){
    ++request;
    mixer?.stopAllAction();
    if(model)mixer?.uncacheRoot(model);
    action=null;
    clip=null;
    mixer=null;
    model=null;
    uv=null;
    uvTime=0;
    imported=null;
    embedded=[];
    view?.onAnimation(null);
    play.disabled=true;
    time.disabled=true;
    display();
    $('animation-panel').hidden=true;
  }
  function configureLoop(){
    if(!action)return;
    action.setLoop(loop.checked?THREE.LoopRepeat:THREE.LoopOnce,Infinity);
    action.clampWhenFinished=true;
  }
  function playClip(next,textureOnly=false){
    if(clip)mixer.uncacheClip(clip);
    clip=next;
    uvOnly=textureOnly;
    uvTime=0;
    uv?.update(0,false);
    action=mixer.clipAction(clip).reset().play();
    action.timeScale=Number($('animation-speed').value);
    configureLoop();
    play.disabled=false;
    time.disabled=false;
    time.max=String(clip.duration);
    mixer.update(0);
    display();
    view.invalidate();
  }
  async function activate(name,read,file){
    if(!model?.animationRig)return;
    const job=++request;
    try{
      const data=await read();
      if(job!==request)return;
      const next=readHAnim(data,model.animationRig.bones,name);
      if(file)imported=file;
      playClip(next);
    }catch(error){if(job===request)status(()=>t('Animacja: {0}',t(error.message)));}
  }
  function show(object,item,entries,textureAnimation=null,animations=[]){
    if(!object.animationRig&&!textureAnimation&&!animations.length)return;
    model=object;
    embedded=animations;
    uv=textureAnimation;
    mixer=new THREE.AnimationMixer(object);
    files=object.animationRig?matchingAnimations(item,entries):[];
    const placeholder=new Option('','');
    bindText(placeholder,files.length?'Wybierz klip…':'Wczytaj plik ANM…');
    list.replaceChildren(placeholder);
    if(uv)list.add(new Option(uv.name,'uva'));
    for(const [index,file] of files.entries())list.add(new Option(file.name,String(index)));
    for(const [index,clip] of embedded.entries())list.add(new Option(clip.name,'clip-'+index));
    $('animation-open').disabled=!object.animationRig;
    $('animation-open').hidden=!object.animationRig;
    $('animation-panel').hidden=false;
    view.onAnimation(delta=>{
      if(!action||action.paused)return false;
      mixer.update(delta);
      if(uv){
        uvTime+=delta*action.timeScale;
        uv.update(uvOnly?action.time:uvTime,loop.checked);
      }
      display();
      return true;
    });
    if(uv){
      list.value='uva';
      playClip(new THREE.AnimationClip(uv.name,uv.duration,[]),true);
    }
    const modelName=item.path.toLowerCase().split('/').at(-1);
    const lottery=item.group==='npcs'&&/^n_get_[abc]1\.dff$/.test(modelName);
    const startClip=files.findIndex(file=>lottery?
      file.name.toLowerCase()===modelName.replace(/\.dff$/,'_run.anm'):
      item.group==='effects'&&file.path.toLowerCase()===item.path.replace(/\.dff$/i,'.anm').toLowerCase());
    if(startClip>=0){
      list.value=String(startClip);
      const file=files[startClip];
      void activate(file.name,()=>load(file));
    }
  }
  function ride(){
    const index=files.findIndex(file=>/(?:^|[_-])(?:ride|riding|vehicle|sit|sitting)(?:[_-]|\.anm$)/i.test(file.motion??file.name));
    if(index<0)return false;
    if(list.value!==String(index)){
      list.value=String(index);
      const file=files[index];
      void activate(file.name,()=>load(file));
    }
    return true;
  }
  list.addEventListener('change',()=>{
    if(list.value==='')return;
    if(list.value.startsWith('clip-')){
      ++request;
      playClip(embedded[Number(list.value.slice(5))]);
      return;
    }
    if(list.value==='uva'&&uv){
      ++request;
      playClip(new THREE.AnimationClip(uv.name,uv.duration,[]),true);
      return;
    }
    const file=files[Number(list.value)];
    if(file)void activate(file.name,()=>load(file));
  });
  $('animation-open').addEventListener('click',()=>$('animation-file').click());
  $('animation-file').addEventListener('change',event=>{
    const file=event.target.files[0];
    event.target.value='';
    if(!file)return;
    if(file.size>32<<20){status('Plik animacji jest zbyt duży.');return;}
    list.value='';
    void activate(file.name,()=>file.arrayBuffer(),file);
  });
  play.addEventListener('click',()=>{
    if(!action)return;
    if(action.paused&&action.time>=clip.duration){action.reset().play();uvTime=0;}
    else action.paused=!action.paused;
    display();
  });
  $('animation-loop').addEventListener('change',configureLoop);
  $('animation-speed').addEventListener('change',()=>{if(action)action.timeScale=Number($('animation-speed').value);});
  time.addEventListener('input',()=>{
    if(!action)return;
    action.paused=true;
    action.time=Math.min(.000001+clip.duration,Number(time.value));
    mixer.update(0);
    uvTime=action.time;
    uv?.update(uvTime,false);
    display();
    view.invalidate();
  });
  return {show,stop,ride,imported:()=>imported};
}
