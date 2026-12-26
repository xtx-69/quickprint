import Link from "next/link";
import { Activity, ArrowLeft, ArrowRight, ClipboardList, CreditCard, IndianRupee, Printer, ReceiptText } from "lucide-react";
import { PrinterConnection } from "./admin-activity";
import { AdminForm } from "./admin-form";
import { Card } from "./ui/card";
import { Button } from "./ui/button";
import { dateTime, isLive, ORDER_STATES, type ScopedRule, type AdminPrinter,type Agent,type Audit,type Job,type Order,type PaymentRow,type Report,type Shop } from "@/lib/admin";
import { human,money } from "@/lib/utils";

export function Status({value}:{value:string}) {
  return <span className={`status status-${value}`}>{human(value)}</span>;
}
export function Empty({children}:{children:React.ReactNode}) {
  return <p className="empty">{children}</p>;
}
export function OrderTable({rows}:{rows:Order[]}) {
  if(!rows.length) return <Empty>No orders match this view.</Empty>;
  return <div className="table-scroll"><table><thead><tr><th>Order ID</th><th>Date</th><th>Status</th><th>Pages</th><th>Total</th></tr></thead>
    <tbody>{rows.map(row=><tr key={row.id}><td><Link href={`/admin/orders/${row.id}`}>{row.reference}</Link></td><td>{dateTime.format(new Date(row.created_at))}</td>
      <td><Status value={row.status}/></td><td>{row.page_count}</td><td>{money(row.amount)}</td></tr>)}</tbody></table></div>;
}
export function QueueTable({rows}:{rows:Job[]}) {
  if(!rows.length) return <Empty>No print jobs match this view.</Empty>;
  return <div className="table-scroll"><table><thead><tr><th>Order ID</th><th>Printer</th><th>Status</th><th>Attempt</th><th>CUPS job</th><th>Details</th></tr></thead>
  <tbody>{rows.map(row=><tr key={row.id}><td><Link href={`/admin/orders/${row.order_id}`}>{row.orders?.reference??"Open order"}</Link></td>
    <td>{row.printers?.name??"—"}</td><td><Status value={row.status}/></td><td>{row.attempt}</td><td>{row.cups_id??"—"}</td><td>{row.error??dateTime.format(new Date(row.created_at))}</td></tr>)}</tbody></table></div>;
}
export function Pager({path,page,more,values}:{path:string;page:number;more:boolean;values:Record<string,string>}) {
  const href=(next:number)=>`${path}?${new URLSearchParams({...values,page:String(next)})}`;
  if(page<=1&&!more)return null;
  return <div className="pager">{page>1&&<Button asChild variant="secondary"><Link href={href(page-1)}><ArrowLeft size={15}/>Previous</Link></Button>}
    <span>Page {page}</span>{more&&<Button asChild variant="secondary"><Link href={href(page+1)}>Next <ArrowRight size={15}/></Link></Button>}</div>;
}

export function Overview({data,today}:{data:Report;today?:number}) {
  const items=[
    {label:"Total orders",value:data.total,icon:ClipboardList},
    ...(today===undefined?[]:[{label:"Today’s orders",value:today,icon:Activity}]),
    {label:"Total revenue",value:money(data.revenue),icon:IndianRupee},
    {label:"UPI revenue",value:money(data.upi),icon:CreditCard},
    {label:"Cash revenue",value:money(data.cash),icon:ReceiptText},
    {label:"Connected printers",value:data.connected,icon:Printer},
    {label:"Failed print jobs",value:data.failed,icon:Activity},
  ];
  const days=data.daily.slice(-31);
  const max=Math.max(1,...days.map(day=>day.count));
  return <>
    <div className="stats">{items.map(({label,value,icon:Icon})=><Card key={label} className="stat"><span className="icon-box"><Icon size={19}/></span><span>{label}</span><strong>{value}</strong></Card>)}</div>
    <div className="admin-two charts"><Card><h3>Orders by day</h3>
      {!days.length?<Empty>No orders in this period.</Empty>:<div className="bar-chart" aria-label="Orders by day">{days.map(day=><div key={day.day} title={`${day.day}: ${day.count} orders`}><span>{day.count}</span><i style={{height:`${Math.max(4,day.count/max*108)}px`}}/><small>{day.day.slice(5)}</small></div>)}</div>}
    </Card><Card><h3>Order statuses</h3><div className="status-overview">
      {ORDER_STATES.map(value=><div key={value}><Status value={value}/><strong>{data.states[value]??0}</strong></div>)}</div>
    </Card></div>
  </>;
}
export function ShopForm({shop,owner}:{shop:Shop;owner:boolean}) {
  if(!owner) return <Empty>Shop settings require owner access.</Empty>;
  return <AdminForm action="shop">
    <div className="fields-grid">
      <label>Shop name<input name="name" defaultValue={shop.name} maxLength={120} required/></label>
      <label>Collection address<input name="location" defaultValue={shop.location} maxLength={300}/></label>
      <label>Minimum order (₹)<input name="minimum" type="number" min="0" max="100000" step=".01" required defaultValue={shop.minimum/100}/></label>
      <label>Additional service fee (₹)<input name="serviceFee" type="number" min="0" max="100000" step=".01" required defaultValue={shop.service_fee/100}/></label>
      <label className="check-label"><input type="checkbox" name="urgentEnabled" defaultChecked={shop.urgent_fee!==null}/>Enable urgent printing</label>
      <label>Urgent fee (₹)<input name="urgentFee" type="number" min="0" max="100000" step=".01" defaultValue={(shop.urgent_fee??0)/100}/></label>
    </div>
  </AdminForm>;
}
export function PaymentSettings({shop,owner}:{shop:Shop;owner:boolean}) {
  return <Card><h3>Payment settings</h3>{owner?<AdminForm action="payment_settings">
    <div className="fields-grid">
      <label className="check-label"><input name="cashEnabled" type="checkbox" defaultChecked={shop.cash_enabled}/>Enable Cash at Shop</label>
      <label className="check-label"><input name="upiEnabled" type="checkbox" defaultChecked={shop.upi_enabled}/>Enable direct UPI</label>
      <label>UPI ID / VPA<input name="upiVpa" maxLength={125} placeholder="shop@bank" defaultValue={shop.upi_vpa??""}/></label>
      <label>Account holder name<input name="upiName" maxLength={120} defaultValue={shop.upi_name??""}/></label>
      <label>Static QR image (JPG or PNG)<input type="file" name="qr" accept="image/jpeg,image/png"/></label>
      {shop.upi_qr_path&&<a className="text-action" target="_blank" rel="noreferrer" href="/api/admin/files/shop?kind=qr">View current QR</a>}
    </div>
  </AdminForm>:<Empty>Payment settings require owner access.</Empty>}</Card>;
}
export function PrinterCard({printer,agents,owner}:{printer?:AdminPrinter;agents:Agent[];owner:boolean}) {
  return <Card className="admin-item"><div className="admin-item-head"><h3>{printer?.name??"Register printer"}</h3>
    {printer&&<PrinterConnection id={printer.id} initial={!printer.enabled?"disabled":!printer.agent_id?"unassigned":
      !isLive(printer.last_seen_at)?"agent_offline":printer.connection_state??(printer.online?"ready":"unavailable")}/>}</div>
    {printer&&<><p className="muted">{printer.model} · {printer.connection}{printer.is_default?" · Default":""}{!printer.enabled?" · Disabled":""}</p>
      <p className="muted">Detected capabilities: {[...printer.capabilities.paper??[],...(printer.capabilities.ink??[]).map(human),...(printer.capabilities.sides??[]).map(human)].join(" · ")||"Waiting for a report from the print agent"}</p></>}
    {owner&&<AdminForm action="printer" id={printer?.id} label={printer?"Save printer":"Register printer"}>
      <div className="fields-grid">
        <label>Display name<input name="name" defaultValue={printer?.name} maxLength={120} required/></label>
        <label>Model<input name="model" defaultValue={printer?.model} maxLength={120} required/></label>
        <label>CUPS queue<input name="queue" defaultValue={printer?.queue_name} pattern="[A-Za-z0-9_.\-]{1,127}" required/></label>
        <label>Connection<select name="connection" defaultValue={printer?.connection??"USB"}><option>USB</option><option>Network</option></select></label>
        <label>Print agent<select name="agentId" defaultValue={printer?.agent_id??""}><option value="">Unassigned</option>{agents.filter(agent=>agent.enabled||agent.id===printer?.agent_id).map(agent=>
          <option key={agent.id} value={agent.id}>{agent.name}{agent.enabled?"":" (revoked)"}</option>)}</select></label>
        <div className="inline-checks">
          <label className="check-label"><input type="checkbox" name="enabled" defaultChecked={printer?.enabled}/>Enabled</label>
          <label className="check-label"><input type="checkbox" name="isDefault" defaultChecked={printer?.is_default}/>Default</label>
        </div>
        <div className="inline-checks">
          <label className="check-label"><input type="checkbox" name="service" value="document" defaultChecked={printer?.services.includes("document")??true}/>Documents</label>
          <label className="check-label"><input type="checkbox" name="service" value="photo" defaultChecked={printer?.services.includes("photo")??false}/>Photos</label>
        </div>
      </div>
    </AdminForm>}
  </Card>;
}
export function PricingForm({rule,printers}:{rule?:ScopedRule;printers:AdminPrinter[]}) {
  return <Card><h3>{rule?"Edit rate":"Add or update a rate"}</h3><AdminForm action="pricing" label="Save rate" key={rule?.id??"new"}>
    <div className="fields-grid">
      <label>Pricing applies to<select name="printerId" defaultValue={rule?.printer_id??""}><option value="">All printers</option>{printers.map(item=><option value={item.id} key={item.id}>{item.name}</option>)}</select></label>
      <label>Service<select name="service" defaultValue={rule?.service??"document"}><option value="document">Documents</option><option value="photo">Photos</option></select></label>
      <label>Paper<select name="paper" defaultValue={rule?.paper??"A4"}><option>A4</option><option>A3</option></select></label>
      <label>Colour<select name="ink" defaultValue={rule?.ink??"mono"}><option value="mono">Black &amp; white</option><option value="colour">Colour</option></select></label>
      <label>Sides<select name="sides" defaultValue={rule?.sides??"single"}><option value="single">Single-sided</option><option value="double">Double-sided</option></select></label>
      <label>Price per printed page (₹)<input name="price" type="number" step=".01" min="0" max="100000" defaultValue={rule?rule.price/100:undefined} required/></label>
      <label className="check-label"><input type="checkbox" name="enabled" defaultChecked={rule?.enabled??true}/>Rate enabled</label>
    </div>
  </AdminForm></Card>;
}
export function PaymentCard({row,owner,showOrder=true}:{row:PaymentRow;owner:boolean;showOrder?:boolean}) {
  const history=[...(row.payment_transactions??[])].sort((a,b)=>b.created_at.localeCompare(a.created_at));
  return <Card className="admin-item">
    <div className="admin-item-head"><h3>{showOrder&&row.orders?<Link href={`/admin/orders/${row.order_id}`}>{row.orders.reference}</Link>:human(row.method)}</h3><Status value={row.status}/></div>
    <p className="muted">{human(row.method)}{row.orders?` · ${money(row.orders.amount)}`:""} · {dateTime.format(new Date(row.created_at))}</p>
    {row.reference&&<p>UTR <strong>{row.reference}</strong></p>}
    {row.proof_path&&<a className="text-action" target="_blank" rel="noreferrer" href={`/api/admin/files/${row.id}?kind=proof`}>View payment screenshot</a>}
    <div className="action-row">
      {row.status==="pending_verification"&&<AdminForm action="payment" id={row.id} event="rejected" variant="danger" label="Reject claim"/>}
      {row.method==="upi"&&["pending_verification","rejected"].includes(row.status)&&<AdminForm action="payment" id={row.id} event="paid" label="Verify & mark paid"/>}
      {row.status==="cash_pending"&&<AdminForm action="payment" id={row.id} event="cash_received" label="Mark cash received"/>}
    </div>
    {owner&&["paid","cash_received"].includes(row.status)&&<details className="admin-details"><summary>Record an issued refund</summary>
      <AdminForm action="payment" id={row.id} event="refunded" variant="secondary" label="Record refund"><label>Refund reference or note<input name="note" minLength={5} maxLength={400} required/></label></AdminForm>
    </details>}
    {history.length>0&&<details className="admin-details"><summary>Transaction history ({history.length})</summary><ul className="transaction-list">
      {history.map(item=><li key={item.id}><Status value={item.status}/><small>{dateTime.format(new Date(item.created_at))}</small>{item.note&&<span>{item.note}</span>}</li>)}
    </ul></details>}
  </Card>;
}
export function AuditTable({rows}:{rows:Audit[]}) {
  if(!rows.length)return <Empty>No audit events yet.</Empty>;
  return <div className="table-scroll"><table><thead><tr><th>Date</th><th>Action</th><th>Actor ID</th><th>Record ID</th><th>Note</th></tr></thead><tbody>{rows.map(row=><tr key={row.id}>
    <td>{dateTime.format(new Date(row.created_at))}</td><td>{row.action}</td><td className="mono">{row.actor_id||"System"}</td><td className="mono">{row.entity_id||"—"}</td>
    <td>{typeof row.details.note==="string"?row.details.note:"—"}</td></tr>)}</tbody></table></div>;
}
