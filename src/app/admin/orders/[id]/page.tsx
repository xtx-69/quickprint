import Link from "next/link";
import { notFound } from "next/navigation";
import { z } from "zod";
import { ArrowLeft, ExternalLink, FileText } from "lucide-react";
import { AdminFrame } from "@/components/admin-frame";
import { AdminForm } from "@/components/admin-form";
import { PaymentCard, QueueTable, Status } from "@/components/admin-views";
import { Card } from "@/components/ui/card";
import { canQueuePrint } from "@/lib/admin-activity";
import { dateTime,requireAdmin,staleJob,type Order,type Job,type PaymentRow } from "@/lib/admin";
import { check,serviceDb } from "@/lib/server";
import { human,money } from "@/lib/utils";

export const metadata={title:"Order details",robots:{index:false,follow:false}};
export default async function OrderDetails({params}:{params:Promise<{id:string}>}) {
  const {shopId,role}=await requireAdmin();
  const {id}=await params;
  if(!z.uuid().safeParse(id).success) notFound();
  const db=serviceDb();
  const record=await db.from("orders").select("*,printers(name)").eq("shop_id",shopId).eq("id",id).maybeSingle();
  check(record.error);
  if(!record.data) notFound();
  const order=record.data as Order & {printers:{name:string}};
  const [documents,payment,jobs]=await Promise.all([
    db.from("order_files").select("id,name,mime,pages,selected_pages").eq("order_id",id).order("position"),
    db.from("payments").select("*,payment_transactions(*)").eq("order_id",id).single(),
    db.from("print_jobs").select("*,printers(name)").eq("order_id",id).order("attempt",{ascending:false}),
  ]);
  check(documents.error);check(payment.error);check(jobs.error);
  const rows=jobs.data as unknown as Job[], job=rows[0], pay=payment.data as PaymentRow;
  const active=["submitted","awaiting_approval"].includes(order.status);
  const paymentAllowsPrint=canQueuePrint(pay.status);
  const canStart=order.status==="approved"&&paymentAllowsPrint;
  const canCancel=(active||["approved","printing"].includes(order.status))&&(!job||job.status==="queued"||
    (job.status==="processing"&&!job.dispatch_started_at)||(job.status==="failed"&&job.retry_safe));
  const reconcile=job?.dispatch_started_at&&!job.retry_safe&&(job.status==="failed"||
    (job.status==="processing"&&staleJob(job.updated_at)));
  const pricing=order.pricing_snapshot;
  return <AdminFrame section="orders" title={order.reference} description={dateTime.format(new Date(order.created_at))}>
    <Link className="text-action back-link" href="/admin/orders"><ArrowLeft size={16}/>All orders</Link>
    <div className="admin-stack"><div className="admin-two">
      <Card className="admin-item"><div className="admin-item-head"><h3>Order details</h3><Status value={order.status}/></div>
        <dl className="summary-lines">
          <div><dt>Printer</dt><dd>{order.printers.name}</dd></div>
          <div><dt>Service</dt><dd>{human(order.options.service)}</dd></div>
          <div><dt>Print settings</dt><dd>{human(order.options.ink)} · {order.options.paper} · {human(order.options.sides)}</dd></div>
          <div><dt>Turnaround</dt><dd>{human(order.options.speed)}</dd></div>
          <div><dt>Copies / pages selected</dt><dd>{order.options.copies} / {order.page_count}</dd></div>
          <div><dt>Printed pages</dt><dd>{pricing.printedPages}</dd></div>
          <div><dt>Price per page / subtotal</dt><dd>{money(pricing.unitPrice)} / {money(pricing.subtotal)}</dd></div>
          <div><dt>Service fee / urgent fee</dt><dd>{money(pricing.serviceFee)} / {money(pricing.urgentFee)}</dd></div>
          <div><dt>Order minimum</dt><dd>{money(pricing.minimum)}</dd></div>
        </dl><div className="checkout-total"><span>Total</span><strong>{money(order.amount)}</strong></div>
      </Card>
      <PaymentCard row={pay} owner={role==="owner"} showOrder={false}/>
    </div>
    <Card><h3>Documents</h3><ul className="admin-docs">{documents.data?.map(file=><li key={file.id}>
      <FileText size={19}/><div><strong>{file.name}</strong><p className="muted">{file.selected_pages.length} of {file.pages} pages{file.selected_pages.length!==file.pages?` · ${file.selected_pages.join(", ")}`:""}</p></div>
      <a className="text-action" href={`/api/admin/files/${file.id}`} target="_blank" rel="noreferrer">Preview <ExternalLink size={15}/></a>
    </li>)}</ul></Card>
    <Card><h3>Print actions</h3><div className="action-row">
      {active&&<>
        {paymentAllowsPrint&&<AdminForm action="order" id={id} event="approve_and_print" label="Approve & Print"/>}
        <AdminForm action="order" id={id} event="approve" label="Approve only" variant="secondary"/>
        <AdminForm action="order" id={id} event="reject" label="Reject" variant="danger"/>
      </>}
      {canStart&&!job&&<AdminForm action="order" id={id} event="start" label="Start printing"/>}
      {canStart&&job?.status==="failed"&&job.retry_safe&&<AdminForm action="order" id={id} event="retry" label="Retry failed job"/>}
      {canCancel&&<AdminForm action="order" id={id} event="cancel" label="Cancel order" variant="danger"/>}
      {order.status==="printing"&&job?.status==="completed"&&<AdminForm action="order" id={id} event="ready" label="Mark ready for collection"/>}
      {order.status==="ready_for_collection"&&["paid","cash_received"].includes(pay.status)&&<AdminForm action="order" id={id} event="completed" label="Mark completed"/>}
    </div>
      {(active||order.status==="approved")&&pay.method==="upi"&&pay.status!=="paid"&&<p className="muted">Verify the UPI transaction before starting printing.</p>}
      {order.status==="ready_for_collection"&&pay.status==="cash_pending"&&<p className="muted">Record cash received before completing the order.</p>}
      {reconcile&&["printing","approved"].includes(order.status)&&<details className="admin-details"><summary>Reconcile an interrupted CUPS job</summary>
        <p className="muted">Check the physical output and Mac CUPS queue. Confirm the printout is complete or cancel any outstanding CUPS job before allowing a retry. Record what you verified.</p>
        <AdminForm action="order" id={id} event="reconcile_failed" label="Confirm prior job cannot print" variant="danger">
          <label>Verification note<input name="note" minLength={10} maxLength={400} required/></label>
        </AdminForm>
        {order.status==="printing"&&<AdminForm action="order" id={id} event="reconcile_completed" label="Confirm printed & mark ready" variant="secondary">
          <label>Verification note<input name="note" minLength={10} maxLength={400} required/></label>
        </AdminForm>}
      </details>}
    </Card>
    <Card><h3>Print job history</h3><QueueTable rows={rows.map(row=>({...row,orders:{reference:order.reference}}))}/></Card>
    </div>
  </AdminFrame>;
}
