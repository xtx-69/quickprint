import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";
export function cn(...inputs: ClassValue[]) { return twMerge(clsx(inputs)); }
export const money = (paise: number) => new Intl.NumberFormat("en-IN", {
  style: "currency", currency: "INR", minimumFractionDigits: paise % 100 ? 2 : 0,
}).format(paise / 100);
export const human = (value: string) => ({
  upi:"UPI", cash:"Cash at Shop", mono:"Black & white", colour:"Colour",
  single:"Single-sided", double:"Double-sided", pending_verification:"Pending Verification",
  cash_pending:"Cash Pending", cash_received:"Cash Received", ready_for_collection:"Ready for Collection",
  awaiting_approval:"Awaiting Approval",
}[value] ?? value.replaceAll("_", " ").replace(/^./, char => char.toUpperCase()));
