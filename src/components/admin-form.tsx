"use client";
import { useActionState, type ReactNode } from "react";
import { adminAction, signIn, type FormState } from "@/app/admin/actions";
import { Button } from "./ui/button";

export function AdminForm({children,action,id,event,label="Save changes",variant="primary",login=false}:{
  children?:ReactNode;action?:string;id?:string;event?:string;label?:string;
  variant?:"primary"|"secondary"|"danger";login?:boolean;
}) {
  const [state,dispatch,pending]=useActionState(login?signIn:adminAction,{} as FormState);
  return <form action={dispatch} className="admin-form">
    {action&&<input type="hidden" name="action" value={action}/>}
    {id&&<input type="hidden" name="id" value={id}/>}
    {event&&<input type="hidden" name="event" value={event}/>}
    {children}
    <Button type="submit" variant={variant} disabled={pending}>{pending?"Saving…":label}</Button>
    {state.error&&<p className="error-text" role="alert">{state.error}</p>}
    {state.message&&<p className="saved-message" role="status">{state.message}</p>}
    {state.token&&<div className="agent-token"><strong>Copy this agent token into your local config. It is shown once.</strong><input readOnly value={state.token} aria-label="Agent token" onFocus={event=>event.target.select()}/></div>}
  </form>;
}
