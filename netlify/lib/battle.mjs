import { BATTLE_BUTTON, PREMIUM_BUTTON, keyboard, handleUpdate, TelegramRejection } from "./telegram.mjs";
import { profileScore, points, roleLabel, SCORE_FIELDS } from "./score.mjs";

const SELECT_REQUEST = 90621;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const validId = n => Number.isSafeInteger(n) && n > 0;
const same = (a,b) => String(a) === String(b);
const permittedRole = (id, owner, record) => owner && same(id, owner) ? "owner" : record?.premium ? "premium" : "normal";
const label = user => ([...String(user.first_name || "Участник")].slice(0,64).join("")).replace(/[\r\n]/g," ");
const buttons = (...rows) => ({ inline_keyboard: rows });
const cb = (text, action, id) => ({ text, callback_data: "b:" + action + ":" + id });
const row = (text, value) => ({ type: "paragraph", text: [{ type:"bold",text:text + ": " },value] });
const selection = {
  keyboard: [[{ text: "Выбрать соперника", request_users: { request_id: SELECT_REQUEST, user_is_bot: false, max_quantity: 1 } }], ...keyboard.keyboard],
  resize_keyboard: true,
  one_time_keyboard: true,
};
const rich = (title, paragraphs) => [
  { type:"heading", size:1, text:title },
  ...paragraphs.map(text => ({ type:"paragraph", text })),
];
const canPlain = e => e instanceof TelegramRejection && [400,404].includes(e.code);
async function sendRich(api, id, blocks, fallback, markup = keyboard) {
  const options = {chat_id:Number(id),reply_markup:markup,protect_content:true};
  try { await api("sendRichMessage",{...options, rich_message:{blocks,skip_entity_detection:true}}); }
  catch(e) { if (!canPlain(e)) throw e; await api("sendMessage",{...options,text:fallback}); }
}
async function ownScore(api,user,db,owner) {
  const [chat,photos,record] = await Promise.all([
    api("getChat",{chat_id:user.id}),
    api("getUserProfilePhotos",{user_id:user.id,limit:1}),
    db.user(user.id),
  ]);
  const score = profileScore(user,chat,photos,permittedRole(user.id,owner,record));
  if (!score.complete) throw new Error("Incomplete score");
  return score;
}
const sameParticipant = (battle,id) => battle && (same(battle.initiator,id) || same(battle.opponent,id));
const waitingMarkup = id => buttons(
  [cb("✅ Выполнено","done",id)],
  [{text:"Ссылка для соперника",url:"https://t.me/happenlinkbot?start=battle_"+id}],
  [cb("Отменить","cancel",id)],
);
async function waiting(api,battle) {
  const msg = "Попроси соперника написать боту любое сообщение, затем нажми «Выполнено». Можно отправить ему ссылку для батла. Профили сравниваются только после согласия обоих.";
  await sendRich(api,battle.initiator,rich("⚔️ Ожидаем соперника",[msg]),msg,waitingMarkup(battle.id));
}
async function offer(api,battle) {
  const msg = battle.initiator_label + " предлагает сравнить игровые баллы за параметры ваших аккаунтов. Если согласишься, оба увидите только разбивку баллов и итог — не аватарку, био или другие данные профиля.";
  await sendRich(api,battle.opponent,rich("⚔️ Приглашение в батл",[msg]),msg,buttons(
    [cb("✅ Принять","accept",battle.id), cb("Отклонить","cancel",battle.id)],
  ));
}
async function invite(api,db,battle) {
  if (battle.state === "invited") {
    await api("sendMessage",{chat_id:Number(battle.initiator),text:"Приглашение уже отправлено. Ждём подтверждения соперника.",reply_markup:keyboard});
    return;
  }
  const reserved = await db.invite(battle.id,battle.initiator);
  if (!reserved) return waiting(api,battle);
  try { await offer(api,reserved); }
  catch(e) {
    if (e instanceof TelegramRejection && [400,403,404].includes(e.code)) {
      await db.resetInvite(battle.id);
      return waiting(api,battle);
    }
    // An ambiguous network error may have delivered the invite; don't send a duplicate.
    await waiting(api,battle);
    return;
  }
  await api("sendMessage",{chat_id:Number(battle.initiator),text:"⚔️ Приглашение отправлено. Ждём согласия соперника.",reply_markup:keyboard});
}
export function resultContent(battle,viewer) {
  const isA=same(battle.initiator,viewer);
  const self=isA?battle.score_a:battle.score_b;
  const other=isA?battle.score_b:battle.score_a;
  const otherLabel=isA?battle.opponent_label:battle.initiator_label;
  const result=self.total===other.total?"Ничья":self.total>other.total?"Твой аккаунт набрал больше баллов":"У соперника больше баллов";
  const blocks=rich("🏆 Результаты батла",[result,"Ты: "+points(self.total)+" · "+otherLabel+": "+points(other.total)]);
  blocks.push({type:"table",is_bordered:true,is_compact:true,cells:[
    [{text:"Параметр",align:"left",valign:"top",is_header:true},{text:"Ты",align:"right",valign:"top",is_header:true},{text:"Соперник",align:"right",valign:"top",is_header:true}],
    ...SCORE_FIELDS.map(([id,title])=>[{text:title,align:"left",valign:"top"},{text:points(self.scores[id]),align:"right",valign:"top"},{text:points(other.scores[id]),align:"right",valign:"top"}]),
  ]}, {type:"footer",text:"Это сравнение полей профиля, не людей. Баллы не дают денежных наград."});
  const text=["🏆 Результаты батла",result,"Ты: "+points(self.total)+" · "+otherLabel+": "+points(other.total),
    ...SCORE_FIELDS.map(([id,title])=>title+": "+points(self.scores[id])+" / "+points(other.scores[id])),"Это сравнение полей профиля, не людей."].join("\n");
  return {blocks,text};
}
async function result(api,battle,viewer) {
  const {blocks,text}=resultContent(battle,viewer);
  await sendRich(api,viewer,blocks,text);
}
async function deliver(api,db,battle) {
  // Claim each send once; participants can recover the result with /battle_result.
  await Promise.allSettled([["a",battle.initiator],["b",battle.opponent]].map(async ([who,id])=>{
    if (await db.claimDelivery(battle.id,who)) await result(api,battle,id);
  }));
}
export async function processUpdate(update,api,{db,ownerId="",profileHandler=handleUpdate}={}) {
  const message=update?.message;
  const callback=update?.callback_query;
  const user=message?.from??callback?.from;
  const chat=message?.chat??callback?.message?.chat;
  if (!user||user.is_bot||!validId(user.id)||chat?.type!=="private"||chat.id!==user.id) return;
  const text=typeof message?.text==="string"?message.text.trim():"";
  const command=text.split(/\s+/)[0].split("@")[0];
  const say=(text,reply_markup=keyboard)=>api("sendMessage",{chat_id:user.id,text,reply_markup,protect_content:true});
  if (callback) await api("answerCallbackQuery",{callback_query_id:callback.id});
  if (!db) {
    if (callback||message?.users_shared||command.startsWith("/battle")||command.startsWith("/premium")||command==="/forget"||text===BATTLE_BUTTON||text===PREMIUM_BUTTON)
      return say("Система батлов временно недоступна. Попробуй позже.");
    return profileHandler(update,api,undefined,permittedRole(user.id,ownerId,null));
  }
  // Never store message contents, profile media, descriptions or contact lists.
  if (command==="/forget") {
    await db.forget(user.id);
    return say("Твой ID, статус и сохранённые батлы удалены. При новом обращении бот снова запомнит ID.");
  }
  await db.seen(user.id);
  const role=permittedRole(user.id,ownerId,await db.user(user.id));
  if (command==="/premium_add"||command==="/premium_remove") {
    if (role!=="owner") return say("Эта команда только для владельца.");
    const target=Number(text.split(/\s+/)[1]);
    if (!validId(target)||String(target)!==text.split(/\s+/)[1]||same(target,ownerId))
      return say("Укажи ID пользователя, который уже писал боту.");
    const ok=await db.premium(target,command==="/premium_add");
    return say(ok?"Статус обновлён.":"Пользователь ещё не обращался к боту.");
  }
  if (text===PREMIUM_BUTTON||command==="/status"||command==="/premium")
    return say("⭐ Твой статус: "+roleLabel(role)+"\nО Premium-статусе можно узнать у владельца: @nikkaxdd.");
  if (command==="/battle_off"||command==="/battle_on") {
    await db.invites(user.id,command==="/battle_on");
    return say(command==="/battle_on"?"Приглашения включены.":"Новые приглашения отключены. Включить: /battle_on.");
  }
  if (command==="/battle_result") {
    const battle=await db.latest(user.id);
    return battle?result(api,battle,user.id):say("Нет доступного завершённого батла.");
  }
  if (text===BATTLE_BUTTON||command==="/battle") {
    return say("Выбери человека. После подтверждения обоими бот покажет только игровые баллы аккаунтов. Приглашения можно отключить: /battle_off.",selection);
  }
  if (message?.users_shared) {
    const shared=message.users_shared;
    const opponent=shared.users?.length===1?shared.users[0].user_id:null;
    if (shared.request_id!==SELECT_REQUEST||!validId(opponent)||same(opponent,user.id)) return say("Выбери другого пользователя через кнопку «Батл».");
    const battle=await db.create(user.id,opponent,update.update_id);
    if(!battle) return say("Слишком много приглашений. Подожди минуту; не более трёх новых батлов в час.");
    if(battle.state!=="confirm") return say("Этот выбор уже обработан.");
    const msg="Разрешаешь отправить сопернику своё имя и, если он согласится, сравнить баллы параметров аккаунтов?";
    return sendRich(api,user.id,rich("⚔️ Подтверди батл",[msg]),msg,buttons([cb("Подтвердить","confirm",battle.id),cb("Отмена","cancel",battle.id)]));
  }
  const deep=command==="/start"?text.split(/\s+/)[1]:null;
  if(deep?.startsWith("battle_")){
    const id=deep.slice(7);
    if(!UUID.test(id))return say("Ссылка недействительна.");
    const b=await db.get(id);
    if(!b||!same(b.opponent,user.id)||!["waiting","invited"].includes(b.state))return say("Приглашение недоступно или истекло.");
    return offer(api,b);
  }
  if(callback){
    const parts=typeof callback.data==="string"?callback.data.split(":"):[];
    if(parts.length!==3||parts[0]!=="b"||!UUID.test(parts[2]))return;
    const [,action,id]=parts;
    const b=await db.get(id);
    if(!sameParticipant(b,user.id))return say("Приглашение недоступно или истекло.");
    if(action==="cancel"){
      const cancelled=await db.cancel(id,user.id);
      return say(cancelled?"Батл отменён. Баллы не будут переданы.":"Батл уже завершён или отменён.");
    }
    if(action==="confirm"&&same(b.initiator,user.id)&&b.state==="confirm"){
      let score;try{score=await ownScore(api,user,db,ownerId);}catch{return say("Не удалось получить все параметры. Повтори подтверждение позже.");}
      const confirmed=await db.confirm(id,user.id,score,label(user));
      if(confirmed)return invite(api,db,confirmed);
      return say("Этот батл уже обработан.");
    }
    if(action==="done"&&same(b.initiator,user.id)&&["waiting","invited"].includes(b.state))return invite(api,db,b);
    if(action==="accept"&&same(b.opponent,user.id)&&["waiting","invited"].includes(b.state)){
      let score;try{score=await ownScore(api,user,db,ownerId);}catch{return say("Не удалось получить все параметры. Повтори подтверждение позже.");}
      const completed=await db.complete(id,user.id,score,label(user));
      if(completed)return deliver(api,db,completed);
      return say("Этот батл уже обработан.");
    }
    if(b.state==="completed")return result(api,b,user.id);
    return say("Кнопка недействительна для этого этапа батла.");
  }
  return profileHandler(update,api,undefined,role);
}
