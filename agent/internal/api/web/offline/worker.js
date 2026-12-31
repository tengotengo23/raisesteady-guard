import {Wllama} from './engine.js';
import {cards} from './catalog.js';
import {sha256} from './pack.js';
// wllama resolves the URL of its embedded WebAssembly worker using baseURI.
globalThis.document={baseURI:self.location.href};
const quiet=()=>{};
function similarity(vec,b64){
  const raw=atob(b64);
  if(raw.length!==vec.length) throw Error('index');
  let score=0,norm=0;
  for(let i=0;i<raw.length;i++){
    const x=(raw.charCodeAt(i)<<24)>>24;
    score+=x*vec[i];
    norm+=x*x;
  }
  if(!norm||!Number.isFinite(score))throw Error('index');
  return score/Math.sqrt(norm);
}
self.onmessage=async({data})=>{
  const model=new Wllama({'single-thread/wllama.wasm':'/offline/engine.wasm'},{
    suppressNativeLog:true,logger:{debug:quiet,log:quiet,warn:quiet,error:quiet}
  });
  try{
    const index=await (await fetch('./vectors.json',{credentials:'omit',redirect:'error'})).json();
    const prompts=cards.flatMap(c=>c[1]);
    if(index.sha256!==sha256||JSON.stringify(prompts)!==JSON.stringify(index.prompts)||
      index.rows.length!==prompts.length)throw Error('index');
    await model.loadModel([data.blob],{n_ctx:256,n_batch:256,n_threads:1,embeddings:true,seed:1});
    const vector=await model.createEmbedding(data.text,{skipBOS:true});
    if(vector.length!==1024)throw Error('dimensions');
    const scores=cards.map((item,i)=>Math.max(...item[1].map((_,j)=>similarity(vector,index.rows[i*3+j]))));
    await model.exit();
    self.postMessage(scores);
  }catch{
    self.postMessage(null);
  }
};
