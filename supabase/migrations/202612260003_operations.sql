create function public.qp_admin_order(p_admin uuid,p_order uuid,p_action text,p_note text default '')
returns void language plpgsql set search_path = '' as $$
declare actor public.admins; ord public.orders; pay public.payments; job public.print_jobs; next_state public.order_state;
begin
  select * into actor from public.admins where id=p_admin;
  select * into ord from public.orders where id=p_order and shop_id=actor.shop_id for update;
  if not found then raise exception 'Order not found.'; end if;
  select * into pay from public.payments where order_id=p_order for update;
  select * into job from public.print_jobs where order_id=p_order order by attempt desc limit 1 for update;
  if p_action='approve' and ord.status in ('submitted','awaiting_approval') then next_state := 'approved';
  elsif p_action='reject' and ord.status in ('submitted','awaiting_approval') then next_state := 'rejected';
  elsif p_action='cancel' and ord.status in ('submitted','awaiting_approval','approved','printing')
         and (job.id is null or job.status='queued' or (job.status='processing' and job.dispatch_started_at is null)
              or (job.status='failed' and job.retry_safe)) then
    if job.status in ('queued','processing') then
      update public.print_jobs set status='failed',error='Cancelled by administrator',retry_safe=false where id=job.id;
    end if;
    next_state := 'cancelled';
  elsif p_action in ('start','retry') and ord.status='approved'
       and ((p_action='start' and job.id is null) or (p_action='retry' and job.status='failed' and job.retry_safe)) then
    if pay.status not in ('paid','cash_pending','cash_received') then raise exception 'Verify UPI payment before printing.'; end if;
    if not exists(select 1 from public.printers where id=ord.printer_id and enabled and agent_id is not null) then
      raise exception 'Enable the selected printer and assign a print agent first.';
    end if;
    insert into public.print_jobs(order_id,printer_id,attempt) values(p_order,ord.printer_id,coalesce(job.attempt,0)+1);
    next_state := 'approved';
  elsif p_action='reconcile_failed' and ord.status in ('approved','printing') and job.dispatch_started_at is not null
        and (job.status='failed' or (job.status='processing' and job.updated_at < now()-interval '2 minutes'))
        and length(trim(p_note))>=10 then
    update public.print_jobs set status='failed',retry_safe=true,error='Operator confirmed the prior job cannot print' where id=job.id;
    next_state := 'approved';
  elsif p_action='reconcile_completed' and ord.status='printing' and job.dispatch_started_at is not null
        and not job.retry_safe and (job.status='failed' or (job.status='processing' and job.updated_at < now()-interval '2 minutes'))
        and length(trim(p_note))>=10 then
    update public.print_jobs set status='completed',retry_safe=false,error=null where id=job.id;
    next_state := 'ready_for_collection';
  elsif p_action='ready' and ord.status='printing' and job.status='completed' then
    next_state := 'ready_for_collection';
  elsif p_action='completed' and ord.status='ready_for_collection' then
    if pay.status not in ('paid','cash_received') then raise exception 'Record payment before completing this order.'; end if;
    next_state := 'completed';
  else raise exception 'This action is unavailable for the current order or print job.';
  end if;
  update public.orders set status=next_state where id=p_order;
  insert into public.audit_logs(shop_id,actor_id,action,entity_id,details)
    values(actor.shop_id,actor.id,'order.'||p_action,p_order,jsonb_build_object('note',p_note));
end $$;

create function public.qp_admin_payment(p_admin uuid,p_payment uuid,p_action text,p_note text default '')
returns void language plpgsql set search_path = '' as $$
declare actor public.admins; pay public.payments; ord public.orders; next_state public.payment_state;
begin
  select * into actor from public.admins where id=p_admin;
  select o.* into ord from public.orders o join public.payments p on p.order_id=o.id
    where p.id=p_payment and o.shop_id=actor.shop_id for update of o;
  if not found then raise exception 'Payment not found.'; end if;
  select * into pay from public.payments where id=p_payment for update;
  if p_action='paid' and pay.status in ('pending_verification','rejected') and pay.method='upi' then next_state:='paid';
  elsif p_action='rejected' and pay.status='pending_verification' then next_state:='rejected';
  elsif p_action='cash_received' and pay.status='cash_pending' then next_state:='cash_received';
  elsif p_action='refunded' and actor.role='owner' and pay.status in ('paid','cash_received')
      and ord.status in ('completed','rejected','cancelled') and length(trim(p_note))>=5 then next_state:='refunded';
  else raise exception 'This payment transition is unavailable.';
  end if;
  update public.payments set status=next_state where id=p_payment;
  insert into public.payment_transactions(payment_id,actor_id,status,note) values(p_payment,actor.id,next_state,p_note);
  insert into public.audit_logs(shop_id,actor_id,action,entity_id,details)
    values(actor.shop_id,actor.id,'payment.'||p_action,p_payment,jsonb_build_object('note',p_note));
end $$;

create function public.qp_configure(p_admin uuid,p_action text,p_data jsonb)
returns uuid language plpgsql set search_path = '' as $$
declare actor public.admins; printer public.printers; entity uuid; target uuid := nullif(p_data->>'id','')::uuid;
  agent uuid := nullif(p_data->>'agentId','')::uuid;
begin
  select * into actor from public.admins where id=p_admin and role='owner';
  if not found then raise exception 'Owner access is required.'; end if;
  perform 1 from public.shops where id=actor.shop_id for update;
  if p_action='shop' then
    update public.shops set name=p_data->>'name',location=p_data->>'location',
      minimum=(p_data->>'minimum')::integer,service_fee=(p_data->>'serviceFee')::integer,urgent_fee=(p_data->>'urgentFee')::integer
      where id=actor.shop_id returning id into entity;
  elsif p_action='payment_settings' then
    update public.shops set cash_enabled=(p_data->>'cashEnabled')::boolean,upi_enabled=(p_data->>'upiEnabled')::boolean,
      upi_vpa=nullif(p_data->>'upiVpa',''),upi_name=nullif(p_data->>'upiName',''),
      upi_qr_path=coalesce(p_data->>'qrPath',upi_qr_path)
      where id=actor.shop_id returning id into entity;
  elsif p_action='printer' then
    if agent is not null and not exists(select 1 from public.print_agents where id=agent and shop_id=actor.shop_id and enabled) then
      raise exception 'Select an enabled agent from this shop.';
    end if;
    if target is not null then
      select * into printer from public.printers where id=target and shop_id=actor.shop_id for update;
      if not found then raise exception 'Printer not found.'; end if;
      if (agent is distinct from printer.agent_id or p_data->>'queue'<>printer.queue_name)
         and exists(select 1 from public.print_jobs where printer_id=target and status in ('queued','processing')) then
        raise exception 'Wait for active jobs before changing the printer connection.';
      end if;
    end if;
    if (p_data->>'isDefault')::boolean then update public.printers set is_default=false where shop_id=actor.shop_id and is_default; end if;
    insert into public.printers(id,shop_id,agent_id,name,model,queue_name,connection,enabled,is_default,services)
      values(coalesce(target,gen_random_uuid()),actor.shop_id,agent,p_data->>'name',p_data->>'model',p_data->>'queue',
        p_data->>'connection',(p_data->>'enabled')::boolean,(p_data->>'isDefault')::boolean,
        array(select value from jsonb_array_elements_text(p_data->'services')))
    on conflict(id) do update set agent_id=excluded.agent_id,name=excluded.name,model=excluded.model,
      queue_name=excluded.queue_name,connection=excluded.connection,enabled=excluded.enabled,is_default=excluded.is_default,
      services=excluded.services,
      capabilities=case when printers.agent_id is distinct from excluded.agent_id or printers.queue_name<>excluded.queue_name then '{}'::jsonb else printers.capabilities end,
      online=case when printers.agent_id is distinct from excluded.agent_id or printers.queue_name<>excluded.queue_name then false else printers.online end,
      last_seen_at=case when printers.agent_id is distinct from excluded.agent_id or printers.queue_name<>excluded.queue_name then null else printers.last_seen_at end
    returning id into entity;
  elsif p_action='pricing' then
    insert into public.pricing_rules(shop_id,printer_id,service,paper,ink,sides,price,enabled)
      values(actor.shop_id,nullif(p_data->>'printerId','')::uuid,p_data->>'service',p_data->>'paper',p_data->>'ink',
        p_data->>'sides',(p_data->>'price')::integer,(p_data->>'enabled')::boolean)
    on conflict(shop_id,printer_id,service,paper,ink,sides) do update set price=excluded.price,enabled=excluded.enabled
    returning id into entity;
  elsif p_action='agent' then
    insert into public.print_agents(shop_id,name,token_hash) values(actor.shop_id,p_data->>'name',p_data->>'hash') returning id into entity;
  elsif p_action='revoke_agent' then
    update public.print_agents set enabled=false where shop_id=actor.shop_id and id=target returning id into entity;
    if not found then raise exception 'Agent not found.'; end if;
    update public.printers set online=false where agent_id=target;
  else raise exception 'Unknown configuration action.';
  end if;
  insert into public.audit_logs(shop_id,actor_id,action,entity_id) values(actor.shop_id,actor.id,'settings.'||p_action,entity);
  return entity;
end $$;

create function public.qp_report(p_shop uuid,p_from timestamptz,p_to timestamptz)
returns jsonb language sql set search_path = '' as $$
with orders_window as (
  select * from public.orders where shop_id=p_shop and created_at>=p_from and created_at<p_to
), sold as (
  select p.method,o.amount from orders_window o join public.payments p on p.order_id=o.id
  where p.status in ('paid','cash_received')
), status_counts as (
  select status,count(*) as count from orders_window group by status
), daily as (
  select to_char(created_at at time zone 'Asia/Kolkata','YYYY-MM-DD') as day,count(*) as count
  from orders_window group by 1 order by 1
)
select jsonb_build_object(
  'total',(select count(*) from orders_window),
  'states',coalesce((select jsonb_object_agg(status,count) from status_counts),'{}'::jsonb),
  'daily',coalesce((select jsonb_agg(to_jsonb(daily) order by day) from daily),'[]'::jsonb),
  'revenue',coalesce((select sum(amount) from sold),0),
  'upi',coalesce((select sum(amount) from sold where method='upi'),0),
  'cash',coalesce((select sum(amount) from sold where method='cash'),0),
  'connected',(select count(*) from public.printers p join public.print_agents a on a.id=p.agent_id
    where p.shop_id=p_shop and p.enabled and a.enabled and p.online and p.last_seen_at>now()-interval '60 seconds'),
  'failed',(select count(*) from public.print_jobs j join orders_window o on o.id=j.order_id where j.status='failed' and j.error is distinct from 'Cancelled by administrator')
);
$$;
