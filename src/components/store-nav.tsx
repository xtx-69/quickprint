import Link from "next/link";
import { ArrowRight, Menu } from "lucide-react";
import { Brand } from "./brand";
import { Button } from "./ui/button";
export function StoreNav({checkout=false}:{checkout?:boolean}) {
  return <header className="store-header"><div className="shell nav-row"><Brand/>
    <nav aria-label="Main navigation" className="links"><Link href="/#how-it-works">How it works</Link><Link href="/#services">Services</Link><Link href="/#pricing">Pricing</Link><Link href="/#faq">FAQs</Link></nav>
    <details className="mobile-nav">
      <summary aria-label="Open menu"><Menu size={21}/></summary>
      <nav aria-label="Mobile navigation"><Link href="/#how-it-works">How it works</Link><Link href="/#services">Services</Link><Link href="/#pricing">Pricing</Link><Link href="/#faq">FAQs</Link></nav>
    </details>
    <Button asChild variant={checkout?"secondary":"primary"}><Link href={checkout?"/":"/print"}>{checkout?"Back to home":"Upload & Print"}{!checkout&&<ArrowRight size={16}/>}</Link></Button>
  </div></header>;
}
