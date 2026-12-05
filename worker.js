export class Lobby {
 constructor(ctx,env){this.ctx=ctx;this.env=env;}
 async fetch(request){
  if(request.headers.get("Upgrade")!=="websocket")return new Response("WebSocket endpoint",{status:426});
  const pair=new WebSocketPair(),client=pair[0],server=pair[1];
  this.ctx.acceptWebSocket(server);
  server.serializeAttachment({id:crypto.randomUUID(),code:null});
  return new Response(null,{status:101,webSocket:client});
 }
 async rooms(){return (await this.ctx.storage.get("rooms"))||{};}
 async save(rooms){await this.ctx.storage.put("rooms",rooms);}
 send(ws,data){try{ws.send(JSON.stringify(data));}catch{}}
 async broadcast(code,data){for(const ws of this.ctx.getWebSockets()){const a=ws.deserializeAttachment();if(a?.code===code)this.send(ws,data);}}
 publicRoom(room){return {owner:room.owner,status:room.status,mode:room.mode||"standard",players:room.players};}
 async webSocketMessage(ws,raw){
  let m;try{m=JSON.parse(raw);}catch{return this.send(ws,{type:"error",message:"不正なメッセージです。"});}
  const a=ws.deserializeAttachment(),id=a.id,rooms=await this.rooms();
  if(m.type==="create"){
   let code;for(let i=0;i<50;i++){const n=String(Math.floor(100000+Math.random()*900000));if(!rooms[n]){code=n;break;}}
   if(!code)return this.send(ws,{type:"error",message:"ルームを作成できません。"});
   rooms[code]={owner:id,status:"waiting",mode:"standard",players:{[id]:{name:String(m.name||"プレイヤー").slice(0,16),team:"red",ready:false,joinedAt:Date.now()}}};
   ws.serializeAttachment({id,code});await this.save(rooms);
   return this.send(ws,{type:"created",id,code,...this.publicRoom(rooms[code])});
  }
  if(m.type==="join"||m.type==="match"){
   let code=m.type==="join"?String(m.code||""):Object.keys(rooms).find(k=>rooms[k].status==="waiting"&&Object.keys(rooms[k].players).length<8&&!rooms[k].players[id]);
   if(!code&&m.type==="match"){
    for(let i=0;i<50;i++){const n=String(Math.floor(100000+Math.random()*900000));if(!rooms[n]){code=n;break;}}
    if(code)rooms[code]={owner:id,status:"waiting",mode:"standard",players:{}};
   }
   if(!code||!rooms[code])return this.send(ws,{type:"error",message:"ルームが見つかりません。"});
   const room=rooms[code],count=Object.keys(room.players).length;
   if(room.status!=="waiting"||count>=8)return this.send(ws,{type:"error",message:"ルームが満員か、参加できない状態です。"});
   const used=Object.values(room.players).map(p=>p.team);
   const team=used.filter(t=>t==="red").length<=used.filter(t=>t==="blue").length?"red":"blue";
   room.players[id]={name:String(m.name||"プレイヤー").slice(0,16),team,ready:false,joinedAt:Date.now()};
   if(Object.keys(room.players).length>=8)room.status="full";
   ws.serializeAttachment({id,code});await this.save(rooms);
   this.send(ws,{type:m.type==="match"?"matched":"joined",id,code,...this.publicRoom(room)});
   await this.broadcast(code,{type:"roster",...this.publicRoom(room)});return;
  }
  if(!a.code||!rooms[a.code]?.players[id])return;
  const room=rooms[a.code],player=room.players[id];
  if(m.type==="ready"){player.ready=!!m.ready;await this.save(rooms);await this.broadcast(a.code,{type:"roster",...this.publicRoom(room)});return;}
  if(m.type==="start"){\n   if(room.owner!==id)return this.send(ws,{type:"error",message:"試合を開始できるのはホストだけです。"});\n   if(Object.keys(room.players).length<2)return this.send(ws,{type:"error",message:"試合開始には2人以上必要です。"});\n   if(room.status!=="waiting"&&room.status!=="full")return this.send(ws,{type:"error",message:"このルームはすでに試合中です。"});\n   room.status="playing";for(const p of Object.values(room.players))p.ready=false;await this.save(rooms);await this.broadcast(a.code,{type:"started",...this.publicRoom(room)});return;\n  }\n  if(m.type==="team"&&room.owner===id&&room.status!=="playing"&&["red","blue"].includes(m.team)&&room.players[m.playerId]){
   room.players[m.playerId].team=m.team;await this.save(rooms);await this.broadcast(a.code,{type:"roster",...this.publicRoom(room)});return;
  }
  if(m.type==="mode"&&room.owner===id&&["standard","team-deathmatch","bomb"].includes(m.mode)){
   room.mode=m.mode;for(const p of Object.values(room.players))p.ready=false;
   await this.save(rooms);await this.broadcast(a.code,{type:"roster",...this.publicRoom(room)});return;
  }
  if(m.type==="signal"){
   if(!m.to)return;
   const target=this.ctx.getWebSockets().find(peer=>{const x=peer.deserializeAttachment();return x?.id===m.to&&x?.code===a.code;});
   if(target)this.send(target,{type:"signal",from:id,data:m.data});return;
  }
  if(m.type==="leave"){await this.remove(ws,id,a.code);this.send(ws,{type:"left"});}
 }
 async remove(ws,id,code){
  const rooms=await this.rooms();
  if(code&&rooms[code]?.players[id]){
   const room=rooms[code];delete room.players[id];const ids=Object.keys(room.players);
   if(!ids.length)delete rooms[code];
   else{
    if(room.owner===id){room.owner=ids[Math.floor(Math.random()*ids.length)];}
    if(room.status==="full")room.status="waiting";
   }
   await this.save(rooms);if(rooms[code])await this.broadcast(code,{type:"roster",...this.publicRoom(rooms[code]),hostChanged:true});
  }
  ws.serializeAttachment({id,code:null});
 }
 async webSocketClose(ws){const a=ws.deserializeAttachment();if(a)await this.remove(ws,a.id,a.code);}
 async webSocketError(ws){const a=ws.deserializeAttachment();if(a)await this.remove(ws,a.id,a.code);}
}
export default {async fetch(request,env){const url=new URL(request.url);if(url.pathname!=="/ws")return new Response("FPS P2P signaling server is running.");const id=env.LOBBY.idFromName("global-fps-lobby");return env.LOBBY.get(id).fetch(request);}};
