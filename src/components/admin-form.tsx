"use client";
import { useActionState, type ReactNode } from "react";
import { adminAction, signIn, type FormState } from "@/app/admin/actions";
import { Button } from "./ui/button";

export function AdminForm({children,action,id,event,label="Save changes",variant="primary",login=false,windowsSetup}:{
  children?:ReactNode;action?:string;id?:string;event?:string;label?:string;
  variant?:"primary"|"secondary"|"danger";login?:boolean;
  windowsSetup?:{backendUrl:string;storageHost:string;printerName:string};
}) {
  const [state,dispatch,pending]=useActionState(login?signIn:adminAction,{} as FormState);
  const downloadWindowsSetup=()=>{
    if(!state.token||!windowsSetup) return;
    const ps=[
      '$ErrorActionPreference = "Stop"',
      'Set-ExecutionPolicy -Scope Process Bypass',
      '$root = Join-Path $env:USERPROFILE "QuickPrint"',
      'New-Item -ItemType Directory -Force $root | Out-Null',
      '$zip = Join-Path $env:TEMP "quickprint-main.zip"',
      '$download = "https://codeload.github.com/xtx-69/quickprint/zip/refs/heads/main"',
      'try { [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12 } catch { try { [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls } catch {} }',
      'try { if (Get-Command Invoke-WebRequest -ErrorAction SilentlyContinue) { Invoke-WebRequest $download -OutFile $zip -UseBasicParsing } else { (New-Object Net.WebClient).DownloadFile($download, $zip) } } catch { & curl.exe -L --fail --retry 3 $download -o $zip }',
      'try { Expand-Archive $zip -DestinationPath $root -Force } catch { Add-Type -AssemblyName System.IO.Compression.FileSystem; [IO.Compression.ZipFile]::ExtractToDirectory($zip, $root) }',
      '$agent = Join-Path $root "quickprint-main\print-agent"',
      `& powershell -ExecutionPolicy Bypass -File (Join-Path $agent "install-windows.ps1") -BackendUrl "${windowsSetup.backendUrl}" -StorageHost "${windowsSetup.storageHost}" -Token "${state.token}" -PrinterName "${windowsSetup.printerName}"`,
      '& "$agent\.venv\Scripts\python.exe" (Join-Path $agent "agent.py") --config (Join-Path $agent "config.json")',
    ].join("\r\n");
    const url=URL.createObjectURL(new Blob([ps],{type:"text/plain"}));
    const link=document.createElement("a"); link.href=url; link.download="QuickPrint-Windows-Setup.ps1"; link.click(); URL.revokeObjectURL(url);
  };
  return <form action={dispatch} className="admin-form">
    {action&&<input type="hidden" name="action" value={action}/>}
    {id&&<input type="hidden" name="id" value={id}/>}
    {event&&<input type="hidden" name="event" value={event}/>}
    {children}
    <Button type="submit" variant={variant} disabled={pending}>{pending?"Saving…":label}</Button>
    {state.error&&<p className="error-text" role="alert">{state.error}</p>}
    {state.message&&<p className="saved-message" role="status">{state.message}</p>}
    {state.token&&<div className="agent-token"><strong>Copy this agent token into your local config. It is shown once.</strong><input readOnly value={state.token} aria-label="Agent token" onFocus={event=>event.target.select()}/>{windowsSetup&&<Button type="button" variant="secondary" onClick={downloadWindowsSetup}>Download Windows setup</Button>}</div>}
  </form>;
}
