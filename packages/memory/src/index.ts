import type {Store,Log} from '@friday/runtime'
export class MemoryStore implements Store {
 private logs=new Map<string,Log>()
 failNext=false
 constructor(readonly time=()=>0){}
 read(key:string):Log{return structuredClone(this.logs.get(key)??{events:[],receipts:new Map(),outbox:null})}
 commit(key:string,next:Log){
 if(this.failNext){this.failNext=false;throw Error('COMMIT')}
 if((this.logs.get(key)?.events.length??0)!==next.events.length-1)throw Error('REVISION')
 this.logs.set(key,structuredClone(next))
 }
}
