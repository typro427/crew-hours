(function(){ if('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(function(){}); })();

(function(){
  var $ = function(id){ return document.getElementById(id); };
  var DAYS = ["Sun","Mon","Tue","Wed","Thu","Fri","Sat"];
  var LONG = ["Sunday","Monday","Tuesday","Wednesday","Thursday","Friday","Saturday"];
  var MON = ["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"];
  var pad2 = function(n){ return String(n).padStart(2,"0"); };

  // YYYY-MM-DD math in UTC (same as the server) so days never shift
  function toUTC(s){ var p=s.split("-").map(Number); return new Date(Date.UTC(p[0],p[1]-1,p[2])); }
  function shift(s,n){ var d=toUTC(s); d.setUTCDate(d.getUTCDate()+n); return d.toISOString().slice(0,10); }
  var settings = { weekStart: 1, mainLabel: "Work time", otherEnabled: true, otherLabel: "Other time", otherOptions: [], maxDaysBack: 14 };
  function weekStartOf(s){ return shift(s, -((toUTC(s).getUTCDay()-settings.weekStart+7)%7)); }
  function weekDates(ws){ var a=[]; for(var i=0;i<7;i++) a.push(shift(ws,i)); return a; }
  function short(s){ var d=toUTC(s); return MON[d.getUTCMonth()]+" "+d.getUTCDate(); }
  function fmt(h){ return (Math.round((Number(h)||0)*100)/100).toFixed(2); }
  function workHours(s,e,o,b){
    var h=spanHours(s,e); if(h===null) return null; if(!o||!b) return h;
    var m=function(t){ var p=t.split(":").map(Number); return p[0]*60+p[1]; }, base=m(s);
    var rel=function(t){ return (m(t)-base+1440)%1440; }, ro=rel(o), rb=rel(b), re=rel(e)||1440;
    if(!(ro>0 && ro<rb && rb<re)) return NaN;
    return Math.round((re-(rb-ro))/60*100)/100;
  }
  function spanHours(a,b){ if(!a||!b) return null; var x=a.split(":").map(Number), y=b.split(":").map(Number); var m=(y[0]*60+y[1])-(x[0]*60+x[1]); if(m<0) m+=1440; return Math.round(m/60*100)/100; }

  var token = null, today = null, maxBack = 14;
  var week = null, days = {}, sel = null, busy = false, locked = false;
  var isBoss = false, otherOptions = [], crewWeek = null, crewData = null, pick = null;
  function clock(t){ if(!t) return ""; var p=t.split(":").map(Number); return ((p[0]%12)||12)+":"+pad2(p[1])+(p[0]>=12?" PM":" AM"); }

  var SLUG = document.body.getAttribute("data-slug"), API = "/api/c/" + SLUG;
  var IN_APP = !!(window.CrewHoursAndroid || window.CrewHoursNative);   // inside the iPhone or Android app
  // Each old Apps Script call maps onto the company's REST API.
  var ROUTES = {
    login:           function(a){ return ["POST", "/login", { pin: a[0], app: !!(window.CrewHoursAndroid || window.CrewHoursNative) }]; },
    getMyWeek:       function(a){ return ["GET", "/week?start=" + encodeURIComponent(a[1]||"")]; },
    saveDay:         function(a){ return ["POST", "/day", { date:a[1],
                       work:  { start:a[2], end:a[3], summary:a[4], out:a[8], back:a[9] },
                       other: { start:a[5], end:a[6], summary:a[7], out:a[10], back:a[11], job:a[12] }, equip:a[13] }]; },
    clearDay:        function(a){ return ["DELETE", "/day/" + encodeURIComponent(a[1])]; },
    getCrewWeek:     function(a){ return ["GET", "/crew-week?start=" + encodeURIComponent(a[1]||"")]; },
    setWeekApproved: function(a){ return ["POST", "/approve", { weekStart:a[1], approved:a[2] }]; },
    getTasks:        function(a){ return ["GET", "/tasks?kind=" + (a[1]||"task")]; },
    getRoads:        function(a){ return ["GET", "/roads?kind=" + (a[1]||"road")]; },
    getReadings:     function(){ return ["GET", "/readings"]; },
    getMeters:       function(){ return ["GET", "/meters"]; },
    readMeter:       function(a){ return ["POST", "/meters/" + a[1] + "/read", { reading:a[2], quarter:a[3] }]; },
    searchMembers:   function(a){ return ["GET", "/members?q=" + encodeURIComponent(a[1]||"") + "&status=" + encodeURIComponent(a[2]||"")]; },
    logReadings:     function(a){ return ["POST", "/readings", a[1]]; },
    delReading:      function(a){ return ["DELETE", "/readings/" + a[1]]; },
    getRoad:         function(a){ return ["GET", "/roads/" + a[1]]; },
    logMow:          function(a){ return ["POST", "/roads/" + a[1] + "/mows", a[2]]; },
    delMow:          function(a){ return ["DELETE", "/mows/" + a[1]]; },
    newTask:         function(a){ return ["POST", "/tasks", a[1]]; },
    delTask:         function(a){ return ["DELETE", "/tasks/" + a[1]]; },
    addDayPhotos:    function(a){ return ["POST", "/day/" + a[1] + "/photos", { photos:a[2] }]; },
    delDayPhoto:     function(a){ return ["DELETE", "/day-photo/" + a[1]]; },
    getJobs:         function(a){ return ["GET", "/jobs" + (a[1] ? "?crew=" + a[1] : "")]; },
    jobAddresses:    function(){ return ["GET", "/jobs/addresses"]; },
    newJob:          function(a){ return ["POST", "/jobs", a[1]]; },
    saveJob:         function(a){ return ["PUT", "/jobs/" + a[1], a[2]]; },
    delJob:          function(a){ return ["DELETE", "/jobs/" + a[1]]; },
    delReceipt:      function(a){ return ["DELETE", "/receipts/" + a[1]]; },
    doneTask:        function(a){ return ["POST", "/tasks/" + a[1] + "/done", { notes:a[2], photos:a[3] }]; },
    arrivedTask:     function(a){ return ["POST", "/tasks/" + a[1] + "/arrived", { actualCost:a[2] }]; },
    progressTask:    function(a){ return ["POST", "/tasks/" + a[1] + "/progress", { notes:a[2], photos:a[3], clientRef:a[4] }]; },
    delUpdate:       function(a){ return ["DELETE", "/tasks/updates/" + a[1]]; },
    getDrives:       function(a){ return ["GET", "/drives?day=" + encodeURIComponent(a[1]||"")]; },
    checkRoad:       function(a){ return ["POST", "/drives/" + a[1], a[2]]; },
    drivePoints:     function(a){ return ["POST", "/drives/trip", a[1]]; },
    getDriveMap:     function(a){ return ["GET", "/drives/map?day=" + encodeURIComponent(a[1]||"")]; },
    getGate:         function(){ return ["GET", "/gate"]; },
    newGate:         function(a){ return ["POST", "/gate", a[1]]; },
    saveGate:        function(a){ return ["PUT", "/gate/" + a[1], a[2]]; },
    getFence:        function(){ return ["GET", "/fence"]; },
    fenceEvent:      function(a){ return ["POST", "/fence", a[1]]; }
  };
  // ---- Offline: saves wait in an outbox on the phone; the last lists loaded are kept so screens open with no signal. ----
  var QUEUE = { readMeter:"Meter reading", newTask:"Report", progressTask:"Progress photos", doneTask:"Marked done", newJob:"Address job", saveJob:"Address job", checkRoad:"Road checked", drivePoints:"Drive route", newGate:"Car checked in", saveGate:"Check-in fixed", fenceEvent:"Guard shack arrival/leaving" };
  var KEEP = { getMyWeek:1, getMeters:1, getJobs:1, jobAddresses:1, getTasks:1, getDrives:1, getGate:1 };
  var memBox=[], memCache={}, memId=1;
  var IDB=(function(){
    var dbp=null;
    function open(){
      if(!dbp) dbp=new Promise(function(ok,no){
        try{ var r=indexedDB.open("crewhours",1);
          r.onupgradeneeded=function(){ var d=r.result; d.createObjectStore("outbox",{ keyPath:"id", autoIncrement:true }); d.createObjectStore("cache"); };
          r.onsuccess=function(){ ok(r.result); }; r.onerror=function(){ no(r.error); };
        }catch(e){ no(e); }
      });
      return dbp;
    }
    function tx(store, mode, fn){
      return open().then(function(d){ return new Promise(function(ok,no){
        var t=d.transaction(store,mode), q=fn(t.objectStore(store)), out;
        if(q) q.onsuccess=function(){ out=q.result; };
        t.oncomplete=function(){ ok(out); }; t.onerror=t.onabort=function(){ no(t.error); };
      }); });
    }
    return {   // falls back to memory (lost if the app is closed) when the phone won't allow storage
      all:function(){ return tx("outbox","readonly",function(s){ return s.getAll(); }).catch(function(){ return memBox.slice(); }); },
      add:function(v){ return tx("outbox","readwrite",function(s){ return s.add(v); }).catch(function(){ v.id=memId++; memBox.push(v); }); },
      put:function(v){ return tx("outbox","readwrite",function(s){ return s.put(v); }).catch(function(){ memBox=memBox.map(function(x){ return x.id===v.id ? v : x; }); }); },
      del:function(id){ return tx("outbox","readwrite",function(s){ return s.delete(id); }).catch(function(){ memBox=memBox.filter(function(x){ return x.id!==id; }); }); },
      get:function(k){ return tx("cache","readonly",function(s){ return s.get(k); }).catch(function(){ return memCache[k]; }); },
      set:function(k,v){ return tx("cache","readwrite",function(s){ return s.put(v,k); }).catch(function(){ memCache[k]=v; }); },
      clearCache:function(){ memCache={}; return tx("cache","readwrite",function(s){ return s.clear(); }).catch(function(){}); }
    };
  })();
  function me_name(){ return $("who-name").textContent; }
  function keepKey(fn, args){ return SLUG+"|"+String(token||"").slice(-16)+"|"+fn+"|"+(fn==="getMyWeek" ? "" : JSON.stringify(args.slice(1))); }   // per sign-in; the last week loaded opens the app offline   // per sign-in; cleared on sign out
  function send(fn, args, tok){
    var r = ROUTES[fn](args), opts = { method: r[0], headers: { "x-ch": "1" } };
    if (tok) opts.headers.Authorization = "Bearer " + tok;
    if (r[2]) { opts.headers["Content-Type"] = "application/json"; opts.body = JSON.stringify(r[2]); }
    return fetch(API + r[1], opts).then(function(res){ return res.json().catch(function(){ return { error: "Something went wrong. Try again." }; }); });
  }
  function call(fn, args, ok, fail){
    function queue(){
      IDB.add({ fn:fn, args:args.slice(1), who:me_name(), slug:SLUG, label:QUEUE[fn], at:Date.now() }).then(function(){ drawOutbox(); ok({ queued:true }); });
    }
    if(QUEUE[fn] && token && navigator.onLine===false) return queue();
    send(fn, args, token)
      .then(function(res){
        if(res && !res.error){
          if(res.settings) applySettings(res.settings);
          if(KEEP[fn]) IDB.set(keepKey(fn,args), res);
          ok(res); if(outboxCount) flushSoon(); return;
        }
        var msg = (res && res.error) || "Something went wrong. Try again.";
        if(msg==="SESSION_EXPIRED"){ signOut("You were signed out. Enter your PIN again."); return; }
        fail(msg);
      }, function(){
        if(QUEUE[fn] && token) return queue();
        var msg = navigator.onLine ? "Couldn't reach the time log. Try again in a moment." : "No internet connection. Try again when you have signal.";
        if(KEEP[fn] && token) return IDB.get(keepKey(fn,args)).then(function(v){ if(v){ v.offline=true; ok(v); } else fail(msg); });
        fail(msg);
      });
  }
  // A saved-offline item that hasn't gone yet can still be changed (time out on a job made with no signal).
  function patchQueued(ref, patch){
    return IDB.all().then(function(list){
      var it=list.filter(function(x){ return x.args && x.args[0] && x.args[0].clientRef===ref; })[0];
      if(!it) return false;
      var body=it.args[0];
      Object.keys(patch).forEach(function(k){ if(k==="receipts") body.receipts=(body.receipts||[]).concat(patch.receipts||[]); else body[k]=patch[k]; });
      return IDB.put(it).then(function(){ return true; });
    });
  }
  function waiting(fn){ return IDB.all().then(function(list){ return list.filter(function(x){ return x.slug===SLUG && x.who===me_name() && x.fn===fn; }); }); }
  var outboxCount=0, outboxFailed=[], flushing=false, flushTimer=null;
  function drawOutbox(){
    IDB.all().then(function(list){
      var mine=list.filter(function(x){ return x.slug===SLUG; }), here=mine.filter(function(x){ return x.who===me_name(); });
      outboxCount=here.length;
      var box=$("outbox"); box.innerHTML="";
      if(!token || (!mine.length && !outboxFailed.length)){ box.hidden=true; return; }
      box.hidden=false;
      if(here.length){
        var kinds={}; here.forEach(function(x){ kinds[x.label]=(kinds[x.label]||0)+1; });
        box.appendChild(el("b","", "📶 "+here.length+" saved on this phone"));
        box.appendChild(el("span","", Object.keys(kinds).map(function(k){ return kinds[k]+" × "+k.toLowerCase(); }).join(", ")+". "+(navigator.onLine===false ? "They'll send when you have signal." : "Sending when the connection is back.")));
        var b=el("button","ghost","Send now"); b.type="button"; b.onclick=function(){ flush(true); }; box.appendChild(b);
      }
      var others=mine.length-here.length;
      if(others) box.appendChild(el("span","", others+" saved by someone else on this phone. They go when that person signs in."));
      outboxFailed.forEach(function(f){ box.appendChild(el("span","err", "Couldn't send "+f.label.toLowerCase()+": "+f.msg)); });
      if(outboxFailed.length){ var x=el("button","ghost","OK"); x.type="button"; x.onclick=function(){ outboxFailed=[]; drawOutbox(); }; box.appendChild(x); }
    });
  }
  function flushSoon(){ clearTimeout(flushTimer); flushTimer=setTimeout(function(){ flush(false); }, 800); }
  function flush(loud){
    if(flushing || !token) return;
    flushing=true; var sent=0, tok=token, who=me_name();
    IDB.all().then(function(list){
      var todo=list.filter(function(x){ return x.slug===SLUG && x.who===who; });
      function next(){
        var it=todo.shift();
        if(!it) return done(true);
        send(it.fn, [tok].concat(it.args), tok).then(function(res){
          if(res && res.error==="SESSION_EXPIRED") return done(false);
          if(res && res.error){ outboxFailed.push({ label:it.label, msg:res.error }); }
          else sent++;
          IDB.del(it.id).then(next);
        }, function(){ done(false); });
      }
      function done(all){
        flushing=false; drawOutbox();
        if(sent) refreshVisible();
        if(!all && loud) say($("outbox-st"),"Still no connection. It'll keep trying.","err");
        if(!all) { clearTimeout(flushTimer); flushTimer=setTimeout(function(){ flush(false); }, 60000); }
      }
      next();
    });
  }
  function refreshVisible(){
    if(!$("job-screen").hidden) jobBoard.load();
    if(!$("water-screen").hidden){ if(waterTab==="meters") loadMeters(); if(waterTab==="repairs") repairBoard.load(); }
    if(!$("task-screen").hidden) taskBoard.load();
    if(!$("order-screen").hidden) orderBoard.load();
  }
  window.addEventListener("online", function(){ drawOutbox(); flushSoon(); });

  // ---- phone notifications (Web Push) ----
  var pushReg=null;
  var isIOS=/iP(hone|ad|od)/.test(navigator.userAgent), standalone=window.matchMedia && window.matchMedia("(display-mode: standalone)").matches || navigator.standalone===true;
  // inside the iPhone app: Apple notifications through the app instead of Web Push
  var NATIVE = window.CrewHoursNative && window.CrewHoursNative.platform==="ios" ? window.CrewHoursNative : null, nativeTok=null;
  function nativeOff(v){ try{ if(v===undefined) return localStorage.getItem("pushOff:"+SLUG)==="1"; if(v) localStorage.setItem("pushOff:"+SLUG,"1"); else localStorage.removeItem("pushOff:"+SLUG); }catch(e){ return false; } }
  function pushSupported(){ return !!NATIVE || ("serviceWorker" in navigator && "PushManager" in window && "Notification" in window); }
  function b64key(s){ var p="=".repeat((4-s.length%4)%4), raw=atob((s+p).replace(/-/g,"+").replace(/_/g,"/")), a=new Uint8Array(raw.length); for(var i=0;i<raw.length;i++) a[i]=raw.charCodeAt(i); return a; }
  function later(){ try{ return Number(localStorage.getItem("pushLater:"+SLUG)||0) > Date.now(); }catch(e){ return false; } }
  function setBell(on){ var b=$("bell"); b.hidden=false; b.textContent = on ? "🔔" : "🔕"; b.title = on ? "Notifications are on. Tap to turn off." : "Turn on notifications"; b.dataset.on = on ? "1" : ""; }
  function pushCheck(){
    if(!token) return;
    if(!pushSupported()){
      $("bell").hidden=true;
      if(isIOS && !standalone && !later()){ $("pushask").hidden=false; $("push-on").hidden=true; $("pushask-text").textContent="On iPhone: tap the Share button, then Add to Home Screen. Open Crew Hours from your home screen and turn on notifications there."; }
      return;
    }
    if(NATIVE){
      NATIVE.onPush=function(r){
        if(r.token) nativeTok=r.token;
        if(r.status==="granted" && r.token && !nativeOff()){ setBell(true); $("pushask").hidden=true; api("POST","/push/apple",{ token:r.token, sandbox:!!r.sandbox }).catch(function(){}); return; }
        setBell(false);
        $("pushask").hidden = later() || r.status==="denied" || nativeOff();
        if(r.status==="denied") $("bell").title="Notifications are off for Crew Hours in your phone's Settings.";
      };
      NATIVE.post({ type:"push.status" });
      return;
    }
    navigator.serviceWorker.ready.then(function(reg){ pushReg=reg; return reg.pushManager.getSubscription(); }).then(function(sub){
      setBell(!!sub && Notification.permission==="granted");
      if(sub){ api("POST","/push",{ subscription: sub.toJSON() }).catch(function(){}); $("pushask").hidden=true; return; }   // keep it linked to whoever is signed in
      $("pushask").hidden = later() || Notification.permission==="denied";
      if(Notification.permission==="denied") $("bell").title="Notifications are blocked in this phone's settings.";
    }).catch(function(){});
  }
  function api(method, path, body){ return fetch(API+path,{ method:method, headers:{ "x-ch":"1", "Content-Type":"application/json", Authorization:"Bearer "+token }, body: body ? JSON.stringify(body) : undefined }).then(function(r){ return r.json().then(function(j){ if(!r.ok) throw new Error(j.error||"Something went wrong."); return j; }); }); }
  function pushOn(){
    if(!pushSupported()) return;
    say($("push-status"),"Turning on…");
    if(NATIVE){
      nativeOff(false);
      NATIVE.onPush=function(r){
        if(!r.token){ say($("push-status"), r.status==="denied" ? "Notifications are off for Crew Hours. Turn them on in Settings \u203a Notifications \u203a Crew Hours." : (r.error || "Notifications couldn't be turned on. Try again."),"err"); return; }
        nativeTok=r.token;
        api("POST","/push/apple",{ token:r.token, sandbox:!!r.sandbox, test:true })
          .then(function(){ $("pushask").hidden=true; setBell(true); say($("push-status"),""); say($("outbox-st"),"Notifications are on. You should get a test one now.","ok"); })
          .catch(function(e){ say($("push-status"),e.message,"err"); });
      };
      NATIVE.post({ type:"push.enable" });
      return;
    }
    Notification.requestPermission().then(function(p){
      if(p!=="granted") throw new Error(p==="denied" ? "Notifications are blocked. Turn them on for this app in your phone's settings." : "Tap Allow to get notifications.");
      return Promise.all([navigator.serviceWorker.ready, api("GET","/push")]);
    }).then(function(x){ pushReg=x[0]; return x[0].pushManager.subscribe({ userVisibleOnly:true, applicationServerKey:b64key(x[1].key) }); })
      .then(function(sub){ return api("POST","/push",{ subscription: sub.toJSON(), test:true }); })
      .then(function(){ $("pushask").hidden=true; setBell(true); say($("push-status"),""); say($("outbox-st"),"Notifications are on. You should get a test one now.","ok"); })
      .catch(function(e){ say($("push-status"),e.message,"err"); });
  }
  function pushForget(){
    if(NATIVE){
      nativeOff(true);
      if(nativeTok && token) fetch(API+"/push/off",{ method:"POST", headers:{ "x-ch":"1", "Content-Type":"application/json", Authorization:"Bearer "+token }, body: JSON.stringify({ endpoint:"apns:"+String(nativeTok).toLowerCase() }) }).catch(function(){});
      $("bell").hidden=true; return;
    }
    if(!pushReg || !token) return;
    var t=token;
    pushReg.pushManager.getSubscription().then(function(sub){ if(!sub) return;
      fetch(API+"/push/off",{ method:"POST", headers:{ "x-ch":"1", "Content-Type":"application/json", Authorization:"Bearer "+t }, body: JSON.stringify({ endpoint: sub.endpoint }) }).catch(function(){});
      return sub.unsubscribe(); }).catch(function(){});
    $("bell").hidden=true;
  }
  // a notification tapped while the app is already open only changes the #tab part of the address
  window.addEventListener("hashchange", function(){ if(token && /^#(tasks|water|orders|jobs|roads)$/.test(location.hash)) showScreen(homeScreen()); });
  $("push-on").onclick=pushOn;
  if(NATIVE){ $("native-change").hidden=false; $("native-change-btn").onclick=function(){ NATIVE.post({ type:"setup" }); }; }   // the iPhone app: back to its crew link screen
  if(window.CrewHoursAndroid){ $("native-change").hidden=false; $("native-change-btn").onclick=function(){ window.CrewHoursAndroid.setup(); }; }   // the Android app: the same
  $("push-later").onclick=function(){ try{ localStorage.setItem("pushLater:"+SLUG, String(Date.now()+14*864e5)); }catch(e){} $("pushask").hidden=true; };
  $("bell").onclick=function(){
    if($("bell").dataset.on){ pushForget(); setBell(false); say($("outbox-st"),"Notifications are off on this phone.","ok"); }
    else pushOn();
  };
  window.addEventListener("offline", drawOutbox);
  var LONGD = ["Sunday","Monday","Tuesday","Wednesday","Thursday","Friday","Saturday"];
  function applySettings(s){
    settings = s;
    $("lbl-main").textContent = s.mainLabel; $("lbl-other").textContent = s.otherLabel;
    $("seg").className = "seg" + (s.otherEnabled ? "" : " single");
    var span = LONGD[s.weekStart] + " to " + LONGD[(s.weekStart+6)%7];
    $("wk-sub").textContent = "Week runs " + span; $("cw-sub").textContent = "Everyone's hours, " + span;
    setOptions(s.otherOptions || []);
    $("ojob-in").parentNode.hidden = !(s.otherOptions && s.otherOptions.length);
    if(!s.otherEnabled) showTab("work");
  }
  function setStatus(id,msg,cls){ var s=$(id); s.textContent=msg||""; s.className="status"+(cls?" "+cls:""); }

  // ---- PIN pad ----
  var pin = "";
  function drawDots(){ Array.prototype.forEach.call($("dots").children, function(d,i){ d.className = i<pin.length ? "on" : ""; }); }
  function press(k){
    if(busy) return;
    if(k==="clear") pin="";
    else if(k==="back") pin=pin.slice(0,-1);
    else if(pin.length<4) pin+=k;
    drawDots(); setStatus("pin-status","");
    if(pin.length===4) submitPin();
  }
  $("pad").addEventListener("click", function(e){ var b=e.target.closest("button"); if(b) press(b.getAttribute("data-k")); });
  document.addEventListener("keydown", function(e){
    if($("pin-screen").hidden) return;
    if(/^\d$/.test(e.key)) press(e.key); else if(e.key==="Backspace") press("back");
  });
  function submitPin(){
    busy = true; setStatus("pin-status","Checking…");
    call("login",[pin], function(res){
      busy=false; token=res.token; today=res.today; isBoss=!!res.manager; if(res.features) features=res.features;
      try{ sessionStorage.setItem("crewToken:"+SLUG, token); if(IN_APP) localStorage.setItem("crewToken:"+SLUG, token); }catch(e){}
      pin=""; drawDots();
      enterLog(res.name);
    }, function(msg){ busy=false; pin=""; drawDots(); setStatus("pin-status",msg,"err"); });
  }

  // Where to land: the boss sees the crew week; someone without a time sheet lands on their first tab.
  // Billables-only (Bill's Android app opens ?only=jobs): just the address jobs screen, no other tabs
  var ONLY=null;
  try{ if(/[?&]only=jobs\b/.test(location.search)) localStorage.setItem("only:"+SLUG,"jobs"); else if(/[?&]only=all\b/.test(location.search)) localStorage.removeItem("only:"+SLUG); ONLY=localStorage.getItem("only:"+SLUG); }catch(e){ ONLY=/[?&]only=jobs\b/.test(location.search) ? "jobs" : null; }
  if(ONLY){ document.body.classList.add("only-jobs"); document.title="Bill\u2019s Billables"; }
  function homeScreen(){
    if(ONLY) return "jobs";
    // opened from a phone notification: go to that tab if they can use it
    var h=(location.hash||"").slice(1), TABS={ tasks:"tab-tasks", water:"tab-water", orders:"tab-orders", jobs:"tab-jobs", roads:"tab-roads", drives:"tab-drives", gate:"tab-gate" };
    if(TABS[h] && !$(TABS[h]).hidden){ try{ history.replaceState(null,"",location.pathname); }catch(e){} return h; }
    if(isBoss) return "crew";
    if(features.gate) return "gate";   // guards start at the gate
    if(features.hours!==false) return "mine";
    return features.jobs ? "jobs" : features.tasks ? "tasks" : features.orders ? "orders" : "water";
  }
  function signOut(msg){
    IDB.clearCache(); outboxFailed=[]; $("bell").hidden=true; $("pushask").hidden=true;
    token=null; accessLoaded=false; try{ sessionStorage.removeItem("crewToken:"+SLUG); localStorage.removeItem("crewToken:"+SLUG); }catch(e){}
    $("log-screen").hidden=true; $("crew-screen").hidden=true; $("task-screen").hidden=true; $("road-screen").hidden=true; $("drive-screen").hidden=true; $("water-screen").hidden=true; $("member-screen").hidden=true; $("gate-screen").hidden=true; gateBoard.reset(); gateBoard.data=null; $("g-list").innerHTML=""; $("order-screen").hidden=true; $("job-screen").hidden=true; jobBoard.jobs=[]; jobBoard.addrs=null; $("m-list").innerHTML=""; $("m-q").value=""; $("tabs").hidden=true; $("who").hidden=true; $("pin-screen").hidden=false;
    isBoss=false; crewData=null;
    setStatus("pin-status", msg||"");
  }
  $("logout").onclick = function(){ pushForget(); fence.signOut(); signOut(""); };   // someone else will use this phone: stop this person's notifications here

  // ---- log screen ----
  function enterLog(name){
    $("who-name").textContent = name; $("who").hidden=false;
    $("pin-screen").hidden=true; showScreen(homeScreen()); drawOutbox(); flushSoon(); pushCheck();
    loadWeek(weekStartOf(today || new Date().toISOString().slice(0,10)), today);
  }
  function setOptions(list){
    if(!list || (list.join("|")===otherOptions.join("|") && $("ojob-in").options.length>1)) return;
    otherOptions = list.slice();
    var s=$("ojob-in"), keep=s.value; s.innerHTML='<option value="">Choose one…</option>';
    otherOptions.forEach(function(o){ var op=document.createElement("option"); op.value=o; op.textContent=o; s.appendChild(op); });
    s.value=keep;
  }
  function showScreen(which){
    $("tabs").hidden = false; $("tab-crew").hidden = !isBoss;
    $("tab-mine").setAttribute("aria-selected", which==="mine");
    $("tab-tasks").setAttribute("aria-selected", which==="tasks");
    $("tab-roads").setAttribute("aria-selected", which==="roads");
    $("road-screen").hidden = which!=="roads";
    $("tab-drives").setAttribute("aria-selected", which==="drives");
    $("drive-screen").hidden = which!=="drives";
    if(which==="drives") driveBoard.load();
    $("tab-water").setAttribute("aria-selected", which==="water");
    $("water-screen").hidden = which!=="water";
    $("tab-gate").setAttribute("aria-selected", which==="gate");
    $("gate-screen").hidden = which!=="gate";
    if(which==="gate") gateBoard.load();
    $("tab-members").setAttribute("aria-selected", which==="members");
    $("member-screen").hidden = which!=="members";
    $("tab-jobs").setAttribute("aria-selected", which==="jobs");
    $("job-screen").hidden = which!=="jobs";
    if(which==="jobs") jobBoard.load();
    $("tab-orders").setAttribute("aria-selected", which==="orders");
    $("order-screen").hidden = which!=="orders";
    $("tab-crew").setAttribute("aria-selected", which==="crew");
    $("log-screen").hidden = which!=="mine";
    $("task-screen").hidden = which!=="tasks";
    $("crew-screen").hidden = which!=="crew";
    if(which==="crew") loadCrew(crewWeek || weekStartOf(today || new Date().toISOString().slice(0,10)));
    if(which==="tasks") taskBoard.load();
    if(which==="roads") roadBoard.load();
    if(which==="water") showWater(waterTab);
    if(which==="members") searchMembers();
    if(which==="orders") orderBoard.load();
  }
  $("tab-orders").onclick = function(){ showScreen("orders"); };
  $("tab-jobs").onclick = function(){ showScreen("jobs"); };
  $("tab-members").onclick = function(){ showScreen("members"); };
  $("tab-gate").onclick = function(){ showScreen("gate"); };
  $("tab-roads").onclick = function(){ roadBoard.reset(); showScreen("roads"); };
  $("tab-water").onclick = function(){ showScreen("water"); };
  $("tab-drives").onclick = function(){ showScreen("drives"); };
  $("tab-cw").onclick = function(){ location.href = "compliance"; };
  $("tab-pk").onclick = function(){ location.href = "packages"; };
  $("tab-mine").onclick = function(){ showScreen("mine"); if(week) loadWeek(week, sel); };
  $("tab-tasks").onclick = function(){ showScreen("tasks"); };
  $("tab-crew").onclick = function(){ showScreen("crew"); };
  function loadWeek(ws, select){
    setStatus("save-status","Loading…");
    call("getMyWeek",[token, ws], function(res){ applyWeek(res, select); setStatus("save-status",""); },
      function(msg){ setStatus("save-status",msg,"err"); });
  }
  function applyWeek(res, select){
    if(res.name) $("who-name").textContent = res.name;
    if(res.manager!==undefined && !!res.manager!==isBoss){ isBoss=!!res.manager; $("tab-crew").hidden=!isBoss; }
    applyAccess(res);
    week=res.weekStart; days=res.days||{}; today=res.today; rbWeek={ list:res.receipts||[], total:res.receiptTotal||0 }; maxBack=(res.maxDaysBack!=null?res.maxDaysBack:settings.maxDaysBack); locked=!!res.locked;
    $("who-name").textContent = res.name; $("who").hidden=false;
    var dates = weekDates(week);
    sel = select && dates.indexOf(select)!==-1 ? select : (dates.indexOf(today)!==-1 ? today : dates[6]);
    if(sel>today) sel=today;
    drawWeek(); drawDay();
  }
  function editable(d){ return d<=today && d>=shift(today,-maxBack); }
  function drawWeek(){
    $("wk-label").textContent = short(week)+" – "+short(shift(week,6));
    $("wk-next").disabled = week >= weekStartOf(today);
    $("wk-prev").disabled = shift(week,-1) < shift(today,-maxBack);
    var strip=$("strip"); strip.innerHTML="";
    weekDates(week).forEach(function(d){
      var e=days[d], b=document.createElement("button"), dt=toUTC(d);
      var isOpen = e && (e.open || e.oOpen) && !(dayTotal(e)>0);
      b.className="day"+(e?"":" empty")+(isOpen?" open":"")+(d===today?" today":"");
      b.setAttribute("aria-pressed", d===sel);
      b.disabled = !editable(d);
      b.innerHTML='<span class="dn"></span><span class="dd"></span><span class="dh"></span>';
      b.children[0].textContent=DAYS[dt.getUTCDay()];
      b.children[1].textContent=dt.getUTCDate();
      b.children[2].textContent= isOpen ? "on" : e ? fmt(dayTotal(e)) : "–";
      b.onclick=function(){ sel=d; drawWeek(); drawDay(); setStatus("save-status",""); };
      strip.appendChild(b);
    });
    var tot=0, eqt={}; Object.keys(days).forEach(function(k){ tot+=dayTotal(days[k]); var q=days[k].equip||{}; ["tractor","excavator","loads"].forEach(function(x){ if(q[x]) eqt[x]=Math.round(((eqt[x]||0)+q[x])*100)/100; }); });
    $("my-total").textContent = fmt(tot)+" h";
    var et=$("eq-week");
    et.textContent = Object.keys(eqt).length ? "Equipment this week: "+equipText(eqt) : ""; et.hidden=!Object.keys(eqt).length;
  }
  function drawDay(){
    var e=days[sel], dt=toUTC(sel);
    $("day-title").textContent = LONG[dt.getUTCDay()]+", "+MON[dt.getUTCMonth()]+" "+dt.getUTCDate()+(sel===today?" · Today":"");
    $("start-in").value = e ? (e.start||"") : "";
    $("end-in").value = e ? (e.end||"") : "";
    $("summary-in").value = e ? (e.summary||"") : "";
    $("ostart-in").value = e ? (e.oStart||"") : "";
    $("oend-in").value = e ? (e.oEnd||"") : "";
    $("osummary-in").value = e ? (e.oSummary||"") : "";
    var eq=(e && e.equip) || {};
    $("equip-box").hidden = !features.equip;
    $("eq-tractor").value = eq.tractor || ""; $("eq-excavator").value = eq.excavator || ""; $("eq-loads").value = eq.loads || "";
    $("out-in").value = e ? (e.outT||"") : "";
    $("back-in").value = e ? (e.inT||"") : "";
    showBreak(!!(e && e.outT));
    $("ojob-in").value = e ? (e.oJob||"") : "";
    $("oout-in").value = e ? (e.oOutT||"") : "";
    $("oback-in").value = e ? (e.oInT||"") : "";
    showOBreak(!!(e && e.oOutT));
    $("clear").hidden = !e || locked;
    $("lock-note").hidden = !locked;
    ["start-in","end-in","out-in","back-in","summary-in","eq-tractor","eq-excavator","eq-loads","ojob-in","ostart-in","oend-in","oout-in","oback-in","osummary-in","save","break-add","obreak-add","break-remove","obreak-remove"]
      .forEach(function(id){ $(id).disabled = locked; });
    showTab(e && !(e.hours>0) && e.oHours>0 ? "other" : "work");
    showCalc(); drawDayPhotos(); drawReceipts();
  }
  // ---- receipts to be paid back ----
  var rbWeek={ list:[], total:0 }, rbPick=null;
  function money(n){ return "$"+Number(n||0).toFixed(2).replace(/\B(?=(\d{3})+(?!\d))/g, ","); }
  function rbItem(r, canRemove, onRemove, extra){
    var row=el("div","rb-item"+(r.declined?" declined":"")), im=el("img"), mid=el("div"), amt=el("div","amt",money(r.amount));
    im.alt="Receipt"; photoInto(im, r.id, "reimb"); im.onclick=function(){ if(im.src) viewer(im.src); };
    mid.appendChild(el("div","",r.what)); mid.appendChild(el("div","sub",dayLabel(r.day)));
    if(r.declined) mid.appendChild(el("div","no","Not paid back"+(r.note?": "+r.note:"")));
    if(canRemove){ var x=el("button","linkbtn","Remove"); x.type="button"; x.onclick=function(){
      if(x.textContent!=="Tap again to remove"){ x.textContent="Tap again to remove"; setTimeout(function(){ x.textContent="Remove"; },3000); return; } onRemove(x); }; mid.appendChild(x); }
    if(extra) extra(mid);
    row.appendChild(im); row.appendChild(mid); row.appendChild(amt);
    return row;
  }
  function drawReceipts(){
    var list=$("rb-list"); list.innerHTML="";
    rbWeek.list.forEach(function(r){ list.appendChild(rbItem(r, !locked && !r.declined, function(btn){
      btn.disabled=true; say($("rb-status"),"Removing…");
      api("DELETE","/reimburse/"+r.id).then(function(res){ applyWeek(res, sel); say($("rb-status"),"Removed.","ok"); }).catch(function(e){ btn.disabled=false; say($("rb-status"),e.message,"err"); });
    })); });
    $("rb-sum").hidden=!rbWeek.list.length; $("rb-total").textContent=money(rbWeek.total);
    $("rb-add").hidden=locked || !$("rb-form").hidden;
    if(locked) $("rb-form").hidden=true;
  }
  $("rb-add").onclick=function(){
    if(!rbPick){ rbPick=photoPicker(1, $("rb-status"), "📷 Picture of the receipt"); $("rb-pic").appendChild(rbPick.el); rbPick.el.querySelector("input").setAttribute("capture","environment"); rbPick.el.querySelector("input").multiple=false; }
    var ds=$("rb-day"); ds.innerHTML="";
    weekDates(week).filter(function(d){ return d<=today; }).reverse().forEach(function(d){ var o=el("option","",dayLabel(d)+(d===today?" (today)":"")); o.value=d; ds.appendChild(o); });
    ds.value = sel<=today ? sel : today;
    $("rb-form").hidden=false; $("rb-add").hidden=true; say($("rb-status"),"");
  };
  $("rb-cancel").onclick=function(){ $("rb-form").hidden=true; $("rb-add").hidden=locked; if(rbPick) rbPick.clear(); };
  $("rb-form").onsubmit=function(ev){
    ev.preventDefault();
    var pics=rbPick ? rbPick.get() : [];
    if(!pics.length) return say($("rb-status"),"Take a picture of the receipt first.","err");
    $("rb-save").disabled=true; say($("rb-status"),"Saving…");
    api("POST","/reimburse",{ day:$("rb-day").value, amount:$("rb-amt").value, what:$("rb-what").value, photo:pics[0] })
      .then(function(res){ $("rb-save").disabled=false; $("rb-amt").value=""; $("rb-what").value=""; rbPick.clear(); $("rb-form").hidden=true; applyWeek(res, sel); say($("rb-status"),"Saved. It's paid back with this week's pay.","ok"); })
      .catch(function(e){ $("rb-save").disabled=false; say($("rb-status"),e.message,"err"); });
  };
  // ---- photos of the day's work ----
  function drawDayPhotos(){
    var e=days[sel], pics=(e && e.photos) || [], th=$("dp-thumbs"); th.innerHTML="";
    setStatus("dp-status","");
    $("dp-hint").textContent = !e ? "(save your hours first)" : pics.length ? "("+pics.length+" of 6)" : "(optional)";
    pics.forEach(function(id){
      var x=document.createElement("div"); x.className="x"; var im=document.createElement("img"); im.alt="Photo"; photoInto(im, id, "day");
      im.onclick=function(){ if(im.src) viewer(im.src); }; x.appendChild(im);
      if(!locked){ var del=document.createElement("button"); del.type="button"; del.textContent="×"; del.setAttribute("aria-label","Remove photo");
        del.onclick=function(){ if(busy) return; busy=true; var d=sel; setStatus("dp-status","Removing…");
          call("delDayPhoto",[token, id], function(res){ busy=false; applyWeek(res, d); }, function(msg){ busy=false; setStatus("dp-status",msg,"err"); }); };
        x.appendChild(del); }
      th.appendChild(x);
    });
    $("dp-add").hidden = !e || locked || pics.length>=6;
  }
  $("dp-file").onchange = function(){
    var e=days[sel], room=6-((e && e.photos) || []).length, d=sel;
    var files=Array.prototype.slice.call(this.files||[], 0, Math.max(0, room)); this.value="";
    if(!files.length || busy) return;
    busy=true; setStatus("dp-status","Adding photos…");
    var pics=[];
    files.reduce(function(p, f){ return p.then(function(){ return shrink(f).then(function(x){ pics.push(x); }); }); }, Promise.resolve())
      .then(function(){
        call("addDayPhotos",[token, d, pics], function(res){ busy=false; applyWeek(res, d); setStatus("dp-status","Photos added.","ok"); },
          function(msg){ busy=false; setStatus("dp-status",msg,"err"); });
      }).catch(function(err){ busy=false; setStatus("dp-status",err.message,"err"); });
  };
  function dayTotal(e){ return e.total!=null ? Number(e.total) : (Number(e.hours)||0)+(Number(e.oHours)||0); }
  // overlapping time on the two tabs only counts once (the server clocks you out of the main job for it)
  function hm(t){ return /^\d{2}:\d{2}$/.test(t||"") ? Number(t.slice(0,2))*60+Number(t.slice(3,5)) : null; }
  function stretches(s0,e0,o0,b0){
    var s=hm(s0), e=hm(e0); if(s===null||e===null) return [];
    var up=function(t){ var m=hm(t); return m===null ? null : (m<s ? m+1440 : m); };
    if(e<=s) e+=1440; var o=up(o0), b=up(b0);
    return (o!==null && b!==null && o<b) ? [[s,o],[b,e]] : [[s,e]];
  }
  function overlapH(){
    var a=stretches($("start-in").value,$("end-in").value,$("out-in").value,$("back-in").value), b=stretches($("ostart-in").value,$("oend-in").value,$("oout-in").value,$("oback-in").value), n=0;
    a.forEach(function(x){ b.forEach(function(y){ n+=Math.max(0, Math.min(x[1],y[1])-Math.max(x[0],y[0])); }); });
    return n/60;
  }
  function showCalc(){
    var w=workHours($("start-in").value,$("end-in").value,$("out-in").value,$("back-in").value);
    var o=workHours($("ostart-in").value,$("oend-in").value,$("oout-in").value,$("oback-in").value);
    if(w!==null && isNaN(w)) w=spanHours($("start-in").value,$("end-in").value);
    if(o!==null && isNaN(o)) o=spanHours($("ostart-in").value,$("oend-in").value);
    var wOpen = $("start-in").value && !$("end-in").value, oOpen = $("ostart-in").value && !$("oend-in").value;
    $("seg-work-h").textContent = wOpen ? "on" : w ? fmt(w) : "";
    $("seg-other-h").textContent = oOpen ? "on" : o ? fmt(o) : "";
    var ov = (!wOpen && !oOpen) ? overlapH() : 0;
    if(ov && w) w=Math.max(0, w-ov);
    // tractor and excavator hours come off the work hours
    var eqH = features.equip ? (parseFloat($("eq-tractor").value)||0)+(parseFloat($("eq-excavator").value)||0) : 0, eqOver = false;
    if(eqH && w && !wOpen){ eqOver = eqH > w + 0.001; w = Math.max(0, Math.round((w-eqH)*100)/100); }
    $("seg-work-h").textContent = wOpen ? "on" : w ? fmt(w) : "";
    var sum = (w||0)+(o||0);
    $("hours-out").textContent = ov ? fmt(sum)+" (overlap counted once)" : (wOpen||oOpen) ? (sum ? fmt(sum)+" + in progress" : "In progress") : (w===null && o===null) ? "–" : fmt(sum);
    var en=$("eq-note"); if(en){ en.textContent = eqOver ? "Equipment hours are more than the hours worked." : eqH && !wOpen && $("end-in").value ? fmt(eqH)+" h of equipment taken off the day total." : eqH ? "Equipment hours come off the day total when you add your end time." : ""; en.className = "eq-line"+(eqOver?" err":""); }
  }
  function showTab(which){
    $("seg-work").setAttribute("aria-selected", which==="work");
    $("seg-other").setAttribute("aria-selected", which==="other");
    $("panel-work").hidden = which!=="work";
    $("panel-other").hidden = which!=="other";
  }
  $("seg-work").onclick = function(){ showTab("work"); };
  $("seg-other").onclick = function(){ showTab("other"); };
  $("eq-tractor").oninput = $("eq-excavator").oninput = showCalc;
  $("start-in").oninput = $("end-in").oninput = $("ostart-in").oninput = $("oend-in").oninput = $("out-in").oninput = $("back-in").oninput = $("oout-in").oninput = $("oback-in").oninput = showCalc;
  function showOBreak(on){ $("obreak-box").hidden=!on; $("obreak-add").hidden=on; }
  $("obreak-add").onclick = function(){ showOBreak(true); $("oout-in").focus(); };
  $("obreak-remove").onclick = function(){ $("oout-in").value=""; $("oback-in").value=""; showOBreak(false); showCalc(); };
  function showBreak(on){ $("break-box").hidden=!on; $("break-add").hidden=on; }
  $("break-add").onclick = function(){ showBreak(true); $("out-in").focus(); };
  $("break-remove").onclick = function(){ $("out-in").value=""; $("back-in").value=""; showBreak(false); showCalc(); };

  $("wk-prev").onclick = function(){ loadWeek(shift(week,-7), shift(week,-1)); };
  $("wk-next").onclick = function(){ var n=shift(week,7); loadWeek(n, n); };


  // Switching jobs: clocking in on the second tab clocks you out of the main tab, and coming back does the reverse.
  function autoSwitch(w, o){
    var m=function(t){ var p=t.split(":").map(Number); return p[0]*60+p[1]; }, later=function(a,b){ return a&&b&&m(b)>m(a); };
    var notes=[];
    if(w.s && !w.e && !w.o && later(w.s,o.s)){ w.o=o.s; notes.push("clocked you out of "+settings.mainLabel+" at "+clock(o.s)); }
    if(o.s && !o.e && !o.o && later(o.s,w.s)){ o.e=w.s; notes.push("clocked you out of "+settings.otherLabel+" at "+clock(w.s)); }
    if(o.s && !o.e && !o.o && w.o && w.b && later(o.s,w.b)){ o.e=w.b; notes.push("clocked you out of "+settings.otherLabel+" at "+clock(w.b)); }
    if(w.s && !w.e && w.o && !w.b && o.s && o.e && w.o===o.s){ w.e=w.o; w.o=""; }
    if(w.s && w.e && w.b && !w.o && later(w.e,w.b)){ w.o=w.e; w.e=""; }
    return notes;
  }

  $("save").onclick = function(){
    if(busy || locked) return;
    var start=$("start-in").value, end=$("end-in").value, summary=$("summary-in").value.trim();
    var oStart=$("ostart-in").value, oEnd=$("oend-in").value, oSummary=$("osummary-in").value.trim();
    var hasWork = start||end, hasOther = oStart||oEnd;
    var wOpen = start && !end, oOpen = oStart && !oEnd;
    var outT=$("out-in").value, inT=$("back-in").value;
    var oJob=$("ojob-in").value, oOutT=$("oout-in").value, oInT=$("oback-in").value;
    var W={s:start,e:end,o:outT,b:inT}, O={s:oStart,e:oEnd,o:oOutT,b:oInT};
    var switched = settings.otherEnabled === false ? [] : autoSwitch(W,O);
    start=W.s; end=W.e; outT=W.o; inT=W.b; oStart=O.s; oEnd=O.e; oOutT=O.o; oInT=O.b;
    $("start-in").value=start; $("end-in").value=end; $("out-in").value=outT; $("back-in").value=inT;
    $("ostart-in").value=oStart; $("oend-in").value=oEnd; $("oout-in").value=oOutT; $("oback-in").value=oInT;
    if(outT||inT) showBreak(true);
    if(oOutT||oInT) showOBreak(true);
    hasWork = start||end; hasOther = oStart||oEnd; wOpen = start && !end; oOpen = oStart && !oEnd;
    function bad(msg, tab){ showTab(tab); setStatus("save-status",msg,"err"); }
    function breakOk(s0,e0,o0,b0){            // clocked out / back in fits inside the shift
      var m=function(t){ var p=t.split(":").map(Number); return p[0]*60+p[1]; }, rel=function(t){ return (m(t)-m(s0)+1440)%1440; };
      if(!e0) return rel(o0)>0 && (!b0 || rel(b0)>rel(o0));
      return !isNaN(workHours(s0,e0,o0,b0));
    }
    if(!hasWork && !hasOther) return bad("Enter a start time.","work");
    if(end && !start) return bad(settings.mainLabel+" needs a start time.","work");
    if(start && end && !(spanHours(start,end)>0)) return bad(settings.mainLabel+": end time must be different from start time.","work");
    if((outT||inT) && !start) return bad("Enter your start time before clock out / back in.","work");
    if(inT && !outT) return bad("Enter the clocked out time first.","work");
    if(outT && !inT && !wOpen) return bad("Enter the clocked back in time too (or clear the end time if you're still out).","work");
    if(outT && !breakOk(start,end,outT,inT)) return bad("Clocked out and back in must be between your start and end time, in that order.","work");
    if(start && end && !summary) return bad(switched.length ? "You were clocked out of "+settings.mainLabel+" at "+clock(end)+". Add a short summary of what you did there." : "Add a short summary of what you did.","work");
    if(oEnd && !oStart) return bad(settings.otherLabel+" needs a start time.","other");
    if(oStart && oEnd && !(spanHours(oStart,oEnd)>0)) return bad(settings.otherLabel+": end time must be different from start time.","other");
    if(hasOther && !oJob && settings.otherOptions && settings.otherOptions.length) return bad("Pick what the "+settings.otherLabel+" was for.","other");
    if((oOutT||oInT) && !oStart) return bad("Enter the "+settings.otherLabel+" start before clock out / back in.","other");
    if(oInT && !oOutT) return bad(settings.otherLabel+": enter the clocked out time first.","other");
    if(oOutT && !oInT && !oOpen) return bad(settings.otherLabel+": enter the clocked back in time too.","other");
    if(oOutT && !breakOk(oStart,oEnd,oOutT,oInT)) return bad(settings.otherLabel+": clocked out and back in must be between the start and end time, in that order.","other");
    busy=true; $("save").disabled=true; setStatus("save-status","Saving…");
    var d=sel;
    var equip = features.equip ? { tractor:$("eq-tractor").value.trim(), excavator:$("eq-excavator").value.trim(), loads:$("eq-loads").value.trim() } : undefined;
    if(equip){ var eqBad = [["tractor","Tractor hours",24],["excavator","Excavator hours",24],["loads","Dump truck loads",200]].filter(function(x){ var v=equip[x[0]]; return v!=="" && !(Number(v)>=0 && Number(v)<=x[2] && (x[0]!=="loads" || Number(v)%1===0)); })[0];
      if(eqBad) return bad(eqBad[1]+": enter "+(eqBad[0]==="loads" ? "a whole number" : "hours, like 2.5")+".","work"); }
    call("saveDay",[token, d, start, end, summary, oStart, oEnd, oSummary, outT, inT, oOutT, oInT, oJob, equip], function(res){
      busy=false; $("save").disabled=false; applyWeek(res, d);
      var sn = (switched.length ? " We "+switched.join(" and ")+"." : "")+(res.adjusted ? " "+res.adjusted : "");
      setStatus("save-status", ((wOpen||oOpen) ? "Saved. Add your end time when you finish." : "Saved.")+sn,"ok");
    }, function(msg){ busy=false; $("save").disabled=false; setStatus("save-status",msg,"err"); });
  };

  var armed=false;
  $("clear").onclick = function(){
    if(busy) return;
    if(!armed){ armed=true; $("clear").textContent="Tap again to clear"; setTimeout(function(){ armed=false; $("clear").textContent="Clear day"; },3000); return; }
    armed=false; $("clear").textContent="Clear day";
    busy=true; var d=sel;
    call("clearDay",[token, d], function(res){ busy=false; applyWeek(res, d); setStatus("save-status","Cleared","ok"); },
      function(msg){ busy=false; setStatus("save-status",msg,"err"); });
  };

  // ---- boss: crew week ----
  function loadCrew(ws){
    crewWeek = ws; setStatus("cw-status","Loading…");
    call("getCrewWeek",[token, ws], function(res){ crewData=res; crewWeek=res.weekStart; drawCrew(); setStatus("cw-status",""); },
      function(msg){ setStatus("cw-status",msg,"err"); });
  }
  function drawCrew(){
    var r=crewData, dates=weekDates(r.weekStart);
    $("cw-label").textContent = short(r.weekStart)+" – "+short(shift(r.weekStart,6));
    $("cw-next").disabled = r.weekStart >= weekStartOf(r.today);
    $("cw-state").textContent = r.approved ? "Approved" : "Not approved";
    $("cw-state").className = "pill " + (r.approved ? "done" : "open");
    $("cw-state-note").textContent = r.approved ? "Locked. Crew can't change these days." : "Crew can still change these days.";
    $("cw-approve").textContent = r.approved ? "Unlock week" : "Approve week";
    $("cw-approve").className = r.approved ? "ghost" : "primary";
    var head=$("cw-head"); head.innerHTML="<th>Crew</th>";
    dates.forEach(function(d){ var th=document.createElement("th"); th.textContent=DAYS[toUTC(d).getUTCDay()]+" "+toUTC(d).getUTCDate(); head.appendChild(th); });
    head.insertAdjacentHTML("beforeend","<th>Total</th>");
    var body=$("cw-body"); body.innerHTML="";
    var col=[0,0,0,0,0,0,0], logged=0, ot=0;
    r.people.forEach(function(p){
      var tr=document.createElement("tr"); tr.className="person"; tr.tabIndex=0;
      var td=document.createElement("td"); td.textContent=p.name;
      if(p.ot>0){ var pl=document.createElement("span"); pl.className="pill ot"; pl.textContent="OT "+fmt(p.ot); td.appendChild(pl); ot++; }
      tr.appendChild(td);
      dates.forEach(function(d,i){ var e=p.days[d], h=e?e.total:0; col[i]+=h; var c=document.createElement("td");
        var on = e && (e.open||e.oOpen) && !h;
        c.className = on ? "on" : "n"+(h?"":" z"); c.textContent = on ? "on" : h?fmt(h):"–"; tr.appendChild(c); });
      var t=document.createElement("td"); t.className="n t"; t.textContent=fmt(p.total); tr.appendChild(t);
      if(p.total>0) logged++;
      if(pick===p.name) tr.className="person sel";
      var toggle=function(){ pick = pick===p.name ? null : p.name; drawCrew(); if(pick) $("cw-detail").scrollIntoView({behavior:"smooth",block:"nearest"}); };
      tr.onclick=toggle; tr.onkeydown=function(ev){ if(ev.key==="Enter"||ev.key===" "){ ev.preventDefault(); toggle(); } };
      body.appendChild(tr);
    });
    drawDetail(dates);
    var foot=$("cw-foot"); foot.innerHTML="<td>Crew total</td>";
    col.forEach(function(h){ var c=document.createElement("td"); c.className="n"; c.textContent=fmt(h); foot.appendChild(c); });
    var g=document.createElement("td"); g.className="n"; g.textContent=fmt(r.grand); foot.appendChild(g);
    $("cw-hours").textContent=fmt(r.grand); $("cw-people").textContent=logged+"/"+r.people.length; $("cw-ot").textContent=ot;
  }
  function line(label, start, end, outT, inT, note){
    var l=document.createElement("div"); l.className="l";
    var m=document.createElement("span"); m.className="m"; m.textContent=label+": ";
    l.appendChild(m);
    var span = end ? clock(start)+"–"+clock(end) : "started "+clock(start)+", still on the clock";
    var away = outT ? (inT ? " (out "+clock(outT)+"–"+clock(inT)+")" : " (clocked out "+clock(outT)+", not back yet)") : "";
    l.appendChild(document.createTextNode(span+away+(note?" · "+note:"")));
    return l;
  }
  function equipText(q){ return [q.tractor && "Tractor "+q.tractor+" h", q.excavator && "Excavator "+q.excavator+" h", q.loads && q.loads+" dump truck load"+(q.loads===1?"":"s")].filter(Boolean).join(" · "); }
  function drawDetail(dates){
    var box=$("cw-detail"), p=crewData.people.filter(function(x){ return x.name===pick; })[0];
    box.hidden=!p; $("cw-hint").hidden=!!p; if(!p) return;
    box.innerHTML="";
    var h=document.createElement("h2"); h.textContent=p.name+" · "+fmt(p.total)+" h"; box.appendChild(h);
    var any=false;
    dates.forEach(function(d){ var e=p.days[d]; if(!e) return; any=true;
      var row=document.createElement("div"); row.className="d";
      var k=document.createElement("div"); k.className="k"; k.textContent=LONG[toUTC(d).getUTCDay()]+", "+short(d)+" · "+fmt(e.total)+" h"; row.appendChild(k);
      if(e.hours>0 || e.open) row.appendChild(line(settings.mainLabel, e.start, e.end, e.outT, e.inT, e.summary));
      if(e.oHours>0 || e.oOpen) row.appendChild(line(settings.otherLabel+(e.oJob?" ("+e.oJob+")":""), e.oStart, e.oEnd, e.oOutT, e.oInT, e.oSummary));
      if(e.equip) row.appendChild(el("div","eq-line","🚜 "+equipText(e.equip)));
      if(e.photos && e.photos.length){ var th=document.createElement("div"); th.className="thumbs";
        e.photos.forEach(function(id){ var im=document.createElement("img"); im.alt="Photo"; photoInto(im, id, "day"); im.onclick=function(){ if(im.src) viewer(im.src); }; th.appendChild(im); });
        row.appendChild(th); }
      box.appendChild(row);
    });
    if((p.receipts||[]).length){ any=true;
      var rh=el("div","k","Receipts to pay back · "+money(p.receiptTotal)); rh.style.marginTop="10px"; box.appendChild(rh);
      p.receipts.forEach(function(r){ box.appendChild(rbItem(r, false, null, function(mid){
        var b=el("button","linkbtn", r.declined ? "Pay it back after all" : "Don't pay this back"); b.type="button";
        function go(note){ b.disabled=true;
          api("POST","/reimburse/"+r.id+"/decline",{ undo:r.declined, note:note||"", weekStart:crewData.weekStart }).then(function(res){ crewData=res; drawCrew(); }).catch(function(e){ b.disabled=false; setStatus("cw-status",e.message,"err"); }); }
        b.onclick=function(){
          if(r.declined) return go("");
          b.hidden=true;
          var why=el("input"); why.placeholder="Why? ("+p.name+" sees this)"; why.maxLength=200; why.setAttribute("aria-label","Why it isn't paid back");
          var ok=el("button","ghost","Don't pay it back"); ok.type="button"; ok.onclick=function(){ go(why.value); };
          mid.appendChild(why); mid.appendChild(ok); why.focus();
        };
        mid.appendChild(b);
      })); });
    }
    if(!any){ var n=document.createElement("p"); n.className="muted"; n.style.margin="0"; n.textContent="Nothing logged this week."; box.appendChild(n); }
  }
  $("cw-prev").onclick = function(){ pick=null; loadCrew(shift(crewWeek,-7)); };
  $("cw-next").onclick = function(){ pick=null; loadCrew(shift(crewWeek,7)); };
  var approveArmed=false;
  $("cw-approve").onclick = function(){
    if(!crewData || busy) return;
    var want=!crewData.approved;
    if(!approveArmed){ approveArmed=true; $("cw-approve").textContent = want ? "Tap again to approve" : "Tap again to unlock";
      setTimeout(function(){ approveArmed=false; if(crewData) drawCrew(); },3000); return; }
    approveArmed=false; busy=true; setStatus("cw-status", want ? "Approving…" : "Unlocking…");
    call("setWeekApproved",[token, crewData.weekStart, want], function(res){
      busy=false; crewData=res; drawCrew(); setStatus("cw-status", want ? "Week approved and locked" : "Week unlocked","ok");
    }, function(msg){ busy=false; setStatus("cw-status",msg,"err"); });
  };


  // ---- shared helpers for photos ----
  var photoUrls={};
  function el(tag, cls, text){ var e=document.createElement(tag); if(cls) e.className=cls; if(text!=null) e.textContent=text; return e; }
  function photoInto(img, id, kind){
    var key=(kind||"task")+id;
    if(photoUrls[key]){ img.src=photoUrls[key]; return; }
    fetch(API+(kind==="day" ? "/day-photo/" : kind==="road" ? "/road-photo/" : kind==="receipt" ? "/receipts/" : kind==="reimb" ? "/reimburse/" : kind==="gate" ? "/gate/photo/" : "/tasks/photo/")+id+(kind==="reimb" ? "/photo" : ""), { headers:{ Authorization:"Bearer "+token } })
      .then(function(r){ if(!r.ok) throw 0; return r.blob(); })
      .then(function(b){ photoUrls[key]=URL.createObjectURL(b); img.src=photoUrls[key]; }).catch(function(){});
  }
  function viewer(src){
    var v=el("div","viewer"), i=el("img"); i.src=src; i.alt="Photo"; v.appendChild(i);
    v.onclick=function(){ document.body.removeChild(v); }; document.body.appendChild(v);
  }
  // Phone photos are huge: shrink to 1600 px JPEG before sending.
  function shrink(file){
    return new Promise(function(ok, fail){
      var url=URL.createObjectURL(file), img=new Image();
      img.onload=function(){
        var s=Math.min(1, 1600/Math.max(img.width, img.height)), c=document.createElement("canvas");
        c.width=Math.round(img.width*s); c.height=Math.round(img.height*s);
        c.getContext("2d").drawImage(img,0,0,c.width,c.height); URL.revokeObjectURL(url);
        ok(c.toDataURL("image/jpeg", 0.8));
      };
      img.onerror=function(){ URL.revokeObjectURL(url); fail(new Error("Couldn't read that photo. Try a different one.")); };
      img.src=url;
    });
  }
  function shrinkAll(files){ var out=[]; return files.reduce(function(p,f){ return p.then(function(){ return shrink(f).then(function(x){ out.push(x); }); }); }, Promise.resolve()).then(function(){ return out; }); }
  function thumbsFor(ids, kind, alt){
    var th=el("div","thumbs");
    ids.forEach(function(id){ var im=el("img"); im.alt=alt||"Photo"; photoInto(im,id,kind); im.onclick=function(){ if(im.src) viewer(im.src); }; th.appendChild(im); });
    return th;
  }
  function photoPicker(max, statusEl, label){   // a "📷 Add photos" button with removable previews
    var pics=[], box=el("div",""), th=el("div","thumbs"), pick=el("label","photo-btn",label||"📷 Add photos"), inp=el("input");
    box.style.cssText="display:flex;flex-direction:column;gap:8px";
    inp.type="file"; inp.accept="image/*"; inp.multiple=true; pick.appendChild(inp);
    function draw(){
      th.innerHTML="";
      pics.forEach(function(src,i){ var x=el("div","x"), im=el("img"); im.src=src; im.alt="New photo"; var del=el("button","","×"); del.type="button"; del.setAttribute("aria-label","Remove photo");
        del.onclick=function(){ pics.splice(i,1); draw(); }; x.appendChild(im); x.appendChild(del); th.appendChild(x); });
      pick.hidden = pics.length>=picker.max;
    }
    inp.onchange=function(){
      var files=Array.prototype.slice.call(inp.files||[], 0, Math.max(0, picker.max-pics.length)); inp.value="";
      if(!files.length) return;
      statusEl.textContent="Adding photos…"; statusEl.className="status";
      shrinkAll(files).then(function(x){ pics.push.apply(pics,x); statusEl.textContent=""; draw(); })
        .catch(function(e){ statusEl.textContent=e.message; statusEl.className="status err"; draw(); });
    };
    box.appendChild(th); box.appendChild(pick);
    var picker={ el:box, max:max, get:function(){ return pics.slice(); }, clear:function(){ pics=[]; draw(); }, redraw:draw };
    draw();
    return picker;
  }
  function statusLine(){ var s=el("div","status"); s.setAttribute("role","status"); return s; }
  function say(node,msg,cls){ node.textContent=msg||""; node.className="status"+(cls?" "+cls:""); }
  function dayLabel(d){ return DAYS[toUTC(d).getUTCDay()]+" "+short(d); }
  function ago(d){ var n=Math.round((toUTC(today)-toUTC(d))/864e5); return n<=0 ? "today" : n===1 ? "yesterday" : n+" days ago"; }
  function isMe(name){ return !!name && name===$("who-name").textContent; }

  // ---- a list of tasks: used for Tasks and for Water leaks & repairs ----
  function TaskBoard(kind, root, L){
    var me={ tasks:[], maxPhotos:6, openForm:null, progForm:null, onCount:null };
    root.classList.add("board");
    var top=el("div","row"), addBtn=el("button","ghost",L.add); addBtn.type="button"; top.appendChild(addBtn);
    var form=el("div","task"); form.hidden=true;
    form.appendChild(el("h3","",L.newTitle));
    var fT=el("input"); fT.maxLength=120; fT.placeholder=L.titlePh; fT.autocomplete="off";
    var fD=el("textarea"); fD.maxLength=2000; fD.placeholder=L.detailsPh;
    var fF=el("select"); [["me",L.forMe],["anyone",L.forAnyone]].forEach(function(o){ var x=el("option","",o[1]); x.value=o[0]; fF.appendChild(x); });
    var fDue=el("input"); fDue.type="date";
    var fPri=el("select"); [["normal","Normal"],["urgent","Urgent"],["high","High"],["low","Low"]].forEach(function(o){ var x=el("option","",o[1]); x.value=o[0]; fPri.appendChild(x); });
    var fAddr=el("input"); fAddr.maxLength=200; fAddr.placeholder="e.g. 141 Deer Meadow"; fAddr.autocomplete="off";
    var fQty=el("input"); fQty.maxLength=30; fQty.placeholder="e.g. 4, 2 boxes, 100 ft"; fQty.autocomplete="off";
    var fCost=el("input"); fCost.inputMode="decimal"; fCost.placeholder="e.g. 250"; fCost.autocomplete="off";
    var fPst=statusLine(), fPk=L.photosOnCreate ? photoPicker(6, fPst) : null;
    [[L.titleLabel,fT],[L.detailsLabel,fD],["",fF],[L.dueLabel||"Due (optional)",fDue]].forEach(function(x){ if(x[0]){ form.appendChild(el("label","",x[0])); } else { form.appendChild(el("label","",L.forLabel)); } form.appendChild(x[1]); });
    if(L.hideDue){ fDue.hidden=true; fDue.previousSibling.hidden=true; }
    if(L.hideFor){ fF.hidden=true; fF.previousSibling.hidden=true; }
    if(L.priority){ form.appendChild(el("label","","Priority")); form.appendChild(fPri); }
    if(L.addressField){ form.appendChild(el("label","","Address (finds the owner)")); form.appendChild(fAddr); }
    if(L.qtyField){ form.appendChild(el("label","","Quantity (optional)")); form.appendChild(fQty); }
    if(L.costField){ form.appendChild(el("label","","Rough cost ($, optional)")); form.appendChild(fCost); }
    if(fPk){ form.appendChild(el("label","",L.photoLabel||"Photo (optional)")); form.appendChild(fPk.el); form.appendChild(fPst); }
    var fRow=el("div","row"), fSave=el("button","primary",L.addSave), fCancel=el("button","ghost","Cancel"); fSave.type=fCancel.type="button";
    fRow.appendChild(fSave); fRow.appendChild(fCancel); form.appendChild(fRow);
    var fSt=statusLine(); form.appendChild(fSt);
    var list=el("div","tasklist"), empty=el("p","hint",L.empty), st=statusLine(), totalLine=el("div","hint");
    empty.style.cssText="margin:0;text-align:center"; totalLine.style.cssText="margin:0;font-weight:600";
    [top,totalLine,form,list,empty,st].forEach(function(n){ root.appendChild(n); });
    function showForm(on){ form.hidden=!on; top.hidden=on; say(fSt,""); if(on) fT.focus(); }
    addBtn.onclick=function(){ showForm(true); };
    fCancel.onclick=function(){ showForm(false); };
    fSave.onclick=function(){
      if(busy) return;
      if(!fT.value.trim()) return say(fSt,L.needTitle,"err");
      var cost=fCost.value.replace(/[$,\s]/g,"");
      if(L.costField && cost!=="" && !/^\d+(\.\d{1,2})?$/.test(cost)) return say(fSt,"The rough cost must be a dollar amount, like 250.","err");
      var pics=fPk ? fPk.get() : [];
      busy=true; fSave.disabled=true; say(fSt, pics.length ? "Sending photos…" : "Saving…");
      var nb={ kind:kind, title:fT.value.trim(), details:fD.value, forMe:!L.hideFor && fF.value==="me", due:fDue.value||null, cost:L.costField ? cost : undefined, address:L.addressField ? fAddr.value.trim() : undefined, qty:L.qtyField ? fQty.value.trim() : undefined, priority:L.priority ? fPri.value : undefined, photos:pics, clientRef:newRef() };
      call("newTask",[token,nb], function(res){
        busy=false; fSave.disabled=false;
        if(res.queued) me.tasks.unshift({ id:nb.clientRef, queued:true, title:nb.title, details:nb.details, status:"open", photos:[], updates:[], address:nb.address||"", qty:nb.qty||"", cost:nb.cost ? Number(nb.cost) : null, createdByName:me_name(), localPhotos:pics.length });
        else me.tasks=res.tasks||[]; fT.value=""; fD.value=""; fDue.value=""; fCost.value=""; fAddr.value=""; fQty.value=""; fPri.value="normal"; if(fPk) fPk.clear(); showForm(false); draw(); say(st, res.queued ? "Saved on this phone. It sends when you have signal." : L.addedOk,"ok");
      }, function(msg){ busy=false; fSave.disabled=false; say(fSt,msg,"err"); });
    };
    me.load=function(quiet){
      if(!token) return;
      if(!quiet && !me.tasks.length) say(st,"Loading…");
      call("getTasks",[token,kind], function(res){ me.tasks=res.tasks||[]; me.maxPhotos=res.maxPhotos||6; say(st, res.offline ? "No signal: showing what was last loaded." : ""); draw();
          waiting("newTask").then(function(items){
            items.filter(function(it){ return (it.args[0].kind||"task")===kind; }).forEach(function(it){ var b=it.args[0];
              me.tasks.unshift({ id:b.clientRef, queued:true, title:b.title, details:b.details, status:"open", photos:[], updates:[], address:b.address||"", createdByName:me_name(), localPhotos:(b.photos||[]).length }); });
            draw();
          });
        },
        function(msg){ if(!quiet) say(st,msg,"err"); });
    };
    function draw(){
      list.innerHTML="";
      var openList=me.tasks.filter(function(t){ return t.status==="open"; }), open=openList.length;
      if(me.onCount) me.onCount(open);
      if(L.costField){
        var tot=openList.reduce(function(a,t){ return a+(Number(t.cost)||0); },0), priced=openList.filter(function(t){ return t.cost!=null; }).length;
        totalLine.textContent = open ? open+" to order"+(priced ? " · about $"+Math.round(tot).toLocaleString()+(priced<open ? " (for "+priced+" with a cost)" : "") : "") : "";
      }
      empty.hidden = me.tasks.length>0;
      me.tasks.forEach(function(t){
        var done=t.status==="done", card=el("div","task"+(done?" done":""));
        card.appendChild(el("h3","",t.title));
        if(t.queued || t.pending){ card.appendChild(el("div","pending","⏳ Saved on this phone, waiting to send"+(t.localPhotos ? " ("+t.localPhotos+" photo"+(t.localPhotos===1?"":"s")+")" : ""))); }
        if(t.queued){ if(t.address) card.appendChild(el("div","by","📍 "+t.address)); if(t.details) card.appendChild(el("p","details",t.details)); list.appendChild(card); return; }
        var meta=el("div","meta");
        if(!done && t.priority && t.priority!=="normal") meta.appendChild(el("span","pri pri-"+t.priority, t.priority.toUpperCase()));
        if(done) meta.appendChild(el("span","ok",L.doneTag+(t.doneAt ? " "+new Date(t.doneAt).toLocaleDateString([], {month:"short", day:"numeric"}) : "")+(t.doneByName && !isMe(t.doneByName) ? " by "+t.doneByName : "")));
        else if(t.due) meta.appendChild(el("span", t.due<today ? "late" : "", (t.due<today ? (L.overdueWord||"Overdue: ") : (L.dueWord||"Due "))+dayLabel(t.due)));
        if(t.qty) meta.appendChild(el("span","cost","Qty "+t.qty));
        if(t.cost!=null && !(L.arrival && t.actualCost!=null)) meta.appendChild(el("span","cost","≈ $"+Number(t.cost).toLocaleString()));
        if(L.arrival && done){
          if(t.arrivedAt) meta.appendChild(el("span","ok","Arrived "+new Date(t.arrivedAt).toLocaleDateString([], {month:"short", day:"numeric"})+(t.actualCost!=null ? " · $"+Number(t.actualCost).toLocaleString()+(t.cost!=null ? " (est. $"+Number(t.cost).toLocaleString()+")" : "") : "")));
          else meta.appendChild(el("span","late","Waiting to arrive"));
        }
        if(!L.hideFor) meta.appendChild(el("span","", t.assignedTo ? (t.assignedName && !isMe(t.assignedName) ? "For "+t.assignedName : "For you") : "For anyone on the crew"));
        card.appendChild(meta);
        if(t.address) card.appendChild(el("div","by","📍 "+t.address));
        if(t.owner){
          var ow=el("div","owner"); ow.appendChild(el("span","","Owner: "+t.owner));
          if(t.ownerPhone){ var tel=el("a","", t.ownerPhone); tel.href="tel:"+t.ownerPhone.replace(/[^0-9+]/g,""); ow.appendChild(document.createTextNode(" · ")); ow.appendChild(tel); }
          card.appendChild(ow);
        }
        if(t.createdByName) card.appendChild(el("div","by", isMe(t.createdByName) ? L.byYou : L.byOther+" "+t.createdByName));
        if(t.details) card.appendChild(el("p","details",t.details));
        if(done && t.doneNotes) card.appendChild(el("p","notes",t.doneNotes));
        var ups=t.updates||[], used=(t.photos||[]).length+ups.reduce(function(a,u){ return a+u.photos.length; },0);
        if(ups.length) card.appendChild(updatesFor(t, ups));
        if(t.photos && t.photos.length){ if(ups.length) card.appendChild(el("div","by", done ? (L.donePhotos||"Photos") : "Photos")); card.appendChild(thumbsFor(t.photos,"task")); }
        var room=me.maxPhotos-used;
        if(me.openForm===t.id) card.appendChild(doneForm(t, room));
        else if(me.progForm===t.id) card.appendChild(progressForm(t, room));
        else if(L.arrival && done){
          if(!t.arrivedAt){
            if(me.arriveForm===t.id) card.appendChild(arriveForm(t));
            else { var ab=el("button","primary","Mark arrived"); ab.type="button"; ab.onclick=function(){ me.arriveForm=t.id; draw(); }; var ar=el("div","row"); ar.appendChild(ab); card.appendChild(ar); }
          }
        }
        else if(!done || room>0){
          var b=el("button", done ? "ghost" : "primary", done ? "Add more photos" : L.markDone); b.type="button";
          b.onclick=function(){ me.openForm=t.id; me.progForm=null; draw(); };
          var row=el("div","row"); row.appendChild(b);
          if(!done && L.progress && room>0){
            var pb=el("button","ghost","📷 Progress photos"); pb.type="button";
            pb.onclick=function(){ me.progForm=t.id; me.openForm=null; draw(); };
            row.appendChild(pb);
          }
          card.appendChild(row);
        }
        if(!done && isMe(t.createdByName) && me.openForm!==t.id){
          var dl=el("button","linkdel",L.del); dl.type="button";
          dl.onclick=function(){
            if(dl.textContent!=="Tap again to delete"){ dl.textContent="Tap again to delete"; setTimeout(function(){ dl.textContent=L.del; },3000); return; }
            call("delTask",[token,t.id], function(res){ me.tasks=res.tasks||[]; draw(); say(st,"Deleted.","ok"); }, function(msg){ say(st,msg,"err"); });
          };
          card.appendChild(dl);
        }
        list.appendChild(card);
      });
    }
    function arriveForm(t){
      var f=el("div",""); f.style.cssText="display:flex;flex-direction:column;gap:10px";
      var fst=statusLine(), c=el("input"); c.inputMode="decimal"; c.autocomplete="off"; c.placeholder=t.cost!=null ? "Estimate was $"+Number(t.cost).toLocaleString() : "e.g. 172.40";
      f.appendChild(el("label","","What did it really cost? ($, optional)")); f.appendChild(c);
      var row=el("div","row"), sv=el("button","primary","It arrived"), cancel=el("button","ghost","Cancel"); sv.type=cancel.type="button";
      cancel.onclick=function(){ me.arriveForm=null; draw(); };
      sv.onclick=function(){
        var v=c.value.replace(/[$,\s]/g,"");
        if(v!=="" && !/^\d+(\.\d{1,2})?$/.test(v)) return say(fst,"The cost must be a dollar amount, like 172.40.","err");
        if(busy) return; busy=true; sv.disabled=true; say(fst,"Saving…");
        call("arrivedTask",[token,t.id,v], function(res){ busy=false; me.arriveForm=null; me.tasks=res.tasks||[]; draw(); say(st,"Marked arrived.","ok"); },
          function(msg){ busy=false; sv.disabled=false; say(fst,msg,"err"); });
      };
      row.appendChild(sv); row.appendChild(cancel); f.appendChild(row); f.appendChild(fst);
      return f;
    }
    function updatesFor(t, ups){
      var box=el("div","updates");
      box.appendChild(el("div","by","Progress"));
      ups.forEach(function(u){
        var it=el("div","upd"), when=new Date(u.at);
        it.appendChild(el("div","meta", when.toLocaleDateString([], {month:"short", day:"numeric"})+" "+when.toLocaleTimeString([], {hour:"numeric", minute:"2-digit"})+" · "+(isMe(u.by) ? "you" : u.by)));
        if(u.note) it.appendChild(el("p","details",u.note));
        if(u.photos.length) it.appendChild(thumbsFor(u.photos,"task"));
        if(u.queued) it.appendChild(el("div","pending","⏳ Waiting to send"+(u.queued>0 ? " ("+u.queued+" photo"+(u.queued===1?"":"s")+")" : "")));
        if(!u.queued && t.status==="open" && isMe(u.by) && Date.now()-when.getTime() < 864e5){
          var dl=el("button","linkdel","Remove this update"); dl.type="button";
          dl.onclick=function(){
            if(dl.textContent!=="Tap again to remove"){ dl.textContent="Tap again to remove"; setTimeout(function(){ dl.textContent="Remove this update"; },3000); return; }
            call("delUpdate",[token,u.id], function(res){ me.tasks=res.tasks||[]; draw(); say(st,"Removed.","ok"); }, function(msg){ say(st,msg,"err"); });
          };
          it.appendChild(dl);
        }
        box.appendChild(it);
      });
      return box;
    }
    function progressForm(t, room){
      var f=el("div",""); f.style.cssText="display:flex;flex-direction:column;gap:10px";
      var fst=statusLine(), notes=el("textarea"); notes.placeholder="How's it going? e.g. Dug down to the line, waiting on a coupling (optional)"; notes.maxLength=2000;
      f.appendChild(el("label","","Progress photos")); var pk=photoPicker(room, fst); f.appendChild(pk.el);
      f.appendChild(el("label","","Note (optional)")); f.appendChild(notes);
      var row=el("div","row"), send=el("button","primary","Save progress"), cancel=el("button","ghost","Cancel");
      send.type=cancel.type="button";
      cancel.onclick=function(){ me.progForm=null; draw(); };
      send.onclick=function(){
        if(busy) return;
        var pics=pk.get();
        if(!notes.value.trim() && !pics.length) return say(fst,"Add a photo or a few words.","err");
        busy=true; send.disabled=true; say(fst, pics.length ? "Sending photos…" : "Saving…");
        call("progressTask",[token,t.id,notes.value.trim(),pics,newRef()], function(res){
          busy=false; me.progForm=null;
          if(res.queued){ t.updates=(t.updates||[]).concat([{ id:0, at:new Date().toISOString(), by:me_name(), note:notes.value.trim(), photos:[], queued:pics.length||true }]); draw(); say(st,"Saved on this phone. It sends when you have signal.","ok"); return; }
          me.tasks=res.tasks||[]; draw(); say(st,"Progress saved. Still open until you mark it fixed.","ok");
        }, function(msg){ busy=false; send.disabled=false; say(fst,msg,"err"); });
      };
      row.appendChild(send); row.appendChild(cancel); f.appendChild(row); f.appendChild(fst);
      return f;
    }
    function doneForm(t, room){
      var f=el("div",""); f.style.cssText="display:flex;flex-direction:column;gap:10px";
      var done=t.status==="done", fst=statusLine();
      var notes=el("textarea"); notes.placeholder = done ? "Anything to add? (optional)" : L.donePh;
      if(done) notes.value=t.doneNotes||"";
      f.appendChild(el("label","", done ? "Notes" : L.whatYouDid)); f.appendChild(notes);
      var pk=photoPicker(room, fst); f.appendChild(pk.el);
      var row=el("div","row"), send=el("button","primary", done ? "Save" : L.doneSend), cancel=el("button","ghost","Cancel");
      send.type=cancel.type="button";
      cancel.onclick=function(){ me.openForm=null; draw(); };
      send.onclick=function(){
        if(busy) return;
        var pics=pk.get();
        if(!done && !notes.value.trim() && !pics.length) return say(fst,"Add a few words about what you did, or a photo.","err");
        busy=true; send.disabled=true; say(fst, pics.length ? "Sending photos…" : "Saving…");
        call("doneTask",[token,t.id,notes.value.trim(),pics], function(res){
          busy=false; me.openForm=null;
          if(res.queued){ t.status="done"; t.doneNotes=notes.value.trim()||t.doneNotes; t.doneAt=new Date().toISOString(); t.pending=true; t.localPhotos=pics.length; draw(); say(st,"Saved on this phone. It sends when you have signal.","ok"); return; }
          me.tasks=res.tasks||[]; draw(); say(st, done ? "Saved." : L.doneOk,"ok");
        }, function(msg){ busy=false; send.disabled=false; say(fst,msg,"err"); });
      };
      row.appendChild(send); row.appendChild(cancel); f.appendChild(row); f.appendChild(fst);
      return f;
    }
    return me;
  }

  // ---- a list of places to visit: used for Roads mowed and Water system sites ----
  function PlaceBoard(kind, root, L){
    var me={ roads:[], open:null, road:null, max:4 };
    root.classList.add("board");
    var listView=el("div",""); listView.style.cssText="display:flex;flex-direction:column;gap:10px";
    var find=el("input"); find.type="search"; find.placeholder=L.searchPh; find.autocomplete="off"; find.setAttribute("aria-label",L.searchPh); find.className="placesearch";
    listView.appendChild(find);
    listView.appendChild(el("p","hint",L.hint)).style.margin="0";
    var list=el("div","roadlist"), empty=el("p","hint",L.empty); empty.style.cssText="margin:0;text-align:center";
    listView.appendChild(list); listView.appendChild(empty);
    find.oninput=function(){ draw(); };
    var view=el("div",""); view.style.cssText="display:flex;flex-direction:column;gap:14px"; view.hidden=true;
    var back=el("button","ghost",L.back); back.type="button"; back.style.alignSelf="flex-start"; view.appendChild(back);
    var card=el("div","task"), name=el("h3",""), last=el("div","meta"), info=el("div","roadinfo");
    var dayIn=el("input"); dayIn.type="date";
    var notes=el("textarea"); notes.maxLength=1000; notes.placeholder="Anything the boss should know";
    var fst=statusLine(), pk=photoPicker(4, fst);
    var save=el("button","primary",L.save); save.type="button";
    var rBox=el("div",""), rGrid=el("div","readgrid"); rBox.style.cssText="display:flex;flex-direction:column;gap:6px";
    rBox.appendChild(el("label","","Readings")); rBox.appendChild(el("span","hint","Fill in what you checked. Leave the rest blank.")); rBox.appendChild(rGrid); rBox.hidden=true;
    [name,last,info,el("label","",L.dateLabel),dayIn,rBox,pk.el,el("label","","Notes (optional)"),notes].forEach(function(n){ card.appendChild(n); });
    var srow=el("div","row"); srow.appendChild(save); card.appendChild(srow); card.appendChild(fst);
    var hcard=el("div","task"), hist=el("div","history"); hcard.appendChild(el("h3","","History")); hcard.appendChild(hist);
    view.appendChild(card); view.appendChild(hcard);
    var st=statusLine();
    [listView,view,st].forEach(function(n){ root.appendChild(n); });
    me.load=function(quiet, cb){
      if(!token) return;
      call("getRoads",[token,kind], function(res){
        me.roads=res.roads||[]; me.max=res.maxPhotos||4; pk.max=me.max; pk.redraw();
        if(cb) cb(me.roads.length);
        if(!quiet){ draw(); if(me.open) openPlace(me.open); else { listView.hidden=false; view.hidden=true; } }
      }, function(msg){ if(!quiet) say(st,msg,"err"); });
    };
    me.reset=function(){ me.open=null; view.hidden=true; listView.hidden=false; };
    function draw(){
      var q=find.value.trim().toLowerCase().split(/\s+/).filter(Boolean);
      var shown=me.roads.filter(function(r){ var t=[r.name, r.surface, r.notes, r.lastBy].join(" ").toLowerCase(); return q.every(function(w){ return t.indexOf(w)!==-1; }); });
      list.innerHTML=""; list.hidden=!shown.length;
      empty.hidden=shown.length>0; empty.textContent = me.roads.length ? "Nothing matches \u201c"+find.value.trim()+"\u201d." : L.empty;
      shown.forEach(function(r){
        var b=el("button","roadrow"); b.type="button";
        var nm=el("span","rname"); nm.appendChild(el("b","",r.name));
        var sub=[r.lengthMi!=null ? r.lengthMi+" mi" : "", r.surface||""].filter(Boolean).join(" · ");
        if(sub) nm.appendChild(el("span","rsub",sub));
        b.appendChild(nm);
        var n = r.lastDay ? Math.round((toUTC(today)-toUTC(r.lastDay))/864e5) : null;
        b.appendChild(el("span","when"+(r.lastDay ? (n>L.oldDays ? " old" : "") : " never"), r.lastDay ? short(r.lastDay)+" · "+ago(r.lastDay)+(r.lastBy ? "\n"+r.lastBy : "") : L.never));
        b.onclick=function(){ openPlace(r.id); };
        list.appendChild(b);
      });
    }
    function openPlace(id){
      me.open=id; listView.hidden=true; view.hidden=false; say(st,"Loading…");
      call("getRoad",[token,id], function(res){ say(st,""); me.road=res.road; pk.clear(); notes.value=""; dayIn.value=today; dayIn.max=today; drawPlace(); window.scrollTo(0,0); },
        function(msg){ say(st,msg,"err"); });
    }
    function drawPlace(){
      var road=me.road; name.textContent=road.name;
      // Reading boxes for this site (water sites only).
      rGrid.innerHTML=""; var rt=road.readingTypes||[];
      rBox.hidden=!rt.length;
      rt.forEach(function(t){ var l=el("label","",t.name+(t.unit ? " ("+t.unit+")" : "")), i=el("input"); i.type="number"; i.step="any"; i.inputMode="decimal"; i.dataset.id=t.id; l.appendChild(i); rGrid.appendChild(l); });
      var l=road.mows[0];
      last.textContent = l ? L.lastWord+" "+dayLabel(l.day)+" ("+ago(l.day)+")"+(l.byName ? " by "+l.byName : "") : L.never;
      info.innerHTML="";
      var facts=[road.lengthMi!=null ? road.lengthMi+" miles" : "", road.surface||""].filter(Boolean).join(" · ");
      if(facts) info.appendChild(el("div","muted",facts));
      var PL={1:"needs work",2:"soon",3:"can wait"}, chips=el("div","chips");
      [["Roadway",road.pRoad],["Ditch line",road.pDitch],["Trees",road.pTrees]].forEach(function(x){ if(x[1]) chips.appendChild(el("span","chip p"+x[1], x[0]+": "+PL[x[1]])); });
      if(chips.children.length) info.appendChild(chips);
      if(road.notes) info.appendChild(el("p","rnotes",road.notes));
      hist.innerHTML="";
      if(!road.mows.length) hist.appendChild(el("p","muted","Nothing logged yet."));
      road.mows.forEach(function(m){
        var row=el("div","hrow"), k=el("div","hk");
        k.appendChild(el("b","",dayLabel(m.day))); k.appendChild(el("span","muted",m.byName||""));
        row.appendChild(k);
        if(m.vals && road.allReadingTypes){
          var v=el("div","vals");
          road.allReadingTypes.forEach(function(t){ if(m.vals[t.id]==null) return; var sp=el("span","",t.name+": "); sp.appendChild(el("b","",String(m.vals[t.id])+(t.unit ? " "+t.unit : ""))); v.appendChild(sp); });
          if(v.children.length) row.appendChild(v);
        }
        if(m.notes) row.appendChild(el("p","notes",m.notes));
        if(m.photos.length) row.appendChild(thumbsFor(m.photos,"road","Photo of "+road.name));
        if(isMe(m.byName)){
          var d=el("button","linkdel","Remove"); d.type="button";
          d.onclick=function(){
            if(d.textContent!=="Tap again to remove"){ d.textContent="Tap again to remove"; setTimeout(function(){ d.textContent="Remove"; },3000); return; }
            call("delMow",[token,m.id], function(res){ me.road=res.road; me.roads=res.roads||me.roads; drawPlace(); draw(); }, function(msg){ say(fst,msg,"err"); });
          };
          row.appendChild(d);
        }
        hist.appendChild(row);
      });
    }
    back.onclick=function(){ me.reset(); draw(); };
    save.onclick=function(){
      if(busy || !me.road) return;
      if(!dayIn.value) return say(fst,"Pick the date.","err");
      var pics=pk.get(), day=dayIn.value, vals={};
      Array.prototype.forEach.call(rGrid.querySelectorAll("input"), function(i){ if(i.value!=="") vals[i.dataset.id]=i.value; });
      busy=true; save.disabled=true; say(fst, pics.length ? "Sending photos…" : "Saving…");
      call("logMow",[token,me.road.id,{ day:day, notes:notes.value, photos:pics, vals:vals }], function(res){
        busy=false; save.disabled=false; me.road=res.road; me.roads=res.roads||me.roads; pk.clear(); notes.value="";
        drawPlace(); draw(); say(fst,L.savedMsg(me.road.name, short(day)),"ok");
      }, function(msg){ busy=false; save.disabled=false; say(fst,msg,"err"); });
    };
    return me;
  }

  // ---- the boards ----
  var features={ tasks:true, roads:true, w_readings:true, w_sites:true, w_repairs:true }, setup={ roads:0, waterSites:0, readingTypes:0 };
  var taskBoard=TaskBoard("task", $("task-screen"), { priority:true, add:"+ Add a task", newTitle:"New task", titleLabel:"Task", titlePh:"e.g. Replace broken sprinkler head by the gate",
    detailsLabel:"Details (optional)", detailsPh:"Where it is, what's needed", forLabel:"For", forMe:"Me", forAnyone:"Anyone on the crew", addSave:"Add task", needTitle:"Give the task a name.",
    addedOk:"Task added. The boss can see it too.", empty:"No tasks right now. Tasks from the boss show up here, or add your own.", doneTag:"Done ✓", byYou:"Added by you", byOther:"Added by",
    markDone:"Mark done", del:"Delete this task", donePh:"What did you do? Anything the boss should know?", whatYouDid:"What you did", doneSend:"Done, send to boss", doneOk:"Sent to the boss. Nice work." });
  taskBoard.onCount=function(n){ $("task-count").hidden=!n; $("task-count").textContent=n; };
  var repairBoard=TaskBoard("repair", $("wp-repairs"), { add:"+ Report a leak or repair", newTitle:"Report a problem", titleLabel:"What and where", titlePh:"e.g. Leak at the meter by 141 Deer Meadow",
    detailsLabel:"Details (optional)", detailsPh:"How bad, what you saw, what's needed", forLabel:"Who's fixing it", forMe:"I'll fix it", forAnyone:"Needs someone", addSave:"Report it", needTitle:"Say what the problem is and where.",
    addedOk:"Reported. The boss got an email.", empty:"No open leaks or repairs.", doneTag:"Fixed ✓", byYou:"Reported by you", byOther:"Reported by",
    markDone:"Mark fixed", del:"Delete this report", addressField:true, priority:true, progress:true, photosOnCreate:true, photoLabel:"Photo of the problem (optional)", donePhotos:"Photos", donePh:"What did you fix? Parts used?", whatYouDid:"What you did", doneSend:"Fixed, send to boss", doneOk:"Marked fixed. Nice work.", hideDue:true });
  var orderBoard=TaskBoard("order", $("order-screen"), { qtyField:true, add:"+ Add something to order", newTitle:"Needs to order", titleLabel:"What", titlePh:"e.g. 2\" PVC ball valve",
    detailsLabel:"Description (optional)", detailsPh:"Size, brand, where it's for, where to buy", forLabel:"For", forMe:"Me", forAnyone:"Anyone", hideFor:true, costField:true, photosOnCreate:true,
    photoLabel:"Picture (optional)", dueLabel:"Due by (optional)", dueWord:"Due by ", overdueWord:"Past due: ",
    addSave:"Add to order list", needTitle:"Say what needs ordering.", addedOk:"Added. The boss got an email.", empty:"Nothing needs ordering right now.",
    doneTag:"Ordered ✓", arrival:true, byYou:"Added by you", byOther:"Added by", markDone:"Mark ordered", del:"Delete this item",
    donePh:"Where from? Order number? When will it arrive?", whatYouDid:"Order details", doneSend:"Ordered", doneOk:"Marked ordered." });
  orderBoard.onCount=function(n){ $("order-count").hidden=!n; $("order-count").textContent=n; };
  var roadBoard=PlaceBoard("road", $("road-screen"), { searchPh:"Search roads", hint:"Tap a road to log that you mowed it.", empty:"No roads yet.", back:"‹ All roads", dateLabel:"Date you mowed it", save:"Save: mowed",
    never:"Not mowed yet", lastWord:"Last mowed", oldDays:14, savedMsg:function(n,d){ return "Saved. "+n+" marked mowed "+d+"."; } });
  var siteBoard=PlaceBoard("water", $("wp-sites"), { searchPh:"Search sites", hint:"Tap a site to log a check and its readings.", empty:"The boss hasn't added any sites yet.", back:"‹ All sites", dateLabel:"Date you checked it", save:"Save: checked",
    never:"Not checked yet", lastWord:"Last checked", oldDays:7, savedMsg:function(n,d){ return "Saved. "+n+" checked "+d+"."; } });

  // ---- roads driven: a checklist to tick while driving the roads (managers) ----
  var driveBoard=(function(){
    var me={ data:null, day:"", open:null };
    var root=$("drive-screen");
    var top=el("div","dtop"), r1=el("div","drow1"), cnt=el("b","dcount"), daySel=el("select"); daySel.setAttribute("aria-label","Day");
    r1.appendChild(cnt); r1.appendChild(daySel); top.appendChild(r1);
    var bar=el("div","dbar"), fill=el("i"); bar.appendChild(fill); top.appendChild(bar);
    var gRow=el("div","dgrow"), gpsBtn=el("button","primary dgps","\u25b6 Start drive (GPS)"), mapBtn=el("button","ghost dmapbtn","Map"); gpsBtn.type=mapBtn.type="button";
    gRow.appendChild(gpsBtn); gRow.appendChild(mapBtn); top.appendChild(gRow);
    var gInfo=el("div","dginfo"); gInfo.hidden=true; top.appendChild(gInfo);
    var tools=el("div","dtools"), find=el("input"); find.type="search"; find.placeholder="Search roads"; find.autocomplete="off"; find.setAttribute("aria-label","Search roads");
    var hideL=el("label"), hide=el("input"); hide.type="checkbox"; hideL.appendChild(hide); hideL.appendChild(document.createTextNode("Hide driven"));
    tools.appendChild(find); tools.appendChild(hideL); top.appendChild(tools);
    var hint=el("p","hint","Tap Start drive and the app ticks each road as you drive it"+(window.CrewHoursNative ? "." : " (keep this screen open).")+" Tap Save track when you\u2019re done: it saves your route and clears the map. Or tick a road yourself; tap Note if something needs fixing."); hint.style.margin="0";
    var list=el("div","dlist"), empty=el("p","hint",""); empty.style.cssText="margin:0;text-align:center";
    var st=statusLine();
    var mapBox=el("div","dmap"); mapBox.hidden=true;
    [top,mapBox,hint,st,list,empty].forEach(function(n){ root.appendChild(n); });
    find.oninput=draw; hide.onchange=draw;
    daySel.onchange=function(){ me.day=daySel.value; me.open=null; me.load(); setTimeout(function(){ refreshMap(true); },300); };
    function fillDays(d){
      if(daySel.options.length && daySel.dataset.today===d.today) { daySel.value=d.day; return; }
      daySel.innerHTML=""; daySel.dataset.today=d.today;
      for(var i=0;i<=d.daysBack;i++){ var x=shiftDay(d.today,-i), o=el("option","", i===0 ? "Today" : i===1 ? "Yesterday" : dayLabel(x)); o.value=x; daySel.appendChild(o); }
      daySel.value=d.day;
    }
    function shiftDay(s,n){ var x=toUTC(s); x.setUTCDate(x.getUTCDate()+n); return x.toISOString().slice(0,10); }
    function timeOf(ts){ if(!ts) return ""; var d=new Date(ts); var h=d.getHours(), m=d.getMinutes(); return ((h%12)||12)+":"+(m<10?"0":"")+m+(h>=12?" PM":" AM"); }
    me.load=function(){
      if(!token) return;
      say(st, me.data ? "" : "Loading…");
      call("getDrives",[token, me.day], function(res){
        me.data=res; if(!me.day) me.day=res.day; fillDays(res);
        say(st, res.offline ? "No signal. Showing the list from when you last had it; ticks are saved on this phone." : "", res.offline ? "err" : "");
        draw();
      }, function(msg){ say(st,msg,"err"); });
    };
    function counts(){ var rs=me.data.roads, n=rs.filter(function(r){ return r.done; }).length; cnt.textContent=n+" of "+rs.length+" roads driven"; fill.style.width=(rs.length ? Math.round(100*n/rs.length) : 0)+"%"; }
    function draw(){
      if(!me.data) return;
      counts();
      var q=find.value.trim().toLowerCase().split(/\s+/).filter(Boolean);
      var shown=me.data.roads.filter(function(r){ if(hide.checked && r.done && me.open!==r.id) return false; var t=(r.name+" "+(r.surface||"")+" "+r.note).toLowerCase(); return q.every(function(w){ return t.indexOf(w)!==-1; }); });
      list.innerHTML=""; list.hidden=!shown.length; empty.hidden=shown.length>0;
      empty.textContent = !me.data.roads.length ? "No roads yet. The boss adds them on the dashboard." : hide.checked && !q.length ? "All roads driven. Nice work." : "Nothing matches “"+find.value.trim()+"”.";
      shown.forEach(function(r){ list.appendChild(row(r)); });
    }
    function sub(r){
      if(r.done) return "Driven"+(r.checkedAt ? " "+timeOf(r.checkedAt) : "")+(r.byName ? " by "+r.byName : "")+(r.auto ? " \u00b7 GPS" : "");
      return r.lastDay ? "Last driven "+short(r.lastDay)+" · "+ago(r.lastDay)+(r.lastBy ? " ("+r.lastBy+")" : "") : "Not driven yet";
    }
    function send(r, body, after){
      body.day=me.data.day;
      call("checkRoad",[token, r.id, body], function(res){
        if(res.queued){ r.pending=true; draw(); say(st,"No signal. Saved on this phone; it sends when you're back in range.","ok"); if(after) after(); return; }
        me.data=res; draw(); refreshMap(); if(after) after();
      }, function(msg){ say(st,msg,"err"); me.load(); });
    }

    // ---- GPS: record the route while driving; the app ticks the roads it covers ----
    var rec={ on:false, ref:null, buf:[], local:[], watch:null, timer:null, lock:null, last:null, n:0, weak:false, sending:null };
    function rid(){ var a=new Uint8Array(12); (window.crypto||{}).getRandomValues ? crypto.getRandomValues(a) : a.forEach(function(_,i){ a[i]=Math.random()*256; }); return Array.prototype.map.call(a,function(b){ return ("0"+b.toString(16)).slice(-2); }).join(""); }
    function meters(a,b){ var r=Math.PI/180, dl=(b[0]-a[0])*r, dn=(b[1]-a[1])*r, h=Math.sin(dl/2)*Math.sin(dl/2)+Math.cos(a[0]*r)*Math.cos(b[0]*r)*Math.sin(dn/2)*Math.sin(dn/2); return 2*6371000*Math.asin(Math.sqrt(h)); }
    function wake(){ if(rec.on && navigator.wakeLock && document.visibilityState==="visible") navigator.wakeLock.request("screen").then(function(l){ rec.lock=l; }).catch(function(){}); }
    document.addEventListener("visibilitychange", function(){ if(!rec.on) return; if(document.visibilityState==="visible") wake(); else flushGps(); drawGps(); });
    function drawGps(){
      gpsBtn.textContent = rec.on ? "✔ Save track" : "▶ Start drive (GPS)";
      gpsBtn.className = rec.on ? "dgps dsave" : "primary dgps";
      gInfo.hidden=!rec.on;
      if(rec.on) gInfo.textContent = (rec.weak ? "Weak GPS signal… " : "● Recording your route. ") + (window.CrewHoursNative ? "It keeps recording with the phone locked." : "Keep this screen open; it pauses if you lock the phone or switch apps.");
      gInfo.className="dginfo"+(rec.weak ? " weak" : "");
    }
    function onPos(p){
      var c=p.coords, acc=Math.round(c.accuracy||0);
      rec.weak = acc>60; drawGps();
      if(rec.weak) return;
      var pt=[p.timestamp||Date.now(), +c.latitude.toFixed(6), +c.longitude.toFixed(6), acc];
      if(rec.last && meters(rec.last.slice(1),pt.slice(1))<10 && pt[0]-rec.last[0]<30000) return;   // standing still
      rec.last=pt; rec.buf.push(pt); rec.local.push([pt[1],pt[2]]); rec.n++;
      drawLive();
    }
    function onErr(e){
      if(e && e.code===1){ stopGps(true); say(st,"Location is blocked for this app. On an iPhone: Settings › Privacy & Security › Location Services › Safari Websites › While Using. On Android: tap the lock by the web address › Permissions › Location.","err"); return; }
      rec.weak=true; drawGps();
    }
    function startGps(){
      if(!navigator.geolocation){ say(st,"This phone's browser can't share location.","err"); return; }
      if(me.data && me.data.day!==me.data.today){ me.day=me.data.today; me.load(); }
      rec.on=true; rec.ref=rid(); rec.buf=[]; rec.local=[]; rec.last=null; rec.n=0; rec.weak=false;
      rec.watch=navigator.geolocation.watchPosition(onPos, onErr, { enableHighAccuracy:true, maximumAge:5000, timeout:30000 });
      rec.timer=setInterval(flushGps, 20000);
      wake(); drawGps(); say(st,"Drive started. Roads tick themselves as you cover them.","ok");
      if(mapBox.hidden) toggleMap();
    }
    function stopGps(quiet){
      if(rec.watch!=null) navigator.geolocation.clearWatch(rec.watch);
      clearInterval(rec.timer); rec.watch=null;
      if(rec.lock){ try{ rec.lock.release(); }catch(e){} rec.lock=null; }
      var was=rec.on; rec.on=false; drawGps();
      if(was){
        say(st,"Saving your track\u2026");
        flushGps(true).then(function(){
          rec.local=[]; rec.last=null;   // clear the map for the next drive
          if(map && layers){ if(live){ layers.removeLayer(live); live=null; } if(here){ layers.removeLayer(here); here=null; } }
          refreshMap();
          if(!quiet && me.data) say(st,"Track saved"+(rec.n ? " ("+rec.n+" points)" : "")+" and the map is cleared. "+me.data.driven+" of "+me.data.roads.length+" roads driven today.","ok");
        });
      }
    }
    gpsBtn.onclick=function(){ if(rec.on) stopGps(); else startGps(); };
    function flushGps(ended){
      if(!rec.ref || (!rec.buf.length && !ended)) return rec.sending || Promise.resolve();
      var pts=rec.buf.splice(0), ref=rec.ref, prev=rec.sending || Promise.resolve();
      if(ended) rec.ref=null;
      rec.sending=prev.then(function(){ return new Promise(function(ok){
        call("drivePoints",[token,{ ref:ref, points:pts, ended:!!ended }], function(res){
          if(!res.queued && res.list && me.data && res.list.day===me.data.day){ me.data=res.list; draw(); refreshMap(); }
          if(res.ticked && res.ticked.length) say(st,"GPS ticked: "+res.ticked.join(", ")+".","ok");
          ok();
        }, function(msg){ say(st,msg,"err"); ok(); });
      }); });
      return rec.sending;
    }
    // ---- the map: your route (blue), roads driven (green) and not yet (grey) ----
    var map=null, layers=null, live=null, here=null, mapData=null;
    function leaflet(){
      if(window.L) return Promise.resolve(window.L);
      return new Promise(function(ok,no){
        var l=document.createElement("link"); l.rel="stylesheet"; l.href="/vendor/leaflet/leaflet.css"; document.head.appendChild(l);
        var sc=document.createElement("script"); sc.src="/vendor/leaflet/leaflet.js"; sc.onload=function(){ ok(window.L); }; sc.onerror=function(){ no(new Error("The map didn't load. Check your signal.")); }; document.head.appendChild(sc);
      });
    }
    function toggleMap(){
      mapBox.hidden=!mapBox.hidden; mapBtn.textContent = mapBox.hidden ? "Map" : "Hide map";
      if(!mapBox.hidden) refreshMap(true);
    }
    mapBtn.onclick=toggleMap;
    function refreshMap(fit){
      if(mapBox.hidden || !token) return;
      leaflet().then(function(L){
        if(!map){
          map=L.map(mapBox,{ zoomControl:true }); map.setView([36.4,-84.1],13);
          L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png",{ maxZoom:19, attribution:"© OpenStreetMap" }).addTo(map);
          layers=L.layerGroup().addTo(map);
        }
        setTimeout(function(){ map.invalidateSize(); },50);
        call("getDriveMap",[token, me.data ? me.data.day : ""], function(res){ mapData=res; drawMap(fit); }, function(msg){ say(st,msg,"err"); });
      }, function(e){ say(st,e.message,"err"); });
    }
    function drawMap(fit){
      if(!map || !mapData) return;
      var L=window.L; layers.clearLayers(); live=null; here=null;
      var b=[];
      mapData.roads.forEach(function(r){ r.shape.forEach(function(line){ L.polyline(line,{ color:r.done ? "#2f7d4f" : "#8b9299", weight:r.done ? 6 : 4, opacity:.85 }).bindTooltip(r.name).addTo(layers); line.forEach(function(p){ b.push(p); }); }); });
      mapData.route.forEach(function(line){ L.polyline(line,{ color:"#1f6feb", weight:3 }).addTo(layers); });
      drawLive();
      if(fit===true){
        var pts = rec.local.length ? rec.local.slice(-1) : null;
        if(pts && rec.on) map.setView(pts[0], 16);
        else if(b.length) map.fitBounds(b,{ padding:[20,20] });
        else if(mapData.center) map.setView(mapData.center, 14);
      }
    }
    function drawLive(){
      if(!map || !window.L) return;
      var L=window.L;
      if(!rec.local.length) return;
      if(!live) live=L.polyline(rec.local,{ color:"#1f6feb", weight:4 }).addTo(layers); else live.setLatLngs(rec.local);
      var p=rec.local[rec.local.length-1];
      if(!here) here=L.circleMarker(p,{ radius:8, color:"#fff", weight:3, fillColor:"#1f6feb", fillOpacity:1 }).addTo(layers); else here.setLatLng(p);
      if(rec.on && !map.getBounds().pad(-0.2).contains(p)) map.panTo(p);
    }
    function row(r){
      var box=el("div","drive"+(r.done ? " done" : "")), m=el("div","dmain");
      var tick=el("button","dtick", r.done ? "✓" : ""); tick.type="button"; tick.setAttribute("aria-pressed", r.done); tick.setAttribute("aria-label",(r.done ? "Untick " : "Tick ")+r.name);
      var nm=el("div","dname"); nm.appendChild(el("b","",r.name)); nm.appendChild(el("span","",sub(r)));
      if(r.note) nm.appendChild(el("span","dn","⚠ "+r.note+(r.taskId ? " (on Tasks)" : "")));
      if(r.pending) nm.appendChild(el("span","dpend","Waiting for signal"));
      var nb=el("button","dnote"+(r.note ? " has" : ""), r.note ? "Note ✎" : "Note"); nb.type="button";
      tick.onclick=function(){ r.done=!r.done; r.auto=false; if(r.done){ r.checkedAt=new Date().toISOString(); r.byName=me_name(); } box.replaceWith(row(r)); counts(); flushGps().then(function(){ send(r,{ done:r.done }); }); };
      nm.onclick=tick.onclick;
      nb.onclick=function(){ me.open = me.open===r.id ? null : r.id; draw(); };
      m.appendChild(tick); m.appendChild(nm); m.appendChild(nb); box.appendChild(m);
      if(me.open===r.id){
        var f=el("div","dform"), t=el("textarea"); t.maxLength=1000; t.placeholder="What did you see? e.g. pothole by the culvert, tree down, ditch washing out"; t.value=r.note||"";
        var cl=el("label","chk"), cb=el("input"); cb.type="checkbox"; cl.appendChild(cb); cl.appendChild(document.createTextNode(r.taskId ? "Already on the task list" : "Also add it to Tasks"));
        cb.checked=!!r.taskId; cb.disabled=!!r.taskId;
        var rr=el("div","row"), sv=el("button","primary","Save note"), cn=el("button","ghost","Cancel"); sv.type=cn.type="button";
        sv.onclick=function(){ r.note=t.value.trim(); if(r.note && !r.done){ r.done=true; r.checkedAt=new Date().toISOString(); r.byName=me_name(); } me.open=null; draw(); send(r,{ done:r.done, note:r.note, toTasks:cb.checked && !r.taskId }, function(){ say(st, r.note ? (cb.checked && !r.taskId ? "Note saved and added to Tasks." : "Note saved.") : "Note removed.","ok"); }); };
        cn.onclick=function(){ me.open=null; draw(); };
        rr.appendChild(sv); rr.appendChild(cn);
        [t,cl,rr].forEach(function(n){ f.appendChild(n); });
        box.appendChild(f); setTimeout(function(){ t.focus(); },0);
      }
      return box;
    }
    return me;
  })();

  // ---- water readings ----
  var rTypes=[], rList=[];
  function loadReadings(quiet){
    if(!token || !features.w_readings) return;
    call("getReadings",[token], function(res){ rTypes=res.types||[]; rList=res.readings||[]; drawReadings(); }, function(msg){ if(!quiet) say($("rd-status"),msg,"err"); });
  }
  function drawReadings(){
    var g=$("rd-fields"), keep={};
    Array.prototype.forEach.call(g.querySelectorAll("input"), function(i){ keep[i.dataset.id]=i.value; });
    g.innerHTML="";
    rTypes.forEach(function(t){
      var l=el("label","",t.name+(t.unit ? " ("+t.unit+")" : "")), i=el("input"); i.type="number"; i.step="any"; i.inputMode="decimal"; i.dataset.id=t.id; i.value=keep[t.id]||"";
      l.appendChild(i); g.appendChild(l);
    });
    $("rd-form-card").hidden=!rTypes.length; $("rd-none").hidden=!!rTypes.length;
    var h=$("rd-history"); h.innerHTML="";
    if(!rList.length) h.appendChild(el("p","muted","No readings in the last 2 weeks."));
    var byId={}; rTypes.forEach(function(t){ byId[t.id]=t; });
    rList.forEach(function(r){
      var row=el("div","hrow"), k=el("div","hk"), d=new Date(r.takenAt);
      k.appendChild(el("b","",d.toLocaleDateString([], {weekday:"short", month:"short", day:"numeric"})+" "+d.toLocaleTimeString([], {hour:"numeric", minute:"2-digit"})));
      k.appendChild(el("span","muted",r.byName||"")); row.appendChild(k);
      if(r.siteName) row.appendChild(el("div","by","At "+r.siteName));
      var v=el("div","vals");
      Object.keys(r.vals||{}).forEach(function(id){ var t=byId[id]; if(!t) return; var sp=el("span","",t.name+": "); sp.appendChild(el("b","",String(r.vals[id])+(t.unit ? " "+t.unit : ""))); v.appendChild(sp); });
      if(v.children.length) row.appendChild(v);
      if(r.notes) row.appendChild(el("p","notes",r.notes));
      if(isMe(r.byName) && Date.now()-d < 864e5 && !r.checkId){
        var del=el("button","linkdel","Remove"); del.type="button";
        del.onclick=function(){
          if(del.textContent!=="Tap again to remove"){ del.textContent="Tap again to remove"; setTimeout(function(){ del.textContent="Remove"; },3000); return; }
          call("delReading",[token,r.id], function(res){ rTypes=res.types||rTypes; rList=res.readings||[]; drawReadings(); }, function(msg){ say($("rd-status"),msg,"err"); });
        };
        row.appendChild(del);
      }
      h.appendChild(row);
    });
  }
  $("rd-save").onclick=function(){
    if(busy) return;
    var vals={}, any=false;
    Array.prototype.forEach.call($("rd-fields").querySelectorAll("input"), function(i){ if(i.value!==""){ vals[i.dataset.id]=i.value; any=true; } });
    if(!any && !$("rd-notes").value.trim()) return say($("rd-status"),"Enter at least one reading.","err");
    busy=true; $("rd-save").disabled=true; say($("rd-status"),"Saving…");
    call("logReadings",[token,{ vals:vals, notes:$("rd-notes").value }], function(res){
      busy=false; $("rd-save").disabled=false; rTypes=res.types||rTypes; rList=res.readings||[];
      Array.prototype.forEach.call($("rd-fields").querySelectorAll("input"), function(i){ i.value=""; }); $("rd-notes").value="";
      drawReadings(); say($("rd-status"),"Readings saved.","ok");
    }, function(msg){ busy=false; $("rd-save").disabled=false; say($("rd-status"),msg,"err"); });
  };

  // ---- water tab: sub-tabs ----
  var waterTab="meters";

  // ---- Address jobs: one entry per visit. Separate from hours. ----
  function JobBoard(root){
    var me={ jobs:[], today:null, max:10, addrs:null, editing:null, viewing:null, mine:true, totals:null };
    var who=el("select","jobwho"); who.setAttribute("aria-label","Whose jobs"); who.hidden=true;
    who.onchange=function(){ me.viewing=Number(who.value)||null; me.editing=null; me.jobs=[]; me.load(); };
    var tots=el("div","jobtots"); tots.hidden=true;
    var top=el("div","row"), add=el("button","primary","+ New job"); add.type="button"; top.appendChild(add);
    var formBox=el("div",""), list=el("div","tasklist"), empty=el("p","hint","No jobs yet. Tap + New job when you get to an address."), st=statusLine();
    empty.style.cssText="margin:0;text-align:center";
    [who,tots,top,formBox,list,empty,st].forEach(function(n){ root.appendChild(n); });
    function shortDay(d){ var x=new Date(d+"T12:00:00"); return ["Sun","Mon","Tue","Wed","Thu","Fri","Sat"][x.getDay()]+" "+(x.getMonth()+1)+"/"+x.getDate(); }
    function drawTotals(t){
      tots.innerHTML=""; if(!t){ tots.hidden=true; return; } tots.hidden=false;
      [["This week",t.week],["This month",t.month]].forEach(function(x){
        var p=x[1], c=el("div","jt");
        c.appendChild(el("div","jt-h",x[0]+(x[1]===t.week ? " · "+shortDay(p.from)+"–"+shortDay(p.to) : "")));
        c.appendChild(el("div","jt-big", t.rates ? money(p.billed) : p.hours+" h"));
        c.appendChild(el("div","jt-sub", t.rates ? "to bill" : "on site"));
        var g=el("div","jt-grid");
        [["Jobs",String(p.jobs)],["Hours on site",p.hours+" h"],["Chemicals",money(p.chemCost)],["Materials",money(p.materialCost)],["Costs total",money(p.total)]].forEach(function(r){
          g.appendChild(el("span","",r[0])); g.appendChild(el("b","",r[1])); });
        c.appendChild(g);
        if(p.open) c.appendChild(el("div","late", p.open+" still timed in"));
        tots.appendChild(c);
      });
      // each address billed this month, like the invoices will show
      var by=t.month.byAddress||[];
      if(by.length){
        var d=el("details","jt-by"); d.open=by.length<=6;
        var sm=el("summary"); sm.appendChild(el("b","",(t.month.label||"This month")+" by address")); sm.appendChild(el("span","hint"," "+by.length+" address"+(by.length===1?"":"es"))); d.appendChild(sm);
        by.forEach(function(a){
          var r=el("div","jt-row"), l=el("div","");
          l.appendChild(el("b","",a.address));
          l.appendChild(el("span","", (a.customer && a.customer!==a.address ? a.customer+" · " : "")+a.visits+" visit"+(a.visits===1?"":"s")+" · "+a.hours+" h"+(a.chemCost ? " · chem "+money(a.chemCost) : "")+(a.materialCost ? " · mat "+money(a.materialCost) : "")));
          r.appendChild(l); r.appendChild(el("b","jt-amt", t.rates ? money(a.billed) : money((a.chemCost||0)+(a.materialCost||0))));
          d.appendChild(r);
        });
        tots.appendChild(d);
      }
    }
    function nowHM(){ var d=new Date(); return ("0"+d.getHours()).slice(-2)+":"+("0"+d.getMinutes()).slice(-2); }
    function ampm(t){ if(!t) return ""; var h=Number(t.slice(0,2)), m=t.slice(3,5); return (h%12||12)+":"+m+" "+(h<12?"AM":"PM"); }
    function money(v){ return v==null ? "" : "$"+Number(v).toLocaleString(undefined,{minimumFractionDigits:2, maximumFractionDigits:2}); }
    function loadAddrs(){ if(me.addrs) return; me.addrs=[]; call("jobAddresses",[token], function(r){ me.addrs=r.addresses||[]; }, function(){ me.addrs=null; }); }
    me.load=function(){
      if(!token) return; loadAddrs();
      if(!me.jobs.length) say(st,"Loading…");
      call("getJobs",[token, me.viewing], function(r){ me.jobs=r.jobs||[]; me.today=r.today; me.max=r.maxReceipts||10; me.mine=r.mine!==false; drawTotals(r.totals);
        if(r.people && (r.people.length>1 || !r.mine)){
          var keep=String(r.viewing||""); who.innerHTML="";
          r.people.forEach(function(p){ var o=el("option","", p.name+(p.name===me_name() ? " (me)" : "")); o.value=p.id; who.appendChild(o); });
          who.value=keep; who.hidden=false;
        }
        say(st, r.offline ? "No signal: showing what was last loaded." : (!me.mine ? "Viewing only. Only "+(who.options[who.selectedIndex]||{}).text+" can change these." : "")); draw();
        if(!me.mine) return;
        waiting("newJob").then(function(items){   // jobs saved on this phone that haven't gone yet
          items.forEach(function(it){ var b=it.args[0]; if(me.jobs.some(function(x){ return x.clientRef===b.clientRef || x.id===b.clientRef; })) return;
            var nj={ id:b.clientRef, clientRef:b.clientRef, queued:true, receipts:[], owner:"" }; localJob(nj,b); me.jobs.unshift(nj); });
          if(items.length) draw();
        });
      }, function(msg){ say(st,msg,"err"); });
    };
    add.onclick=function(){ me.editing="new"; draw(); };
    function form(j){
      var f=el("div","task"); f.appendChild(el("h3","", j ? "Edit job" : "New job"));
      var fst=statusLine();
      // address, with suggestions from the members list
      f.appendChild(el("label","","Address"));
      var addr=el("input"); addr.type="search"; addr.autocomplete="off"; addr.placeholder="Start typing: 141 Deer Meadow"; addr.value=j ? j.address : "";
      var sug=el("div","addrsug"), owner=el("div","owner", j && j.owner ? "Owner: "+j.owner : "");
      f.appendChild(addr); f.appendChild(sug); f.appendChild(owner);
      function suggest(){
        sug.innerHTML=""; var q=addr.value.trim().toLowerCase().split(/\s+/).filter(Boolean);
        if(!q.length || !me.addrs) return;
        var hits=me.addrs.filter(function(a){ var t=(a.address+" "+a.owner).toLowerCase(); return q.every(function(w){ return t.indexOf(w)!==-1; }); }).slice(0,8);
        hits.forEach(function(a){
          var b=el("button","ghost"); b.type="button"; b.appendChild(el("b","",a.address)); if(a.owner) b.appendChild(el("span","",a.owner));
          b.onclick=function(){ addr.value=a.address; owner.textContent=a.owner ? "Owner: "+a.owner : ""; sug.innerHTML=""; };
          sug.appendChild(b);
        });
      }
      addr.oninput=function(){ owner.textContent=""; suggest(); };
      var day=el("input"); day.type="date"; day.value=j ? j.day : (me.today||""); if(me.today) day.max=me.today;
      f.appendChild(el("label","","Date")); f.appendChild(day);
      function timeRow(label, val){
        f.appendChild(el("label","",label));
        var r=el("div","row"), t=el("input"); t.type="time"; t.value=val||""; t.style.flex="1";
        var n=el("button","ghost","Now"); n.type="button"; n.onclick=function(){ t.value=nowHM(); };
        r.appendChild(t); r.appendChild(n); f.appendChild(r); return t;
      }
      var tin=timeRow("Time in", j ? j.timeIn : nowHM()), tout=timeRow("Time out", j ? j.timeOut : "");
      function moneyIn(label, val){ f.appendChild(el("label","",label)); var i=el("input"); i.inputMode="decimal"; i.placeholder="0.00"; i.autocomplete="off"; i.value=val==null?"":val; f.appendChild(i); return i; }
      var chem=moneyIn("Chemical cost ($)", j ? j.chemCost : null), mat=moneyIn("Material cost ($)", j ? j.materialCost : null);
      f.appendChild(el("label","","Receipts"));
      if(j && j.receipts.length) f.appendChild(thumbsFor(j.receipts,"receipt","Receipt"));
      var pk=photoPicker(me.max-(j ? j.receipts.length : 0), fst, "🧾 Add receipt photo"); f.appendChild(pk.el);
      f.appendChild(el("label","","Notes (optional)"));
      var notes=el("textarea"); notes.maxLength=2000; notes.placeholder="What you did, chemicals used…"; notes.value=j ? j.notes||"" : ""; f.appendChild(notes);
      // big buttons, easy to hit with gloves on: Save the job across the top, Cancel underneath
      var row=el("div","jobbtns"), sv=el("button","primary jobsave", j ? "Save changes" : "Save job"), cancel=el("button","ghost jobcancel","Cancel"); sv.type=cancel.type="button";
      row.appendChild(sv); row.appendChild(cancel); f.appendChild(row); f.appendChild(fst);
      cancel.onclick=function(){ me.editing=null; draw(); };
      sv.onclick=function(){
        if(busy) return;
        if(!addr.value.trim()) return say(fst,"Pick the address.","err");
        var bad=[chem,mat].filter(function(i){ var v=i.value.replace(/[$,\s]/g,""); return v!=="" && !/^\d+(\.\d{1,2})?$/.test(v); });
        if(bad.length) return say(fst,"Costs must be dollar amounts, like 42.50.","err");
        var body={ address:addr.value.trim(), day:day.value, timeIn:tin.value||"", timeOut:tout.value||"", chemCost:chem.value.replace(/[$,\s]/g,""), materialCost:mat.value.replace(/[$,\s]/g,""), notes:notes.value, receipts:pk.get() };
        if(!j) body.clientRef=newRef();
        if(j && j.queued){   // not sent yet: change what's waiting in the outbox
          patchQueued(j.clientRef, body).then(function(){ localJob(j, body); me.editing=null; draw(); say(st,"Saved on this phone. It sends when you have signal.","ok"); });
          return;
        }
        busy=true; sv.disabled=true; say(fst, body.receipts.length ? "Sending receipts…" : "Saving…");
        call(j ? "saveJob" : "newJob", j ? [token,j.id,body] : [token,body], function(r){
          busy=false; me.editing=null;
          if(r.queued){
            if(j) { localJob(j, body); j.pending=true; }
            else { var nj={ id:body.clientRef, clientRef:body.clientRef, queued:true, receipts:[], owner:"" }; localJob(nj, body); me.jobs.unshift(nj); }
            draw(); say(st,"Saved on this phone. It sends when you have signal.","ok"); return;
          }
          me.jobs=r.jobs||[]; draw(); say(st,"Saved.","ok");
        }, function(msg){ busy=false; sv.disabled=false; say(fst,msg,"err"); });
      };
      setTimeout(function(){ if(!j) addr.focus(); }, 50);
      return f;
    }
    function localJob(j, b){   // show a change made with no signal
      ["address","day","timeIn","timeOut","notes"].forEach(function(k){ if(b[k]!==undefined) j[k]=b[k]||(k==="notes"?"":null); });
      if(b.chemCost!==undefined) j.chemCost=b.chemCost==="" ? null : Number(b.chemCost);
      if(b.materialCost!==undefined) j.materialCost=b.materialCost==="" ? null : Number(b.materialCost);
      j.localReceipts=(j.localReceipts||0)+((b.receipts||[]).length);
      j.total=Math.round(((j.chemCost||0)+(j.materialCost||0))*100)/100;
      var a=me.addrs && me.addrs.filter(function(x){ return x.address===j.address; })[0]; if(a) j.owner=a.owner;
      if(j.timeIn && j.timeOut){ var mm=function(s){ return Number(s.slice(0,2))*60+Number(s.slice(3,5)); }, d=mm(j.timeOut)-mm(j.timeIn); if(d<0) d+=1440; j.hours=Math.round(d/6)/10; } else j.hours=null;
    }
    function draw(){
      formBox.innerHTML=""; list.innerHTML="";
      add.hidden = me.editing!=null || !me.mine || !features.jobs;
      if(me.editing==="new") formBox.appendChild(form(null));
      empty.hidden = me.jobs.length>0 || me.editing!=null;
      me.jobs.forEach(function(j){
        if(me.editing===j.id){ list.appendChild(form(j)); return; }
        var open=j.timeIn && !j.timeOut, c=el("div","task"+(open ? " open-job" : ""));
        c.appendChild(el("h3","",j.address));
        if(j.owner) c.appendChild(el("div","owner","Owner: "+j.owner));
        var meta=el("div","meta");
        meta.appendChild(el("span","",dayLabel(j.day)));
        if(j.timeIn) meta.appendChild(el("span", open ? "late" : "", open ? "In since "+ampm(j.timeIn) : ampm(j.timeIn)+" – "+ampm(j.timeOut)+(j.hours!=null ? " ("+j.hours+" h)" : "")));
        c.appendChild(meta);
        var costs=el("div","meta");
        if(j.chemCost!=null) costs.appendChild(el("span","cost","Chemicals "+money(j.chemCost)));
        if(j.materialCost!=null) costs.appendChild(el("span","cost","Materials "+money(j.materialCost)));
        if(j.total) costs.appendChild(el("span","","Total "+money(j.total)));
        if(costs.childNodes.length) c.appendChild(costs);
        if(j.notes) c.appendChild(el("p","details",j.notes));
        if(j.receipts.length) c.appendChild(thumbsFor(j.receipts,"receipt","Receipt"));
        if(j.queued || j.pending) c.appendChild(el("div","pending","⏳ Saved on this phone, waiting to send"+(j.localReceipts ? " ("+j.localReceipts+" receipt"+(j.localReceipts===1?"":"s")+")" : "")));
        var row=el("div","row"); if(!me.mine){ list.appendChild(c); return; }
        if(open){
          var out=el("button","primary","Time out now"); out.type="button";
          out.onclick=function(){
            if(busy) return; busy=true; out.disabled=true;
            var t=nowHM();
            if(j.queued){ busy=false; patchQueued(j.clientRef,{ timeOut:t }).then(function(){ localJob(j,{ timeOut:t }); draw(); say(st,"Timed out at "+ampm(t)+". Saved on this phone.","ok"); }); return; }
            call("saveJob",[token,j.id,{ timeOut:t }], function(r){ busy=false;
                if(r.queued){ localJob(j,{ timeOut:t }); j.pending=true; draw(); say(st,"Timed out at "+ampm(t)+". Saved on this phone.","ok"); return; }
                me.jobs=r.jobs||[]; draw(); say(st,"Timed out at "+ampm(t)+".","ok"); },
              function(msg){ busy=false; out.disabled=false; say(st,msg,"err"); });
          };
          row.appendChild(out);
        }
        var ed=el("button","ghost", open ? "Edit / add receipts" : "Edit / add receipts"); ed.type="button";
        ed.onclick=function(){ me.editing=j.id; draw(); }; row.appendChild(ed);
        c.appendChild(row);
        list.appendChild(c);
      });
    }
    return me;
  }
  var jobBoard=JobBoard($("job-screen"));

  // ---- meter reading route ----
  var mtData=null, mtRows={};
  function fmtN(v){ return v==null ? "—" : Number(v).toLocaleString(); }
  function loadMeters(){
    if(!token) return;
    say($("mt-status"), mtData ? "" : "Loading the route…");
    call("getMeters",[token], function(res){ mtData=res; say($("mt-status"),""); drawMeters(); }, function(msg){ say($("mt-status"),msg,"err"); });
  }
  function mtProgress(){
    var withMeter=mtData.meters.filter(function(m){ return m.meterNo; }), done=withMeter.filter(function(m){ return m.current!=null; }).length, cant=withMeter.filter(function(m){ return m.cantRead; }).length;
    $("mt-progress").textContent = done+" of "+withMeter.length+" read"+(cant ? " · "+cant+" can't read" : "");
    $("mt-month").textContent = mtData.label+" readings";
  }
  function mtInfo(m, info){
    info.innerHTML="";
    info.appendChild(el("span","","Meter "+(m.meterNo||"—")));
    info.appendChild(el("span","","Last "+fmtN(m.previous)));
    if(m.current!=null && m.previous!=null){
      var u=m.current-m.previous;
      info.appendChild(el("span", u<0 || (m.alert && m.alert.level==="high") ? "warn" : "ok", u<0 ? "Lower than last reading. Check it." : "Used "+fmtN(Math.round(u*100)/100)));
    }
    if(m.cantRead) info.appendChild(el("span","warn","Can't read"+(m.readNotes ? ": "+m.readNotes : "")));
    if(m.readBy) info.appendChild(el("span","","by "+m.readBy));
    if(m.queued) info.appendChild(el("span","pending","⏳ waiting to send"));
    if(m.notes) info.appendChild(el("span","",m.notes));
    if(m.alert && m.alert.level==="high") info.appendChild(highUse(m));
  }
  // A reading far above this meter's usual use: maybe a leak on the owner's side.
  function highUse(m){
    var box=el("div","highuse"), a=m.alert;
    box.appendChild(el("b","", "⚠ High use"+(a.times ? ": "+a.times+"× "+(a.basis==="own" ? "this meter's usual" : "a typical meter") : "")+". Possible leak."));
    if(a.usual!=null) box.appendChild(el("span","", (a.basis==="own" ? "Usually about " : "Typical meter: about ")+fmtN(a.usual)+" a quarter."));
    if(m.leakTaskId){ box.appendChild(el("span","ok","In Leaks & repairs.")); return box; }
    if(!features.w_repairs) return box;
    var b=el("button","ghost","Report possible leak"); b.type="button";
    b.onclick=function(){
      if(busy) return; busy=true; b.disabled=true;
      call("newTask",[token,{ kind:"repair", meterId:m.id, address:m.address, forMe:false, clientRef:newRef(),
        title:"High water use"+(m.address ? " at "+m.address : "")+(m.meterNo ? " (meter "+m.meterNo+")" : ""),
        details:mtData.label+": used "+fmtN(m.usage)+(a.usual!=null ? ", usually about "+fmtN(a.usual)+" a quarter" : "")+". Possible leak on the owner's side." }],
        function(){ busy=false; m.leakTaskId=true; box.replaceWith(highUse(m)); say($("mt-status"),"Added to Leaks & repairs. The boss got an email.","ok"); },
        function(msg){ busy=false; b.disabled=false; say($("mt-status"),msg,"err"); });
    };
    box.appendChild(b);
    return box;
  }
  function newRef(){ var s="r"+Date.now().toString(36); for(var i=0;i<10;i++) s+="abcdefghijklmnopqrstuvwxyz0123456789"[Math.floor(Math.random()*36)]; return s; }
  function drawMeters(){
    mtProgress();
    var q=$("mt-q").value.trim().toLowerCase(), show=$("mt-show").value, list=$("mt-list"); list.innerHTML=""; mtRows={};
    var shown=0;
    mtData.meters.forEach(function(m){
      if(show==="unread" && (m.current!=null || m.cantRead)) return;
      if(show==="read" && m.current==null) return;
      if(show==="cant" && !m.cantRead) return;
      if(q && [m.seq,m.name,m.address,m.meterNo,m.account].join(" ").toLowerCase().indexOf(q)===-1) return;
      shown++;
      var row=el("div","mrow"+(m.current!=null?" done":m.cantRead?" cant":"")); row.dataset.id=m.id;
      row.appendChild(el("div","sq",String(m.seq)));
      var who=el("div","who"); who.appendChild(el("b","",m.name||"(no name)")); who.appendChild(el("span","",m.address||""));
      if(!m.meterNo) who.appendChild(el("span","nometer","NO METER"));
      row.appendChild(who);
      var inp=el("input"); inp.type="text"; inp.inputMode="tel"; inp.autocomplete="off"; inp.placeholder="Reading or *";   // the phone-dial keypad has a * key
      inp.setAttribute("aria-label","Reading for "+(m.name||"meter")+" "+(m.meterNo||""));
      inp.value = m.current!=null ? String(m.current) : m.cantRead ? "*"+(m.readNotes ? " "+m.readNotes : "") : "";
      row.appendChild(inp);
      var info=el("div","info"); mtInfo(m, info); row.appendChild(info);
      var saved=inp.value;
      function save(){
        var star=/^\s*\*/.test(inp.value), v= star ? inp.value.trim() : inp.value.replace(/[,\s]/g,"");
        if(v===saved) return;
        if(v!=="" && !star && !/^\d+(\.\d+)?$/.test(v)){ say($("mt-status"),"Readings are numbers only, or * if you can't read it.","err"); inp.focus(); return; }
        say($("mt-status"),"Saving "+(m.name||"")+"…");
        call("readMeter",[token, m.id, v, mtData.quarter], function(res){
          saved=v; m.cantRead=star; m.readNotes= star ? v.slice(1).trim() : null;
          m.current = (v==="" || star) ? null : Number(v); m.readBy = v==="" ? null : $("who-name").textContent;
          if(res && res.meter){ m.alert=res.meter.alert; m.usage=res.meter.usage; m.leakTaskId=res.meter.leakTaskId; }
          m.queued=!!(res && res.queued);
          row.className="mrow"+(m.current!=null?" done":m.cantRead?" cant":""); mtInfo(m, info); mtProgress();
          say($("mt-status"), (v==="" ? "Cleared" : star ? "Marked "+(m.name||"this meter")+" can't read" : "Saved "+(m.name||"")+": "+fmtN(m.current))+(res && res.queued ? ". On this phone until you have signal." : "."),"ok");
        }, function(msg){ say($("mt-status"),msg,"err"); });
      }
      inp.onblur=save;
      inp.onkeydown=function(e){ if(e.key==="Enter"){ e.preventDefault(); save(); var nx=row.nextSibling; if(nx){ var ni=nx.querySelector("input"); if(ni) ni.focus(); } } };
      list.appendChild(row); mtRows[m.id]=row;
    });
    if(!shown) list.appendChild(el("p","muted", mtData.meters.length ? "No meters match." : "The boss hasn't loaded the meter list yet.")).style.padding="12px";
  }
  $("mt-q").oninput=function(){ if(mtData) drawMeters(); };
  $("mt-show").onchange=function(){ if(mtData) drawMeters(); };
  $("mt-next").onclick=function(){
    if(!mtData) return;
    var next=mtData.meters.filter(function(m){ return m.meterNo && m.current==null && !m.cantRead; })[0];
    if(!next){ say($("mt-status"),"Every meter with a meter number is read for this quarter. Nice work.","ok"); return; }
    if(!mtRows[next.id]){ $("mt-q").value=""; $("mt-show").value="all"; drawMeters(); }
    var row=mtRows[next.id]; row.scrollIntoView({behavior:"smooth", block:"center"});
    Array.prototype.forEach.call(document.querySelectorAll(".mrow.focus"), function(r){ r.classList.remove("focus"); });
    row.classList.add("focus"); setTimeout(function(){ row.querySelector("input").focus({preventScroll:true}); }, 350);
  };
  function waterParts(){
    return { meters: features.w_meters && setup.meters>0, readings: false /* readings are taken inside a site check */, sites: features.w_sites && setup.waterSites>0,
             repairs: features.w_repairs && (setup.readingTypes>0 || setup.waterSites>0 || setup.meters>0) };
  }
  function showWater(which){
    var parts=waterParts();
    if(!parts[which]) which = parts.meters ? "meters" : parts.readings ? "readings" : parts.sites ? "sites" : "repairs";
    waterTab=which;
    ["meters","readings","sites","repairs"].forEach(function(k){
      $("wt-"+k).hidden=!parts[k]; $("wt-"+k).setAttribute("aria-selected", k===which); $("wp-"+k).hidden = k!==which;
    });
    $("w-tabs").hidden = [parts.meters,parts.readings,parts.sites,parts.repairs].filter(Boolean).length<2;
    if(which==="meters") loadMeters();
    if(which==="readings") loadReadings();
    if(which==="sites"){ siteBoard.reset(); siteBoard.load(); }
    if(which==="repairs") repairBoard.load();
  }
  $("wt-readings").onclick=function(){ showWater("readings"); };
  $("wt-meters").onclick=function(){ showWater("meters"); };
  $("wt-sites").onclick=function(){ showWater("sites"); };
  $("wt-repairs").onclick=function(){ showWater("repairs"); };

  // ---- guard shack: clock in and out by location ----
  // In the iPhone app the phone watches the shack itself (even with the app closed). In a browser it can only
  // watch while the app is open on the screen.
  var fence=(function(){
    var me={ cfg:null, watch:null, state:null };
    function key(){ return "fence:"+SLUG+":"+String(token||"").slice(-8); }
    function line(msg){ var n=$("g-fence"); if(!n) return; n.hidden=!msg; n.textContent=msg||""; }
    function lastText(l){
      if(!l) return "";
      var d=new Date(l.at), t=((d.getHours()%12)||12)+":"+String(d.getMinutes()).padStart(2,"0")+(d.getHours()>=12?" PM":" AM");
      return " Last: "+(l.kind==="enter"?"arrived ":"left ")+t+(l.did==="none" ? "" : " · "+l.note);
    }
    function send(kind){
      try{ sessionStorage.setItem(key(), kind); }catch(e){}
      call("fenceEvent",[token, { event:kind, at:new Date().toISOString() }], function(res){
        if(res.queued) line("📍 "+(kind==="enter"?"Arrived at":"Left")+" the guard shack. Saved on this phone; it clocks you "+(kind==="enter"?"in":"out")+" when there's signal.");
        else { me.cfg.last={ kind:kind, at:res.at, did:res.did, note:res.note }; describe(); if(res.did!=="none") refreshHours(); }
      }, function(){});
    }
    function refreshHours(){ if(week && !$("log-screen").hidden) loadWeek(week, sel); }
    function describe(){
      if(!me.cfg || !me.cfg.on){ line(""); return; }
      if(me.cfg.mode==="drive"){ line(NATIVE ? "📍 Clocks you in when you drive past the guard shack, even with the app closed. Clock out by hand."+lastText(me.cfg.last)
        : "📍 Clocks you in when you drive past the guard shack while this app is open on your screen. Clock out by hand."+lastText(me.cfg.last)); return; }
      line(NATIVE ? "📍 Auto clock in/out at the guard shack is on. Your phone does it, even with the app closed."+lastText(me.cfg.last)
        : "📍 Auto clock in/out at the guard shack is on while this app is open on your screen."+lastText(me.cfg.last));
    }
    function onPos(p){
      var c=me.cfg; if(!c || !c.on) return;
      var acc=p.coords.accuracy||999; if(acc>150) return;   // too rough to tell
      var r=Math.PI/180, a=[c.shack.lat,c.shack.lon], b=[p.coords.latitude,p.coords.longitude];
      var h=Math.pow(Math.sin((b[0]-a[0])*r/2),2)+Math.cos(a[0]*r)*Math.cos(b[0]*r)*Math.pow(Math.sin((b[1]-a[1])*r/2),2), d=2*6371000*Math.asin(Math.sqrt(h));
      var was=me.state; try{ was=was||sessionStorage.getItem(key()); }catch(e){}
      if(d<=c.shack.radius && was!=="enter"){ me.state="enter"; send("enter"); }
      else if(d>c.shack.radius+Math.max(30,acc) && was==="enter"){ me.state="exit"; send("exit"); }
      else if(!me.state) me.state = d<=c.shack.radius ? "enter" : (was||null);
    }
    me.start=function(){
      if(!token || !(features.autoclock || features.drivein)) return me.stop();
      call("getFence",[token], function(c){
        me.cfg=c; describe();
        if(!c.on) return me.stop();
        if(NATIVE){ NATIVE.post({ type:"fence.set", lat:c.shack.lat, lon:c.shack.lon, radius:c.shack.radius, url:location.origin+API+"/fence", token:token }); return; }
        if(me.watch==null && navigator.geolocation) me.watch=navigator.geolocation.watchPosition(onPos, function(e){ if(e && e.code===1) line("📍 Auto clock in/out needs your location. Allow location for this site in your phone's settings."); }, { enableHighAccuracy:true, maximumAge:30000, timeout:60000 });
      }, function(){});
    };
    me.stop=function(){
      if(me.watch!=null && navigator.geolocation) navigator.geolocation.clearWatch(me.watch);
      me.watch=null; me.state=null; line("");
    };
    me.signOut=function(){ me.stop(); me.cfg=null; if(NATIVE) NATIVE.post({ type:"fence.clear" }); };
    return me;
  })();

  // ---- gate log (guards) ----
  var gateBoard=(function(){
    var me={ data:null, picked:null, hi:-1, shown:[], editing:null };
    // a photo spot: take a picture, retake it, or take it off. When fixing a check-in it starts with the saved one.
    function Slot(root, label, alt){
      var s={ src:null, had:false, removed:false };
      var cam=el("label","photo-btn",label), inp=el("input"); inp.type="file"; inp.accept="image/*"; inp.setAttribute("capture","environment"); cam.appendChild(inp);
      var prev=el("div","gprev"), img=el("img"); img.alt=alt; prev.hidden=true;
      var re=el("button","ghost","Retake"); re.type="button"; var rm=el("button","ghost","Remove"); rm.type="button";
      prev.appendChild(img); prev.appendChild(re); prev.appendChild(rm); root.appendChild(cam); root.appendChild(prev);
      function show(on){ prev.hidden=!on; cam.hidden=on; }
      inp.onchange=function(){
        var f=inp.files && inp.files[0]; inp.value=""; if(!f) return;
        say($("g-status"),"Adding the photo…");
        shrink(f).then(function(src){ s.src=src; s.removed=false; img.src=src; show(true); say($("g-status"),""); }).catch(function(e){ say($("g-status"),e.message,"err"); });
      };
      re.onclick=function(){ inp.click(); };
      rm.onclick=function(){ s.src=null; if(s.had) s.removed=true; img.removeAttribute("src"); show(false); };
      s.reset=function(){ s.src=null; s.had=false; s.removed=false; img.removeAttribute("src"); show(false); };
      s.load=function(id, n){ s.reset(); s.had=true; photoInto(img, id+(n===2?"?n=2":""), "gate"); show(true); };
      s.value=function(){ return s.src ? s.src : (s.removed ? "" : undefined); };   // new picture / take it off / keep
      return s;
    }
    var slot1=Slot($("g-slot1"),"📷 Take a picture of the tag","Tag photo"), slot2=Slot($("g-slot2"),"🚗 Add a picture of the vehicle","Vehicle photo");
    var KL={ renter:"Renter", visitor:"Visitor", contractor:"Contractor", marina:"Marina / Tiki" };
    function norm(s){ return String(s||"").toLowerCase().replace(/[^a-z0-9 ]+/g," ").replace(/\s+/g," ").trim(); }
    function clock12(d){ var h=d.getHours(), m=d.getMinutes(); return ((h%12)||12)+":"+(m<10?"0":"")+m+(h>=12?" PM":" AM"); }
    function matches(q){
      var words=norm(q).split(" ").filter(Boolean); if(!words.length || !me.data) return [];
      var out=[];
      me.data.addresses.forEach(function(a){
        var hay=" "+norm(a.address+" "+a.owner+" "+(a.lot||""))+" ";
        if(words.every(function(w){ return hay.indexOf(w)>=0; })){
          var starts = norm(a.address).indexOf(words[0])===0 ? 0 : 1;
          out.push({ a:a, s:starts });
        }
      });
      out.sort(function(x,y){ return x.s-y.s; });
      return out.slice(0,8).map(function(x){ return x.a; });
    }
    function showOwner(){
      var o=$("g-owner"), v=$("g-addr").value.trim();
      if(me.picked){ o.hidden=false; o.className="gowner"; o.textContent="Owner: "+(me.picked.owner||"(no name on the list)"); }
      else if(v && me.data && !matches(v).length){ o.hidden=false; o.className="gowner none"; o.textContent="Not on the members list. It will be logged as typed."; }
      else o.hidden=true;
    }
    function drawSugg(){
      var box=$("g-sugg"), v=$("g-addr").value;
      me.shown = me.picked ? [] : matches(v);
      box.innerHTML="";
      box.hidden=!me.shown.length;
      me.shown.forEach(function(a,i){
        var b=el("button"); b.type="button"; b.setAttribute("role","option"); b.setAttribute("aria-selected", i===me.hi);
        b.appendChild(el("span","a",a.address)); if(a.owner) b.appendChild(el("span","o",a.owner));
        b.onmousedown=function(e){ e.preventDefault(); };
        b.onclick=function(){ pick(a); };
        box.appendChild(b);
      });
      showOwner();
    }
    function pick(a){ me.picked=a; $("g-addr").value=a.address; me.hi=-1; drawSugg(); $("g-addr").blur(); }
    $("g-addr").oninput=function(){ me.picked=null; me.hi=-1; drawSugg(); };
    $("g-addr").onfocus=drawSugg;
    $("g-addr").onblur=function(){ setTimeout(function(){ $("g-sugg").hidden=true; },150);
      if(!me.picked){ var v=norm($("g-addr").value), m=matches($("g-addr").value); if(m.length===1 && norm(m[0].address)===v){ me.picked=m[0]; } showOwner(); } };
    $("g-addr").onkeydown=function(e){
      if(e.key==="ArrowDown"||e.key==="ArrowUp"){ if(!me.shown.length) return; e.preventDefault(); me.hi=(me.hi+(e.key==="ArrowDown"?1:-1)+me.shown.length)%me.shown.length; drawSugg(); }
      else if(e.key==="Enter" && me.shown.length){ e.preventDefault(); pick(me.shown[Math.max(0,me.hi)]); }
      else if(e.key==="Escape"){ $("g-sugg").hidden=true; }
    };
    function kinds(){ return Array.prototype.slice.call(document.querySelectorAll(".gkinds input:checked")).map(function(x){ return x.value; }); }
    function reset(){
      $("g-form").reset(); me.picked=null; me.editing=null; slot1.reset(); slot2.reset(); $("g-owner").hidden=true; $("g-sugg").hidden=true;
      $("g-title").textContent="Check a car in"; $("g-save").textContent="Check in"; $("g-cancel").hidden=true;
    }
    $("g-cancel").onclick=function(){ reset(); say($("g-status"),""); draw(); };
    function startEdit(x){
      reset(); me.editing=x.id;
      $("g-title").textContent="Fix this check-in"; $("g-save").textContent="Save changes"; $("g-cancel").hidden=false;
      $("g-addr").value=x.address;
      me.picked=null; (me.data.addresses||[]).forEach(function(a){ if(a.id===x.member_id) me.picked=a; });
      showOwner();
      Array.prototype.forEach.call(document.querySelectorAll(".gkinds input"), function(c){ c.checked=(x.kinds||[]).indexOf(c.value)>=0; });
      $("g-desc").value=x.description||"";
      if(x.photo) slot1.load(x.id,1); if(x.photo2) slot2.load(x.id,2);
      say($("g-status"),""); window.scrollTo(0,0);
    }
    $("g-form").onsubmit=function(e){
      e.preventDefault();
      var addr=$("g-addr").value.trim(), k=kinds();
      if(!addr){ say($("g-status"),"Type the address they're going to.","err"); $("g-addr").focus(); return; }
      if(!k.length){ say($("g-status"),"Tick renter, visitor, contractor or marina/tiki.","err"); return; }
      var body={ address:addr, member_id: me.picked && norm(me.picked.address)===norm(addr) ? me.picked.id : null, owner: me.picked ? me.picked.owner : "", kinds:k,
        description:$("g-desc").value.trim(), photo:slot1.value(), photo2:slot2.value() };
      var editing=me.editing;
      if(!editing){ body.clientRef="g"+Date.now().toString(36)+Math.random().toString(36).slice(2,8); body.at=new Date().toISOString(); body.photo=body.photo||null; body.photo2=body.photo2||null; }
      $("g-save").disabled=true; say($("g-status"),"Saving…");
      call(editing ? "saveGate" : "newGate", editing ? [token, editing, body] : [token, body], function(res){
        $("g-save").disabled=false; reset();
        say($("g-status"), res.queued ? "Saved on this phone. It sends when there's signal." : editing ? "Changes saved." : "Checked in.", "ok");
        setTimeout(function(){ if(/Checked in|Saved on|Changes saved/.test($("g-status").textContent)) say($("g-status"),""); }, 4000);
        if(res.queued) draw(); else { Object.keys(photoUrls).forEach(function(k){ if(k.indexOf("gate")===0) delete photoUrls[k]; }); me.data=res; draw(); }
        window.scrollTo(0,0);
      }, function(msg){ $("g-save").disabled=false; say($("g-status"),msg,"err"); });
    };
    $("g-find").oninput=function(){ draw(); };
    function item(x, queued){
      var r=el("div","gitem"+(queued?" queued":"")), d=new Date(x.at);
      r.appendChild(el("div","gt",clock12(d)));
      var b=el("div");
      b.appendChild(el("div","ga",x.address));
      var line=(x.kindLabels || (x.kinds||[]).map(function(k){ return KL[k]||k; })).join(", ")+(x.owner ? " · "+x.owner : "");
      b.appendChild(el("div","gm",line));
      if(x.description) b.appendChild(el("div","gd",x.description));
      if(x.guard && !queued) b.appendChild(el("div","gm","Checked in by "+x.guard));
      var pics=el("div","gpics");
      [[x.photo,1,"Tag photo"],[x.photo2,2,"Vehicle photo"]].forEach(function(p){
        if(p[0]===true){ var im=el("img"); im.alt=p[2]; photoInto(im, x.id+(p[1]===2?"?n=2":""), "gate"); im.onclick=function(){ if(im.src) viewer(im.src); }; pics.appendChild(im); }
        else if(queued && p[0]){ var qi=el("img"); qi.alt=p[2]; qi.src=p[0]; pics.appendChild(qi); }
      });
      if(pics.children.length) b.appendChild(pics);
      if(x.editedBy && !queued) b.appendChild(el("div","gm","Changed by "+x.editedBy));
      if(!queued){ var ed=el("button","ghost gedit","Edit"); ed.type="button"; ed.onclick=function(){ startEdit(x); }; b.appendChild(ed); }
      r.appendChild(b);
      return r;
    }
    function draw(){
      var list=$("g-list"), q=norm($("g-find").value).split(" ").filter(Boolean);
      var hit=function(x){ var hay=norm([x.address,x.owner,x.description,x.guard,(x.kinds||[]).join(" ")].join(" ")); return q.every(function(w){ return hay.indexOf(w)>=0; }); };
      waiting("newGate").then(function(qd){
        list.innerHTML="";
        var entries=(me.data && me.data.entries)||[];
        qd.slice().reverse().forEach(function(w){ var x=w.args[0]; if(hit(x)) list.appendChild(item(x,true)); });
        var shown=entries.filter(hit);
        shown.forEach(function(x){ list.appendChild(item(x,false)); });
        var n=entries.length+qd.length;
        $("g-count").textContent = n ? n+" car"+(n===1?"":"s") : "";
        if(!list.children.length) list.appendChild(el("p","hint", q.length ? "No car today matches that." : "No cars checked in yet today."));
      });
    }
    me.load=function(){
      if(!token) return;
      call("getGate",[token], function(res){ Object.keys(photoUrls).forEach(function(k){ if(k.indexOf("gate")===0) delete photoUrls[k]; }); me.data=res; draw(); if(res.offline) say($("g-status"),"No signal: showing the list from the last time it loaded."); }, function(msg){ say($("g-status"),msg,"err"); draw(); });
    };
    me.reset=reset; me.draw=draw;
    return me;
  })();

  // ---- members list ----
  var mTimer=null, mSeq=0, mOpen=null;
  function pickField(d, names){ for(var i=0;i<names.length;i++){ if(d[names[i]]) return d[names[i]]; } return ""; }
  function telLink(v){ var digits=String(v).replace(/[^\d]/g,""); if(digits.length===7) digits="423"+digits; return digits.length>=10 ? "tel:"+digits.slice(-10) : null; }
  function searchMembers(){
    if(!token || !features.members) return;
    var seq=++mSeq;
    say($("m-status-line"),"Searching…");
    call("searchMembers",[token, $("m-q").value.trim(), $("m-status").value], function(res){
      if(seq!==mSeq) return;
      say($("m-status-line"),"");
      drawMembers(res);
    }, function(msg){ if(seq===mSeq) say($("m-status-line"),msg,"err"); });
  }
  $("m-q").oninput=function(){ clearTimeout(mTimer); mTimer=setTimeout(searchMembers, 250); };
  $("m-status").onchange=searchMembers;
  function drawMembers(res){
    var list=$("m-list"); list.innerHTML="";
    $("m-count").textContent = res.total ? (res.total>res.rows.length ? "Showing "+res.rows.length+" of "+res.total+". Type more to narrow it down." : res.total+" found") : (res.columns.length ? "No matches." : "The boss hasn't loaded the members list yet.");
    res.rows.forEach(function(r){
      var d=r.data, c=el("div","mcard"); c.setAttribute("role","button"); c.tabIndex=0;
      var nm=el("div","mn", [pickField(d,["Last name"]), pickField(d,["First name(s)"])].filter(Boolean).join(", ") || pickField(d,["Trust or LLC"]) || "(no name)");
      if(d["Status"] && d["Status"]!=="Active") nm.appendChild(el("span","mtag off",d["Status"]));
      if(d["Property type"]) nm.appendChild(el("span","mtag",d["Property type"]));
      c.appendChild(nm);
      var addr=pickField(d,["Deerfield address"]); if(addr) c.appendChild(el("div","ms",addr+(d["Parcel ID"] ? " · "+d["Parcel ID"] : "")));
      var links=el("div","mlinks");
      ["Cell phone 1","Cell phone 2","Home phone","Deerfield phone","Work phone"].forEach(function(k){
        if(!d[k]) return; var h=telLink(d[k]); if(!h) return;
        var a=el("a","","📞 "+d[k]); a.href=h; a.onclick=function(e){ e.stopPropagation(); }; links.appendChild(a);
      });
      ["Email 1","Email 2"].forEach(function(k){ if(!d[k] || !/@/.test(d[k])) return; var a=el("a","","✉️ "+d[k]); a.href="mailto:"+d[k].split(/\s/)[0]; a.onclick=function(e){ e.stopPropagation(); }; links.appendChild(a); });
      if(links.children.length) c.appendChild(links);
      if(mOpen===r.id){
        var dl=el("dl","mall");
        res.columns.forEach(function(k){ if(!d[k]) return; dl.appendChild(el("dt","",k)); dl.appendChild(el("dd","",d[k])); });
        c.appendChild(dl);
      }
      c.onclick=function(){ mOpen = mOpen===r.id ? null : r.id; drawMembers(res); };
      c.onkeydown=function(e){ if(e.key==="Enter"||e.key===" "){ e.preventDefault(); c.onclick(); } };
      list.appendChild(c);
    });
  }

  /** Show only the tabs this person can use, and only for things the boss has set up. */
  function applyAccess(res){
    if(res.features) features=res.features;
    if(res.setup) setup=res.setup;
    var p=waterParts();
    $("tab-tasks").hidden=!features.tasks;
    $("tab-roads").hidden=!(features.roads && setup.roads>0);
    $("tab-drives").hidden=!((features.drives || isBoss) && setup.roads>0);
    $("tab-cw").hidden=!(features.compliance || isBoss);
    $("tab-pk").hidden=!(features.packages || isBoss);
    $("tab-water").hidden=!(p.meters || p.readings || p.sites || p.repairs);
    $("tab-members").hidden=!features.members;
    $("tab-gate").hidden=!features.gate;
    $("tab-orders").hidden=!features.orders;
    $("tab-jobs").hidden=!(features.jobs || isBoss);   // managers can look at anyone's address jobs
    $("tab-mine").hidden=features.hours===false;
    if(ONLY && !(features.jobs || isBoss)) setStatus("pin-status","Bill\u2019s Billables isn\u2019t switched on for you. Ask the boss to turn it on in Crew & PINs.","err");
    if(features.orders && !accessLoaded) orderBoard.load(true);
    if(features.tasks && !accessLoaded) taskBoard.load(true);
    if(!accessLoaded) fence.start();
    accessLoaded=true;
  }
  var accessLoaded=false;
  // resume a session from this tab if there is one
  // the phone apps remember the sign-in on the phone, so it opens with no signal even after the phone closed the app
  try { token = sessionStorage.getItem("crewToken:"+SLUG) || (IN_APP ? localStorage.getItem("crewToken:"+SLUG) : null); } catch(e){}
  fetch(API + "/info").then(function(r){ return r.json(); }).then(function(r){
    if(r.settings) applySettings(r.settings); else if(r.error) setStatus("pin-status", r.error, "err");
  }).catch(function(){});
  if(token){
    $("pin-screen").hidden=true; $("log-screen").hidden=false;
    call("getMyWeek",[token, ""],
      function(res){ applyWeek(res, res.today); showScreen(homeScreen()); drawOutbox(); flushSoon(); pushCheck(); },
      function(msg){
        if(/internet|reach/i.test(msg)){   // no signal and nothing saved: stay signed in, try again when it's back
          $("log-screen").hidden=true; $("pin-screen").hidden=false; setStatus("pin-status","No signal. This opens by itself when you're back in range.");
          window.addEventListener("online", function(){ location.reload(); }, { once:true });
          return;
        }
        signOut(msg);
      });
  }
})();

