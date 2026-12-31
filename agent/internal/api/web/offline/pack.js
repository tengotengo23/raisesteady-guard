// Store only the verified bytes. Don't retain the filename, path or questions.
export const filename='Qwen3-Embedding-0.6B-Q4_K_M.gguf';
export const size=396474656;
export const sha256='52280f27475f3a015d31697378de88077b67e55e8c3f19c5fad2c341806af3c5';
// SHA-256 over concatenated SHA-256 digests of successive 8 MiB blocks.
// Avoid two full-size WebCrypto buffers on small machines.
const root='57f5e4469397b1b3bb5eaa4ee947db85ed0c635191b7cd97b7ae4aa5c23e1cb4';
const digest=async bytes=>new Uint8Array(await crypto.subtle.digest('SHA-256',bytes));
export async function validate(file,progress=()=>{}) {
  if(!(file instanceof Blob)||file.size!==size) throw Error('invalid');
  const step=8*1024*1024, hashes=new Uint8Array(Math.ceil(size/step)*32);
  for(let i=0;i<size;i+=step){
    hashes.set(await digest(await file.slice(i,i+step).arrayBuffer()),i/step*32);
    progress(Math.min(size,i+step)/size);
  }
  const hex=Array.from(await digest(hashes),v=>v.toString(16).padStart(2,'0')).join('');
  if(hex!==root)throw Error('invalid');
  return file;
}

export function exclusive(fn){
  if(!navigator.locks||!crypto.subtle||!globalThis.indexedDB||!globalThis.Worker||!globalThis.WebAssembly)throw Error('storage');
  return navigator.locks.request('guard-science',{ifAvailable:true},lock=>{
    if(!lock)throw Error('busy');
    return fn();
  });
}

function transaction(action){
  return new Promise((resolve,reject)=>{
    const req=indexedDB.open('guard-science',1);
    req.onupgradeneeded=()=>req.result.createObjectStore('pack');
    req.onerror=()=>reject(Error('storage'));
    req.onsuccess=()=>{
      const db=req.result;
      try{
        const tx=db.transaction('pack',action!==null?'readwrite':'readonly');
        const store=tx.objectStore('pack');
        const op=action===null?store.get('model'):action===false?store.delete('model'):store.put(action,'model');
        tx.oncomplete=()=>resolve(op.result);
        tx.onabort=()=>reject(Error('storage'));
      }catch{reject(Error('storage'))}finally{db.close()}
    };
  });
}
export const read=()=>transaction(null);
export const remove=()=>transaction(false);
export async function install(file,progress){
  const blob=await validate(file,progress);
  await transaction(blob.slice(0,size,'application/octet-stream'));
}
