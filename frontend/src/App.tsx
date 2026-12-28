import { FormEvent, useEffect, useMemo, useRef, useState } from "react";
import { authClient } from "./lib/auth";
import { apiRequest } from "./lib/api";

type TxType = "expense" | "income" | "transfer" | "saving" | "investment" | "loan";
type Tx = { id: string; title: string; type: TxType; category: string; amount: number; date: string; paidBy: string; forWhom: string; method: string; note: string; };
type Asset = { id: string; name: string; kind: "Savings" | "Investment"; amount: number; institution: string; note: string; };
type Debt = { id: string; name: string; person: string; principal: number; outstanding: number; due: string; note: string; };
type Bill = { id: string; name: string; amount: number; due: string; frequency: string; paid: boolean; };
type Space = { id: string; cloudWorkspaceId?: string; cloudVersion?: number; name: string; kind: "Personal" | "Family"; role?: "owner" | "member"; members: string[]; budget: number; monthlyBudgets?: Record<string,number>; categoryBudgets: Record<string,number>; memberBudgets: Record<string,number>; currency: string; categories: string[]; transactions: Tx[]; assets: Asset[]; debts: Debt[]; bills: Bill[]; };
type Store = { profile: { name: string; email: string } | null; spaces: Space[]; theme: "light" | "dark"; };
const KEY = "finnest-python-local-v1";
const OFFLINE_USER_KEY = "finnest-python-last-user";
const PYTHON_API = import.meta.env.VITE_PYTHON_API || "http://127.0.0.1:8765";
const localDate = (d:Date) => `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,"0")}-${String(d.getDate()).padStart(2,"0")}`;
const today = localDate(new Date());
function monthKeysBetween(start:string,end:string){const out:string[]=[];const a=start.split("-").map(Number),b=end.split("-").map(Number);let y=a[0],m=a[1];for(let i=0;i<24&&(y<b[0]||(y===b[0]&&m<=b[1]));i++){out.push(`${y}-${String(m).padStart(2,"0")}`);m++;if(m===13){m=1;y++;}}return out;}
const defaults = ["Food","Groceries","Dining","Transport","Fuel","Shopping","Housing","Rent","Utilities","Electricity","Internet","Health","Education","Entertainment","Travel","Personal care","EMI / Loan repayment","Salary","Freelance","Gift","Other"];
const money = (n:number,c="INR") => new Intl.NumberFormat("en-IN",{style:"currency",currency:c,maximumFractionDigits:2}).format(n||0);
const uid = () => crypto.randomUUID();
function stableStringify(value:any):string {
  if(Array.isArray(value)) return "["+value.map(stableStringify).join(",")+"]";
  if(value&&typeof value==="object") return "{"+Object.keys(value).sort().map(key=>JSON.stringify(key)+":"+stableStringify(value[key])).join(",")+"}";
  return JSON.stringify(value) ?? "null";
}
function blankSpace(name:string,kind:"Personal"|"Family"):Space { return {id:uid(),name,kind,members:kind==="Personal"?["You"]:["You"],budget:kind==="Personal"?15000:60000,monthlyBudgets:{},categoryBudgets:{},memberBudgets:{},currency:"INR",categories:[...defaults],transactions:[],assets:[],debts:[],bills:[]}; }
function initial():Store { return {profile:null,spaces:[blankSpace("Personal","Personal")],theme:"light"}; }
function read(key=KEY, profile:{name:string;email:string}|null=null):Store { try { const v=localStorage.getItem(key); if(v){const parsed=JSON.parse(v) as Store; if(parsed.spaces?.length){parsed.spaces=parsed.spaces.map(s=>({...s,monthlyBudgets:s.monthlyBudgets||{},categoryBudgets:s.categoryBudgets||{},memberBudgets:s.memberBudgets||{},assets:s.assets||[],debts:s.debts||[],bills:s.bills||[],categories:s.categories||[...defaults],members:s.members||["You"]}));return parsed;}} } catch {} const fresh=initial(); fresh.profile=profile; return fresh; }
function mergeRecords<T extends {id:string}>(current:T[]=[],legacy:T[]=[]):T[] { const merged=[...current];const ids=new Set(current.map(item=>item.id));for(const item of legacy){if(!ids.has(item.id)){merged.push(item);ids.add(item.id);}}return merged; }
function collapseLegacyLocalCopies(spaces:Space[]):Space[] {
  const current=spaces.filter(space=>!space.name.endsWith(" (Local copy)"));
  const legacy=spaces.filter(space=>space.name.endsWith(" (Local copy)"));
  for(const copy of legacy){
    const cleanName=copy.name.replace(/ \(Local copy\)$/,"");
    const target=current.find(space=>space.kind===copy.kind&&space.name===cleanName)
      ||(copy.kind==="Personal"?current.find(space=>space.kind==="Personal"):undefined);
    if(!target){
      current.push({...copy,name:cleanName,cloudWorkspaceId:undefined,cloudVersion:undefined});
      continue;
    }
    target.transactions=mergeRecords(target.transactions,copy.transactions);
    target.assets=mergeRecords(target.assets,copy.assets);
    target.debts=mergeRecords(target.debts,copy.debts);
    target.bills=mergeRecords(target.bills,copy.bills);
    target.categories=[...new Set([...(target.categories||defaults),...(copy.categories||[])])];
    target.monthlyBudgets={...(copy.monthlyBudgets||{}),...(target.monthlyBudgets||{})};
    target.categoryBudgets={...(copy.categoryBudgets||{}),...(target.categoryBudgets||{})};
    target.memberBudgets={...(copy.memberBudgets||{}),...(target.memberBudgets||{})};
  }
  return current;
}
const labels:Record<TxType,string>={expense:"Expense",income:"Income",transfer:"Transfer",saving:"Savings contribution",investment:"Investment",loan:"Loan given"};
const nav=[["overview","Overview"],["transactions","Transactions"],["reports","Reports"],["budgets","Budgets"],["assets","Savings & investments"],["loans","Loans & debts"],["bills","Bills & subscriptions"],["settings","Workspace settings"]] as const;
function FinanceApp({storageKey,user,onSignOut}:{storageKey:string;user:{id:string;name:string;email:string};onSignOut:()=>void}){
 const [store,setStore]=useState<Store>(()=>{const saved=read(storageKey,user);saved.profile=user;return saved;});
 const backendReady=useRef(false);
 const cloudReady=useRef(false);
 const cloudBusy=useRef(false);
 const cloudDirty=useRef(false);
 const suppressCloudPush=useRef(false);
 const cloudVersions=useRef<Record<string,number>>({});
 const storeRef=useRef(store);
 const [cloudStatus,setCloudStatus]=useState("Connecting cloud…");
 const [cloudRetry,setCloudRetry]=useState(0);
 const [syncChoice,setSyncChoice]=useState<{remote:any[]}|null>(null);
 const [syncConflict,setSyncConflict]=useState<any|null>(null);
 const [spaceId,setSpaceId]=useState(()=>store.spaces[0]?.id||"");
 const [page,setPage]=useState("overview");
 const [modal,setModal]=useState<"tx"|"asset"|"debt"|"bill"|"space"|"profile"|"category"|null>(null);
 const [selected,setSelected]=useState<Tx|null>(null);
 const [editing,setEditing]=useState<Tx|null>(null);
 const [search,setSearch]=useState("");
 const [filter,setFilter]=useState("all");
 const [month,setMonth]=useState(today.slice(0,7));
 const [reportFrom,setReportFrom]=useState(()=>{const d=new Date();d.setMonth(d.getMonth()-5,1);return localDate(d)});
 const [reportTo,setReportTo]=useState(today);
 const [toast,setToast]=useState("");
 const [form,setForm]=useState({title:"",type:"expense" as TxType,category:"Food",amount:"",date:today,paidBy:"You",forWhom:"Household",method:"UPI",note:""});
 const [assetForm,setAssetForm]=useState({name:"",kind:"Savings" as "Savings"|"Investment",amount:"",institution:"",note:""});
 const [debtForm,setDebtForm]=useState({name:"",person:"",principal:"",outstanding:"",due:"",note:""});
 const [billForm,setBillForm]=useState({name:"",amount:"",due:today,frequency:"Monthly"});
 const [spaceForm,setSpaceForm]=useState({name:"",kind:"Family" as "Personal"|"Family"});
 const [profileForm,setProfileForm]=useState({name:"",email:""});
 const [categoryForm,setCategoryForm]=useState("");
 const [inviteEmail,setInviteEmail]=useState("");
 const [typePickerOpen,setTypePickerOpen]=useState(false);
 const [categoryPickerOpen,setCategoryPickerOpen]=useState(false);
 const [methodPickerOpen,setMethodPickerOpen]=useState(false);
 const [filterPickerOpen,setFilterPickerOpen]=useState(false);
 const [categorySearch,setCategorySearch]=useState("");
 const space=store.spaces.find(s=>s.id===spaceId)||store.spaces[0]||blankSpace("Personal","Personal");
 useEffect(()=>{storeRef.current=store;localStorage.setItem(storageKey,JSON.stringify({...store,profile:user}));},[store,storageKey,user]);
  // Load local data first, then connect it to the authenticated FinNest cloud account.
  // If the cloud is unavailable at startup, retry this bootstrap without interrupting local use.
  useEffect(()=>{
    let cancelled=false;
    (async()=>{
      let localState=storeRef.current;
      try{
        const response=await fetch(PYTHON_API+"/api/state/"+encodeURIComponent(user.email));
        if(response.ok){
          const result=await response.json();
          if(result.state?.spaces?.length) localState={...result.state,profile:user};
        }
      }catch(error){ console.warn("Python backend unavailable; browser recovery copy remains active.",error); }
      if(cancelled)return;
      localState={...localState,spaces:collapseLegacyLocalCopies(localState.spaces||[])};
      setStore({...localState,profile:user});
      backendReady.current=true;
      try{
        const result=await apiRequest("/api/v1/workspaces");
        const remote=(result.workspaces||[]).filter((item:any)=>!String(item.name||"").endsWith(" (Local copy)")).map((item:any)=>({
          id:item.id,cloudWorkspaceId:item.id,version:Number(item.version||1),
          space:item.payload?.space?{...item.payload.space,id:item.id,cloudWorkspaceId:item.id,role:item.role}:
            {...blankSpace(item.name,item.kind),id:item.id,cloudWorkspaceId:item.id,role:item.role,currency:item.currency||"INR"}
        }));
        const localHasData=(localState.spaces||[]).some((x:Space)=>Boolean(
          x.transactions?.length||x.assets?.length||x.debts?.length||x.bills?.length||
          Object.keys(x.monthlyBudgets||{}).length||Object.keys(x.categoryBudgets||{}).length||Object.keys(x.memberBudgets||{}).length
        ));
        if(remote.length&&localHasData){
          const linked=localState.spaces.every((local:Space)=>remote.some((item:any)=>item.id===(local.cloudWorkspaceId||local.id)));
          const cloudAdvanced=localState.spaces.some((local:Space)=>{
            const item=remote.find((candidate:any)=>candidate.id===(local.cloudWorkspaceId||local.id));
            return item && Number(item.version||1)>Number(local.cloudVersion||0);
          });
          if(linked&&!cloudAdvanced){
            const hasLocalChanges=localState.spaces.some((local:Space)=>{
              const item=remote.find((candidate:any)=>candidate.id===(local.cloudWorkspaceId||local.id));
              if(!item?.space)return true;
              const {id:_localId,cloudWorkspaceId:_localCloudId,cloudVersion:_localVersion,role:_localRole,...localData}=local;
              const {id:_remoteId,cloudWorkspaceId:_remoteCloudId,cloudVersion:_remoteVersion,role:_remoteRole,...remoteData}=item.space;
              return stableStringify(localData)!==stableStringify(remoteData);
            });
            remote.forEach((x:any)=>{cloudVersions.current[x.id]=Number(x.version||1);});
            const spaces=localState.spaces.map((local:Space)=>{
              const item=remote.find((candidate:any)=>candidate.id===(local.cloudWorkspaceId||local.id));
              return {...local,cloudWorkspaceId:item.id,cloudVersion:Number(item.version||1),role:item.role};
            });
            suppressCloudPush.current=!hasLocalChanges;
            if(!cancelled){setStore(v=>({...v,profile:user,spaces}));setSpaceId(spaces[0]?.id||"");cloudReady.current=true;setCloudStatus(hasLocalChanges?"Connected · syncing offline changes":"Cloud up to date");}
          }else{
            setSyncChoice({remote});
            setCloudStatus("Choose which version to keep");
          }
        }else if(remote.length){
          remote.forEach((x:any)=>{cloudVersions.current[x.id]=Number(x.version||1);});
          const spaces=remote.map((x:any)=>({...x.space,cloudWorkspaceId:x.id,cloudVersion:Number(x.version||1)}));
          suppressCloudPush.current=true;
          setStore(v=>({...v,profile:user,spaces}));
          setSpaceId(spaces[0]?.id||"");
          cloudReady.current=true;
          setCloudStatus("Cloud connected");
        }else{
          const uploaded:Space[]=[];
          for(const local of (localState.spaces||[])){
            const created=await apiRequest("/api/v1/workspaces",{method:"POST",body:JSON.stringify({name:local.name,kind:local.kind,currency:local.currency||"INR",allow_duplicate_personal:true})});
            const remoteId=created.id;
            const saved=await apiRequest("/api/v1/workspaces/"+remoteId+"/state",{method:"PUT",body:JSON.stringify({expected_version:Number(created.version||1),payload:{space:{...local,id:remoteId}}})});
            cloudVersions.current[remoteId]=Number(saved.version||2);
            uploaded.push({...local,cloudWorkspaceId:remoteId,cloudVersion:Number(saved.version||2)});
          }
          if(!cancelled){suppressCloudPush.current=true;setStore(v=>({...v,profile:user,spaces:uploaded}));cloudReady.current=true;setCloudStatus("Synced to cloud");}
        }
      }catch(error){
        if(!cancelled){cloudReady.current=false;setCloudStatus("Offline · local data safe");console.warn("Cloud sync unavailable; continuing locally.",error);window.setTimeout(()=>{if(!cancelled)setCloudRetry(v=>v+1);},10000);}
      }
    })();
    return()=>{cancelled=true;};
  },[storageKey,user.id,cloudRetry]);
  // Debounce saves so quick changes become one write to disk.
  useEffect(()=>{
    if(!backendReady.current) return;
    const timer=window.setTimeout(()=>{
      fetch(PYTHON_API+"/api/state/"+encodeURIComponent(user.email),{
        method:"PUT",headers:{"Content-Type":"application/json"},
        body:JSON.stringify({...store,profile:user})
      }).catch(error=>console.warn("Could not save through Python backend.",error));
    },400);
    return()=>window.clearTimeout(timer);
  },[store,storageKey,user.email,user]);
  // Push local edits to the cloud with optimistic version checks.
  useEffect(()=>{
    if(!cloudReady.current)return;
    if(suppressCloudPush.current){suppressCloudPush.current=false;return;}
    cloudDirty.current=true;
    const timer=window.setTimeout(async()=>{
      if(cloudBusy.current||syncChoice||syncConflict)return;
      cloudBusy.current=true;
      try{
        const syncedVersions:Record<string,number>={};
        for(const local of storeRef.current.spaces){
          let cloudId=local.cloudWorkspaceId||local.id;
          let version=cloudVersions.current[cloudId];
          if(!version){
            const created=await apiRequest("/api/v1/workspaces",{method:"POST",body:JSON.stringify({name:local.name,kind:local.kind,currency:local.currency||"INR",allow_duplicate_personal:true})});
            cloudId=created.id;version=Number(created.version||1);
            const mapped={...local,cloudWorkspaceId:cloudId};
            suppressCloudPush.current=true;
            setStore(v=>({...v,spaces:v.spaces.map(x=>x.id===local.id?mapped:x)}));
          }
          try{
            const saved=await apiRequest("/api/v1/workspaces/"+cloudId+"/state",{method:"PUT",body:JSON.stringify({expected_version:version,payload:{space:{...local,id:cloudId}}})});
            cloudVersions.current[cloudId]=Number(saved.version||version+1);
            syncedVersions[cloudId]=cloudVersions.current[cloudId];
          }catch(error){
            if(error instanceof Error&&error.message.includes("409")){
              const latest=await apiRequest("/api/v1/workspaces/"+cloudId+"/state");
              setSyncConflict({local,remote:latest.payload?.space||null,cloudId,version:Number(latest.version||version)});
              setCloudStatus("Sync conflict · action needed");
              return;
            }
            throw error;
          }
        }
        if(Object.keys(syncedVersions).length){
          suppressCloudPush.current=true;
          setStore(v=>({...v,spaces:v.spaces.map(x=>{
            const id=x.cloudWorkspaceId||x.id;
            const version=syncedVersions[id];
            return version?{...x,cloudWorkspaceId:id,cloudVersion:version}:x;
          })}));
        }
        cloudDirty.current=false;
        setCloudStatus("All changes synced");
      }catch(error){setCloudStatus("Offline · will retry");console.warn("Cloud save will retry.",error);window.setTimeout(()=>{if(cloudReady.current&&!syncConflict)setStore(v=>({...v,spaces:[...v.spaces]}));},10000);}
      finally{cloudBusy.current=false;}
    },700);
    return()=>window.clearTimeout(timer);
  },[store.spaces,syncChoice,syncConflict]);

  // Pull edits made in the online app while this local app is open.
  useEffect(()=>{
    const timer=window.setInterval(async()=>{
      if(!cloudReady.current||cloudBusy.current||cloudDirty.current||syncChoice||syncConflict)return;
      cloudBusy.current=true;
      try{
        const result=await apiRequest("/api/v1/workspaces");
        const remote=(result.workspaces||[]).filter((item:any)=>!String(item.name||"").endsWith(" (Local copy)"));
        const current=storeRef.current.spaces;
        const next=[...current];
        let changed=false;
        for(const item of remote){
          const version=Number(item.version||1);
          const known=cloudVersions.current[item.id]||0;
          const index=next.findIndex(x=>(x.cloudWorkspaceId||x.id)===item.id);
          if(index<0){
            const fresh=item.payload?.space?{...item.payload.space,id:item.id,cloudWorkspaceId:item.id,role:item.role}:
              {...blankSpace(item.name,item.kind),id:item.id,cloudWorkspaceId:item.id,role:item.role,currency:item.currency||"INR"};
            next.push(fresh);cloudVersions.current[item.id]=version;changed=true;
          }else if(version>known){
            const state=await apiRequest("/api/v1/workspaces/"+item.id+"/state");
            if(state.payload?.space){
              next[index]={...state.payload.space,id:next[index].id,cloudWorkspaceId:item.id,cloudVersion:Number(state.version||version),role:item.role};
              cloudVersions.current[item.id]=Number(state.version||version);changed=true;
            }
          }
        }
        if(changed){suppressCloudPush.current=true;setStore(v=>({...v,spaces:next}));setCloudStatus("Cloud changes received");}
      }catch(error){setCloudStatus("Offline · will retry");console.warn("Cloud refresh will retry.",error);}
      finally{cloudBusy.current=false;}
    },10000);
    return()=>window.clearInterval(timer);
  },[syncChoice,syncConflict]);
  async function chooseCloudData(){
    if(!syncChoice)return;
    const spaces=syncChoice.remote.map((x:any)=>({...x.space,cloudWorkspaceId:x.id,cloudVersion:Number(x.version||1)}));
    syncChoice.remote.forEach((x:any)=>{cloudVersions.current[x.id]=Number(x.version||1);});
    suppressCloudPush.current=true;setStore(v=>({...v,profile:user,spaces}));setSpaceId(spaces[0]?.id||"");
    setSyncChoice(null);cloudReady.current=true;setCloudStatus("Cloud connected");
  }
  async function uploadLocalData(){
    if(!syncChoice)return;
    try{
      const mapped:Space[]=[];
      const usedRemoteIds=new Set<string>();
      for(const local of storeRef.current.spaces){
        const existing=syncChoice.remote.find((item:any)=>
          item.id===(local.cloudWorkspaceId||local.id) ||
          (local.kind==="Personal"&&item.kind==="Personal") ||
          (item.kind===local.kind&&item.name===local.name)
        );
        let remoteId:string;
        let expectedVersion:number;
        let role:string|undefined;
        if(existing){
          remoteId=existing.id;expectedVersion=Number(existing.version||1);role=existing.role;usedRemoteIds.add(remoteId);
        }else{
          const created=await apiRequest("/api/v1/workspaces",{method:"POST",body:JSON.stringify({name:local.name,kind:local.kind,currency:local.currency||"INR",allow_duplicate_personal:true})});
          remoteId=created.id;expectedVersion=Number(created.version||1);role=created.role;
        }
        const saved=await apiRequest("/api/v1/workspaces/"+remoteId+"/state",{method:"PUT",body:JSON.stringify({expected_version:expectedVersion,payload:{space:{...local,id:remoteId}}})});
        const version=Number(saved.version||expectedVersion+1);
        cloudVersions.current[remoteId]=version;
        mapped.push({...local,id:remoteId,cloudWorkspaceId:remoteId,cloudVersion:version,role:role as any});
      }
      const untouched=syncChoice.remote.filter((item:any)=>!usedRemoteIds.has(item.id))
        .map((item:any)=>({...item.space,cloudWorkspaceId:item.id,cloudVersion:Number(item.version||1),role:item.role}));
      suppressCloudPush.current=true;
      setStore(v=>({...v,profile:user,spaces:[...mapped,...untouched]}));
      setSpaceId(mapped[0]?.id||untouched[0]?.id||"");
      setSyncChoice(null);cloudReady.current=true;setCloudStatus("This PC synced to cloud");
    }catch(error){notify(error instanceof Error?error.message:"Could not sync this PC's data");}
  }
  function resolveConflict(choice:"cloud"|"local"){
    if(!syncConflict)return;
    const c=syncConflict;
    cloudVersions.current[c.cloudId]=c.version;
    if(choice==="cloud"&&c.remote){
      suppressCloudPush.current=true;
      setStore(v=>({...v,spaces:v.spaces.map(x=>x.id===c.local.id?{...c.remote,id:c.local.id,cloudWorkspaceId:c.cloudId,cloudVersion:c.version}:x)}));
      cloudDirty.current=false;
    }else{
      cloudDirty.current=true;
      setStore(v=>({...v,spaces:v.spaces.map(x=>x.id===c.local.id?{...x,cloudWorkspaceId:c.cloudId,cloudVersion:c.version}:x)}));
    }
    setSyncConflict(null);setCloudStatus(choice==="cloud"?"Cloud version selected":"Local version will upload");
  }
 useEffect(()=>{document.documentElement.dataset.theme=store.theme;},[store.theme]);
 const updateSpace=(fn:(s:Space)=>Space)=>setStore(v=>({...v,spaces:v.spaces.map(s=>s.id===space.id?fn(s):s)}));
 const notify=(s:string)=>{setToast(s);window.setTimeout(()=>setToast(""),2200);};
 const txs=space.transactions;
 const monthTx=txs.filter(t=>t.date.slice(0,7)===month);
 const emiPaid=monthTx.filter(t=>t.type==="expense"&&/emi|loan repayment|loan emi/i.test(t.category+" "+t.title)).reduce((a,t)=>a+t.amount,0);
 const reportMonths=useMemo(()=>monthKeysBetween(reportFrom.slice(0,7),reportTo.slice(0,7)).map(key=>{const items=txs.filter(t=>t.date>=reportFrom&&t.date<=reportTo&&t.date.slice(0,7)===key);return {key,spending:items.filter(t=>t.type==="expense").reduce((a,t)=>a+t.amount,0),saving:items.filter(t=>t.type==="saving"||t.type==="investment").reduce((a,t)=>a+t.amount,0),emi:items.filter(t=>t.type==="expense"&&/emi|loan repayment|loan emi/i.test(t.category+" "+t.title)).reduce((a,t)=>a+t.amount,0)}}),[txs,reportFrom,reportTo]);
 const reportMax=Math.max(1,...reportMonths.flatMap(x=>[x.spending,x.saving,x.emi]));
 const monthlyBudget=space.monthlyBudgets?.[month] ?? space.budget;
 const income=monthTx.filter(t=>t.type==="income").reduce((a,t)=>a+t.amount,0);
 const expense=monthTx.filter(t=>t.type==="expense").reduce((a,t)=>a+t.amount,0);
 const saved=monthTx.filter(t=>t.type==="saving").reduce((a,t)=>a+t.amount,0);
 const invested=monthTx.filter(t=>t.type==="investment").reduce((a,t)=>a+t.amount,0);
 const lent=monthTx.filter(t=>t.type==="loan").reduce((a,t)=>a+t.amount,0);
 const balance=income-expense-saved-invested-lent;
 const remaining=monthlyBudget-expense;
 const assetsTotal=space.assets.reduce((a,x)=>a+x.amount,0);
 const debtTotal=space.debts.reduce((a,x)=>a+x.outstanding,0);
 const visible=useMemo(()=>txs.filter(t=>(filter==="all"||t.type===filter)&&[t.title,t.category,t.paidBy,t.forWhom,t.note].join(" ").toLowerCase().includes(search.toLowerCase())).sort((a,b)=>b.date.localeCompare(a.date)),[txs,filter,search]);
 function saveTx(e:FormEvent){e.preventDefault();const amount=Number(form.amount);if(!form.title.trim()||!Number.isFinite(amount)||amount<=0)return;const item:Tx={...form,id:editing?.id||uid(),title:form.title.trim(),amount};updateSpace(s=>({...s,transactions:editing?s.transactions.map(t=>t.id===editing.id?item:t):[item,...s.transactions]}));setModal(null);setEditing(null);notify(editing?"Transaction updated":"Transaction added");}
 function openTx(t?:Tx){setEditing(t||null);setForm(t?{title:t.title,type:t.type,category:t.category,amount:String(t.amount),date:t.date,paidBy:t.paidBy,forWhom:t.forWhom,method:t.method,note:t.note}:{title:"",type:"expense",category:space.categories[0]||"Other",amount:"",date:today,paidBy:"You",forWhom:space.kind==="Family"?"Household":"Me",method:"UPI",note:""});setModal("tx");}
 function addAsset(e:FormEvent){e.preventDefault();const n=Number(assetForm.amount);if(!assetForm.name.trim()||n<=0)return;updateSpace(s=>({...s,assets:[{...assetForm,id:uid(),amount:n},...s.assets]}));setAssetForm({name:"",kind:"Savings",amount:"",institution:"",note:""});setModal(null);notify("Asset added");}
 function addDebt(e:FormEvent){e.preventDefault();const p=Number(debtForm.principal),o=Number(debtForm.outstanding);if(!debtForm.name.trim()||p<=0||o<0)return;updateSpace(s=>({...s,debts:[{...debtForm,id:uid(),principal:p,outstanding:o},...s.debts]}));setDebtForm({name:"",person:"",principal:"",outstanding:"",due:"",note:""});setModal(null);notify("Loan recorded");}
 function addBill(e:FormEvent){e.preventDefault();const n=Number(billForm.amount);if(!billForm.name.trim()||n<=0)return;updateSpace(s=>({...s,bills:[{...billForm,id:uid(),amount:n,paid:false},...s.bills]}));setBillForm({name:"",amount:"",due:today,frequency:"Monthly"});setModal(null);notify("Reminder added");}
 function addSpace(e:FormEvent){e.preventDefault();if(!spaceForm.name.trim())return;const s={...blankSpace(spaceForm.name.trim(),spaceForm.kind),role:"owner" as const};setStore(v=>({...v,spaces:[...v.spaces,s]}));setSpaceId(s.id);setPage("overview");setModal(null);notify("Local workspace created");}
 function exportCsv(){const rows=[["Date","Description","Type","Category","Amount","Currency","Paid by","For","Payment method","Note"],...txs.map(t=>[t.date,t.title,t.type,t.category,String(t.amount),space.currency,t.paidBy,t.forWhom,t.method,t.note])];const csv=rows.map(r=>r.map(x=>'"'+String(x).replaceAll('"','""')+'"').join(",")).join("\n");const a=document.createElement("a");a.href=URL.createObjectURL(new Blob([csv],{type:"text/csv"}));a.download=space.name.toLowerCase().replaceAll(" ","-")+"-transactions.csv";a.click();URL.revokeObjectURL(a.href);}
 if(!store.profile)return <div className="auth-shell"><div className="auth-art"><div className="auth-brand"><span className="auth-mark">f</span><span>FinNest</span></div><div className="auth-art-copy"><span className="auth-kicker">MONEY, IN GOOD COMPANY</span><h1>A clearer picture of your money starts here.</h1><p>Keep everyday spending, family plans and future goals in one thoughtful space.</p><div className="auth-art-stat"><div className="auth-stat-icon">✳</div><div><b>Everything in its place.</b><small>Personal life and shared household finances, kept separate.</small></div></div><div className="auth-art-footer">A quieter way to feel in control of your finances.</div></div><div className="auth-orb auth-orb-one"/><div className="auth-orb auth-orb-two"/></div><div className="auth-main"><div className="auth-topline"><span>YOUR PRIVATE FINANCE SPACE</span><button className="auth-theme" onClick={()=>setStore(v=>({...v,theme:v.theme==="dark"?"light":"dark"}))}>{store.theme==="dark"?"☀ Light mode":"☾ Dark mode"}</button></div><div className="auth-form-wrap"><div className="auth-welcome-icon">✦</div><p className="eyebrow">A FRESH START</p><h2>Welcome to FinNest</h2><p className="auth-subtitle">Create your local profile and make this space yours.</p><form onSubmit={e=>{e.preventDefault();if(profileForm.name.trim()&&profileForm.email.includes("@"))setStore(v=>({...v,profile:profileForm}));}}><label className="auth-field">Your name<input required value={profileForm.name} onChange={e=>setProfileForm(v=>({...v,name:e.target.value}))} placeholder="How should we call you?"/></label><label className="auth-field">Email address<input required type="email" value={profileForm.email} onChange={e=>setProfileForm(v=>({...v,email:e.target.value}))} placeholder="you@example.com"/></label><button className="primary auth-submit">Create my space <span>→</span></button></form><div className="auth-divider"><span>LOCAL PROFILE</span></div><div className="auth-security"><span>◈</span><p><b>Your data stays in this browser.</b><small>This preview doesn't create an online account, set a password, or sync across devices.</small></p></div><p className="auth-footnote">Already using FinNest on this device? Your saved profile will appear automatically.</p></div><div className="auth-bottom">FinNest · Thoughtful money management, together.</div></div></div>;
 return <div className="app-shell">
 <aside className="sidebar"><a className="brand" href="#" onClick={e=>{e.preventDefault();setPage("overview")}}><span className="logo">f</span><b>fin<span>nest</span></b></a><div className="side-label">WORKSPACES</div>{store.spaces.map(s=><button key={s.id} className={"space-choice "+(s.id===space.id?"active":"")} onClick={()=>{setSpaceId(s.id);setPage("overview")}}><span className="space-avatar">{s.kind==="Family"?"⌂":"◉"}</span><span><b>{s.name}</b><small>{s.kind==="Family"?"Shared workspace":"Private workspace"}</small></span></button>)}<button className="add-space" onClick={()=>{setSpaceForm({name:"",kind:"Family"});setModal("space")}}>＋ Create workspace</button><div className="side-label section-label">FINANCES</div><nav>{nav.map(([id,label])=><button key={id} className={page===id?"current":""} onClick={()=>setPage(id)}><span>{({"overview":"◫","transactions":"↕","reports":"▥","budgets":"◎","assets":"◈","loans":"↗","bills":"◷","settings":"⚙"} as Record<string,string>)[id]}</span>{label}</button>)}</nav><div className="side-bottom"><div className="privacy-card"><b>Local + cloud sync</b><small>Saved on this computer first; cloud updates sync when connected.</small></div><button className="profile-button" onClick={()=>{setProfileForm(store.profile||{name:"",email:""});setModal("profile")}}><span className="profile-avatar">{store.profile.name.slice(0,1).toUpperCase()}</span><span><b>{store.profile.name}</b><small>{store.profile.email}</small></span><span className="more">•••</span></button><button className="add-space" onClick={onSignOut}>↪ Sign out</button></div></aside>
 <main className="main-area"><header className="topbar"><div><span className="muted">Workspace</span><span className="slash">/</span><b>{space.name}</b></div><div className="top-controls"><span className="local-status"><i/> {cloudStatus.toUpperCase()}</span><button className="theme-toggle" title="Toggle dark mode" onClick={()=>setStore(v=>({...v,theme:v.theme==="dark"?"light":"dark"}))}>{store.theme==="dark"?"☀":"☾"}</button><button className="primary" onClick={()=>openTx()}>＋ Add transaction</button></div></header>
 <div className="content"><div className="notice"><b>Local + cloud sync</b><span> Your data is saved on this computer and securely synced to your FinNest account when online. Offline edits queue locally and retry automatically.</span></div>
 {syncChoice&&<div className="notice"><b>Where should your existing data go?</b><span> We found saved data on this computer and in your cloud account. Choose which version should be kept. Syncing this PC uploads into the matching cloud workspace; it does not create a separate local-copy workspace.</span><div className="dialog-actions"><button className="secondary" onClick={()=>void chooseCloudData()}>Use cloud version on this PC</button><button className="primary" onClick={()=>void uploadLocalData()}>Use this PC's data · sync to cloud</button></div></div>}
 {syncConflict&&<div className="notice"><b>This workspace changed in two places.</b><span> Choose which version to keep. Your local backup remains available.</span><div className="dialog-actions"><button className="secondary" onClick={()=>resolveConflict("cloud")}>Use cloud version</button><button className="primary" onClick={()=>resolveConflict("local")}>Keep this PC's version</button></div></div>}
 <div className="heading-row"><div><p className="eyebrow">{space.kind==="Family"?"HOUSEHOLD FINANCES":"PERSONAL FINANCES"}</p><h1>{page==="overview"?"Your money, clearly.":nav.find(x=>x[0]===page)?.[1]}</h1><p className="subheading">{page==="overview"?"A calm view of what came in, went out, and what you're building.": "Manage "+(nav.find(x=>x[0]===page)?.[1].toLowerCase()||"your finances")+" in "+space.name+"."}</p></div><div className="date-pill"><button className="month-step" onClick={()=>{const d=new Date(month+"-01T12:00:00");d.setMonth(d.getMonth()-1);setMonth(d.toISOString().slice(0,7))}} aria-label="Previous month">‹</button><input aria-label="Dashboard month" type="month" value={month} onChange={e=>setMonth(e.target.value)}/><button className="month-step" onClick={()=>{const d=new Date(month+"-01T12:00:00");d.setMonth(d.getMonth()+1);setMonth(d.toISOString().slice(0,7))}} aria-label="Next month">›</button></div></div>
 {page==="overview"&&<><section className="overview-section"><div className="section-heading"><div><p className="eyebrow">01 · MONTHLY BUDGET</p><h2>Your monthly picture</h2><p>Budget, spending and what remains for {new Date(month+"-01T12:00:00").toLocaleDateString("en-IN",{month:"long",year:"numeric"})}.</p></div></div><section className="metric-grid"><Metric label="Monthly budget" value={money(monthlyBudget,space.currency)} detail="Your planned limit" tone="blue"/><Metric label="Total spent" value={money(expense,space.currency)} detail="Expenses in selected month" tone="rose"/><Metric label="Budget remaining" value={money(remaining,space.currency)} detail={remaining<0?"Over this month’s limit":"Available in this month’s budget"} tone="green"/><Metric label="Net cash flow" value={money(balance,space.currency)} detail="Actual income less recorded outflows; budgets excluded" tone={balance<0?"rose":"green"}/></section></section><section className="overview-section"><div className="section-heading"><div><p className="eyebrow">02 · SAVINGS</p><h2>What you're building</h2><p>Track contributions and the value of your savings and investments.</p></div><button className="link-btn" onClick={()=>setPage("assets")}>View savings ↗</button></div><section className="metric-grid three-metrics"><Metric label="Total saved & invested" value={money(assetsTotal,space.currency)} detail={space.assets.length+" tracked assets"} tone="green"/><Metric label="Savings this month" value={money(saved,space.currency)} detail="Savings contributions" tone="blue"/><Metric label="Invested this month" value={money(invested,space.currency)} detail="Investment contributions" tone="violet"/></section></section><section className="overview-section"><div className="section-heading"><div><p className="eyebrow">03 · LOANS & BILLS</p><h2>Commitments to keep in view</h2><p>Outstanding balances, EMIs paid and upcoming payments.</p></div></div><section className="metric-grid three-metrics"><Metric label="Outstanding loans" value={money(debtTotal,space.currency)} detail={space.debts.length+" loan records"} tone="amber"/><Metric label="Loan EMIs paid" value={money(emiPaid,space.currency)} detail="Expenses labelled EMI / loan repayment" tone="rose"/><Metric label="Unpaid bills" value={String(space.bills.filter(b=>!b.paid).length)} detail="Bills and subscriptions to follow up" tone="violet"/></section></section><section className="panel report-preview"><div className="panel-title"><div><p className="eyebrow">REPORTS</p><h2>Spending, saving & EMIs</h2><p>Compare monthly totals over a date range.</p></div><button className="link-btn" onClick={()=>setPage("reports")}>Open reports ↗</button></div><div className="report-legend"><span><i className="spend-color"/> Spending</span><span><i className="save-color"/> Savings</span><span><i className="emi-color"/> Loan EMIs</span></div><div className="report-chart">{reportMonths.map(x=><div className="report-month" key={x.key}><div className="report-bars"><i className="spend-color" title={"Spending "+money(x.spending,space.currency)} style={{height:Math.max(2,x.spending/reportMax*100)+"%"}}/><i className="save-color" title={"Savings "+money(x.saving,space.currency)} style={{height:Math.max(2,x.saving/reportMax*100)+"%"}}/><i className="emi-color" title={"EMIs "+money(x.emi,space.currency)} style={{height:Math.max(2,x.emi/reportMax*100)+"%"}}/></div><small>{new Date(x.key+"-01T12:00:00").toLocaleDateString("en-IN",{month:"short",year:"2-digit"})}</small></div>)}</div></section><section className="two-col"><article className="panel"><div className="panel-title"><div><h2>Spending by category</h2><p>Selected month · expenses only</p></div><button className="link-btn" onClick={()=>setPage("transactions")}>All transactions ↗</button></div>{space.categories.filter(c=>c!=="Salary").map(c=>({c,n:monthTx.filter(t=>t.type==="expense"&&t.category===c).reduce((a,t)=>a+t.amount,0)})).filter(x=>x.n>0).sort((a,b)=>b.n-a.n).slice(0,7).map(x=><div className="bar-row" key={x.c}><span>{x.c}</span><div className="bar"><i style={{width:Math.max(3,x.n/Math.max(1,expense)*100)+"%"}}/></div><b>{money(x.n,space.currency)}</b></div>)}{expense===0&&<Empty text="No expenses in this month. Add your first transaction."/>}</article><article className="panel"><div className="panel-title"><div><h2>Budget progress</h2><p>Budget alerts never block transactions.</p></div><button className="link-btn" onClick={()=>setPage("budgets")}>Edit budget</button></div><div className="budget-total">{money(expense,space.currency)}<small> / {money(monthlyBudget,space.currency)}</small></div><div className="progress"><i className={expense>monthlyBudget?"over":""} style={{width:Math.min(100,expense/Math.max(1,monthlyBudget)*100)+"%"}}/></div><p className="budget-hint">{remaining<0?"Over budget by "+money(-remaining,space.currency):money(remaining,space.currency)+" left to spend"}</p><div className="budget-alerts">{[75,90,100].map(n=><span className={expense/Math.max(1,monthlyBudget)*100>=n?"reached":""} key={n}>{n}% {expense/Math.max(1,monthlyBudget)*100>=n?"reached":"checkpoint"}</span>)}</div></article></section><section className="panel"><div className="panel-title"><div><h2>Recent activity</h2><p>Your latest transactions</p></div><button className="link-btn" onClick={()=>setPage("transactions")}>View all ↗</button></div><TxTable items={txs.slice().sort((a,b)=>b.date.localeCompare(a.date)).slice(0,6)} currency={space.currency} onOpen={setSelected} onEdit={openTx} onDelete={id=>updateSpace(s=>({...s,transactions:s.transactions.filter(t=>t.id!==id)}))}/></section></>}
 {page==="reports"&&<><section className="panel"><div className="panel-title"><div><p className="eyebrow">FINANCIAL REPORT</p><h2>Compare where your money goes</h2><p>Choose any date range to review monthly spending, savings and loan EMIs paid.</p></div></div><div className="report-date-controls"><label>From<input type="date" value={reportFrom} max={reportTo} onChange={e=>setReportFrom(e.target.value)}/></label><label>To<input type="date" value={reportTo} min={reportFrom} onChange={e=>setReportTo(e.target.value)}/></label><button className="secondary" onClick={()=>{const d=new Date();const end=localDate(d);d.setMonth(d.getMonth()-5,1);setReportFrom(localDate(d));setReportTo(end)}}>Last 6 months</button></div><div className="report-legend"><span><i className="spend-color"/> Total spending</span><span><i className="save-color"/> Total savings</span><span><i className="emi-color"/> Loan EMIs paid</span></div><div className="report-chart report-chart-large">{reportMonths.map(x=><div className="report-month" key={x.key}><div className="report-bars"><i className="spend-color" title={"Spending "+money(x.spending,space.currency)} style={{height:Math.max(2,x.spending/reportMax*100)+"%"}}/><i className="save-color" title={"Savings "+money(x.saving,space.currency)} style={{height:Math.max(2,x.saving/reportMax*100)+"%"}}/><i className="emi-color" title={"EMIs "+money(x.emi,space.currency)} style={{height:Math.max(2,x.emi/reportMax*100)+"%"}}/></div><small>{new Date(x.key+"-01T12:00:00").toLocaleDateString("en-IN",{month:"short",year:"numeric"})}</small></div>)}</div>{reportMonths.length===0&&<Empty text="Choose a date range to view your report."/>}</section><section className="metric-grid three-metrics"><Metric label="Total spending" value={money(reportMonths.reduce((a,x)=>a+x.spending,0),space.currency)} detail="Across selected date range" tone="rose"/><Metric label="Total savings" value={money(reportMonths.reduce((a,x)=>a+x.saving,0),space.currency)} detail="Savings + investment contributions" tone="green"/><Metric label="Loan EMIs paid" value={money(reportMonths.reduce((a,x)=>a+x.emi,0),space.currency)} detail="Expenses labelled EMI / loan repayment" tone="amber"/></section><p className="report-footnote">EMI totals are identified from expense transactions whose title or category includes “EMI” or “loan repayment”. Transfers and loans you lend to others are not counted as EMIs.</p></>}
 {page==="transactions"&&<section className="panel"><div className="toolbar"><div className="transaction-filterbar"><div className="filter-tabs">{["all","expense","income","transfer","saving","investment","loan"].map(x=><button className={filter===x?"filter-tab active":"filter-tab"} onClick={()=>setFilter(x)} key={x}>{x==="all"?"All":labels[x as TxType]}</button>)}</div><div className="toolbar-actions"><div className="search-wrap"><span>⌕</span><input placeholder="Search transactions…" value={search} onChange={e=>setSearch(e.target.value)}/>{search&&<button type="button" onClick={()=>setSearch("")}>×</button>}</div><button className="secondary export-button" onClick={exportCsv}>↓ Export</button></div></div><div className="results-meta"><span>{visible.length} {visible.length===1?"transaction":"transactions"} found</span>{filter!=="all"&&<button onClick={()=>setFilter("all")}>Clear type filter ×</button>}</div><div className="toolbar-actions"><input placeholder="Search transactions…" value={search} onChange={e=>setSearch(e.target.value)}/><button className="secondary" onClick={exportCsv}>↓ Export CSV</button></div></div><TxTable items={visible} currency={space.currency} onOpen={setSelected} onEdit={openTx} onDelete={id=>updateSpace(s=>({...s,transactions:s.transactions.filter(t=>t.id!==id)}))}/></section>}
 {page==="budgets"&&<section className="two-col"><article className="panel"><div className="panel-title"><div><h2>Monthly budget</h2><p>Each month has its own limit. Changing this number never changes income, expenses or cash flow.</p></div></div><div className="budget-total">{money(expense,space.currency)}<small> spent of {money(monthlyBudget,space.currency)}</small></div><div className="progress"><i style={{width:Math.min(100,expense/Math.max(1,monthlyBudget)*100)+"%"}}/></div><label className="field">Budget for {new Date(month+"-01T12:00:00").toLocaleDateString("en-IN",{month:"long",year:"numeric"})}<input key={month} id="budget-value" type="number" min="0" step="1" defaultValue={monthlyBudget}/></label><button className="primary" onClick={()=>{const v=Number((document.getElementById("budget-value") as HTMLInputElement).value);if(Number.isFinite(v)&&v>=0){updateSpace(s=>({...s,monthlyBudgets:{...(s.monthlyBudgets||{}),[month]:v}}));notify("Budget saved for "+month)}}}>Save budget</button></article><article className="panel"><h2>Category budgets</h2><p className="muted">Set a monthly limit per category. Enter 0 to leave a category unbudgeted.</p>{space.categories.filter(c=>c!=="Salary").map(c=>{const spent=monthTx.filter(t=>t.type==="expense"&&t.category===c).reduce((a,t)=>a+t.amount,0);return <div className="budget-setting" key={c}><div><b>{c}</b><small>{money(spent,space.currency)} spent</small></div><input aria-label={c+" budget"} type="number" min="0" defaultValue={space.categoryBudgets[c]||0} onBlur={e=>updateSpace(s=>({...s,categoryBudgets:{...s.categoryBudgets,[c]:Number(e.target.value)||0}}))}/></div>})}<hr/><h2>Individual budgets</h2><p className="muted">Based on the transaction “For / member” field.</p>{Array.from(new Set(["Me",...txs.map(t=>t.forWhom).filter(Boolean)])).map(person=>{const spent=monthTx.filter(t=>t.type==="expense"&&t.forWhom===person).reduce((a,t)=>a+t.amount,0);return <div className="budget-setting" key={person}><div><b>{person}</b><small>{money(spent,space.currency)} spent</small></div><input aria-label={person+" budget"} type="number" min="0" defaultValue={space.memberBudgets[person]||0} onBlur={e=>updateSpace(s=>({...s,memberBudgets:{...s.memberBudgets,[person]:Number(e.target.value)||0}}))}/></div>})}</article></section>}
 {page==="assets"&&<><div className="page-actions"><button className="primary" onClick={()=>setModal("asset")}>＋ Add savings / investment</button></div><section className="metric-grid"><Metric label="Tracked assets" value={money(assetsTotal,space.currency)} detail="Current values entered manually" tone="green"/><Metric label="Savings contributions this month" value={money(saved,space.currency)} detail="From transactions" tone="blue"/><Metric label="Investment contributions this month" value={money(invested,space.currency)} detail="From transactions" tone="violet"/></section><section className="panel"><div className="panel-title"><div><h2>Your savings & investments</h2><p>Manually tracked balances. No bank connection.</p></div></div>{space.assets.length===0?<Empty text="Add a savings account, emergency fund, fixed deposit, mutual fund or other investment."/>:space.assets.map(a=><div className="asset-row" key={a.id}><div className="asset-icon">{a.kind==="Savings"?"◉":"◈"}</div><div className="grow"><b>{a.name}</b><small>{a.kind} · {a.institution||"No institution"} {a.note&&"· "+a.note}</small></div><strong>{money(a.amount,space.currency)}</strong><button className="danger-ghost" onClick={()=>updateSpace(s=>({...s,assets:s.assets.filter(x=>x.id!==a.id)}))}>Remove</button></div>)}</section></>}
 {page==="loans"&&<><div className="page-actions"><button className="primary" onClick={()=>setModal("debt")}>＋ Record loan / debt</button></div><section className="metric-grid"><Metric label="Outstanding balance" value={money(debtTotal,space.currency)} detail="Loans you are tracking" tone="amber"/><Metric label="Loans given this month" value={money(lent,space.currency)} detail="Recorded loan outflows" tone="blue"/></section><section className="panel"><div className="panel-title"><div><h2>Loans & borrowed money</h2><p>Track who owes whom and what's still outstanding.</p></div></div>{space.debts.length===0?<Empty text="No loans yet. Add money you lent or borrowed."/>:space.debts.map(d=><div className="asset-row" key={d.id}><div className="asset-icon amber">↗</div><div className="grow"><b>{d.name}</b><small>{d.person} · {d.due?"Due "+d.due:"No due date"} {d.note&&"· "+d.note}</small></div><span className="muted">Original {money(d.principal,space.currency)}</span><strong>{money(d.outstanding,space.currency)} left</strong><button className="danger-ghost" onClick={()=>updateSpace(s=>({...s,debts:s.debts.filter(x=>x.id!==d.id)}))}>Remove</button></div>)}</section></>}
 {page==="bills"&&<><div className="page-actions"><button className="primary" onClick={()=>setModal("bill")}>＋ Add bill / subscription</button></div><section className="panel"><div className="panel-title"><div><h2>Bills & subscriptions</h2><p>Reminders only; no automatic payment is made.</p></div></div>{space.bills.length===0?<Empty text="Add rent, utilities, subscriptions, insurance or recurring bills."/>:space.bills.map(b=><div className="asset-row" key={b.id}><div className="asset-icon">◷</div><div className="grow"><b>{b.name}</b><small>{b.frequency} · Due {b.due}</small></div><strong>{money(b.amount,space.currency)}</strong><button className="secondary" onClick={()=>updateSpace(s=>({...s,bills:s.bills.map(x=>x.id===b.id?{...x,paid:!x.paid}:x)}))}>{b.paid?"Mark unpaid":"Mark paid"}</button><button className="danger-ghost" onClick={()=>updateSpace(s=>({...s,bills:s.bills.filter(x=>x.id!==b.id)}))}>Delete</button></div>)}</section></>}
 {page==="settings"&&<section className="two-col">
<article className="panel"><h2>Workspace settings</h2><p className="muted">Workspace: {space.name} · {space.kind} · {space.currency}</p>
<label className="field">Workspace name<input id="space-name" defaultValue={space.name}/></label>
<button className="primary" onClick={()=>{const n=(document.getElementById("space-name") as HTMLInputElement).value.trim();if(n)updateSpace(s=>({...s,name:n}));notify("Workspace updated")}}>Save name</button>
<hr/><h3>Family members on this computer</h3>
{space.kind==="Family"?<><p className="muted">This local build stores household member labels on this computer. It does not send invitations or create remote accounts.</p>
<form className="inline-form" onSubmit={e=>{e.preventDefault();const member=inviteEmail.trim();if(member&&!space.members.some(x=>x.toLowerCase()===member.toLowerCase()))updateSpace(s=>({...s,members:[...s.members,member]}));setInviteEmail("");}}>
<input required placeholder="Member name" value={inviteEmail} onChange={e=>setInviteEmail(e.target.value)}/><button className="primary">Add member</button></form>
{space.members.map(m=><div className="simple-row" key={m}>{m}{m!=="You"&&<button className="danger-ghost" onClick={()=>updateSpace(s=>({...s,members:s.members.filter(x=>x!==m)}))}>Remove</button>}</div>)}</>:<p className="muted">Private personal workspace. Create a Family workspace for household tracking.</p>}</article>
<article className="panel"><div className="panel-title"><div><h2>Categories</h2><p>Add categories that match your life.</p></div></div>
<form className="inline-form" onSubmit={e=>{e.preventDefault();const c=categoryForm.trim();if(c&&!space.categories.some(x=>x.toLowerCase()===c.toLowerCase()))updateSpace(s=>({...s,categories:[...s.categories,c]}));setCategoryForm("");}}>
<input placeholder="New category" value={categoryForm} onChange={e=>setCategoryForm(e.target.value)}/><button className="primary">Add</button></form>
<div className="category-chips">{space.categories.map(c=><span key={c}>{c}{!defaults.includes(c)&&<button onClick={()=>updateSpace(s=>({...s,categories:s.categories.filter(x=>x!==c)}))}>×</button>}</span>)}</div>
<hr/><h3>Local data and backups</h3><p className="muted">Python stores each profile as JSON. It makes daily recovery snapshots when data changes and supports manual backup and restore.</p>
<div className="dialog-actions" style={{justifyContent:"flex-start"}}>
<button className="secondary" onClick={async()=>{try{const r=await fetch(PYTHON_API+"/api/backup/"+encodeURIComponent(user.email),{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({...store,profile:user})});if(!r.ok)throw new Error();const d=await r.json();notify("Backup created: "+d.filename);}catch{notify("Start the Python backend to create a backup");}}}>Create backup now</button>
<button className="secondary" onClick={async()=>{try{const r=await fetch(PYTHON_API+"/api/backups/"+encodeURIComponent(user.email));if(!r.ok)throw new Error();const d=await r.json();if(!d.backups?.length){notify("No backups found");return;}const names=d.backups.map((x:any)=>x.filename);const choice=prompt("Choose a backup filename to restore:\n"+names.join("\n"),names[0]);if(!choice)return;const rr=await fetch(PYTHON_API+"/api/restore/"+encodeURIComponent(user.email),{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({filename:choice})});if(!rr.ok)throw new Error();const restored=await rr.json();setStore({...restored.state,profile:user});notify("Backup restored");}catch{notify("Could not restore. Check the Python service and backup file.");}}}>Restore backup</button>
<button className="secondary" onClick={exportCsv}>Export transactions CSV</button></div>
<hr/><button className="danger-ghost" onClick={()=>{if(confirm("Delete all data in this workspace from this computer?"))updateSpace(s=>({...s,transactions:[],assets:[],debts:[],bills:[]}));}}>Clear this workspace</button></article>
</section>}<footer>FinNest · Free and open-source · Local Python build</footer></div></main>
 {selected&&<div className="overlay" onMouseDown={e=>{if(e.target===e.currentTarget)setSelected(null)}}><div className="dialog"><div className="dialog-head"><div><p className="eyebrow">TRANSACTION DETAILS</p><h2>{selected.title}</h2></div><button className="close" onClick={()=>setSelected(null)}>×</button></div><div className="detail-amount">{money(selected.amount,space.currency)}</div>{[["Type",labels[selected.type]],["Category",selected.category],["Date",selected.date],["Paid by",selected.paidBy],["For",selected.forWhom],["Payment method",selected.method],["Notes",selected.note||"—"]].map(([k,v])=><div className="detail-row" key={k}><span>{k}</span><b>{v}</b></div>)}<div className="dialog-actions"><button className="secondary" onClick={()=>setSelected(null)}>Close</button><button className="primary" onClick={()=>{openTx(selected);setSelected(null)}}>Edit transaction</button><button className="danger-ghost" onClick={()=>{updateSpace(s=>({...s,transactions:s.transactions.filter(t=>t.id!==selected.id)}));setSelected(null)}}>Delete</button></div></div></div>}
 {modal&&<div className="overlay" onMouseDown={e=>{if(e.target===e.currentTarget)setModal(null)}}><div className="dialog"><div className="dialog-head"><div><p className="eyebrow">FINNEST</p><h2>{modal==="tx"?(editing?"Edit transaction":"Add transaction"):modal==="asset"?"Add savings or investment":modal==="debt"?"Record a loan":modal==="bill"?"Add bill or subscription":modal==="space"?"Create workspace":"Profile settings"}</h2></div><button className="close" onClick={()=>setModal(null)}>×</button></div>
 {modal==="tx"&&<form onSubmit={saveTx}><div className="picker-block"><span className="picker-label">TRANSACTION TYPE</span><button type="button" className={`picker-trigger ${typePickerOpen?"picker-open":""}`} onClick={()=>{setTypePickerOpen(v=>!v);setCategoryPickerOpen(false);setMethodPickerOpen(false)}}><span className="picker-leading type-leading">{({expense:"−",income:"+",transfer:"↔",saving:"◉",investment:"↗",loan:"⌁"} as Record<TxType,string>)[form.type]}</span><span className="picker-main"><b>{labels[form.type]}</b><small>{({expense:"Money spent",income:"Money received",transfer:"Move between your accounts",saving:"Set money aside",investment:"Add to investments",loan:"Money lent to someone"} as Record<TxType,string>)[form.type]}</small></span><span className="picker-chevron">⌄</span></button>{typePickerOpen&&<div className="picker-popover type-popover">{(Object.keys(labels) as TxType[]).map(t=><button type="button" className={form.type===t?"picker-option active":"picker-option"} key={t} onClick={()=>{setForm(v=>({...v,type:t,category:t==="income"?"Salary":t==="saving"?"Savings":t==="investment"?"Investment":t==="loan"?"Loans":v.category}));setTypePickerOpen(false)}}><span className="picker-option-icon">{({expense:"−",income:"+",transfer:"↔",saving:"◉",investment:"↗",loan:"⌁"} as Record<TxType,string>)[t]}</span><span><b>{labels[t]}</b><small>{({expense:"Money spent",income:"Money received",transfer:"Move between accounts",saving:"Put aside for later",investment:"Add to investments",loan:"Money lent out"} as Record<TxType,string>)[t]}</small></span>{form.type===t&&<span className="picker-check">✓</span>}</button>)}</div>}</div><label className="field">Description<input required value={form.title} onChange={e=>setForm(v=>({...v,title:e.target.value}))} placeholder="What was this for?"/></label><div className="form-grid"><label className="field">Amount<input required type="number" min="0.01" step="0.01" value={form.amount} onChange={e=>setForm(v=>({...v,amount:e.target.value}))}/></label><div className="picker-block"><span className="picker-label">CATEGORY</span><button type="button" className="field-picker" onClick={()=>{setCategoryPickerOpen(v=>!v);setTypePickerOpen(false);setMethodPickerOpen(false)}}><span>{form.category||"Choose category"}</span><span>⌄</span></button>{categoryPickerOpen&&<div className="picker-popover compact-popover"><div className="picker-search"><input placeholder="Find a category…" onChange={e=>setCategorySearch(e.target.value)} value={categorySearch}/></div>{space.categories.filter(c=>c.toLowerCase().includes(categorySearch.toLowerCase())).map(c=><button type="button" className="picker-list-option" key={c} onClick={()=>{setForm(v=>({...v,category:c}));setCategoryPickerOpen(false);setCategorySearch("")}}>{c}{form.category===c&&<span>✓</span>}</button>)}</div>}</div><label className="field">Date<input type="date" required value={form.date} onChange={e=>setForm(v=>({...v,date:e.target.value}))}/></label><div className="picker-block"><span className="picker-label">PAYMENT METHOD</span><button type="button" className="field-picker" onClick={()=>{setMethodPickerOpen(v=>!v);setTypePickerOpen(false);setCategoryPickerOpen(false)}}><span>{form.method}</span><span>⌄</span></button>{methodPickerOpen&&<div className="picker-popover compact-popover">{["Cash","UPI","Debit card","Credit card","Bank transfer","Cheque","Other"].map(m=><button type="button" className="picker-list-option" key={m} onClick={()=>{setForm(v=>({...v,method:m}));setMethodPickerOpen(false)}}>{m}{form.method===m&&<span>✓</span>}</button>)}</div>}</div><label className="field">Paid by<input value={form.paidBy} onChange={e=>setForm(v=>({...v,paidBy:e.target.value}))}/></label><label className="field">For / member<input value={form.forWhom} onChange={e=>setForm(v=>({...v,forWhom:e.target.value}))}/></label></div><label className="field">Notes<textarea rows={3} value={form.note} onChange={e=>setForm(v=>({...v,note:e.target.value}))}/></label><div className="dialog-actions"><button type="button" className="secondary" onClick={()=>setModal(null)}>Cancel</button><button className="primary">Save transaction</button></div></form>}
 {modal==="asset"&&<form onSubmit={addAsset}><label className="field">Name<input required value={assetForm.name} onChange={e=>setAssetForm(v=>({...v,name:e.target.value}))} placeholder="Emergency fund, SIP, FD…"/></label><div className="form-grid"><label className="field">Type<select value={assetForm.kind} onChange={e=>setAssetForm(v=>({...v,kind:e.target.value as "Savings"|"Investment"}))}><option>Savings</option><option>Investment</option></select></label><label className="field">Current value<input required type="number" min="0.01" value={assetForm.amount} onChange={e=>setAssetForm(v=>({...v,amount:e.target.value}))}/></label></div><label className="field">Bank / institution<input value={assetForm.institution} onChange={e=>setAssetForm(v=>({...v,institution:e.target.value}))}/></label><label className="field">Notes<input value={assetForm.note} onChange={e=>setAssetForm(v=>({...v,note:e.target.value}))}/></label><div className="dialog-actions"><button type="button" className="secondary" onClick={()=>setModal(null)}>Cancel</button><button className="primary">Save asset</button></div></form>}
 {modal==="debt"&&<form onSubmit={addDebt}><label className="field">Loan / debt name<input required value={debtForm.name} onChange={e=>setDebtForm(v=>({...v,name:e.target.value}))}/></label><label className="field">Person / lender / borrower<input value={debtForm.person} onChange={e=>setDebtForm(v=>({...v,person:e.target.value}))}/></label><div className="form-grid"><label className="field">Original amount<input required type="number" min="0.01" value={debtForm.principal} onChange={e=>setDebtForm(v=>({...v,principal:e.target.value}))}/></label><label className="field">Outstanding amount<input required type="number" min="0" value={debtForm.outstanding} onChange={e=>setDebtForm(v=>({...v,outstanding:e.target.value}))}/></label></div><label className="field">Due date<input type="date" value={debtForm.due} onChange={e=>setDebtForm(v=>({...v,due:e.target.value}))}/></label><label className="field">Notes<input value={debtForm.note} onChange={e=>setDebtForm(v=>({...v,note:e.target.value}))}/></label><div className="dialog-actions"><button type="button" className="secondary" onClick={()=>setModal(null)}>Cancel</button><button className="primary">Save loan</button></div></form>}
 {modal==="bill"&&<form onSubmit={addBill}><label className="field">Bill / subscription<input required value={billForm.name} onChange={e=>setBillForm(v=>({...v,name:e.target.value}))}/></label><div className="form-grid"><label className="field">Amount<input required type="number" min="0.01" value={billForm.amount} onChange={e=>setBillForm(v=>({...v,amount:e.target.value}))}/></label><label className="field">Due date<input type="date" value={billForm.due} onChange={e=>setBillForm(v=>({...v,due:e.target.value}))}/></label></div><label className="field">Frequency<select value={billForm.frequency} onChange={e=>setBillForm(v=>({...v,frequency:e.target.value}))}>{["One time","Weekly","Monthly","Quarterly","Yearly"].map(x=><option key={x}>{x}</option>)}</select></label><div className="dialog-actions"><button type="button" className="secondary" onClick={()=>setModal(null)}>Cancel</button><button className="primary">Save reminder</button></div></form>}
 {modal==="space"&&<form onSubmit={addSpace}><label className="field">Workspace name<input required value={spaceForm.name} onChange={e=>setSpaceForm(v=>({...v,name:e.target.value}))} placeholder="e.g. Warule Family"/></label><label className="field">Workspace type<select value={spaceForm.kind} onChange={e=>setSpaceForm(v=>({...v,kind:e.target.value as "Personal"|"Family"}))}><option>Family</option><option>Personal</option></select></label><p className="muted">This creates a separate workspace in your account. It is saved locally and syncs to the cloud when connected.</p><div className="dialog-actions"><button type="button" className="secondary" onClick={()=>setModal(null)}>Cancel</button><button className="primary">Create workspace</button></div></form>}
 {modal==="profile"&&<form onSubmit={e=>{e.preventDefault();setStore(v=>({...v,profile:profileForm}));setModal(null)}}><label className="field">Name<input required value={profileForm.name} onChange={e=>setProfileForm(v=>({...v,name:e.target.value}))}/></label><label className="field">Email<input required type="email" value={profileForm.email} onChange={e=>setProfileForm(v=>({...v,email:e.target.value}))}/></label><p className="muted">This is a local display profile, not a verified account.</p><div className="dialog-actions"><button type="button" className="secondary" onClick={()=>setModal(null)}>Cancel</button><button className="primary">Save profile</button></div></form>}
 </div></div>}
 {toast&&<div className="toast">{toast}</div>}
 </div>;
}
function Metric({label,value,detail,tone}:{label:string;value:string;detail:string;tone:string}){return <article className="metric"><div className="metric-top"><span>{label}</span><i className={tone}/></div><strong>{value}</strong><small>{detail}</small></article>}
function Empty({text}:{text:string}){return <div className="empty">{text}</div>}
function TxTable({items,currency,onOpen,onEdit,onDelete}:{items:Tx[];currency:string;onOpen:(t:Tx)=>void;onEdit:(t:Tx)=>void;onDelete:(id:string)=>void}){if(!items.length)return <Empty text="No transactions found. Add one to get started."/>;return <div className="table-scroll"><table><thead><tr><th>TRANSACTION</th><th>TYPE / CATEGORY</th><th>DATE</th><th>PAID BY</th><th className="right">AMOUNT</th><th/></tr></thead><tbody>{items.map(t=><tr key={t.id}><td><button className="transaction-link" onClick={()=>onOpen(t)}><b>{t.title}</b><small>{t.note||"View transaction details"}</small></button></td><td><span className="tag">{labels[t.type]}</span><small className="cell-sub">{t.category}</small></td><td>{t.date}</td><td>{t.paidBy}</td><td className={"right amount "+(t.type==="income"?"positive":"")}>{t.type==="income"?"+":"−"}{money(t.amount,currency)}</td><td><details className="actions-menu"><summary aria-label="Transaction actions">•••</summary><div><button onClick={()=>onOpen(t)}>View details</button><button onClick={()=>onEdit(t)}>Edit</button><button className="danger-text" onClick={()=>onDelete(t.id)}>Delete</button></div></details></td></tr>)}</tbody></table></div>}


function App(){
  const [authState,setAuthState]=useState<{loading:boolean;user:{id:string;name:string;email:string}|null}>({loading:true,user:null});
  const [mode,setMode]=useState<"signin"|"signup"|"verify">("signin");
  const [name,setName]=useState(""); const [email,setEmail]=useState(""); const [password,setPassword]=useState(""); const [otp,setOtp]=useState(""); const [message,setMessage]=useState(""); const [busy,setBusy]=useState(false);
  const refresh=async()=>{let cached:{id:string;name:string;email:string}|null=null;try{const raw=localStorage.getItem(OFFLINE_USER_KEY);if(raw)cached=JSON.parse(raw);}catch{}try{const result=await authClient.getSession();const account=result.data?.user as any;if(account?.id&&account?.email){const user={id:account.id,name:account.name||account.email.split("@")[0]||"Member",email:account.email};localStorage.setItem(OFFLINE_USER_KEY,JSON.stringify(user));setAuthState({loading:false,user});return;}}catch{}setAuthState({loading:false,user:cached});};
  useEffect(()=>{document.title="FinNest — Local + Cloud";void refresh();},[]);
  const run=async(fn:()=>Promise<any>,success?:string)=>{setBusy(true);setMessage("");try{const result=await fn();if(result?.error)throw new Error(result.error.message||"Authentication failed");if(success)setMessage(success);await refresh();return result;}catch(e){setMessage(e instanceof Error?e.message:"Something went wrong. Please try again.");}finally{setBusy(false);}};
  const submit=(e:FormEvent)=>{e.preventDefault();if(mode==="signup"){void (async()=>{const result=await run(()=>authClient.signUp.email({name,email,password}),"Account created. Check your email for the verification code.");if(result)setMode("verify");})();return;}if(mode==="signin"){void run(async()=>{const result=await authClient.signIn.email({email,password});if(result.error){const detail=result.error.message||"Sign in failed";if(/verif|unverified/i.test(detail))setMode("verify");throw new Error(detail);}return result;});return;}void run(async()=>{const r=await authClient.emailOtp.verifyEmail({email,otp});if(r.error)throw new Error(r.error.message);return r;},"Email verified.");};
  if(authState.loading)return <div className="auth-shell"><div className="auth-main"><div className="auth-form-wrap"><h2>Opening your FinNest…</h2><p className="auth-subtitle">Checking your secure account session.</p></div></div></div>;
  if(authState.user)return <FinanceApp key={authState.user.id} storageKey={KEY+":"+authState.user.email.toLowerCase()} user={authState.user} onSignOut={()=>{localStorage.removeItem(OFFLINE_USER_KEY);void authClient.signOut().catch(()=>{});setAuthState({loading:false,user:null});}}/>;
  const title=mode==="signin"?"Welcome back":mode==="signup"?"Create your account":"Verify your email";
  return <div className="auth-shell"><div className="auth-art"><div className="auth-brand"><span className="auth-mark">f</span><span>FinNest</span></div><div className="auth-art-copy"><span className="auth-kicker">MONEY, IN GOOD COMPANY</span><h1>A clearer picture of your money starts here.</h1><p>Use the same secure account on your local Python app and online FinNest.</p><div className="auth-art-stat"><div className="auth-stat-icon">✳</div><div><b>Your data travels with you.</b><small>Work offline, then sync when you're connected.</small></div></div><div className="auth-art-footer">A quieter way to feel in control of your finances.</div></div><div className="auth-orb auth-orb-one"/><div className="auth-orb auth-orb-two"/></div><div className="auth-main"><div className="auth-topline"><span>SECURE FINNEST ACCOUNT</span></div><div className="auth-form-wrap"><div className="auth-welcome-icon">✦</div><p className="eyebrow">LOCAL + CLOUD</p><h2>{title}</h2><p className="auth-subtitle">{mode==="signin"?"Sign in to sync your local data with your online FinNest account.":mode==="signup"?"Create one account for both FinNest apps.":"Enter the one-time code sent to your email."}</p><form onSubmit={submit}>{mode==="signup"&&<label className="auth-field">Your name<input required value={name} onChange={e=>setName(e.target.value)} autoComplete="name"/></label>}<label className="auth-field">Email address<input required type="email" value={email} onChange={e=>setEmail(e.target.value)} autoComplete="email"/></label>{mode!=="verify"&&<label className="auth-field">Password<input required type="password" minLength={8} value={password} onChange={e=>setPassword(e.target.value)} autoComplete={mode==="signin"?"current-password":"new-password"}/></label>}{mode==="verify"&&<label className="auth-field">Verification code<input required inputMode="numeric" value={otp} onChange={e=>setOtp(e.target.value)}/></label>}<button disabled={busy} className="primary auth-submit">{busy?"Please wait…":mode==="signin"?"Sign in":mode==="signup"?"Create account":"Verify email"} <span>→</span></button></form>{message&&<div className="auth-security" role="status"><p>{message}</p></div>}<div className="auth-footnote">{mode==="signin"?<>New to FinNest? <button className="link-btn" onClick={()=>{setMode("signup");setMessage("");}}>Create an account</button><br/><button className="link-btn" onClick={()=>{setMode("verify");setMessage("Enter your email and request a verification code from the signup flow.");}}>Verify email</button></>:<button className="link-btn" onClick={()=>{setMode("signin");setMessage("");}}>Back to sign in</button>}{mode==="verify"&&<><br/><button className="link-btn" onClick={()=>void run(()=>authClient.emailOtp.sendVerificationOtp({email,type:"email-verification"}),"A new verification code has been sent.")}>Resend code</button></>}</div></div><div className="auth-bottom">FinNest · One account, local and cloud.</div></div></div>;
}

export default App;
