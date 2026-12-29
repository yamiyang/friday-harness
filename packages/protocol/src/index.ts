export interface Scope {tenant:string; workspace:string; principal:string; session:string; run:string}
export function scopeKey(s:Scope) {
 const parts=[s.tenant,s.workspace,s.principal,s.session,s.run]
 if(!parts.every(x=>typeof x==='string' && x.trim().length>0))throw Error('INVALID_SCOPE')
 return JSON.stringify(parts)
}
export type Limits={steps:number;tokens:number;reserve:number;retries:number;context:number}
export type Tool={name:string; fields:string[]; write:boolean; approval:boolean}
export type Skill={name:string;description:string}
export type Manifest={digest:string;versions:Record<string,string>;tools:Tool[];skills:Skill[]}
export type Action={name:string;args:Record<string,string>}
export type Reply={kind:'text';text:string}
export type Effect={kind:'model';id:string;attempt:number;started:boolean}
export type Command=
 |{type:'start'; user:string;manifest:Manifest;limits:Limits}
 |{type:'error';id:string;attempt:number;reason:string}
 |{type:'claim'}
 |{type:'result';id:string;attempt:number;reply:Reply;usage:number}
export type Status='queued'|'running'|'completed'|'failed'
export type History={action:Action;result:string}
export interface State {
 status:Status;user:string;limits:Limits;manifest:Manifest;step:number;used:number;reserved:number;
 pending:Effect|null;output:string;history:History[]
}
export interface Fact {name:string;changes:Partial<State>}
export interface RunEvent {version:1;scope:Scope;seq:number;id:string;cause:string;time:number;fact:Fact}
export interface ModelInput {id:string;user:string;tools:string[];history:History[];prompt:string;maxOutput:number}
export type Response={reply:Reply;usage:number}|{error:'timeout'|'rate_limit'|'interrupted'}
