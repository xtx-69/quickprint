create function public.qp_approve_and_print(p_admin uuid,p_order uuid,p_note text default '')
returns void language plpgsql set search_path = '' as $$
begin
  -- Both transitions share the order lock and roll back if the print cannot be queued.
  perform public.qp_admin_order(p_admin,p_order,'approve',p_note);
  if not exists(select 1 from public.payments where order_id=p_order) then
    raise exception 'Add a payment method before printing.';
  end if;
  perform public.qp_admin_order(p_admin,p_order,'start',p_note);
end $$;

revoke execute on function public.qp_approve_and_print(uuid,uuid,text) from public,anon,authenticated;
grant execute on function public.qp_approve_and_print(uuid,uuid,text) to service_role;
