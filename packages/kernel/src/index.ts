import type {State,Fact,Command} from '@friday/protocol'
export function canStart(used:number,limit:number){return used < limit}
export function initial():State{
 return {status:'queued',user:'',step:0,used:0,reserved:0,pending:null,output:'',history:[],
 manifest:{digest:'',versions:{},tools:[],skills:[]},limits:{steps:0,tokens:0,reserve:0,retries:0,context:0}}
}
export function evolve(state:State,fact:Fact):State{return {...state,...structuredClone(fact.changes)}}
function stop(reason:string):Fact{return {name:reason,changes:{status:'failed',output:reason,pending:null,reserved:0}}}
function request(s:State,changes:Partial<State>):Fact{
 const {limits,step}=s
 if(!canStart(step,limits.steps)||limits.reserve===0||s.used+limits.reserve>limits.tokens)return stop('budget_exhausted')
 return {name:'model_requested',changes:{...changes,status:'running',step:step+1,reserved:limits.reserve,
 pending:{id:'model-'+(step+1),kind:'model',started:false,attempt:1}}}
}
function requireState(valid:unknown):asserts valid{if(!valid)throw Error('INVALID_STATE')}
export function decide(s:State,c:Command):Fact{
 const p=s.pending
 if(['completed','failed'].includes(s.status)) throw Error('TERMINAL')
 switch(c.type){
 case 'start':{
 requireState(s.status==='queued')
 if(!c.user.trim())throw Error('INVALID_INPUT')
 if(!Object.values(c.limits).every(v=>Number.isSafeInteger(v)&&v>=0)) throw Error('INVALID_LIMIT')
 const changes={user:c.user,limits:c.limits,manifest:c.manifest}
 return request({...s,...changes},changes)
 }
 case 'claim':
 requireState(p&&!p.started)
 return {name:'started',changes:{pending:{...p,started:true}}}
 case 'error':
 case 'result':
 if(!p?.started||p.id!==c.id||p.attempt!==c.attempt)throw Error('STALE')
 if(c.type==='error')return p.attempt>s.limits.retries?stop(c.reason):{name:'retry',changes:{pending:{...p,attempt:p.attempt+1,started:false}}}
 if(!Number.isSafeInteger(c.usage)||c.usage<0||c.usage>s.reserved)return stop('invalid_usage')
 return {name:'completed',changes:{status:'completed',used:s.used+c.usage,reserved:0,pending:null,output:c.reply.text}}
 }
}
