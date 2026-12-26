"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { Bell,Printer,X } from "lucide-react";
import { createContext,useActionState,useContext,useEffect,useId,useRef,useState,type ReactNode } from "react";
import { adminAction,type FormState } from "@/app/admin/actions";
import { connectionLabels,type AdminActivitySnapshot,type AdminPrinterState,type ApprovalOrder } from "@/lib/admin-activity";
import { money } from "@/lib/utils";
import { AdminForm } from "./admin-form";
import { Button } from "./ui/button";
import { Card } from "./ui/card";

const ActivityContext=createContext<AdminActivitySnapshot|null>(null);
const dismissalKey="quickprint-deferred-approvals";

export function AdminActivityProvider({children}:{children:ReactNode}) {
  const [snapshot,setSnapshot]=useState<AdminActivitySnapshot|null>(null);
  useEffect(()=>{
    let active=true;
    let controller:AbortController|undefined;
    let timer:ReturnType<typeof setTimeout>;
    async function update() {
      if(!active) return;
      if(!document.hidden) {
        controller=new AbortController();
        const timeout=setTimeout(()=>controller?.abort(),5000);
        try {
          const response=await fetch("/api/admin/activity",{cache:"no-store",signal:controller.signal});
          if(response.ok){const data=await response.json() as AdminActivitySnapshot;if(active)setSnapshot(data);}
          else if(response.status===401) {if(active)setSnapshot(null);return;}
        } catch { /* Retry when the browser or API reconnects. */ }
        finally {clearTimeout(timeout);}
      }
      if(active) timer=setTimeout(update,8000);
    }
    void update();
    return ()=>{active=false;controller?.abort();clearTimeout(timer);};
  },[]);
  return <ActivityContext.Provider value={snapshot}>{children}</ActivityContext.Provider>;
}

function deferredOrders():string[] {
  if(typeof window==="undefined") return [];
  try {
    const saved:unknown=JSON.parse(sessionStorage.getItem(dismissalKey)??"[]");
    return Array.isArray(saved)?saved.filter(value=>typeof value==="string"):[];
  } catch {return [];}
}

function ApprovalDialog({order,printerName,onDismiss}:{order:ApprovalOrder;printerName:string;onDismiss:()=>void}) {
  const dialog=useRef<HTMLDialogElement>(null);
  const heading=useId();
  const router=useRouter();
  const [result,approveAndPrint,pending]=useActionState(async(previous:FormState,form:FormData)=>{
    const response=await adminAction(previous,form);
    if(!response.error){onDismiss();router.refresh();}
    return response;
  },{});
  useEffect(()=>{
    const element=dialog.current;
    element?.showModal();
    return ()=>{element?.close();};
  },[]);
  return <dialog ref={dialog} className="approval-dialog" aria-labelledby={heading} onCancel={event=>{event.preventDefault();onDismiss();}}>
    <div className="admin-item-head">
      <span className="icon-box"><Printer size={20}/></span>
      <Button type="button" variant="quiet" aria-label="Review later" onClick={onDismiss}><X size={20}/></Button>
    </div>
    <h2 id={heading}>Print order awaiting approval</h2>
    <dl className="summary-lines">
      <div><dt>Order ID</dt><dd>{order.reference}</dd></div>
      <div><dt>Printer</dt><dd>{printerName}</dd></div>
      <div><dt>Pages selected</dt><dd>{order.page_count}</dd></div>
      <div><dt>Total</dt><dd>{money(order.amount)}</dd></div>
    </dl>
    <p className="muted">{order.can_print?"Approves this order and sends it to the selected printer’s queue.":"Verify payment to enable printing."}</p>
    <form action={approveAndPrint} className="approval-actions">
      <input type="hidden" name="action" value="order"/>
      <input type="hidden" name="event" value="approve_and_print"/>
      <input type="hidden" name="id" value={order.id}/>
      <Button asChild variant="secondary"><Link href={`/admin/orders/${order.id}`} onClick={onDismiss}>View order</Link></Button>
      <Button type="submit" disabled={pending||!order.can_print}>{pending?"Sending…":"Approve & Print"}</Button>
    </form>
    {result.error&&<p className="error-text" role="alert">{result.error}</p>}
  </dialog>;
}

export function AdminApprovalPopup() {
  const activity=useContext(ActivityContext);
  const [dismissed,setDismissed]=useState<string[]>(deferredOrders);
  const [manualId,setManualId]=useState<string|null>(null);
  const orders=activity?.orders??[];
  const selected=orders.find(order=>order.id===manualId)??orders.find(order=>!dismissed.includes(order.id));
  function dismiss(id:string) {
    const next=[...new Set([...dismissed,id])].slice(-100);
    setDismissed(next);
    setManualId(null);
    try {sessionStorage.setItem(dismissalKey,JSON.stringify(next));}catch { /* The current tab retains dismissals in memory. */ }
  }
  if(!activity?.pendingCount) return null;
  return <>
    <Button type="button" variant="secondary" className="approval-trigger" onClick={()=>setManualId(orders[0]?.id??null)}>
      <Bell size={16}/>{activity.pendingCount} awaiting approval
    </Button>
    {selected&&<ApprovalDialog key={selected.id} order={selected}
      printerName={activity.printers.find(printer=>printer.id===selected.printer_id)?.name??"Assigned printer"}
      onDismiss={()=>dismiss(selected.id)}/>}
  </>;
}

export function PrinterConnection({id,initial}:{id:string;initial:AdminPrinterState}) {
  const activity=useContext(ActivityContext);
  const state=activity?.printers.find(printer=>printer.id===id)?.state??initial;
  const style=state==="ready"?"online":state==="busy"?"printing":state==="disabled"?"disabled":"offline";
  return <span className={`status status-${style}`} aria-live="polite">{connectionLabels[state]}</span>;
}

export function DetectedPrinters({defaultQueue,defaultAgent}:{defaultQueue?:string;defaultAgent?:string|null}) {
  const activity=useContext(ActivityContext);
  const printers=activity?.detected??[];
  return <Card>
    <h3>USB printers detected by a Mac</h3>
    {!activity?<p className="muted">Checking connected print agents…</p>:
      !printers.length?<p className="muted">Start the Mac print agent and add the USB printer in macOS Printers &amp; Scanners.</p>:
      <ul className="detected-printers">{printers.map(device=><li key={`${device.agentId}/${device.queue}`}>
        <div><strong>{device.model}</strong><p className="muted">{device.agentName} · {device.queue}</p></div>
        {defaultQueue===device.queue&&defaultAgent===device.agentId?
          <span className="status status-approved">Default</span>:
          <AdminForm action="use_detected_printer" label="Use as default" variant="secondary">
            <input type="hidden" name="agentId" value={device.agentId}/>
            <input type="hidden" name="queue" value={device.queue}/>
          </AdminForm>}
      </li>)}</ul>}
  </Card>;
}
