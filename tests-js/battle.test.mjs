import test from "node:test";
import assert from "node:assert/strict";
import { profileScore } from "../netlify/lib/score.mjs";
import { processUpdate, resultContent } from "../netlify/lib/battle.mjs";
import { randomUUID } from "node:crypto";
const a={id:111111111,first_name:"А",last_name:"Б",username:"abcde",is_premium:true};
const b={id:2222222222,first_name:"В",username:"longer_username"};
const msg=(u,text,extra={})=>({update_id:Math.floor(Math.random()*1e8),message:{from:u,chat:{type:"private",id:u.id},text,...extra}});
const callback=(u,action,id)=>({update_id:Math.floor(Math.random()*1e8),callback_query:{id:"c1",from:u,message:{chat:{type:"private",id:u.id}},data:"b:"+action+":"+id}});
const photo={total_count:11,photos:[[{file_id:"p"}]]};
function mock() {
 const records=new Map(), battles=new Map(), calls=[];
 const db={
  seen:async id=>{if(!records.has(id))records.set(id,{premium:false,invites:true})},
  user:async id=>records.get(Number(id)),
  invites:async(id,v)=>{records.get(id).invites=v},
  premium:async(id,v)=>{if(!records.has(id))return false;records.get(id).premium=v;return true},
  forget:async id=>{records.delete(id);for(const [key,r] of battles)if(r.initiator===id||r.opponent===id)battles.delete(key)},
  create:async(initiator,opponent)=>{const r={id:randomUUID(),initiator,opponent,state:"confirm"};battles.set(r.id,r);return r},
  get:async id=>battles.get(id),
  confirm:async(id,initiator,score,label)=>{const r=battles.get(id);if(r.state!=="confirm"||r.initiator!==initiator)return null;Object.assign(r,{state:"waiting",score_a:score,initiator_label:label});return r},
  invite:async(id,initiator)=>{const r=battles.get(id);if(r.initiator!==Number(initiator)||r.state!=="waiting"||!records.get(r.opponent)?.invites)return null;r.state="invited";return r},
  resetInvite:async id=>{battles.get(id).state="waiting"},
  complete:async(id,opponent,score,label)=>{const r=battles.get(id);if(r.opponent!==opponent||!["waiting","invited"].includes(r.state))return null;Object.assign(r,{state:"completed",score_b:score,opponent_label:label});return r},
  cancel:async(id,user)=>{const r=battles.get(id);if(![r.initiator,r.opponent].includes(user))return null;r.state="cancelled";return r},
  latest:async id=>[...battles.values()].find(r=>r.state==="completed"&&[r.initiator,r.opponent].includes(id)),
  claimDelivery:async(id,who)=>{const r=battles.get(id);if(r["delivered_"+who])return null;r["delivered_"+who]=true;return r},
 };
 const api=async(method,payload)=>{calls.push({method,payload});if(method==="getChat")return {bio:"test"};if(method==="getUserProfilePhotos")return photo;return {}};
 const run=update=>processUpdate(update,api,{db,ownerId:String(a.id),profileHandler:async()=>{}});
 return {db,records,battles,calls,run};
}
test("scoring bounds and absences",()=>{
 const s=profileScore(a,{bio:"x"},photo,"owner");
 assert.equal(s.scores.avatar,20);assert.equal(s.scores.username,20);assert.equal(s.scores.status,50);
 assert.equal(s.scores.photos,30);assert.equal(s.scores.bio,10);
 const low=profileScore({...b,username:"x".repeat(32)},{bio:"x".repeat(140)},{total_count:0},"normal");
 assert.equal(low.scores.username,1);assert.equal(low.scores.bio,5);assert.equal(low.scores.id,1);
 assert.equal(low.scores.avatar,-20);assert.equal(low.scores.photos,-10);assert.equal(low.scores.premium,-20);
 assert.equal(profileScore({...b,username:undefined},{},{total_count:0}).scores.username,-1);
 assert.equal(profileScore(b,null,null).complete,false);
});
test("user picker then consent, known opponent, reciprocal results",async()=>{
 const {run,calls,battles}=mock();
 await run(msg(a,"/battle"));
 assert.equal(calls.at(-1).payload.reply_markup.keyboard[0][0].request_users.max_quantity,1);
 await run(msg(b,"hello"));
 await run(msg(a,"",{users_shared:{request_id:90621,users:[{user_id:b.id}]}}));
 const id=[...battles.keys()][0];
 assert.equal(calls.at(-1).payload.chat_id,a.id);
 assert.equal(calls.filter(c=>c.method==="getChat").length,0);
 await run(callback(a,"confirm",id));
 assert.equal(battles.get(id).state,"invited");
 assert.equal(calls.find(c=>c.method==="sendRichMessage"&&c.payload.chat_id===b.id).payload.rich_message.blocks[0].text,"⚔️ Приглашение в батл");
 const before=calls.length;
 await run(callback(b,"accept",id));
 assert.equal(battles.get(id).state,"completed");
 const sent=calls.slice(before).filter(c=>c.method==="sendRichMessage");
 assert.deepEqual(sent.map(c=>c.payload.chat_id).sort(),[a.id,b.id].sort());
 assert.ok(sent.every(c=>!JSON.stringify(c.payload).includes("file_id")));
 assert.equal(calls.filter(c=>c.method==="getChat"&&c.payload.chat_id===b.id).length,1);
 assert.match(resultContent(battles.get(id),b.id).text,/У соперника больше баллов/);
});
test("unknown opponent waits; wrong actor cannot accept or inspect",async()=>{
 const {run,calls,battles}=mock();
 await run(msg(a,"",{users_shared:{request_id:90621,users:[{user_id:b.id}]}}));
 const id=[...battles.keys()][0];
 await run(callback(a,"confirm",id));
 assert.equal(battles.get(id).state,"waiting");
 assert.equal(calls.at(-1).payload.reply_markup.inline_keyboard[0][0].text,"✅ Выполнено");
 const stranger={id:333,first_name:"X"};
 await run(callback(stranger,"accept",id));
 assert.equal(battles.get(id).state,"waiting");
 await run(msg(b,"hello"));
 await run(callback(a,"done",id));
 assert.equal(battles.get(id).state,"invited");
 await run(callback(b,"cancel",id));
 assert.equal(battles.get(id).state,"cancelled");
});
test("premium administration restricted to configured owner; opt-out and deletion",async()=>{
 const {run,records,battles}=mock();
 await run(msg(b,"/start"));
 await run(msg(b,"/premium_add "+b.id));
 assert.equal(records.get(b.id).premium,false);
 await run(msg(a,"/premium_add "+b.id));
 assert.equal(records.get(b.id).premium,true);
 await run(msg(b,"/battle_off"));
 assert.equal(records.get(b.id).invites,false);
 await run(msg(a,"",{users_shared:{request_id:90621,users:[{user_id:b.id}]}}));
 const id=[...battles.keys()][0];
 await run(callback(a,"confirm",id));
 assert.equal(battles.get(id).state,"waiting");
 await run(msg(b,"/forget"));
 assert.equal(records.has(b.id),false);
 assert.equal(battles.has(id),false);
});
