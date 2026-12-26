import { StoreNav } from "@/components/store-nav";
import { Checkout } from "@/components/checkout";
import { storefront } from "@/lib/server";
export const metadata={title:"Upload & Print"};
export const dynamic="force-dynamic";
export default async function PrintPage() {
  return <><StoreNav checkout/><Checkout store={await storefront()}/></>;
}
