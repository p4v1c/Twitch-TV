
/*
 * twitchtv — controller-first Twitch client for the TV.
 *   Demo mode (no server credentials): the original prototype with mock data.
 *   Live mode (credentials present):    real Twitch — data, player, chat, and
 *                                        Device-Code sign-in (real follows + posting).
 * Live behaviour is layered on the design and gated by this.state.live.
 */
class Component extends DCLogic {
  constructor(props){
    super(props);
    const HUES=[265,210,28,150,330,190,45,8,288,168,100,242,318,205,52,135];
    const NAMES=['NovaPlays','PixelWitch','GrandmasterZed','LoFiLena','ByteRunner','EmberKai','QuasarQ','MossyMage','TurboTaro','VioletVox','CinderCici','OrbitOllie','RiftRabbit','GlitchGoblin','SaltySeb','AuroraAki'];
    const GAMES=['Just Chatting','Tactical Strike','Rivenfall','Block Builder','Speed Circuit','Hoops Arena','Survival Island','Card Masters','Neon Drift','Dungeon Depths'];
    const TITLES=['ranked grind to the top — drops on','first stream from the brand new setup','cozy late night vibes with chat','WORLD RECORD attempt today, no breaks','community game night with subs','reacting to your best clips','road to 1000 followers, come hang out','speedrun practice, a new PB is coming'];
    const LANGS=['EN','DE','ES','FR','EN','EN','JP','EN','ES','EN','DE','EN','EN','FR','EN','ES'];
    const VIEW=[44653,1061,34857,9912,5233,1820,4231,50312,2204,12890,765,3340,18750,2670,8421,6120];
    this.channels=NAMES.map((n,i)=>({id:'c'+i,name:n,hue:HUES[i%HUES.length],game:GAMES[i%GAMES.length],title:TITLES[i%TITLES.length],lang:LANGS[i%LANGS.length],v:VIEW[i%VIEW.length]}));
    const CV=[128000,89000,234000,45000,67000,30000,156000,98000,72000,51000];
    this.categories=GAMES.map((g,i)=>({id:'g'+i,name:g,hue:HUES[(i*4+2)%HUES.length],v:CV[i]}));
    this.chatPool=['LETS GOOO','gg','that play was insane','poggers','o7','what game is this?','+1','clutch','sheesh','W stream','take a break king','GG WP','that was clean','no way','chat is this real','hahaha','first time here, love it','the music slaps','how long has the stream been','cracked','hello from brazil','new follower here','this is peak','run it back','let him cook'];
    this.users=['mintcooke','pixel_pingu','garysneed','voidwalker','sleepyfox42','toasty_','nova_kid','blipblop','queso','dr_wave','frostbyte','luna_x','bytewise','melonhead','crthusiast','sir_lagsalot','poggchamp99','zen_garden','kbd_warrior','soup'];
    this.userHues=[265,210,150,330,45,190,8,288,100,242,318,52,135,170,300];
    this.profiles=[{id:'u0',name:'you',hue:265},{id:'u1',name:'sofa_squad',hue:150},{id:'u2',name:'player_two',hue:28}];

    // ---- live plumbing ----
    this.byKey={};                 // login -> live channel object
    this.favs=this.loadFavs();     // guest favourites { login: true }
    this._liveGen=0; this._sdkPoll=null; this._pollT=null; this._userLogin=null; this._authChecked=false;
    this._chatBuf=[];              // batched incoming chat (perf)

    let qp={}; try{qp=Object.fromEntries(new URLSearchParams(location.search));}catch(e){}
    this._accentParam=qp.accent||null;
    this._watchParam=qp.watch||null;
    const guest=(()=>{try{return localStorage.getItem('twitchtv:guest')==='1';}catch(e){return false;}})();

    const ssMap={home:'open:hero:c0',search:'key:A',games:'cat:g0',following:'open:fol:c2',settings:'set:0',signin:'auth:code',account:'user:u0'};
    const signedIn=!!(props&&props.signedIn)||qp.signedIn==='1';
    let start, focus;
    if(props&&props.startScreen&&ssMap[props.startScreen]&&signedIn){start=props.startScreen;focus=ssMap[start];}
    else if(qp.screen&&ssMap[qp.screen]){start=qp.screen;focus=ssMap[start];}      // deep-link skips sign-in
    else if(signedIn||guest){start='home';focus='open:hero:c0';}
    else {start='signin';focus='auth:code';}                                        // first run → sign in

    this.state={
      screen:start, focusId:focus, history:[], query:'',
      watch:null, play:true, muted:false, cc:false, theatre:false, showChat:true,
      following:{c2:true,c5:true,c9:true}, catCat:null,
      settings:[true,true,false,true,false,false], clock:this.fmtClock(),
      auth:{signedIn, user: signedIn?this.profiles[0]:null}, currentUserId: signedIn?'u0':null,
      deviceCode:this.genCode(), verificationUri:'',
      composing:false, chatDraft:'', maximized:false, hudVisible:true,
      live:false, home:null, games:null, cat:null, searchRes:null, followingList:null
    };
    if(qp.screen==='watch'){this.state.screen='watch';this.state.watch=this.channels[0];this.state.focusId='ctl:play';this.state.chat=this.makeChat(10);if(qp.compose){this.state.composing=true;this.state.focusId='key:A';}}
  }

  // ---------------- lifecycle ----------------
  componentDidMount(){
    this._gp={}; this._gpT={};
    this._pfocus=this.state.focusId; this._pscreen=this.state.screen; this._psignedIn=this.props.signedIn;
    this.onKey=this.onKey.bind(this);
    window.addEventListener('keydown',this.onKey);
    // Mouse via event DELEGATION on data-fid (robust; no inline on* handlers in the template).
    this._onDocClick=(e)=>{const el=e.target&&e.target.closest&&e.target.closest('[data-fid]');if(el&&el.dataset.fid)this.click(el.dataset.fid);};
    this._onDocOver=(e)=>{const el=e.target&&e.target.closest&&e.target.closest('[data-fid]');if(el&&el.dataset.fid)this.focus(el.dataset.fid);};
    document.addEventListener('click',this._onDocClick);
    document.addEventListener('mouseover',this._onDocOver);
    this._onDocMove=()=>{if(this.state.screen==='watch'&&this.state.maximized)this.pokeHud();};
    document.addEventListener('mousemove',this._onDocMove);
    this.clockI=setInterval(()=>this.setState({clock:this.fmtClock()}),20000);
    this.gpLoop=this.gpLoop.bind(this);
    this._raf=requestAnimationFrame(this.gpLoop);
    this.scrollFocus();
    if(window.EmberIRC) this.irc=new EmberIRC({onMessage:(m)=>this.onChat(m),onStatus:()=>{}});
    this._flushI=setInterval(()=>this.flushChat(),250);   // batch chat → ~4 re-renders/sec max
    this.initLive();
  }
  componentWillUnmount(){
    window.removeEventListener('keydown',this.onKey);
    document.removeEventListener('click',this._onDocClick);
    document.removeEventListener('mouseover',this._onDocOver);
    if(this._onDocMove)document.removeEventListener('mousemove',this._onDocMove);
    if(this._hudTimer)clearTimeout(this._hudTimer);
    clearInterval(this.clockI); this.stopChat();
    if(this._raf) cancelAnimationFrame(this._raf);
    if(this.irc) this.irc.disconnect();
    if(this._searchT) clearTimeout(this._searchT);
    if(this._sdkPoll){clearInterval(this._sdkPoll);this._sdkPoll=null;}
    if(this._pollT){clearInterval(this._pollT);this._pollT=null;}
    if(this._flushI){clearInterval(this._flushI);this._flushI=null;}
    if(this._playWatchdog){clearTimeout(this._playWatchdog);this._playWatchdog=null;}
  }
  componentDidUpdate(){                       // runtime passes prevProps, so we track prev state on `this`
    const ps=this._pscreen, pf=this._pfocus, screen=this.state.screen;
    if(pf!==this.state.focusId||ps!==screen) this.scrollFocus();
    // demo simulated chat — only when NOT live
    if(!this.state.live){
      if(screen==='watch'&&ps!=='watch') this.startChat();
      if(screen!=='watch'&&ps==='watch') this.stopChat();
    }
    if(screen==='watch') this.scrollChat();
    // live player + chat lifecycle, keyed off the watched channel
    if(this.state.live){
      const onWatch=screen==='watch';
      if(onWatch&&(ps!=='watch'||this._pwatch!==this.state.watch)) this.startLive(this.state.watch);
      if(ps==='watch'&&!onWatch) this.stopLive();
      if(screen==='search'&&this._pquery!==this.state.query) this.scheduleSearch();
      // device-code sign-in runs only while the sign-in screen is up and we're signed out
      const wantDevice=screen==='signin'&&!this.state.auth.signedIn&&this._authChecked;
      if(wantDevice&&!this._deviceActive) this.startDeviceFlow();
      if(!wantDevice&&this._deviceActive) this.stopDeviceFlow();
    }
    // Tweaks-panel signedIn toggle (design-preview convenience)
    if(this._psignedIn!==this.props.signedIn&&!this.state.live){
      if(this.props.signedIn&&!this.state.auth.signedIn) this.signInAs(this.profiles[0]);
      else if(!this.props.signedIn&&this.state.auth.signedIn) this.signOut();
    }
    this._pfocus=this.state.focusId; this._pscreen=screen; this._psignedIn=this.props.signedIn;
    this._pwatch=this.state.watch; this._pquery=this.state.query;
  }

  // ---------------- helpers ----------------
  genCode(){const A='ABCDEFGHJKLMNPQRSTUVWXYZ23456789';const r=n=>Array.from({length:n},()=>A[Math.floor(Math.random()*A.length)]).join('');return r(4)+'-'+r(4);}
  fmtClock(){const d=new Date();const days=['Sun','Mon','Tue','Wed','Thu','Fri','Sat'];const mon=['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];const mm=(''+d.getMinutes()).padStart(2,'0');return days[d.getDay()]+', '+mon[d.getMonth()]+' '+d.getDate()+'   '+d.getHours()+':'+mm;}
  fmt(n){if(n>=1000){const k=n/1000;return (k>=10?Math.round(k):k.toFixed(1).replace(/\.0$/,''))+'K';}return ''+n;}
  pick(a){return a[Math.floor(Math.random()*a.length)];}
  grad(h){return 'radial-gradient(120% 80% at 22% 18%, hsl('+h+' 78% 60% / .95), transparent 55%), radial-gradient(110% 90% at 82% 88%, hsl('+((h+45)%360)+' 72% 48% / .9), transparent 55%), linear-gradient(145deg, hsl('+h+' 42% 22%), hsl('+((h+28)%360)+' 55% 11%))';}
  agrad(h){return 'linear-gradient(135deg, hsl('+h+' 70% 60%), hsl('+((h+40)%360)+' 65% 42%))';}
  hueOf(s){s=s||'';let h=0;for(let i=0;i<s.length;i++)h=(h*31+s.charCodeAt(i))|0;return Math.abs(h)%360;}
  cssUrl(u){return 'url("'+String(u).replace(/["'()\\]/g,'').replace(/\s/g,'%20')+'")';}
  thumbBg(ch){const hue=ch.hue!=null?ch.hue:this.hueOf(ch.login||ch.name);return ch.thumb?this.cssUrl(ch.thumb)+' center/cover no-repeat, '+this.grad(hue):this.grad(hue);}
  avatarBg(ch){const hue=ch.hue!=null?ch.hue:this.hueOf(ch.login||ch.name);return ch.avatar?this.cssUrl(ch.avatar)+' center/cover no-repeat':this.agrad(hue);}
  boxBg(c){const hue=c.hue!=null?c.hue:this.hueOf(c.name);return c.box?this.cssUrl(c.box)+' center/cover no-repeat, '+this.grad(hue):this.grad(hue);}
  makeQR(text){try{if(!window.qrcode||!text)return null;const q=window.qrcode(0,'M');q.addData(text);q.make();return q.createDataURL(6,10);}catch(e){return null;}}

  loadFavs(){try{return JSON.parse(localStorage.getItem('twitchtv:favorites')||'{}')||{};}catch(e){return {};}}
  saveFavs(){try{localStorage.setItem('twitchtv:favorites',JSON.stringify(this.favs));}catch(e){}}
  index(arr){if(!arr)return;for(const c of arr){if(c&&c.login){c.hue=c.hue!=null?c.hue:this.hueOf(c.login);this.byKey[c.login]=c;}}}
  findChannel(key){return this.byKey[key]||this.channels.find(c=>c.id===key);}
  api(path,opts){opts=opts||{};return fetch(path,{method:opts.method||'GET',headers:{Accept:'application/json'}}).then(r=>{if(!r.ok)return r.json().then(j=>{throw new Error(j&&j.message||('HTTP '+r.status));},()=>{throw new Error('HTTP '+r.status);});return r.json();});}
  banner(msg){const el=document.getElementById('ember-banner');if(!el)return;if(msg){el.textContent=msg;el.style.display='block';}else{el.style.display='none';}}

  // ---------------- live data ----------------
  initLive(){
    this.api('/api/config').then(cfg=>{
      if(!cfg||!cfg.live){this._authChecked=true;return;}
      this.setState({live:true});
      // Resolve sign-in state BEFORE we let the device-code flow auto-start (avoids a
      // wasted device request on reload when already signed in).
      this.api('/api/auth/status').then(st=>{ if(st&&st.signedIn)this.applyAuth(st.user,true); }).catch(()=>{}).then(()=>{this._authChecked=true;});
      return this.api('/api/home').then(home=>{
        this.index(home.rows?[].concat.apply([],home.rows.map(r=>r.items)):[]);
        if(home.hero) this.index([home.hero]); this.index(home.cats||[]);
        const patch={home:home};
        if(this.state.screen==='home'&&home.hero) patch.focusId='open:hero:'+home.hero.login;
        this.setState(patch); this.banner(null);
        this.loadGames();
        if(this._watchParam){const w=this._watchParam;this._watchParam=null;this.openWatch(w);}
      });
    }).catch(e=>{this.banner('Live Twitch unavailable — showing demo. ('+e.message+')');});
  }
  loadGames(){if(this.state.games)return;this.api('/api/games').then(d=>{this.index(d.games);const patch={games:d.games};if(this.state.screen==='games'&&this.state.focusId==='cat:g0'&&d.games[0])patch.focusId='cat:'+d.games[0].id;this.setState(patch);}).catch(e=>this.banner('Could not load categories ('+e.message+')'));}
  loadCategory(gameId){this.api('/api/category?game_id='+encodeURIComponent(gameId)).then(d=>{this.index(d.channels);const focus=d.channels&&d.channels[0]?'open:cat:'+d.channels[0].login:this.state.focusId;this.setState({cat:d,focusId:this.state.screen==='category'?focus:this.state.focusId});}).catch(e=>this.banner('Could not load category ('+e.message+')'));}
  scheduleSearch(){if(this._searchT)clearTimeout(this._searchT);const q=this.state.query.trim();if(!q){this.setState({searchRes:null});return;}this._searchT=setTimeout(()=>this.loadSearch(q),350);}
  loadSearch(q){this.api('/api/search?q='+encodeURIComponent(q)).then(d=>{this.index(d.channels);this.setState({searchRes:{q:q,channels:d.channels||[],categories:d.categories||[]}});}).catch(e=>this.banner('Search failed ('+e.message+')'));}
  loadFollowing(){
    if(this.state.auth.signedIn){                 // real follows
      this.api('/api/following').then(d=>{this.index(d.channels);const patch={followingList:d.channels||[]};if(this.state.screen==='following'&&(this.state.focusId==='open:fol:c2'||!this.byKey[(this.state.focusId||'').split(':')[2]])&&d.channels&&d.channels[0])patch.focusId='open:fol:'+d.channels[0].login;this.setState(patch);}).catch(e=>this.banner('Could not load following ('+e.message+')'));
      return;
    }
    const logins=Object.keys(this.favs);          // guest favourites that are live
    if(!logins.length){this.setState({followingList:[]});return;}
    this.api('/api/streams?logins='+encodeURIComponent(logins.join(','))).then(d=>{this.index(d.channels);this.setState({followingList:d.channels||[]});}).catch(()=>{});
  }

  // ---------------- auth (device code, live) ----------------
  startDeviceFlow(){
    if(this._deviceActive)return;
    this._deviceActive=true;                       // synchronous guard against double-start
    this.api('/api/auth/device/start',{method:'POST'}).then(d=>{
      if(!this._deviceActive)return;               // stopped while the request was in flight
      if(d&&d.user_code){const uri=d.verification_uri||'https://www.twitch.tv/activate';this._qr=this.makeQR(uri);this.setState({deviceCode:d.user_code,verificationUri:uri});}
      if(this._pollT)clearInterval(this._pollT);
      this._pollT=setInterval(()=>this.pollDevice(),Math.max(2,(d&&d.interval)||5)*1000+400);
    }).catch(e=>{this._deviceActive=false;this.banner('Could not start sign-in ('+e.message+')');});
  }
  stopDeviceFlow(){this._deviceActive=false;if(this._pollT){clearInterval(this._pollT);this._pollT=null;}}
  pollDevice(){
    this.api('/api/auth/device/poll').then(d=>{
      if(d&&d.signedIn){this.stopDeviceFlow();this.applyAuth(d.user,false);}
      else if(d&&d.error){if(d.error==='expired'){this.stopDeviceFlow();this.startDeviceFlow();}}
    }).catch(()=>{});
  }
  applyAuth(user,silent){
    this._userLogin=user&&user.login?user.login:null;   // token stays server-side; posting goes via /api/chat/send
    try{localStorage.removeItem('twitchtv:guest');}catch(e){}
    const onSignin=this.state.screen==='signin';
    this.setState(s=>({auth:{signedIn:true,user:user||{name:'you'}},currentUserId:(user&&user.id)||'u0',
      screen:onSignin?'home':s.screen, focusId:onSignin?'open:hero:c0':s.focusId, history:onSignin?[]:s.history}));
    this.loadFollowing();
    if(!silent)this.banner(null);
  }
  signOutReal(){
    this.api('/api/auth/signout',{method:'POST'}).catch(()=>{});
    this._userLogin=null;
    if(this.irc)this.irc.disconnect();
    this.setState({auth:{signedIn:false,user:null},currentUserId:null,followingList:null,screen:'signin',focusId:'auth:code',history:[]});
  }
  // demo (non-live) fake auth — kept so the prototype is fully explorable offline
  signInAs(p){this.setState({auth:{signedIn:true,user:p},currentUserId:(p.id||'u0'),screen:'home',focusId:'open:hero:c0',history:[]});}
  signOut(){this.setState({auth:{signedIn:false,user:null},currentUserId:null,screen:'signin',focusId:'auth:code',history:[]});}
  switchUser(id){const p=this.profiles.find(x=>x.id===id)||this.profiles[0];this.setState({auth:{signedIn:true,user:p},currentUserId:id});}

  // ---------------- input ----------------
  onKey(e){const k=e.key;
    if(k==='ArrowUp'){this.move('up');e.preventDefault();}
    else if(k==='ArrowDown'){this.move('down');e.preventDefault();}
    else if(k==='ArrowLeft'){this.move('left');e.preventDefault();}
    else if(k==='ArrowRight'){this.move('right');e.preventDefault();}
    else if(k==='Enter'||k===' '){this.activate();e.preventDefault();}
    else if(k==='Escape'||k==='Backspace'){this.back();e.preventDefault();}
  }
  move(dir){
    if(this.state.maximized){if(!this.state.hudVisible){this.pokeHud();return;}this.pokeHud();}
    let els=[...document.querySelectorAll('[data-fid]')].filter(el=>el.offsetParent!==null&&el.getClientRects().length);
    // While composing, trap focus inside the keyboard overlay (keys + Send).
    if(this.state.composing) els=els.filter(el=>{const f=el.dataset.fid;return f.indexOf('key:')===0||f==='ctl:send';});
    if(!els.length) return;
    const cur=els.find(el=>el.dataset.fid===this.state.focusId);
    if(!cur){this.setFocus(els[0].dataset.fid);return;}
    const cr=cur.getBoundingClientRect();const ccx=cr.left+cr.width/2,ccy=cr.top+cr.height/2;
    let best=null,bestScore=Infinity;
    for(const el of els){
      if(el===cur)continue;
      const r=el.getBoundingClientRect();const cx=r.left+r.width/2,cy=r.top+r.height/2;
      let primary=0,cross=0,ok=false;
      if(dir==='right'){primary=r.left-cr.right;ok=cx>ccx+1;cross=Math.max(0,cr.top-r.bottom,r.top-cr.bottom);}
      else if(dir==='left'){primary=cr.left-r.right;ok=cx<ccx-1;cross=Math.max(0,cr.top-r.bottom,r.top-cr.bottom);}
      else if(dir==='down'){primary=r.top-cr.bottom;ok=cy>ccy+1;cross=Math.max(0,cr.left-r.right,r.left-cr.right);}
      else if(dir==='up'){primary=cr.top-r.bottom;ok=cy<ccy-1;cross=Math.max(0,cr.left-r.right,r.left-cr.right);}
      if(!ok)continue;
      const p=Math.max(primary,0);
      const align=(dir==='left'||dir==='right')?Math.abs(cy-ccy):Math.abs(cx-ccx);
      const score=p+cross*2.2+align*0.7;
      if(score<bestScore){bestScore=score;best=el;}
    }
    if(best)this.setFocus(best.dataset.fid);
  }
  setFocus(fid){this.setState({focusId:fid});}
  focus(fid){if(this.state.focusId!==fid)this.setFocus(fid);}
  click(fid){this.setFocus(fid);this.activateFid(fid);}
  activate(){
    if(this.state.maximized){if(!this.state.hudVisible){this.pokeHud();return;}this.pokeHud();}
    this.activateFid(this.state.focusId);}

  activateFid(f){
    const parts=f.split(':');const kind=parts[0];
    if(kind==='nav'){const t=parts[1];
      if(t==='account'){this.state.auth.signedIn?this.go('account','user:'+this.state.currentUserId):this.go('signin','auth:code');}
      else if(t==='browse')this.go('home',this.homeFocus());
      else if(t==='search')this.go('search','key:A');
      else if(t==='following'){this.loadFollowing();this.go('following', this.state.auth.signedIn?this.followingFocus():'auth:signin');}
      else if(t==='games'){if(this.state.live)this.loadGames();this.go('games',this.gamesFocus());}
      else if(t==='settings')this.go('settings','set:0');
      return;}
    if(kind==='open'){this.openWatch(parts[2]);return;}
    if(kind==='cat'){this.openCategory(parts.slice(1).join(':'));return;}
    if(kind==='key'){this.handleKey(parts[1]);return;}
    if(kind==='ctl'){this.handleCtl(parts[1]);return;}
    if(kind==='sug'){this.setState({query:parts.slice(1).join(':')});return;}
    if(kind==='set'){this.toggleSetting(+parts[1]);return;}
    if(kind==='auth'){const a=parts[1];
      if(a==='code'){this.state.live?this.banner('Waiting for you to authorize on your phone…'):this.signInAs(this.profiles[0]);}
      else if(a==='guest'){try{localStorage.setItem('twitchtv:guest','1');}catch(e){}this.go('home','open:hero:c0');}
      else if(a==='signout'){this.state.live?this.signOutReal():this.signOut();}
      else if(a==='signin')this.go('signin','auth:code');
      return;}
    if(kind==='user'){parts[1]==='add'?this.go('signin','auth:code'):(this.state.live?null:this.switchUser(parts[1]));return;}
  }

  homeFocus(){const h=this.state.live&&this.state.home&&this.state.home.hero;return h?'open:hero:'+h.login:'open:hero:c0';}
  gamesFocus(){const g=this.state.live&&this.state.games&&this.state.games[0];return g?'cat:'+g.id:'cat:g0';}
  followingFocus(){const l=this.state.live&&this.state.followingList&&this.state.followingList[0];return l?'open:fol:'+l.login:'open:fol:c2';}

  go(screen,focusId){this.setState(s=>({history:[...s.history,{screen:s.screen,focusId:s.focusId}],screen,focusId}));}
  back(){
    if(this.state.maximized){this.toggleMax();return;}                  // Back exits maximized video first
    if(this.state.composing){this.setState({composing:false,focusId:'ctl:compose'});return;}
    this.setState(s=>{if(!s.history.length)return null;const h=s.history.slice();const p=h.pop();return {history:h,screen:p.screen,focusId:p.focusId};});
  }
  openWatch(id){
    const ch=this.findChannel(id)||(this.state.live&&this.state.home&&this.state.home.hero)||this.channels[0];
    this.setState(s=>({history:[...s.history,{screen:s.screen,focusId:s.focusId}],screen:'watch',focusId:'ctl:play',watch:ch,play:true,composing:false,chatDraft:'',maximized:false,chat:this.state.live?[]:this.makeChat(10)}));
  }
  openCategory(catId){
    if(this.state.live){
      const g=(this.state.games&&this.state.games.find(c=>c.id===catId))||(this.state.home&&this.state.home.cats&&this.state.home.cats.find(c=>c.id===catId));
      this.setState(s=>({history:[...s.history,{screen:s.screen,focusId:s.focusId}],screen:'category',focusId:'open:cat:_',cat:g?{id:g.id,name:g.name,box:g.box,channels:[]}:this.state.cat,catCat:g||this.state.catCat}));
      this.loadCategory(catId);return;
    }
    const cat=this.categories.find(c=>c.id===catId)||this.categories[0];
    this.setState(s=>({history:[...s.history,{screen:s.screen,focusId:s.focusId}],screen:'category',focusId:'open:cat:c0',catCat:cat}));
  }

  // ---------------- virtual keyboard (search · login · chat composer) ----------------
  handleKey(ch){
    if(this.state.composing){
      this.setState(s=>{let v=s.chatDraft;if(ch==='SPACE')v+=' ';else if(ch==='DEL')v=v.slice(0,-1);else if(ch==='CLEAR')v='';else v+=ch.toLowerCase();return {chatDraft:v.slice(0,480)};});return;
    }
    this.setState(s=>{let q=s.query;if(ch==='SPACE')q+=' ';else if(ch==='DEL')q=q.slice(0,-1);else if(ch==='CLEAR')q='';else q+=ch.toLowerCase();return {query:q};});
  }

  // ---------------- player + chat controls ----------------
  handleCtl(name){
    if(name==='back'){this.back();return;}
    if(name==='play'){if(this.player){if(this.player.isPaused())this.player.play();else this.player.pause();}else this.setState(s=>({play:!s.play}));return;}
    if(name==='mute'){this.setState(s=>({muted:!s.muted}),()=>{if(this.player)this.player.setMuted(this.state.muted);});return;}
    if(name==='cc'){this.setState(s=>({cc:!s.cc}),()=>{if(this.player)this.player.captions(this.state.cc);});return;}
    if(name==='theatre'){this.setState(s=>({theatre:!s.theatre,showChat:(this.state.live&&!s.theatre)?false:s.showChat}));return;}
    if(name==='chat'){this.setState(s=>({showChat:!s.showChat}));return;}
    if(name==='fs'){this.toggleMax();return;}
    if(name==='compose'){           // open the on-screen keyboard to write a comment
      if(this.state.live&&!this.state.auth.signedIn){this.go('signin','auth:code');return;}
      if(!this.state.showChat)this.setState({showChat:true});
      this.setState({composing:true,focusId:'key:A'});return;}
    if(name==='send'){this.sendChat();return;}
    if(name==='follow'){
      if(this.state.live&&!this.state.auth.signedIn){this.go('signin','auth:code');return;}
      this.toggleFollow();return;}
  }
  // "Fullscreen" = maximize the video via CSS/state (hide chat + channel bar). This works
  // from ANY input — gamepad included — because it needs no user gesture. As a bonus we ALSO
  // request native fullscreen (escapes browser chrome on desktop) when a real gesture exists;
  // a gamepad press can't grant one, so that request is just ignored — the CSS maximize still
  // fills the screen. The transport controls stay on-screen so you can toggle back.
  // Auto-hide the video HUD (top/bottom overlays) while maximized: any input shows it
  // again, then it fades out after 3s of inactivity. Outside maximized mode it's always on.
  pokeHud(){
    if(this._hudTimer){clearTimeout(this._hudTimer);this._hudTimer=null;}
    if(!this.state.hudVisible)this.setState({hudVisible:true});
    if(this.state.maximized)this._hudTimer=setTimeout(()=>{if(this.state.maximized)this.setState({hudVisible:false});},3000);
  }
  toggleMax(){
    const on=!this.state.maximized;
    this.setState({maximized:on},()=>this.pokeHud());
    try{
      const d=document;
      if(on){
        const el=document.getElementById('dc-stage');
        const req=el&&(el.requestFullscreen||el.webkitRequestFullscreen||el.msRequestFullscreen);
        if(req){const p=req.call(el);if(p&&p.catch)p.catch(()=>{});}   // gamepad → denied → ignore (CSS maximize already did it)
      }else if(d.fullscreenElement||d.webkitFullscreenElement){(d.exitFullscreen||d.webkitExitFullscreen).call(d);}
    }catch(e){}
  }
  toggleFollow(){
    const w=this.state.watch;if(!w)return;
    if(this.state.live){
      const login=w.login;const on=!this.favs[login];
      if(on)this.favs[login]=true;else delete this.favs[login];this.saveFavs();
      this.setState(s=>{const f=Object.assign({},s.following);if(on)f[login]=true;else delete f[login];
        const cur=s.followingList||[];const list=on?(cur.some(c=>c.login===login)?cur:[w].concat(cur)):cur.filter(c=>c.login!==login);
        return {following:f,followingList:list};});
    }else{const id=w.id;this.setState(s=>({following:Object.assign({},s.following,{[id]:!s.following[id]})}));}
  }
  sendChat(){
    const text=(this.state.chatDraft||'').trim();
    if(!text){this.setState({composing:false,focusId:'ctl:compose'});return;}
    this.setState({chatDraft:'',composing:false,focusId:'ctl:compose'});
    if(this.state.live){
      if(!this.state.auth.signedIn){this.go('signin','auth:code');return;}
      const ch=this.state.watch&&this.state.watch.login;
      // Post via the server (it holds the token); the message comes back through the
      // anonymous read connection, so no optimistic echo is needed (avoids duplicates).
      this.api('/api/chat/send?channel='+encodeURIComponent(ch||'')+'&text='+encodeURIComponent(text),{method:'POST'})
        .then(r=>{if(!r||!r.sent)this.banner('Could not send your message.');})
        .catch(()=>this.banner('Could not send your message.'));
    }else{
      const name=(this.state.auth.user&&this.state.auth.user.name)||'you';
      this.setState(s=>({chat:[...(s.chat||[]),{id:'self'+Date.now(),u:name,color:{color:'#ff7edb',fontWeight:700},t:text}].slice(-80)}));
    }
  }
  toggleSetting(i){this.setState(s=>{const st=s.settings.slice();st[i]=!st[i];return {settings:st};},()=>{if(i===5)this.applyQuality();});}
  applyQuality(){if(this.player)this.player.setQuality(this.state.settings[5]?'low':'auto');}

  // ---------------- live player + chat lifecycle ----------------
  ensureSdk(cb){
    if(window.EmberPlayer&&EmberPlayer.available()){cb();return;}
    // Lazy-load the Twitch embed SDK the first time you open a stream (privacy: no
    // Twitch contact until you actually watch).
    if(!document.getElementById('twitch-embed-sdk')&&!(window.Twitch&&window.Twitch.Player)){
      const sc=document.createElement('script');sc.id='twitch-embed-sdk';sc.async=true;sc.src='https://player.twitch.tv/js/embed/v1.js';document.head.appendChild(sc);
    }
    if(this._sdkPoll)clearInterval(this._sdkPoll);
    let tries=0;
    this._sdkPoll=setInterval(()=>{tries++;
      if(window.EmberPlayer&&EmberPlayer.available()){clearInterval(this._sdkPoll);this._sdkPoll=null;cb();}
      else if(tries>100){clearInterval(this._sdkPoll);this._sdkPoll=null;this.banner('Twitch player failed to load (offline?).');}
    },100);
  }
  startLive(wch){
    if(!wch||!wch.login)return;
    this.banner(null);
    const gen=++this._liveGen;
    // Watchdog: if the embed mounts but never starts playing, it's almost always an
    // ad-blocker / strict tracking-protection killing the third-party player. Tell the user.
    this._everPlayed=false;
    if(this._playWatchdog)clearTimeout(this._playWatchdog);
    this._playWatchdog=setTimeout(()=>{ if(this.state.screen==='watch'&&!this._everPlayed) this.banner('Stream didn’t start. An ad-blocker or strict tracking-protection is blocking the embedded Twitch player — turn it off for THIS page (localhost, not twitch.tv). Firefox: Help → Troubleshoot Mode confirms it.'); }, 9000);
    this.ensureSdk(()=>{
      if(gen!==this._liveGen||this.state.screen!=='watch')return;
      const slot=document.getElementById('dc-player-slot');if(!slot)return;
      if(!this.player||this.player.mount!==slot){this.player=new EmberPlayer(slot,{
        onPlay:()=>{this._everPlayed=true;if(this._playWatchdog){clearTimeout(this._playWatchdog);this._playWatchdog=null;}this.banner(null);if(!this.state.play)this.setState({play:true});},
        onPause:()=>{if(this.state.play)this.setState({play:false});},
        onOffline:()=>{if(this._playWatchdog){clearTimeout(this._playWatchdog);this._playWatchdog=null;}}   // offline ≠ blocked: don't show the hint
      });}
      this.player.open(wch.login,this.state.muted);
      this.player.setMuted(this.state.muted);
      this.player.captions(this.state.cc);
      if(this.state.settings[5])this.player.setQuality('low');
    });
    if(this.irc)this.irc.connect(wch.login);   // anonymous read; posting is proxied via the server
  }
  stopLive(){
    if(this._sdkPoll){clearInterval(this._sdkPoll);this._sdkPoll=null;}
    if(this._playWatchdog){clearTimeout(this._playWatchdog);this._playWatchdog=null;}
    this._liveGen=(this._liveGen||0)+1; this.player=null;
    if(this.irc)this.irc.disconnect();
    this._chatBuf.length=0;
    this.banner(null);
  }

  // ---------------- chat (batched for perf) ----------------
  onChat(m){this._chatBuf.push({id:m.id,u:m.u,color:{color:m.color,fontWeight:700},t:m.t});if(this._chatBuf.length>200)this._chatBuf.splice(0,this._chatBuf.length-200);}
  flushChat(){
    if(!this._chatBuf.length)return;
    if(this.state.screen!=='watch'){this._chatBuf.length=0;return;}
    const buf=this._chatBuf;this._chatBuf=[];
    this.setState(s=>({chat:[...(s.chat||[]),...buf].slice(-80)}));
  }
  makeChat(n){return Array.from({length:n},()=>this.msg());}
  msg(){return {id:Math.random().toString(36).slice(2),u:this.pick(this.users),color:{color:'hsl('+this.pick(this.userHues)+' 70% 66%)',fontWeight:700},t:this.pick(this.chatPool)};}
  startChat(){if(this.state.live)return;this.stopChat();this.chatT=setInterval(()=>{this.setState(s=>({chat:[...(s.chat||[]),this.msg()].slice(-60)}));},1500);}
  stopChat(){if(this.chatT){clearInterval(this.chatT);this.chatT=null;}}
  scrollChat(){const el=document.querySelector('[data-chat]');if(el)el.scrollTop=el.scrollHeight;}
  scrollFocus(){
    requestAnimationFrame(()=>{
      const sel='[data-fid="'+(window.CSS&&CSS.escape?CSS.escape(this.state.focusId):this.state.focusId)+'"]';
      const el=document.querySelector(sel);if(!el)return;
      let p=el.parentElement;
      while(p&&p!==document.body){
        const cs=getComputedStyle(p);
        if((cs.overflowY==='auto'||cs.overflowY==='scroll')&&p.scrollHeight>p.clientHeight+2){const er=el.getBoundingClientRect(),pr=p.getBoundingClientRect();p.scrollTo({top:p.scrollTop+(er.top-pr.top)-(pr.height/2-er.height/2),behavior:'smooth'});}
        if((cs.overflowX==='auto'||cs.overflowX==='scroll')&&p.scrollWidth>p.clientWidth+2){const er=el.getBoundingClientRect(),pr=p.getBoundingClientRect();p.scrollTo({left:p.scrollLeft+(er.left-pr.left)-(pr.width/2-er.width/2),behavior:'smooth'});}
        p=p.parentElement;
      }
    });
  }
  gpLoop(){
    let gp=null;
    try{const pads=navigator.getGamepads?navigator.getGamepads():[];for(const pd of pads){if(pd){gp=pd;break;}}}catch(e){}
    if(gp){
      const now=performance.now();
      const btn=i=>gp.buttons[i]&&gp.buttons[i].pressed;
      const ax=i=>gp.axes[i]||0;
      const dirs={left:btn(14)||ax(0)<-0.55,right:btn(15)||ax(0)>0.55,up:btn(12)||ax(1)<-0.55,down:btn(13)||ax(1)>0.55};
      ['left','right','up','down'].forEach(d=>{if(dirs[d]){if(!this._gp[d]||now-(this._gpT[d]||0)>200){this._gpT[d]=now;this.move(d);}this._gp[d]=true;}else this._gp[d]=false;});
      const a=btn(0),b=btn(1);
      if(a&&!this._gp.a)this.activate();this._gp.a=a;
      if(b&&!this._gp.b)this.back();this._gp.b=b;
    }
    this._raf=requestAnimationFrame(this.gpLoop);
  }

  // =========================== view-model builders ===========================
  card(fid,ch){
    const ACC=this._acc,focused=this.state.focusId===fid;
    return {fid,name:ch.name,title:ch.title,game:ch.game,viewers:this.fmt(ch.v),lang:ch.lang,
      onClick:()=>this.click(fid),onHover:()=>this.focus(fid),
      style:Object.assign({width:'300px',flex:'0 0 auto',cursor:'pointer',transition:'transform .16s,box-shadow .16s',borderRadius:'12px',position:'relative'},
        focused?{transform:'scale(1.06)',boxShadow:'0 0 0 3px #0e0e10,0 0 0 6px #fff,0 0 0 10px '+ACC+',0 20px 44px color-mix(in srgb,'+ACC+' 50%,transparent)',zIndex:6}:{}),
      thumbStyle:{height:'169px',borderRadius:'8px',position:'relative',overflow:'hidden',background:this.thumbBg(ch)},
      avatarStyle:{width:'40px',height:'40px',borderRadius:'50%',flex:'0 0 auto',background:this.avatarBg(ch),backgroundColor:'#18181b',border:'2px solid #18181b'}};
  }
  catCard(fid,cat){
    const ACC=this._acc,focused=this.state.focusId===fid,has=cat.v!=null;
    return {fid,name:cat.name,viewers:has?this.fmt(cat.v):'',hasViewers:has,
      onClick:()=>this.click(fid),onHover:()=>this.focus(fid),
      style:Object.assign({width:'190px',flex:'0 0 auto',cursor:'pointer',transition:'transform .16s,box-shadow .16s',borderRadius:'10px',position:'relative'},
        focused?{transform:'scale(1.06)',boxShadow:'0 0 0 3px #0e0e10,0 0 0 6px #fff,0 0 0 10px '+ACC+',0 18px 40px color-mix(in srgb,'+ACC+' 50%,transparent)',zIndex:6}:{}),
      artStyle:{height:'253px',borderRadius:'8px',position:'relative',overflow:'hidden',background:this.boxBg(cat)}};
  }
  navVM(name,icon,label,expanded){
    const ACC=this._acc,fid='nav:'+name,focused=this.state.focusId===fid,active=this.activeNav()===name;
    return {fid,icon,label,onClick:()=>this.click(fid),onHover:()=>this.focus(fid),
      style:{display:'flex',alignItems:'center',gap:'15px',height:'52px',padding:'0 14px',borderRadius:'11px',cursor:'pointer',transition:'background .15s,color .15s,transform .12s,box-shadow .15s',whiteSpace:'nowrap',
        color:focused||active?'#fff':'#adadb8',background:focused?ACC:(active?'#2a2a31':'transparent'),transform:focused?'scale(1.03)':'none',boxShadow:focused?'0 8px 22px color-mix(in srgb,'+ACC+' 50%,transparent)':'none'},
      labelStyle:{fontSize:'16px',fontWeight:600,whiteSpace:'nowrap',opacity:expanded?1:0,transition:'opacity .18s'}};
  }
  // Bigger, more 10-foot-legible key (YouTube-TV-style); search/login/compose share it.
  keyVM(char,label,wide,icon){
    const ACC=this._acc,fid='key:'+char,focused=this.state.focusId===fid;
    const base={display:'inline-flex',alignItems:'center',justifyContent:'center',gap:'8px',height:'72px',borderRadius:'14px',background:'#26262c',color:'#dedee3',fontSize:'26px',fontWeight:700,cursor:'pointer',transition:'transform .1s,background .1s,box-shadow .1s',userSelect:'none'};
    if(wide)base.padding='0 24px';else base.width='76px';
    return {fid,label,icon:icon||'',onClick:()=>this.click(fid),onHover:()=>this.focus(fid),
      style:Object.assign(base,focused?{background:ACC,color:'#fff',transform:'scale(1.1)',boxShadow:'0 10px 26px color-mix(in srgb,'+ACC+' 60%,transparent)'}:{})};
  }
  sugVM(t){
    const ACC=this._acc,fid='sug:'+t,focused=this.state.focusId===fid;
    return {fid,label:t,onClick:()=>this.click(fid),onHover:()=>this.focus(fid),
      style:Object.assign({display:'inline-flex',alignItems:'center',height:'44px',padding:'0 20px',borderRadius:'22px',background:'#26262c',color:'#dedee3',fontSize:'15px',fontWeight:600,cursor:'pointer',transition:'transform .12s,background .12s,box-shadow .12s'},
        focused?{background:ACC,color:'#fff',transform:'scale(1.06)',boxShadow:'0 8px 22px color-mix(in srgb,'+ACC+' 50%,transparent)'}:{})};
  }
  ctlVM(name,opts){
    const ACC=this._acc,fid='ctl:'+name,focused=this.state.focusId===fid,pill=opts.pill;
    const base=pill?{display:'inline-flex',alignItems:'center',gap:'8px',height:'44px',padding:'0 20px',borderRadius:'9px',fontSize:'15px',fontWeight:700,cursor:'pointer',transition:'transform .12s,box-shadow .12s,background .12s',background:opts.bg||'#3a3a42',color:'#fff'}
      :{display:'inline-flex',alignItems:'center',justifyContent:'center',width:'46px',height:'46px',borderRadius:'50%',cursor:'pointer',transition:'transform .12s,background .12s,box-shadow .12s',background:opts.on?ACC:'rgba(255,255,255,.14)',color:'#fff'};
    const fs=focused?(pill?{transform:'scale(1.06)',boxShadow:'0 0 0 3px #fff,0 0 0 6px '+ACC}:{background:ACC,transform:'scale(1.12)',boxShadow:'0 0 0 3px rgba(255,255,255,.9),0 8px 22px color-mix(in srgb,'+ACC+' 55%,transparent)'}):{};
    return {fid,icon:opts.icon,label:opts.label||'',onClick:()=>this.click(fid),onHover:()=>this.focus(fid),style:Object.assign(base,fs)};
  }
  settingsVM(i,label,on){
    const ACC=this._acc,fid='set:'+i,focused=this.state.focusId===fid;
    return {fid,label,onClick:()=>this.click(fid),onHover:()=>this.focus(fid),
      style:Object.assign({display:'flex',alignItems:'center',justifyContent:'space-between',padding:'18px 22px',borderRadius:'13px',cursor:'pointer',transition:'background .12s,box-shadow .12s,transform .12s',color:'#efeff1',background:focused?'#26262c':'#1c1c20'},
        focused?{transform:'scale(1.01)',boxShadow:'0 0 0 2px '+ACC}:{}),
      trackStyle:{width:'52px',height:'30px',borderRadius:'15px',background:on?ACC:'#3a3a42',transition:'background .15s',position:'relative',flex:'0 0 auto'},
      knobStyle:{position:'absolute',top:'3px',left:on?'25px':'3px',width:'24px',height:'24px',borderRadius:'50%',background:'#fff',transition:'left .15s'}};
  }
  btnVM(fid,opts){
    const ACC=this._acc,focused=this.state.focusId===fid,primary=opts.primary,ghost=opts.ghost;
    const base={display:'inline-flex',alignItems:'center',justifyContent:'center',gap:'9px',height:opts.big?'54px':'48px',padding:opts.big?'0 28px':'0 22px',borderRadius:'10px',fontSize:opts.big?'17px':'15px',fontWeight:700,cursor:'pointer',transition:'transform .12s,box-shadow .12s,background .12s',
      background:primary?ACC:(ghost?'transparent':'#26262c'),color:primary?'#fff':(ghost?'#adadb8':'#efeff1'),border:primary?'none':(ghost?'none':'1px solid #3a3a42')};
    const fs=focused?{transform:'scale(1.05)',boxShadow:'0 0 0 3px #fff,0 0 0 6px '+ACC+',0 10px 30px color-mix(in srgb,'+ACC+' 50%,transparent)',color:'#fff',background:primary?ACC:'#26262c'}:{};
    return {fid,label:opts.label,icon:opts.icon||'',onClick:()=>this.click(fid),onHover:()=>this.focus(fid),style:Object.assign(base,fs)};
  }
  profileVM(p){
    const ACC=this._acc,fid='user:'+p.id,focused=this.state.focusId===fid,current=this.state.currentUserId===p.id;
    const av=p.avatar?{background:this.cssUrl(p.avatar)+' center/cover no-repeat'}:{background:this.agrad(p.hue!=null?p.hue:this.hueOf(p.name))};
    return {fid,name:p.name,initial:p.avatar?'':p.name.slice(0,1).toUpperCase(),badge:current?'Current':'Switch',
      onClick:()=>this.click(fid),onHover:()=>this.focus(fid),
      style:Object.assign({display:'flex',flexDirection:'column',alignItems:'center',width:'176px',padding:'24px 16px 20px',borderRadius:'16px',background:'#18181b',border:'1px solid #2a2a31',cursor:'pointer',transition:'transform .14s,box-shadow .14s'},
        focused?{transform:'scale(1.05)',boxShadow:'0 0 0 3px '+ACC+',0 16px 40px color-mix(in srgb,'+ACC+' 45%,transparent)'}:{}),
      avatarStyle:Object.assign({width:'72px',height:'72px',borderRadius:'50%',display:'flex',alignItems:'center',justifyContent:'center',fontSize:'28px',fontWeight:800,color:'#fff'},av),
      badgeStyle:{marginTop:'8px',fontSize:'12px',fontWeight:700,color:current?ACC:'#8a8a93'}};
  }
  activeNav(){const s=this.state.screen;if(s==='home')return 'browse';if(s==='games'||s==='category')return 'games';if(s==='account'||s==='signin')return 'account';return s;}

  renderVals(){
    const ACC=this._acc=(this.props.accent||this._accentParam||'#9147ff');
    const motion=this.props.ambientMotion!==false;
    const s=this.state,screen=s.screen,si=s.auth.signedIn,live=s.live;
    const navExpanded=s.focusId.startsWith('nav:');
    const nw=navExpanded?252:92;
    const isWatch=screen==='watch',isSignin=screen==='signin';
    const immersive=isWatch||isSignin;

    const navDefs=[['search','search','Search'],['following','favorite','Following'],['browse','home','Browse'],['games','sports_esports','Browse Games']];
    const navItems=navDefs.map(d=>this.navVM(d[0],d[1],d[2],navExpanded));
    const settingsItem=this.navVM('settings','settings','Settings',navExpanded);

    const acctFocused=s.focusId==='nav:account',u=s.auth.user;
    const acctAv=(si&&u&&u.avatar)?{background:this.cssUrl(u.avatar)+' center/cover no-repeat'}:{background:(si&&u)?this.agrad(u.hue!=null?u.hue:this.hueOf(u.name||'')):'#3a3a42'};
    const accountItem={fid:'nav:account',signedIn:si,showIcon:!si,
      initial:(si&&u&&!u.avatar)?u.name.slice(0,1).toUpperCase():'',
      name:(si&&u)?u.name:'Sign in', sub:si?'View account':'Sign in with a code',
      onClick:()=>this.click('nav:account'),onHover:()=>this.focus('nav:account'),
      style:{display:'flex',alignItems:'center',gap:'13px',height:'56px',padding:'0 12px',borderRadius:'12px',cursor:'pointer',transition:'background .15s,transform .12s,box-shadow .15s',marginBottom:'10px',whiteSpace:'nowrap',
        background:acctFocused?ACC:'#26262c',transform:acctFocused?'scale(1.03)':'none',boxShadow:acctFocused?'0 8px 22px color-mix(in srgb,'+ACC+' 50%,transparent)':'none'},
      avatarStyle:Object.assign({width:'34px',height:'34px',borderRadius:'50%',flex:'0 0 auto',display:'flex',alignItems:'center',justifyContent:'center',fontSize:'15px',fontWeight:800,color:'#fff'},acctAv),
      labelWrapStyle:{display:'flex',flexDirection:'column',lineHeight:'1.25',opacity:navExpanded?1:0,transition:'opacity .18s',overflow:'hidden'}};

    // ---- home ----
    const hch=(live&&s.home&&s.home.hero)||this.channels[0];
    const hfid='open:hero:'+(hch.login||hch.id),hfoc=s.focusId===hfid;
    const hero={fid:hfid,name:hch.name,title:hch.title,game:hch.game,viewers:this.fmt(hch.v),
      onClick:()=>this.click(hfid),onHover:()=>this.focus(hfid),
      style:Object.assign({position:'relative',height:'400px',borderRadius:'16px',overflow:'hidden',cursor:'pointer',transition:'transform .18s,box-shadow .18s'},
        hfoc?{transform:'scale(1.01)',boxShadow:'0 0 0 4px #fff,0 0 0 9px '+ACC+',0 28px 64px color-mix(in srgb,'+ACC+' 50%,transparent)'}:{boxShadow:'0 18px 50px rgba(0,0,0,.55)'}),
      bgStyle:{position:'absolute',inset:0,background:this.thumbBg(hch)},
      avatarStyle:{width:'42px',height:'42px',borderRadius:'50%',background:this.avatarBg(hch),backgroundColor:'#18181b',border:'2px solid rgba(255,255,255,.7)'}};
    let rows,homeCats;
    if(live&&s.home){
      rows=[];
      if(s.followingList&&s.followingList.length) rows.push({title:'Followed channels',items:s.followingList.map(c=>this.card('open:fr:'+c.login,c))});
      (s.home.rows||[]).forEach((rd,ri)=>rows.push({title:rd.title,items:(rd.items||[]).map(c=>this.card('open:r'+ri+':'+c.login,c))}));
      homeCats=(s.home.cats||[]).slice(0,8).map(c=>this.catCard('cat:'+c.id,c));
    }else{
      const rowDefs=[['Followed channels',[2,5,9,0,3,11]],['Live now',[6,7,8,1,10,12,4]],['Recommended for you',[13,14,15,3,8,1,5]]];
      rows=rowDefs.map((rd,ri)=>({title:rd[0],items:rd[1].map(i=>this.card('open:r'+ri+':'+this.channels[i].id,this.channels[i]))}));
      homeCats=this.categories.slice(0,8).map(c=>this.catCard('cat:'+c.id,c));
    }

    // ---- search ----
    const q=s.query.trim().toLowerCase();
    const hasQuery=q.length>0;
    let results=[],suggestions=[],popularCats=[],resultsEmpty=false;
    if(hasQuery){
      if(live){const sr=s.searchRes,ready=sr&&sr.q===s.query.trim();results=ready?sr.channels.map(c=>this.card('open:res:'+c.login,c)):[];resultsEmpty=ready&&sr.channels.length===0;}
      else{results=this.channels.filter(c=>c.name.toLowerCase().includes(q)||c.game.toLowerCase().includes(q)).map(c=>this.card('open:res:'+c.id,c));resultsEmpty=results.length===0;}
    }else{
      if(live&&s.home&&s.home.cats&&s.home.cats.length){suggestions=s.home.cats.slice(0,8).map(c=>this.sugVM(c.name.toLowerCase()));popularCats=s.home.cats.slice(0,6).map(c=>this.catCard('cat:'+c.id,c));}
      else{suggestions=['just chatting','speedrun','rivenfall','neon drift','irl','esports','cozy','card masters'].map(t=>this.sugVM(t));popularCats=this.categories.slice(0,6).map(c=>this.catCard('cat:'+c.id,c));}
    }
    const letters='ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789'.split('');
    const keys=letters.map(ch=>this.keyVM(ch,ch,false));
    const actionKeys=[this.keyVM('SPACE','Space',true,'space_bar'),this.keyVM('DEL','Delete',true,'backspace'),this.keyVM('CLEAR','Clear',true,'close')];

    // ---- games / category ----
    const catGrid=(live&&s.games?s.games:this.categories).map(c=>this.catCard('cat:'+c.id,c));
    let cc,catChannels,catArtStyle,catViewers;
    if(live){cc=s.cat||s.catCat||{name:'Category',hue:0,channels:[]};const chans=(s.cat&&s.cat.channels)||[];catChannels=chans.map(c=>this.card('open:cat:'+c.login,c));catArtStyle={width:'130px',height:'174px',borderRadius:'10px',background:this.boxBg(cc),flex:'0 0 auto',boxShadow:'0 12px 30px rgba(0,0,0,.5)'};catViewers=this.fmt(chans.reduce((a,c)=>a+(c.v||0),0));}
    else{cc=s.catCat||this.categories[0];catChannels=this.channels.map(c=>this.card('open:cat:'+c.id,Object.assign({},c,{game:cc.name})));catArtStyle={width:'130px',height:'174px',borderRadius:'10px',background:this.grad(cc.hue),flex:'0 0 auto',boxShadow:'0 12px 30px rgba(0,0,0,.5)'};catViewers=this.fmt(cc.v);}

    // ---- following ----
    let folChannels;
    if(live){folChannels=(s.followingList||[]).map(c=>this.card('open:fol:'+c.login,c));}
    else{const folList=['c2','c5','c9','c0','c3','c7','c11','c14','c1','c8'];folChannels=folList.map(id=>this.card('open:fol:'+id,this.channels.find(c=>c.id===id)));}
    const folSignin=this.btnVM('auth:signin',{primary:true,big:true,label:'Sign in',icon:'login'});

    // ---- settings ----
    const setLabels=['Show stream chat','Autoplay next stream','Theatre mode by default','Snap focus animations','High-contrast focus ring','Lower video quality (smoother)'];
    const settingsRows=setLabels.map((l,i)=>this.settingsVM(i,l,!!s.settings[i]));

    // ---- sign-in (device code) ----
    const codeChars=s.deviceCode.split('').map(ch=>({ch,style: ch==='-'
      ? {alignSelf:'center',color:'#6e6e78',fontSize:'26px',fontWeight:800,padding:'0 2px'}
      : {width:'40px',height:'50px',borderRadius:'9px',background:'#0e0e10',border:'1px solid #3a3a42',display:'flex',alignItems:'center',justifyContent:'center',fontSize:'25px',fontWeight:800,fontFamily:'ui-monospace,monospace',color:'#9147ff'}}));
    const qrStyle=(live&&this._qr)
      ? {width:'148px',height:'148px',borderRadius:'12px',background:'#fff '+this.cssUrl(this._qr)+' center/132px 132px no-repeat',flex:'0 0 auto',border:'1px solid #3a3a42'}
      : {width:'148px',height:'148px',borderRadius:'12px',background:'repeating-linear-gradient(45deg,#2a2a31,#2a2a31 7px,#202024 7px,#202024 14px)',display:'flex',alignItems:'center',justifyContent:'center',color:'#7a7a83',fontFamily:'ui-monospace,monospace',fontSize:'11px',flex:'0 0 auto',border:'1px solid #3a3a42'};
    const activateLabel=live?((s.verificationUri||'twitch.tv/activate').replace(/^https?:\/\//,'').replace(/\?.*$/,'')):'twitchtv.app/activate';
    const signinBtns={
      code:this.btnVM('auth:code',{primary:true,big:true,label: live?'Waiting for authorization…':"I've signed in — continue",icon:'check_circle'}),
      guest:this.btnVM('auth:guest',{ghost:true,big:true,label:'Browse as guest'})};

    // ---- account switcher ----
    const switcherProfiles=live?(si&&u?[Object.assign({},u)]:[]):this.profiles;
    const profileTiles=switcherProfiles.map(p=>this.profileVM(p));
    const addFocused=s.focusId==='user:add';
    const addTile={fid:'user:add',onClick:()=>this.click('user:add'),onHover:()=>this.focus('user:add'),
      style:Object.assign({display:'flex',flexDirection:'column',alignItems:'center',justifyContent:'center',width:'176px',padding:'24px 16px 20px',borderRadius:'16px',background:'transparent',border:'2px dashed #3a3a42',cursor:'pointer',transition:'transform .14s,box-shadow .14s,border-color .14s'},
        addFocused?{transform:'scale(1.05)',borderColor:ACC,boxShadow:'0 0 0 1px '+ACC}:{}),
      iconWrap:{width:'72px',height:'72px',borderRadius:'50%',display:'flex',alignItems:'center',justifyContent:'center',color:'#adadb8',background:'#26262c'}};
    const signOutBtn=this.btnVM('auth:signout',{label:'Sign out',icon:'logout',big:true});

    // ---- watch ----
    const wch=s.watch||hch;
    const isFol=live?!!s.following[wch.login]:!!s.following[wch.id];
    const hudOn=!s.maximized||s.hudVisible;
    const hudFade={opacity:hudOn?1:0,pointerEvents:hudOn?'auto':'none',transition:'opacity .3s ease',cursor:(s.maximized&&!hudOn)?'none':'auto'};
    const w={name:wch.name,title:wch.title,game:wch.game,viewers:this.fmt(wch.v),
      topHudStyle:Object.assign({position:'absolute',top:0,left:0,right:0,padding:'18px 22px',display:'flex',alignItems:'center',gap:'16px',background:'linear-gradient(180deg,rgba(0,0,0,.65),transparent)'},hudFade),
      botHudStyle:Object.assign({position:'absolute',left:0,right:0,bottom:0,padding:'18px 22px 22px',display:'flex',flexDirection:'column',gap:'14px',background:'linear-gradient(0deg,rgba(0,0,0,.86),transparent)'},hudFade),
      vignetteStyle:{position:'absolute',inset:0,background:'radial-gradient(120% 85% at 50% 42%, transparent 38%, rgba(0,0,0,.6))',pointerEvents:'none',opacity:hudOn?1:0,transition:'opacity .3s ease'},
      slotStyle:{position:'absolute',inset:0,background:live?'#000':'transparent'},
      videoStyle:Object.assign({position:'absolute',inset:0,background:this.thumbBg(wch)},motion?{animation:'amb 22s ease-in-out infinite alternate'}:{transform:'scale(1.06)'}),
      avatarStyle:{width:'52px',height:'52px',borderRadius:'50%',flex:'0 0 auto',background:this.avatarBg(wch),backgroundColor:'#18181b',border:'2px solid #2a2a31'},
      controls:{
        back:this.ctlVM('back',{icon:'arrow_back'}),
        play:this.ctlVM('play',{icon:s.play?'pause':'play_arrow'}),
        mute:this.ctlVM('mute',{icon:s.muted?'volume_off':'volume_up',on:s.muted}),
        cc:this.ctlVM('cc',{icon:'closed_caption',on:s.cc}),
        theatre:this.ctlVM('theatre',{icon:'aspect_ratio',on:s.theatre}),
        chat:this.ctlVM('chat',{icon:'forum',on:s.showChat}),
        fs:this.ctlVM('fs',{icon:s.maximized?'fullscreen_exit':'fullscreen',on:s.maximized})
      },
      follow:this.ctlVM('follow',{pill:true,label:isFol?'Following':'Follow',icon:'favorite',bg:isFol?'#3a3a42':ACC}),
      sub:this.ctlVM('sub',{pill:true,label:'Subscribe',icon:'star',bg:'#3a3a42'})};

    // ---- chat composer ----
    const composing=!!s.composing;
    const cbFoc=s.focusId==='ctl:compose',canChat=(si||!live);
    const composeBar={fid:'ctl:compose',onClick:()=>this.click('ctl:compose'),onHover:()=>this.focus('ctl:compose'),
      label:canChat?(s.chatDraft||'Send a message'):'Sign in to chat',
      style:{display:'flex',alignItems:'center',gap:'8px',background:'#0e0e10',border:'1px solid '+(cbFoc?ACC:'#2a2a31'),borderRadius:'9px',padding:'11px 13px',color:(canChat&&s.chatDraft)?'#efeff1':'#6e6e78',fontSize:'14px',cursor:'pointer',transition:'border-color .12s,box-shadow .12s',boxShadow:cbFoc?'0 0 0 2px '+ACC:'none'}};
    const composeSend=this.btnVM('ctl:send',{primary:true,label:'Send',icon:'send'});

    // ---- footer hints ----
    const dirBadge={display:'inline-flex',alignItems:'center',justifyContent:'center',minWidth:'42px',height:'24px',padding:'0 8px',borderRadius:'7px',background:'#2a2a31',color:'#dedee3',fontWeight:700,fontSize:'13px'};
    const btn=(letter,color,label)=>({badge:letter,label,badgeStyle:{display:'inline-flex',alignItems:'center',justifyContent:'center',width:'24px',height:'24px',borderRadius:'50%',background:color,color:'#0e0e10',fontWeight:800,fontSize:'13px'}});
    const navHint={badge:'↕ ↔',label:'Navigate',badgeStyle:dirBadge};
    const typing=(screen==='search'||composing);
    const footerHints=[navHint,btn('A','#3fcf8e',typing?'Type':'Select'),btn('B','#ff5a72','Back')];

    return {
      showNav:!immersive,
      railStyle:{position:'absolute',left:0,top:0,bottom:0,width:nw+'px',background:'#1c1c20',borderRight:'1px solid #2a2a31',display:'flex',flexDirection:'column',padding:'22px 16px 16px',gap:'6px',transition:'width .22s cubic-bezier(.2,.8,.2,1)',zIndex:30,overflow:'hidden'},
      mainStyle:{position:'absolute',top:0,bottom:0,right:0,left:(immersive?0:nw)+'px',overflowY:'auto',overflowX:'hidden',transition:'left .22s cubic-bezier(.2,.8,.2,1)',paddingBottom:'78px'},
      footerStyle:{position:'absolute',left:(immersive?0:nw)+'px',right:0,bottom:0,height:'54px',display:'flex',alignItems:'center',gap:'26px',padding:'0 34px',background:'linear-gradient(0deg,#0e0e10 35%,transparent)',zIndex:40,transition:'left .22s',pointerEvents:'none'},
      logoLabelStyle:{fontSize:'22px',fontWeight:800,color:'#efeff1',whiteSpace:'nowrap',opacity:navExpanded?1:0,transition:'opacity .18s'},
      navItems,settingsItem,accountItem,
      clock:s.clock,showClock:!immersive,
      isHome:screen==='home',isSearch:screen==='search',isGames:screen==='games',isCategory:screen==='category',isFollowing:screen==='following',isSettings:screen==='settings',isWatch,isSignin,isAccount:screen==='account',
      hero,rows,homeCats,
      query:s.query,queryEmpty:!hasQuery,hasQuery,noQuery:!hasQuery,resultsEmpty,results,suggestions,popularCats,keys,actionKeys,
      catGrid,catName:cc.name,catViewers,catChannels,catArtStyle,
      folSignedIn:si,folSignedOut:!si,folChannels,folSignin,
      settingsRows,
      codeChars,qrStyle,qrPlaceholder:!(live&&this._qr),activateLabel,signinBtns,profileTiles,addTile,signOutBtn,
      w,chat:s.chat||[],showChat:s.showChat,chatVisible:s.showChat&&!s.maximized,barVisible:!s.maximized,chatPlaceholder:(si||!live)?'Send a message':'Sign in to chat',
      composing,composeBar,composeSend,chatDraft:s.chatDraft||'',canCompose:canChat,noCompose:!canChat,
      footerHints
    };
  }
}
