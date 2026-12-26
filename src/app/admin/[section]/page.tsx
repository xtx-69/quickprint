import Link from "next/link";
import { notFound } from "next/navigation";
import { AdminFrame,adminNav } from "@/components/admin-frame";
import { DetectedPrinters } from "@/components/admin-activity";
import { AdminForm } from "@/components/admin-form";
import { AuditTable, Empty, OrderTable, Overview, Pager, PaymentCard, PaymentSettings, PricingForm, PrinterCard, QueueTable, ShopForm, Status } from "@/components/admin-views";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { dateEnd,dateInput,dateStart,dateTime,daysAgo,indiaDate,isLive,ORDER_STATES,report,requireAdmin,shopPrinters,type Agent,type Audit,type Job,type Order,type PaymentRow,type ScopedRule,type Shop } from "@/lib/admin";
import { check,serviceDb } from "@/lib/server";
import { human,money } from "@/lib/utils";

export const metadata={title:"Admin",robots:{index:false,follow:false}};
const PAGE=25;
const descriptions:Record<string,string>={
  dashboard:"Order activity, payments and print operations.",orders:"Search and manage print orders.",
  printers:"Register printers and check the capabilities reported by each print agent.",queue:"Monitor active jobs, print history and failures.",
  pricing:"Manage shop rates and printer-specific overrides.",payments:"Verify direct UPI claims and record cash payments.",
  reports:"Review order volume and verified revenue for a date range.",settings:"Manage shop details, fees and local print agents.",
};

export default async function Section({params,searchParams}:{params:Promise<{section:string}>;searchParams:Promise<Record<string,string|string[]|undefined>>}) {
  const {section}=await params;
  const nav=adminNav.find(item=>item.id===section);
  if(!nav) notFound();
  const {shopId,role}=await requireAdmin();
  const db=serviceDb(), query=await searchParams, owner=role==="owner";
  const page=Math.max(1,Math.min(100000,Number.parseInt(String(query.page??""),10)||1));
  const offset=(page-1)*PAGE;
  const today=indiaDate.format(new Date());
  const start=dateInput(query.from), end=dateInput(query.to);
  let view:React.ReactNode;
  if(section==="dashboard") {
    const [stats,day,recent]=await Promise.all([
      report(shopId,"2000-01-01T00:00:00Z","2100-01-01T00:00:00Z"),
      report(shopId,dateStart(today),dateEnd(today)),
      db.from("orders").select("*").eq("shop_id",shopId).order("created_at",{ascending:false}).limit(8),
    ]);
    check(recent.error);
    view=<><Overview data={stats} today={day.total}/><Card><div className="admin-item-head"><h3>Recent orders</h3><Link className="text-action" href="/admin/orders">View orders</Link></div><OrderTable rows={recent.data as Order[]}/></Card></>;
  } else if(section==="orders") {
    const status=typeof query.status==="string"&&ORDER_STATES.includes(query.status)?query.status:"";
    const search=typeof query.q==="string"?query.q.trim().replace(/[^A-Za-z0-9-]/g,"").slice(0,24):"";
    let request=db.from("orders").select("*").eq("shop_id",shopId);
    if(status) request=request.eq("status",status);
    if(search) request=request.ilike("reference",`%${search}%`);
    if(start) request=request.gte("created_at",dateStart(start));
    if(end) request=request.lt("created_at",dateEnd(end));
    const {data,error}=await request.order("created_at",{ascending:false}).order("id").range(offset,offset+PAGE);
    check(error);
    const rows=data as Order[];
    view=<Card><form className="filter-form"><label>Order ID<input name="q" placeholder="QP-…" defaultValue={search}/></label>
      <label>Status<select name="status" defaultValue={status}><option value="">All statuses</option>{ORDER_STATES.map(item=><option key={item} value={item}>{human(item)}</option>)}</select></label>
      <label>From<input type="date" name="from" defaultValue={start}/></label><label>To<input type="date" name="to" defaultValue={end}/></label>
      <Button type="submit">Filter</Button></form><OrderTable rows={rows.slice(0,PAGE)}/><Pager path="/admin/orders" page={page} more={rows.length>PAGE} values={{q:search,status,from:start,to:end}}/></Card>;
  } else if(section==="queue") {
    const states=["queued","processing","completed","failed"];
    const status=typeof query.status==="string"&&states.includes(query.status)?query.status:"";
    let request=db.from("print_jobs").select("*,orders!inner(reference,shop_id),printers(name)").eq("orders.shop_id",shopId);
    if(status) request=request.eq("status",status);
    const {data,error}=await request.order("created_at",{ascending:false}).order("id").range(offset,offset+PAGE);
    check(error);
    const rows=data as unknown as Job[];
    view=<Card><form className="filter-form"><label>Job status<select name="status" defaultValue={status}><option value="">All statuses</option>{states.map(item=><option key={item} value={item}>{human(item)}</option>)}</select></label>
      <Button type="submit">Filter</Button></form><QueueTable rows={rows.slice(0,PAGE)}/><Pager path="/admin/queue" page={page} more={rows.length>PAGE} values={{status}}/></Card>;
  } else if(section==="printers") {
    const [printers,result]=await Promise.all([shopPrinters(shopId),db.from("print_agents").select("id,name,enabled,last_seen_at").eq("shop_id",shopId).order("name")]);
    check(result.error);
    const agents=result.data as Agent[];
    const defaultPrinter=printers.find(printer=>printer.is_default&&printer.enabled);
    view=<div className="admin-stack">{owner&&<DetectedPrinters defaultQueue={defaultPrinter?.queue_name} defaultAgent={defaultPrinter?.agent_id}/>}
      {printers.map(printer=><PrinterCard key={printer.id} printer={printer} agents={agents} owner={owner}/>)}
      {!printers.length&&<Empty>No printers registered.</Empty>}{owner&&<PrinterCard agents={agents} owner/>}</div>;
  } else if(section==="pricing") {
    const [printers,result]=await Promise.all([shopPrinters(shopId),db.from("pricing_rules").select("*").eq("shop_id",shopId).order("service").order("paper").order("ink").order("sides")]);
    check(result.error);
    const rules=result.data as ScopedRule[];
    view=<div className="admin-stack">{owner&&<PricingForm printers={printers} rule={rules.find(rule=>rule.id===query.edit)}/>}
      <Card><h3>Current rates</h3>{!rules.length?<Empty>No price rules configured.</Empty>:<div className="table-scroll"><table>
        <thead><tr><th>Printer</th><th>Service</th><th>Options</th><th>Price per page</th><th>Status</th>{owner&&<th>Action</th>}</tr></thead>
        <tbody>{rules.map(rule=><tr key={rule.id}><td>{printers.find(printer=>printer.id===rule.printer_id)?.name??"All printers"}</td>
          <td>{human(rule.service)}</td><td>{rule.paper} · {human(rule.ink)} · {human(rule.sides)}</td>
          <td>{money(rule.price)}</td><td><Status value={rule.enabled?"enabled":"disabled"}/></td>{owner&&<td><Link href={`/admin/pricing?edit=${rule.id}`}>Edit</Link></td>}</tr>)}</tbody>
      </table></div>}</Card></div>;
  } else if(section==="payments") {
    const states=["pending","pending_verification","paid","rejected","cash_pending","cash_received","refunded"];
    const status=typeof query.status==="string"&&states.includes(query.status)?query.status:"";
    let request=db.from("payments").select("*,orders!inner(reference,amount,shop_id),payment_transactions(*)").eq("orders.shop_id",shopId);
    if(status) request=request.eq("status",status);
    const [shop,payments,audit]=await Promise.all([
      db.from("shops").select("*").eq("id",shopId).single(),
      request.order("created_at",{ascending:false}).order("id").range(offset,offset+PAGE),
      db.from("audit_logs").select("*").eq("shop_id",shopId).ilike("action","payment.%").order("created_at",{ascending:false}).limit(30),
    ]);
    check(shop.error);check(payments.error);check(audit.error);
    const rows=payments.data as unknown as PaymentRow[];
    view=<div className="admin-stack"><PaymentSettings shop={shop.data as Shop} owner={owner}/>
      <Card><h3>Payment submissions</h3><form className="filter-form"><label>Payment status<select name="status" defaultValue={status}>
        <option value="">All statuses</option>{states.map(item=><option key={item} value={item}>{human(item)}</option>)}</select></label><Button type="submit">Filter</Button>
      </form>{!rows.length&&<Empty>No payments match this view.</Empty>}</Card>
      {rows.slice(0,PAGE).map(row=><PaymentCard key={row.id} row={row} owner={owner}/>)}
      <Pager path="/admin/payments" page={page} more={rows.length>PAGE} values={{status}}/>
      <Card><h3>Recent payment audit log</h3><AuditTable rows={audit.data as Audit[]}/></Card>
    </div>;
  } else if(section==="reports") {
    const from=start||daysAgo(6),to=end||today;
    const data=await report(shopId,dateStart(from),dateEnd(to));
    view=<><Card className="report-filters"><form className="filter-form"><label>From<input name="from" type="date" defaultValue={from}/></label>
      <label>To<input name="to" type="date" defaultValue={to}/></label><Button type="submit">Apply dates</Button></form>
      <p className="muted">Revenue includes verified UPI and received cash for orders placed in this date range. Dates use IST.</p></Card><Overview data={data}/></>;
  } else {
    const [shop,agentRows,auditRows]=await Promise.all([
      db.from("shops").select("*").eq("id",shopId).single(),
      db.from("print_agents").select("id,name,enabled,last_seen_at").eq("shop_id",shopId).order("name"),
      db.from("audit_logs").select("*").eq("shop_id",shopId).order("created_at",{ascending:false}).order("id").range(offset,offset+PAGE),
    ]);
    check(shop.error);check(agentRows.error);check(auditRows.error);
    const agents=agentRows.data as Agent[], audits=auditRows.data as Audit[];
    const supabaseHost=process.env.NEXT_PUBLIC_SUPABASE_URL?.replace(/^https?:\/\//,"").replace(/\/$/,"")||"your-project-ref.supabase.co";
    const windowsCommand=`Set-ExecutionPolicy -Scope Process Bypass
.\install-windows.ps1 -BackendUrl "${process.env.NEXT_PUBLIC_SITE_URL||"https://quickprint-delta.vercel.app"}" -StorageHost "${supabaseHost}" -Token "TOKEN_FROM_ADMIN" -PrinterName "Epson L3216"`;
    view=<div className="admin-stack"><Card><h3>Shop and order fees</h3><ShopForm shop={shop.data as Shop} owner={owner}/></Card>
      <Card><h3>Local print agents</h3>
        {agents.length?<div className="agent-list">{agents.map(agent=><div key={agent.id}><div><strong>{agent.name}</strong><p className="muted">Last seen {agent.last_seen_at?dateTime.format(new Date(agent.last_seen_at)):"never"}</p></div>
          <Status value={!agent.enabled?"revoked":isLive(agent.last_seen_at)?"online":"offline"}/>{owner&&agent.enabled&&<AdminForm action="revoke_agent" id={agent.id} label="Revoke" variant="danger"/>}</div>)}</div>:<Empty>No print agents registered.</Empty>}
        {owner&&<AdminForm action="agent" label="Create agent token" windowsSetup={{backendUrl:process.env.NEXT_PUBLIC_SITE_URL||"https://quickprint-delta.vercel.app",storageHost:supabaseHost,printerName:"Epson L3216"}}><label>Agent name<input name="name" placeholder="Shop MacBook" required maxLength={120}/></label></AdminForm>}
      </Card>
      <Card><h3>Connect a Windows PC</h3><p className="muted">Install the Epson driver first, create an agent token above, then run this command from the downloaded <code>print-agent</code> folder in PowerShell. Replace <code>TOKEN_FROM_ADMIN</code> with the one-time token.</p><pre className="setup-code">{windowsCommand}</pre></Card>
      <Card><h3>Audit log</h3><AuditTable rows={audits.slice(0,PAGE)}/><Pager path="/admin/settings" page={page} more={audits.length>PAGE} values={{}}/></Card>
    </div>;
  }
  return <AdminFrame section={section} title={nav.name} description={descriptions[section]}>{view}</AdminFrame>;
}
