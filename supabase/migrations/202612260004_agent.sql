create function public.qp_agent_claim(p_agent uuid)
returns jsonb language plpgsql set search_path = '' as $$
declare job public.print_jobs; ord public.orders;
begin
  select j.* into job
    from public.print_jobs j join public.printers p on p.id=j.printer_id
      join public.orders o on o.id=j.order_id join public.print_agents a on a.id=p.agent_id
    where a.id=p_agent and a.enabled and p.enabled and p.online and p.last_seen_at>now()-interval '60 seconds'
      and o.status='approved' and j.dispatch_started_at is null
      and (j.status='queued' or (j.status='processing' and j.lease_until<now()))
      and not exists(select 1 from public.print_jobs active
        where active.printer_id=p.id and active.id<>j.id and active.status='processing'
          and (active.dispatch_started_at is not null or active.lease_until>=now()))
    order by (o.options->>'speed'='urgent') desc,j.created_at
    for update of j skip locked limit 1;
  if not found then return null; end if;
  -- Serialize claims competing for the same device, including concurrent token holders.
  if not pg_try_advisory_xact_lock(hashtextextended(job.printer_id::text,0)) then return null; end if;
  if exists(select 1 from public.print_jobs where printer_id=job.printer_id and id<>job.id and status='processing'
    and (dispatch_started_at is not null or lease_until>=now())) then return null; end if;
  update public.print_jobs set status='processing',agent_id=p_agent,lease_id=gen_random_uuid(),
    lease_until=now()+interval '5 minutes' where id=job.id returning * into job;
  select * into ord from public.orders where id=job.order_id;
  return jsonb_build_object('id',job.id,'lease',job.lease_id,'options',ord.options,
    'queue',(select queue_name from public.printers where id=job.printer_id),
    'files',(select jsonb_agg(jsonb_build_object('path',path,'mime',mime,'pages',selected_pages) order by position)
      from public.order_files where order_id=ord.id));
end $$;

create function public.qp_agent_event(p_agent uuid,p_job uuid,p_lease uuid,p_event text,p_cups integer,p_error text)
returns void language plpgsql set search_path = '' as $$
declare job public.print_jobs; ord public.orders; next_state public.job_state;
begin
  select o.* into ord from public.orders o join public.print_jobs j on j.order_id=o.id where j.id=p_job for update of o;
  select * into job from public.print_jobs where id=p_job and agent_id=p_agent and lease_id=p_lease for update;
  if not found or not exists(select 1 from public.print_agents where id=p_agent and enabled) then raise exception 'Job lease is no longer valid.'; end if;
  if (p_event='complete' and job.status='completed') or (p_event='fail' and job.status='failed') then return; end if;
  if job.status<>'processing' then raise exception 'Job is no longer processing.'; end if;
  if p_event='dispatch' and job.dispatch_started_at is null and job.lease_until>now() and ord.status='approved'
     and exists(select 1 from public.printers where id=job.printer_id and agent_id=p_agent and enabled and online
       and last_seen_at>now()-interval '60 seconds') then
    update public.print_jobs set dispatch_started_at=now() where id=p_job;
    update public.orders set status='printing' where id=ord.id;
    return;
  elsif p_event='spooled' and job.dispatch_started_at is not null and p_cups>0 and (job.cups_id is null or job.cups_id=p_cups) then
    update public.print_jobs set cups_id=p_cups where id=p_job;
    return;
  elsif p_event='observe' and job.dispatch_started_at is not null and job.cups_id=p_cups then
    update public.print_jobs set error=nullif(left(p_error,400),'') where id=p_job;
    return;
  elsif p_event='complete' and job.dispatch_started_at is not null and job.cups_id=p_cups then
    next_state := 'completed';
  elsif p_event='fail' and (job.dispatch_started_at is not null or job.lease_until>now()) then
    next_state := 'failed';
    if job.dispatch_started_at is null then update public.orders set status='approved' where id=ord.id; end if;
  else raise exception 'This job event is unavailable.';
  end if;
  update public.print_jobs set status=next_state,retry_safe=(next_state='failed' and dispatch_started_at is null),
    error=case when next_state='failed' then left(p_error,400) end where id=p_job;
  insert into public.audit_logs(shop_id,action,entity_id,details)
    values(ord.shop_id,'print.'||next_state::text,p_job,jsonb_build_object('cupsId',p_cups));
  if next_state='failed' then
    insert into public.notifications(shop_id,order_id,message) values(ord.shop_id,ord.id,'A print job needs attention');
  end if;
end $$;

do $$
declare signature regprocedure;
begin
  for signature in select oid::regprocedure from pg_proc where pronamespace='public'::regnamespace and proname like 'qp\_%' escape '\'
  loop
    execute format('revoke execute on function %s from public, anon, authenticated',signature);
    execute format('grant execute on function %s to service_role',signature);
  end loop;
end $$;
revoke execute on function public.touch_updated_at() from public, anon, authenticated;
