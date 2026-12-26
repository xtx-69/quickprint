import type { Metadata } from "next";
import "@fontsource-variable/plus-jakarta-sans";
import "@fontsource-variable/dm-sans";
import "./globals.css";

export const metadata:Metadata={
  title:{default:"QuickPrint | Online Document Printing",template:"%s | QuickPrint"},
  description:"Upload your documents, choose how to print them, and collect them at your local QuickPrint shop.",
};
export default function RootLayout({children}:Readonly<{children:React.ReactNode}>) {
  return <html lang="en-IN"><body>{children}</body></html>;
}
