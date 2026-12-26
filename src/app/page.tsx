import Image from "next/image";
import Link from "next/link";
import { ArrowRight, ArrowUpRight, Check, ChevronDown, CloudUpload, FileText, ImageIcon, Layers3, LockKeyhole, MapPin, Settings2, ShoppingBag, WalletCards } from "lucide-react";
import { Brand } from "@/components/brand";
import { StoreNav } from "@/components/store-nav";
import { Button } from "@/components/ui/button";
import { storefront } from "@/lib/server";
import { human, money } from "@/lib/utils";

export const dynamic="force-dynamic";
const steps=[
  {icon:CloudUpload,title:"Upload your files",description:"Drop in one or more PDFs, JPGs or PNGs. Preview them before you continue."},
  {icon:Settings2,title:"Make it yours",description:"Choose your copies, colour, paper and page ranges. See your price as you go."},
  {icon:ShoppingBag,title:"Pay & pick up",description:"Pay by direct UPI or at the shop when available, then collect your prints with your Order ID."},
];
const services=[
  {icon:FileText,title:"Document printing",description:"Print notes, forms, reports and everyday documents in black & white or colour."},
  {icon:Layers3,title:"Digital copies",description:"Upload a scan and select the pages and number of copies you need."},
  {icon:ImageIcon,title:"Photo printing",description:"Print JPG or PNG photos on a printer with photo service enabled."},
];
const questions=[
  ["Which files can I upload?","QuickPrint accepts PDF, JPG, JPEG and PNG files up to 12 MB each. You can upload up to five files in one order. Export password-protected PDFs as an unlocked copy before uploading."],
  ["Can I print just a few pages?","Yes. Enter a range such as 1-3, 5 next to a PDF to print those pages. Leave the field blank to print the whole file."],
  ["How do I pay for my order?","Choose direct UPI or Cash at Shop when available. For UPI, enter your transaction reference after paying. The shop verifies the payment manually."],
  ["How do I collect my prints?","Save the Order ID shown after you submit your order and give it to the shop at collection. Orders go to the shop for approval before printing."],
  ["Do I need a QuickPrint account?","You can place a print order without signing up or entering contact details."],
];

export default async function Home() {
  const store=await storefront();
  const printer=store.printers[0];
  const displayed=printer?store.rules.filter(rule=>{
    const scope=store.rules.find(other=>other.printer_id===printer.id && other.service===rule.service &&
      other.paper===rule.paper && other.ink===rule.ink && other.sides===rule.sides);
    return rule.enabled && (rule.printer_id===printer.id || (!rule.printer_id && !scope)) &&
      printer.services.includes(rule.service) && printer.capabilities.paper?.includes(rule.paper) &&
      printer.capabilities.ink?.includes(rule.ink) && printer.capabilities.sides?.includes(rule.sides);
  }).sort((a,b)=>a.service.localeCompare(b.service)||a.paper.localeCompare(b.paper)||b.ink.localeCompare(a.ink)):[];
  return <><StoreNav/><main>
    <section className="hero shell">
      <div className="hero-copy">
        <span className="eyebrow"><span className="eyebrow-dot"/> YOUR LOCAL PRINT SHOP, ONLINE</span>
        <h1>Print it.<br/><span>Pick it up.</span></h1>
        <p>Send your files from anywhere, choose exactly how to print them, and collect them at the shop.</p>
        <div className="hero-actions"><Button asChild className="hero-cta"><Link href="/print"><CloudUpload size={20}/>Upload &amp; Print<ArrowRight size={19}/></Link></Button><Link className="text-action" href="#how-it-works">See how it works <ArrowUpRight size={16}/></Link></div>
        <div className="hero-format"><Check size={17}/> PDF, JPG &amp; PNG <span/> No account needed</div>
      </div>
      <div className="hero-art">
        <Image src="/print-studio.jpg" width={1200} height={800} alt="Desktop printer producing a violet design on white paper" priority sizes="(max-width: 760px) 100vw, 560px"/>
        <div className="art-caption"><span className="art-icon"><MapPin size={20}/></span><div><strong>Collect at the shop</strong><span>{store.location||"Order online for local pickup"}</span></div></div>
      </div>
    </section>
    <aside className="trust-band"><div className="shell trust-grid">
      <div><LockKeyhole size={20}/><span>Private file uploads</span></div>
      <div><FileText size={20}/><span>Live pricing</span></div>
      <div><WalletCards size={20}/><span>Direct UPI or cash</span></div>
      <div><MapPin size={20}/><span>Local shop collection</span></div>
    </div></aside>
    <section className="shell section" id="how-it-works">
      <div className="section-heading"><span className="kicker">HOW IT WORKS</span><h2>From file to paper in three steps.</h2></div>
      <div className="trio">{steps.map(({icon:Icon,title,description},index)=><article key={title} className="step-card"><div className="step-top"><span className="icon-box"><Icon size={23}/></span><span className="step-number">0{index+1}</span></div><h3>{title}</h3><p>{description}</p></article>)}</div>
    </section>
    <section className="section soft-section" id="services"><div className="shell">
      <div className="section-heading"><span className="kicker">PRINTING SERVICES</span><h2>Documents, copies and photos.</h2></div>
      <div className="trio">{services.map(({icon:Icon,title,description})=><article key={title} className="service-card"><span className="icon-box"><Icon size={23}/></span><h3>{title}</h3><p>{description}</p><Link href="/print" className="text-action">Start an order <ArrowUpRight size={15}/></Link></article>)}</div>
    </div></section>
    <section className="shell section price-section" id="pricing">
      <div className="section-heading"><span className="kicker">PRICING</span><h2>See what your order costs.</h2><p>Prices are per printed page. Your checkout includes copies, any service charges and the order minimum.</p><Button asChild variant="secondary"><Link href="/print">Get a quote <ArrowRight size={17}/></Link></Button></div>
      <div className="price-list"><h3>{printer ? `${printer.name} pricing` : "Printing rates"}</h3>
        {displayed.length ? <ul>{displayed.map(rule=><li key={rule.id}><span><strong>{human(rule.ink)} · {rule.paper}</strong><small>{human(rule.service)} · {human(rule.sides)}</small></span><strong>{money(rule.price)}</strong></li>)}</ul> : <p>Rates will appear once the shop enables a printer and sets its prices.</p>}
        {displayed.length>0 && (store.minimum>0||store.serviceFee>0||store.urgentFee!==null) && <p>{[store.minimum>0&&`Minimum ${money(store.minimum)}`,store.serviceFee>0&&`Service fee ${money(store.serviceFee)}`,store.urgentFee!==null&&`Urgent fee ${money(store.urgentFee)}`].filter(Boolean).join(" · ")}</p>}
      </div>
    </section>
    <section className="section soft-section" id="faq"><div className="shell faq-wrap">
      <div className="section-heading"><span className="kicker">FAQs</span><h2>Good to know.</h2></div>
      <div className="faq-list">{questions.map(([title,answer])=><details key={title}><summary>{title}<ChevronDown size={19}/></summary><p>{answer}</p></details>)}</div>
    </div></section>
    <section className="shell section bottom-section"><div className="bottom-call"><div><h2>Ready to print?</h2><p>Upload your files and get a price for your order.</p></div><Button asChild><Link href="/print">Upload &amp; Print <ArrowRight size={18}/></Link></Button></div></section>
  </main>
  <footer className="store-footer"><div className="shell footer-row"><Brand/><span>Online printing for local collection.</span><Link href="/admin">Admin sign in <ArrowUpRight size={15}/></Link></div></footer></>;
}
