"use client";

import { useEffect, useMemo, useRef, useState, type ChangeEvent, type FormEvent } from "react";
import Link from "next/link";
import { ArrowLeft, ArrowRight, Banknote, Check, CircleAlert, CloudUpload, Copy, ExternalLink, FileText, LockKeyhole, Printer, QrCode, Trash2 } from "lucide-react";
import { Button } from "./ui/button";
import { Card } from "./ui/card";
import { MAX_FILE, fileTypes, parsePages, type Options, type Quote, type Storefront } from "@/lib/spec";
import { human, money } from "@/lib/utils";

type Document = { key:string; file:File; id?:string; pages?:number; range:string; progress:number; error?:string; preview:string };
type Payment = { vpa:string; name:string; intent:string; qr:string; staticQr:string|null };
type Review = { quote:Quote; printerId:string; printerName?:string; reference:string; cash:boolean; upi:Payment|null };
type Receipt = { reference:string; total:number; method:"cash"|"upi" };

async function api<T>(action:string,input:unknown={},signal?:AbortSignal):Promise<T> {
  const result=await fetch(`/api/checkout/${action}`,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(input),signal});
  const payload=await result.json();
  if(!result.ok) throw Error(payload.error || "Please try again.");
  return payload;
}

async function upload(file:File,kind:"document"|"proof",progress:(value:number)=>void) {
  const extension=file.name.split(".").at(-1)?.toLowerCase();
  const mime=file.type || ({pdf:"application/pdf",jpg:"image/jpeg",jpeg:"image/jpeg",png:"image/png"}[extension ?? ""] ?? "");
  if(!fileTypes.some(type=>type===mime) || (kind==="proof"&&mime==="application/pdf")) throw Error(kind==="proof"?"Choose a JPG or PNG screenshot.":"Choose a PDF, JPG or PNG file.");
  if(file.size<1 || file.size>MAX_FILE) throw Error("Files must be under 12 MB.");
  const {id,url}=await api<{id:string;url:string}>("upload",{kind,mime,bytes:file.size,name:file.name});
  await new Promise<void>((resolve,reject)=>{
    const xhr=new XMLHttpRequest();
    xhr.open("PUT",url);
    xhr.timeout=180000;
    xhr.setRequestHeader("Content-Type",mime);
    xhr.upload.onprogress=event=>{ if(event.lengthComputable) progress(Math.min(96,Math.round(event.loaded/event.total*96))); };
    xhr.onload=()=>xhr.status>=200 && xhr.status<300?resolve():reject(Error("Upload failed. Replace this file to try again."));
    xhr.onerror=xhr.ontimeout=()=>reject(Error("Upload interrupted. Check your connection and try again."));
    xhr.send(file);
  });
  const {pages}=await api<{pages:number}>("validate",{id});
  return {id,pages};
}

function initial(store:Storefront,printerId=store.printers[0]?.id ?? ""):Options {
  const printer=store.printers.find(item=>item.id===printerId);
  const rule=store.rules.find(item=>item.printer_id===printerId && item.enabled && printer?.services.includes(item.service)
    && printer.capabilities.paper?.includes(item.paper) && printer.capabilities.ink?.includes(item.ink) && printer.capabilities.sides?.includes(item.sides))
    ??store.rules.find(item=>!item.printer_id && item.enabled && printer?.services.includes(item.service)
    && printer.capabilities.paper?.includes(item.paper) && printer.capabilities.ink?.includes(item.ink) && printer.capabilities.sides?.includes(item.sides)
    && !store.rules.some(other=>other.printer_id===printerId&&other.service===item.service&&other.paper===item.paper&&other.ink===item.ink&&other.sides===item.sides));
  return {printerId,service:rule?.service??printer?.services[0]??"document",copies:1,speed:"standard",
    paper:rule?.paper??printer?.capabilities.paper?.[0]??"A4",ink:rule?.ink??printer?.capabilities.ink?.[0]??"mono",
    sides:rule?.sides??printer?.capabilities.sides?.[0]??"single"};
}

function automaticOptions(store:Storefront) {
  const selected=store.printers.find(printer=>printer.online&&printer.capabilities.paper?.length&&
    printer.capabilities.ink?.length&&printer.capabilities.sides?.length)??store.printers[0];
  return initial(store,selected?.id);
}

export function Checkout({store}:{store:Storefront}) {
  const [files,setFiles]=useState<Document[]>([]);
  const [options,setOptions]=useState(()=>automaticOptions(store));
  const [autoPrinter,setAutoPrinter]=useState(true);
  const [step,setStep]=useState(0);
  const [drag,setDrag]=useState(false);
  const [uploading,setUploading]=useState(false);
  const [notice,setNotice]=useState("");
  const [quoted,setQuoted]=useState<{key:string;result?:Review;error?:string}|null>(null);
  const [quoteRefresh,setQuoteRefresh]=useState(0);
  const [method,setMethod]=useState<"upi"|"cash"|null>(null);
  const [utr,setUtr]=useState("");
  const [proof,setProof]=useState<{id?:string; name:string; progress:number}|null>(null);
  const [submitting,setSubmitting]=useState(false);
  const [receipt,setReceipt]=useState<Receipt|null>(null);
  const [copied,setCopied]=useState(false);
  const [showStatic,setShowStatic]=useState(false);
  const session=useRef<Promise<unknown>|null>(null);
  const fileInput=useRef<HTMLInputElement>(null);
  const fileUrls=useRef(new Set<string>());
  useEffect(()=>{ const urls=fileUrls.current; return ()=>{for(const url of urls) URL.revokeObjectURL(url);}; },[]);
  const printer=store.printers.find(item=>item.id===options.printerId);
  const services=autoPrinter?[...new Set(store.printers.flatMap(item=>item.services))]:printer?.services;
  const papers=autoPrinter?[...new Set(store.printers.flatMap(item=>item.capabilities.paper??[]))]:printer?.capabilities.paper;
  const inks=autoPrinter?[...new Set(store.printers.flatMap(item=>item.capabilities.ink??[]))]:printer?.capabilities.ink;
  const sides=autoPrinter?[...new Set(store.printers.flatMap(item=>item.capabilities.sides??[]))]:printer?.capabilities.sides;
  const usable=store.available && store.printers.some(item=>item.services.length && item.capabilities.paper?.length && item.capabilities.ink?.length && item.capabilities.sides?.length)
    && store.rules.some(rule=>rule.enabled) && (store.cash || store.upi);
  const selection=useMemo(()=>{
    if(!files.length || files.some(file=>!file.id || !file.pages)) return null;
    try {return {options,autoPrinter,files:files.map(file=>({id:file.id!,pages:parsePages(file.range,file.pages!)}))};}
    catch {return null;}
  },[options,files,autoPrinter]);
  const key=selection?JSON.stringify(selection):"";
  useEffect(()=>{
    if(!key) return;
    const controller=new AbortController();
    const timer=setTimeout(()=>{
      api<Review>("quote",JSON.parse(key),controller.signal).then(result=>setQuoted({key,result})).catch(error=>{
        if(!controller.signal.aborted) setQuoted({key,error:error.message});
      });
    },330);
    return ()=>{clearTimeout(timer);controller.abort();};
  },[key,quoteRefresh]);
  const current=quoted?.key===key?quoted:null;
  const review=current?.result;
  const quote=review?.quote;
  const payment=method && review?.[method]?method:(review?.cash?"cash":review?.upi?"upi":null);

  function remove(key:string) {
    const old=files.find(file=>file.key===key);
    if(old){URL.revokeObjectURL(old.preview);fileUrls.current.delete(old.preview);}
    setFiles(items=>items.filter(file=>file.key!==key));
  }
  function change(key:string,patch:Partial<Document>) {
    setFiles(items=>items.map(file=>file.key===key?{...file,...patch}:file));
  }
  async function add(incoming:File[],replace?:string) {
    if(uploading || !usable || !incoming.length) return;
    const remaining=5-files.length+(replace?1:0);
    if(incoming.length>remaining){setNotice("You can add up to five files per order.");return;}
    setNotice("");
    if(replace) remove(replace);
    const entries=incoming.map(file=>{
      const preview=URL.createObjectURL(file);
      fileUrls.current.add(preview);
      return {key:crypto.randomUUID(),file,range:"",progress:0,preview};
    });
    setFiles(items=>[...items,...entries]);
    setUploading(true);
    try {
      session.current??=api("session").catch(error=>{session.current=null;throw error;});
      await session.current;
      for(const entry of entries){
        try {
          const result=await upload(entry.file,"document",progress=>change(entry.key,{progress}));
          change(entry.key,{...result,progress:100});
        } catch(error) {change(entry.key,{error:(error as Error).message});}
      }
    } catch(error) {
      for(const entry of entries) change(entry.key,{error:(error as Error).message});
    } finally {setUploading(false);}
  }
  async function addProof(event:ChangeEvent<HTMLInputElement>) {
    const file=event.target.files?.[0];
    event.target.value="";
    if(!file) return;
    setNotice("");
    setProof({name:file.name,progress:0});
    try {
      const result=await upload(file,"proof",progress=>setProof({name:file.name,progress}));
      setProof({id:result.id,name:file.name,progress:100});
    } catch(error) {setProof(null);setNotice((error as Error).message);}
  }
  function go(next:number) {
    setNotice("");
    setStep(next);
    window.scrollTo({top:0,behavior:"smooth"});
  }
  async function place(event:FormEvent) {
    event.preventDefault();
    if(!selection || !review || !quote || !payment || submitting) return;
    setSubmitting(true);
    setNotice("");
    try {
      setReceipt(await api<Receipt>("submit",{...selection,options:{...selection.options,printerId:review.printerId},total:quote.total,method:payment,
        ...(payment==="upi"?{utr,...(proof?.id?{proof:proof.id}:{})}:{})}));
      window.scrollTo({top:0,behavior:"smooth"});
    } catch(error){
      const message=(error as Error).message;
      setNotice(message);
      if(message.startsWith("Pricing changed")){
        setQuoted(null);
        setQuoteRefresh(value=>value+1);
        setStep(1);
      }
    }
    finally{setSubmitting(false);}
  }
  if(receipt) return <main className="checkout-main shell"><Card className="receipt">
    <div className="icon-box"><Check/></div><h1>Order submitted</h1>
    <p>Your order is awaiting shop approval. {receipt.method==="upi"?"The shop will verify your UPI payment.":"Pay at the shop when you collect your prints."}</p>
    <div className="receipt-id"><div><span>ORDER ID</span><strong>{receipt.reference}</strong></div>
      <Button variant="secondary" onClick={async()=>{await navigator.clipboard.writeText(receipt.reference);setCopied(true);}}><Copy size={16}/>{copied?"Copied":"Copy"}</Button></div>
    <p>Give this Order ID at the shop when you collect your prints.{store.location&&` ${store.location}`}</p>
    <div className="checkout-total"><span>Order total</span><strong>{money(receipt.total)}</strong></div>
    <Button asChild><Link href="/">Back to home <ArrowRight size={16}/></Link></Button>
  </Card></main>;

  return <main className="checkout-main shell">
    <div className="checkout-head"><span className="kicker">ONLINE PRINT ORDER</span><h1>Upload &amp; Print</h1><p>Choose your files, print settings and payment method.</p></div>
    <ol className="checkout-steps">{["Upload files","Print settings","Review & pay"].map((label,index)=>
      <li key={label} className={step>=index?"active":""} aria-current={step===index?"step":undefined}>
        <span>{step>index?<Check size={15}/>:index+1}</span>{label}
      </li>)}</ol>
    {!usable&&<div className="alert" role="status"><CircleAlert size={19}/> Online ordering is currently unavailable. Check back when the shop opens ordering.</div>}
    <div className={step===2?"checkout-grid checkout-review":"checkout-grid"}>
      <form className="checkout-content" onSubmit={place}>
        {step===0&&<Card>
          <h2>Your documents</h2><p className="muted">Add up to five PDF, JPG, JPEG or PNG files. Maximum 12 MB per file.</p>
          <input ref={fileInput} type="file" multiple accept=".pdf,.jpg,.jpeg,.png" className="sr-only" tabIndex={-1} onChange={event=>{void add(Array.from(event.target.files??[]));event.target.value="";}}/>
          <button type="button" className={`drop-area ${drag?"dragging":""}`} disabled={!usable||uploading||files.length>=5}
            onDragOver={event=>{event.preventDefault();setDrag(true);}} onDragLeave={()=>setDrag(false)}
            onDrop={event=>{event.preventDefault();setDrag(false);void add(Array.from(event.dataTransfer.files));}}
            onClick={()=>fileInput.current?.click()}>
            <span className="icon-box"><CloudUpload size={25}/></span><strong>Drop your files here</strong><span>or <b>browse files</b> on your device</span>
          </button>
          <div className="uploaded-files">{files.map(file=><div className="file-row" key={file.key}>
            <span className="icon-box"><FileText size={18}/></span>
            <div className="file-name"><strong>{file.file.name}</strong>
              {file.error?<small className="error-text">{file.error}</small>:file.pages?<small>{file.pages} {file.pages===1?"page":"pages"}</small>:<progress aria-label="Upload progress" max={100} value={file.progress}/>}
            </div>
            <div className="file-actions">{file.id&&<a href={file.preview} target="_blank" rel="noopener noreferrer" title="Preview file" aria-label={`Preview ${file.file.name}`}><ExternalLink size={17}/></a>}
              <label className={`file-replace ${uploading?"disabled":""}`}>Replace<input type="file" className="sr-only" accept=".pdf,.jpg,.jpeg,.png" disabled={uploading} onChange={event=>{if(event.target.files?.[0])void add([event.target.files[0]],file.key);}}/></label>
              <button type="button" title="Remove file" aria-label={`Remove ${file.file.name}`} disabled={uploading} onClick={()=>remove(file.key)}><Trash2 size={17}/></button>
            </div>
          </div>)}</div>
          <div className="form-controls"><Button type="button" disabled={!selection || uploading} onClick={()=>go(1)}>Print settings <ArrowRight size={16}/></Button></div>
        </Card>}
        {step===1&&<Card>
          <h2>Print settings</h2><p className="muted">Options depend on the printer you select.</p>
          <div className="fields-grid">
            <label>Printer<select value={autoPrinter?"auto":options.printerId} onChange={event=>{
              const automatic=event.target.value==="auto";
              setAutoPrinter(automatic);
              const next=automatic?automaticOptions(store):initial(store,event.target.value);
              setOptions({...next,copies:options.copies});
            }}><option value="auto">Automatically select a connected printer</option>{store.printers.map(item=><option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
            <label>Service<select value={options.service} onChange={event=>setOptions({...options,service:event.target.value as Options["service"]})}>{services?.map(value=><option value={value} key={value}>{human(value)} printing</option>)}</select></label>
            <label>Colour<select value={options.ink} onChange={event=>setOptions({...options,ink:event.target.value as Options["ink"]})}>{inks?.map(value=><option value={value} key={value}>{human(value)}</option>)}</select></label>
            <label>Paper size<select value={options.paper} onChange={event=>setOptions({...options,paper:event.target.value as Options["paper"]})}>{papers?.map(value=><option value={value} key={value}>{value}</option>)}</select></label>
            <label>Sides<select value={options.sides} onChange={event=>setOptions({...options,sides:event.target.value as Options["sides"]})}>{sides?.map(value=><option value={value} key={value}>{human(value)}</option>)}</select></label>
            <label>Copies<input type="number" value={options.copies || ""} min="1" max="50" onChange={event=>setOptions({...options,copies:Number(event.target.value)})}/></label>
            <label>Turnaround<select value={options.speed} onChange={event=>setOptions({...options,speed:event.target.value as Options["speed"]})}><option value="standard">Standard</option>{store.urgentFee!==null&&<option value="urgent">Urgent</option>}</select></label>
          </div>
          <div className="ranges"><h3>Page ranges</h3><p className="muted">Leave blank for all pages, or enter a range like 1-3, 5.</p>
            {files.map(file=>{
              let error="";
              try{parsePages(file.range,file.pages??0);}catch(problem){error=(problem as Error).message;}
              return <label key={file.key}>{file.file.name} <small>({file.pages} pages)</small><input type="text" placeholder="All pages" value={file.range} maxLength={499} aria-invalid={!!error} onChange={event=>change(file.key,{range:event.target.value})}/>{error&&<small className="error-text">{error}</small>}</label>;
            })}
          </div>
          {current?.error&&<div className="alert" role="alert"><CircleAlert size={18}/><div>{current.error}
            {autoPrinter&&<button type="button" className="text-action block" onClick={()=>{setQuoted(null);setQuoteRefresh(value=>value+1);}}>Check printer availability again</button>}</div></div>}
          <div className="form-controls"><Button type="button" variant="quiet" onClick={()=>go(0)}><ArrowLeft size={16}/> Files</Button>
            <Button type="button" disabled={!quote || !payment} onClick={()=>go(2)}>Review &amp; pay <ArrowRight size={16}/></Button></div>
        </Card>}
        {step===2&&review&&quote&&<Card>
          <h2>Review &amp; pay</h2><p className="muted">Check your files and settings, then choose how to pay.</p>
          <ul className="review-files">{files.map((file,index)=><li key={file.key}><FileText size={17}/><span>{file.file.name}</span><small>{selection?.files[index].pages.length} of {file.pages} pages</small></li>)}</ul>
          <div className="method-picker">
            {review.cash&&<button type="button" className={payment==="cash"?"selected":""} aria-pressed={payment==="cash"} onClick={()=>setMethod("cash")}><Banknote size={20}/>Cash at Shop</button>}
            {review.upi&&<button type="button" className={payment==="upi"?"selected":""} aria-pressed={payment==="upi"} onClick={()=>setMethod("upi")}><QrCode size={20}/>Direct UPI</button>}
          </div>
          {payment==="cash"&&<div className="cash-note">Pay <strong>{money(quote.total)}</strong> at the shop when you collect your prints.{store.location&&` Collection address: ${store.location}`}</div>}
          {payment==="upi"&&review.upi&&<div className="upi-box">
            <div className="upi-qr">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img alt={showStatic?"Shop UPI QR code":"UPI QR code for this order"} width={146} height={146} src={showStatic&&review.upi.staticQr?review.upi.staticQr:review.upi.qr}/>
              <div><strong>Pay {money(quote.total)} to {review.upi.name}</strong><span className="muted break-all">{review.upi.vpa}</span><a className="text-action" href={review.upi.intent}>Open UPI app <ExternalLink size={14}/></a>
                {review.upi.staticQr&&<button type="button" className="text-action block" onClick={()=>setShowStatic(!showStatic)}>{showStatic?"Use order QR":"Use shop QR"}</button>}
              </div>
            </div>
            <p>Enter your transaction reference after paying. The shop verifies the payment manually.</p>
            <label>UTR / transaction reference<input required minLength={6} maxLength={35} pattern="[A-Za-z0-9]{6,35}" value={utr} onChange={event=>setUtr(event.target.value.toUpperCase())} placeholder="Enter your UPI reference"/></label>
            <label>Payment screenshot <small>(optional)</small><input type="file" accept=".jpg,.jpeg,.png" disabled={proof!==null&&!proof.id} onChange={addProof}/></label>
            {proof&&<div className="proof-row"><span>{proof.name} · {proof.progress}%</span>{proof.id&&<button type="button" className="text-action" onClick={()=>setProof(null)}>Remove</button>}</div>}
          </div>}
          <div className="form-controls"><Button type="button" variant="quiet" disabled={submitting} onClick={()=>go(1)}><ArrowLeft size={16}/> Settings</Button>
            <Button type="submit" disabled={!payment||submitting||(payment==="upi"&&proof!==null&&!proof.id)}>{submitting?"Submitting…":"Submit print order"} <ArrowRight size={16}/></Button></div>
        </Card>}
        {notice&&<div className="alert" role="alert"><CircleAlert size={19}/>{notice}</div>}
      </form>
      <Card className="summary-card"><div className="summary-title"><span className="icon-box"><Printer size={20}/></span><h3>Order summary</h3></div>
        <dl className="summary-lines"><div><dt>Printer</dt><dd>{review?.printerName??(autoPrinter?"Automatic":printer?.name??"—")}</dd></div><div><dt>Files</dt><dd>{files.length}</dd></div><div><dt>Pages selected</dt><dd>{selection?.files.reduce((sum,file)=>sum+file.pages.length,0)??0}</dd></div>
          <div><dt>Copies</dt><dd>{options.copies||"—"}</dd></div><div><dt>Printing</dt><dd>{printer?`${human(options.ink)} · ${options.paper}`:"—"}</dd></div>
          <div><dt>Preferences</dt><dd>{printer?`${human(options.sides)} · ${human(options.speed)}`:"—"}</dd></div>
          {quote&&<><div><dt>Printing subtotal</dt><dd>{money(quote.subtotal)}</dd></div>
            {quote.urgentFee>0&&<div><dt>Urgent fee</dt><dd>{money(quote.urgentFee)}</dd></div>}
            {quote.serviceFee>0&&<div><dt>Service fee</dt><dd>{money(quote.serviceFee)}</dd></div>}
            {quote.total>quote.subtotal+quote.urgentFee+quote.serviceFee&&<div><dt>Order minimum adjustment</dt><dd>{money(quote.total-quote.subtotal-quote.urgentFee-quote.serviceFee)}</dd></div>}
          </>}
        </dl>
        <div className="checkout-total" aria-live="polite"><span>Total</span><strong>{quote?money(quote.total):key&&!current?"Calculating…":"—"}</strong></div>
        <p className="summary-foot"><LockKeyhole size={15}/> Files are stored privately.</p>
      </Card>
    </div>
  </main>;
}
