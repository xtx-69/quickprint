import Link from "next/link";
import { Printer } from "lucide-react";
export function Brand() {
  return <Link href="/" className="brand" aria-label="QuickPrint home"><span className="brand-mark"><Printer size={20} strokeWidth={2.1}/></span><span>Quick<span>Print</span></span></Link>;
}
