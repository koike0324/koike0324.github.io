import { SIGNALING_SERVER_URL, ICE_SERVERS } from "./online-config.js";
const $ = id => document.getElementById(id);
const panel=$("online-panel"),statusEl=$("online-status"),codeEl=$("online-room-code"),codeInput=$("online-code-input");
const peers=new Map(),remoteStates=new Map(),candidateQueue=new Map(),pingValues=new Map(),qualityByPlayer=new Map();
let socket=null,myId=null,roomCode=null,roomPlayers={},roomOwner=null,roomMode="standard",roomStatus="waiting",matchActive=false;
const playerName=()=>{let n=localStorage.getItem("fpsPlayerName");if(!n){n="Player-"+Math.floor(1000+Math.random()*9000);localStorage.setItem("fpsPlayerName",n);}return n;};
function status(s){if(statusEl)statusEl.textContent=s;}
function send(m){if(socket?.readyState!==WebSocket.OPEN)throw Error("管理サーバーに接続されていません。");socket.send(JSON.stringify(m));}
function drawRemote(){window.FPSGameBridge?.setRemotePlayers?.([...remoteStates.values()]);}
function makeLobbyUI(){
 if(!$("online-lobby-details")){
  const wrap=document.createElement("section");wrap.id="online-lobby-details";
  wrap.innerHTML='<h3>ロビー</h3><p id="online-host-label"></p><label>試合モード <select id="online-mode"><option value="standard">通常戦闘</option><option value="team-deathmatch">チームデスマッチ</option><option value="bomb">爆弾設置・解除</option></select></label><p id="online-team-note"></p><div id="online-player-list" aria-live="polite"></div><button id="online-ready" type="button" disabled>準備完了</button><button id="online-start-match" type="button" disabled>試合開始（ホスト）</button><button id="online-leave" type="button">退出</button>';
  panel.append(wrap);
  $("online-ready").addEventListener("click",()=>{const p=roomPlayers[myId];if(p)send({type:"ready",ready:!p.ready});});
  $("online-start-match").addEventListener("click",()=>{if(myId!==roomOwner)return;if(Object.keys(roomPlayers).length<2)return status("試合開始には2人以上必要です。");send({type:"start"});});
  $("online-mode").addEventListener("change",e=>{if(myId===roomOwner)send({type:"mode",mode:e.target.value});});
  $("online-leave").addEventListener("click",()=>{if(roomCode&&confirm("退出しますか？"))send({type:"leave"});});
 }
 if(!$("online-match-network")){
  const hud=document.createElement("div");hud.id="online-match-network";
  hud.style.cssText="position:fixed;top:8px;left:50%;transform:translateX(-50%);z-index:10000;background:rgba(0,0,0,.68);color:white;padding:5px 9px;border-radius:6px;font:12px/1.4 sans-serif;display:none;max-width:96vw;pointer-events:none";
  document.body.append(hud);
 }
}
function quality(ms){return ms<50?"良好":ms<100?"普通":"不安定";}
function renderLobby(){
 makeLobbyUI();const list=$("online-player-list");list.replaceChildren();
 for(const [id,p] of Object.entries(roomPlayers)){
  const row=document.createElement("div");row.className="online-player-row";
  const avg=id===myId?(pingValues.size?[...pingValues.values()].reduce((a,b)=>a+b,0)/pingValues.size:null):qualityByPlayer.get(id);
  const q=avg==null?"測定中":quality(avg);
  const label=document.createElement("span");label.textContent=(p.name||"プレイヤー")+" / "+(p.team==="red"?"赤チーム":"青チーム")+" / "+(p.ready?"準備完了":"準備中")+" / "+q+(avg==null?"":" ("+Math.round(avg)+"ms)");
  row.append(label);
  if(myId===roomOwner&&roomPlayers[myId]&&id!=="" ){const b=document.createElement("button");b.type="button";b.textContent=(p.team==="red"?"青チームに変更":"赤チームに変更");b.disabled=roomStatus!=="waiting"&&roomStatus!=="full";b.addEventListener("click",()=>send({type:"team",playerId:id,team:p.team==="red"?"blue":"red"}));row.append(b);}
  list.append(row);
 }
 $("online-host-label").textContent=roomOwner===myId?"あなたがホスト":"ホスト："+(roomPlayers[roomOwner]?.name||"未定");
 $("online-ready").textContent=roomPlayers[myId]?.ready?"準備を取り消す":"準備完了";
 $("online-ready").disabled=!myId;
 $("online-mode").value=roomMode;$("online-mode").disabled=roomOwner!==myId||roomStatus==="playing";
 $("online-start-match").hidden=roomOwner!==myId;$("online-start-match").disabled=roomOwner!==myId||Object.keys(roomPlayers).length<2||roomStatus==="playing";$("online-start-match").textContent=roomStatus==="playing"?"試合中":"試合開始（ホスト）";
 $("online-team-note").textContent=roomOwner===myId?"チーム分けと試合モードを変更できます":"チーム分け・試合モードの変更はホストのみ可能です";
}
function updateHud(){
 const hud=$("online-match-network");if(!hud)return;
 if(!matchActive||!myId){hud.style.display="none";return;}
 const players=Object.entries(roomPlayers).map(([id,p])=>{const v=id===myId?(pingValues.size?[...pingValues.values()].reduce((a,b)=>a+b,0)/pingValues.size:null):qualityByPlayer.get(id);return (p.name||"Player")+": "+(v==null?"測定中":quality(v)+" "+Math.round(v)+"ms");});
 hud.textContent=players.join("　|　");hud.style.display="block";
}
function clearPeers(){for(const pc of peers.values())pc.close();peers.clear();remoteStates.clear();candidateQueue.clear();pingValues.clear();qualityByPlayer.clear();drawRemote();updateHud();}
function onClose(){clearPeers();roomCode=null;myId=null;roomPlayers={};roomOwner=null;renderLobby();if(codeEl)codeEl.textContent="";status("管理サーバーとの接続が切れました。");}
function attachChannel(id,ch){
 const pc=peers.get(id);if(pc)pc._fpsChannel=ch;
 ch.onmessage=e=>{try{const p=JSON.parse(e.data);
  if(p.type==="state"&&p.state){remoteStates.set(id,{id,...p.state});drawRemote();}
  else if(p.type==="damage"&&p.targetId===myId)window.FPSGameBridge?.applyRemoteDamage?.(id,Number(p.damage)||0,p.eventId);
  else if(p.type==="bullet-trail"&&Array.isArray(p.start)&&Array.isArray(p.end))window.FPSGameBridge?.showRemoteBulletTrail?.(p.start,p.end,p.weapon);
  else if(p.type==="ping")ch.send(JSON.stringify({type:"pong",sent:p.sent}));
  else if(p.type==="pong"&&Number.isFinite(p.sent)){pingValues.set(id,Math.max(0,performance.now()-p.sent));renderLobby();updateHud();}
  else if(p.type==="quality"&&Number.isFinite(p.ms)){qualityByPlayer.set(id,p.ms);renderLobby();updateHud();}
 }catch{}};
}
function createPeer(id,initiator){
 const pc=new RTCPeerConnection({iceServers:ICE_SERVERS});peers.set(id,pc);
 pc.onicecandidate=e=>{if(e.candidate)try{send({type:"signal",to:id,data:{candidate:e.candidate}});}catch{}};
 pc.onconnectionstatechange=()=>{if(["failed","closed","disconnected"].includes(pc.connectionState)){remoteStates.delete(id);pingValues.delete(id);qualityByPlayer.delete(id);drawRemote();renderLobby();updateHud();if(pc.connectionState==="failed")status("P2P接続に失敗しました。");}};
 if(initiator){const ch=pc.createDataChannel("fps-state",{ordered:false,maxRetransmits:0});attachChannel(id,ch);pc.createOffer().then(o=>pc.setLocalDescription(o)).then(()=>send({type:"signal",to:id,data:{description:pc.localDescription}})).catch(()=>status("P2P接続を開始できませんでした。"));}
 else pc.ondatachannel=e=>attachChannel(id,e.channel);
 return pc;
}
async function receiveSignal(from,data){
 let pc=peers.get(from);if(!pc)pc=createPeer(from,false);
 if(data.description){await pc.setRemoteDescription(data.description);for(const c of candidateQueue.get(from)||[])await pc.addIceCandidate(c);candidateQueue.delete(from);if(data.description.type==="offer"){const a=await pc.createAnswer();await pc.setLocalDescription(a);send({type:"signal",to:from,data:{description:pc.localDescription}});}}
 else if(data.candidate){if(pc.remoteDescription)await pc.addIceCandidate(data.candidate);else candidateQueue.set(from,[...(candidateQueue.get(from)||[]),data.candidate]);}
}
function roster(m){
 roomPlayers=m.players||{};roomOwner=m.owner||null;roomMode=m.mode||"standard";roomStatus=m.status||roomStatus;
 const ids=Object.keys(roomPlayers).filter(id=>id!==myId);
 for(const id of ids)if(!peers.has(id))createPeer(id,myId<id);
 for(const id of [...peers.keys()])if(!ids.includes(id)){peers.get(id).close();peers.delete(id);remoteStates.delete(id);pingValues.delete(id);qualityByPlayer.delete(id);}
 drawRemote();renderLobby();updateHud();status("ルーム "+roomCode+"："+Object.keys(roomPlayers).length+" / 8 人");
}
async function onMessage(event){
 let m;try{m=JSON.parse(event.data);}catch{return;}
 if(m.type==="error")status(m.message||"オンライン接続エラー");
 if(["created","joined","matched"].includes(m.type)){myId=m.id;roomCode=m.code;if(m.type==="created"){m.owner=myId;m.players=m.players||{};if(!m.players[myId])m.players[myId]={name:playerName(),team:"red",ready:false};}codeEl.textContent="ROOM "+roomCode;roster(m);}
 if(m.type==="roster"){if(!m.owner||!m.players?.[m.owner])m.owner=roomOwner&&m.players?.[roomOwner]?roomOwner:(m.players?.[myId]?myId:null);roster(m);if(m.hostChanged)status("ホストがランダムに引き継がれました。");}
 if(m.type==="started"){roomStatus="playing";roster(m);document.body.dataset.onlineTeam=roomPlayers[myId]?.team||"red";status("試合を開始します。");document.getElementById("start-button")?.click();}
 if(m.type==="signal"){try{await receiveSignal(m.from,m.data||{});}catch{status("P2P接続情報の処理に失敗しました。");}}
 if(m.type==="left"){clearPeers();roomCode=null;myId=null;roomPlayers={};roomOwner=null;renderLobby();status("ルームから退出しました。");}
}
async function connect(){return new Promise((resolve,reject)=>{
 if(SIGNALING_SERVER_URL.includes("YOUR-WORKER-NAME"))return reject(Error("Cloudflare Workerをデプロイし、online-config.jsにURLを設定してください。"));
 if(socket?.readyState===WebSocket.OPEN)return resolve();socket=new WebSocket(SIGNALING_SERVER_URL);
 const timer=setTimeout(()=>reject(Error("接続がタイムアウトしました。")),10000);
 socket.addEventListener("open",()=>{clearTimeout(timer);socket.addEventListener("message",onMessage);socket.addEventListener("close",onClose);resolve();},{once:true});
 socket.addEventListener("error",()=>{clearTimeout(timer);reject(Error("管理サーバーに接続できません。URLを確認してください。"));},{once:true});
 });}
async function enter(action,code){try{status("管理サーバーに接続しています…");await connect();send({type:action,code,name:playerName()});status("ルームを準備しています…");}catch(e){status(e.message||"接続できませんでした。");}}
$("online-open-button")?.addEventListener("click",()=>{panel.style.display=panel.style.display==="block"?"none":"block";});
$("online-close")?.addEventListener("click",()=>{panel.style.display="none";});
$("online-create")?.addEventListener("click",()=>enter("create"));
$("online-join")?.addEventListener("click",()=>{const c=(codeInput.value||"").trim();if(!/^\d{6}$/.test(c))return status("6桁のルームコードを入力してください。");enter("join",c);});
$("online-match")?.addEventListener("click",()=>enter("match"));
window.FPSOnlineClient={sendEvent:p=>{const s=JSON.stringify(p);for(const [id,pc] of peers)if((!p.targetId||p.targetId===id)&&pc._fpsChannel?.readyState==="open")try{pc._fpsChannel.send(s);}catch{}},getRoomCode:()=>roomCode};
// 位置情報は20回/秒送信。pingやロビー表示とは分離して通信を安定させる。
setInterval(()=>{
 const state=window.FPSGameBridge?.getState?.();
 matchActive=!!state?.started;
 if(!roomCode||!state?.started)return;
 const packet=JSON.stringify({type:"state",state});
 for(const pc of peers.values()){
  const ch=pc._fpsChannel;
  if(ch?.readyState!=="open"||ch.bufferedAmount>8000)continue;
  try{ch.send(packet);}catch{}
 }
},50);

// ping・通信品質表示は従来どおり1秒ごとに更新。
setInterval(()=>{
 const state=window.FPSGameBridge?.getState?.();
 matchActive=!!state?.started;
 if(!roomCode){updateHud();return;}
 for(const pc of peers.values()){
  const ch=pc._fpsChannel;
  if(ch?.readyState!=="open")continue;
  try{ch.send(JSON.stringify({type:"ping",sent:performance.now()}));}catch{}
 }
 const avg=pingValues.size?[...pingValues.values()].reduce((a,b)=>a+b,0)/pingValues.size:null;
 if(avg!=null)for(const pc of peers.values())if(pc._fpsChannel?.readyState==="open")try{pc._fpsChannel.send(JSON.stringify({type:"quality",ms:avg}));}catch{}
 renderLobby();updateHud();
},1000);
makeLobbyUI();status("WebRTC P2P方式です。Cloudflare Workerの設定後にルーム機能が使えます。");
