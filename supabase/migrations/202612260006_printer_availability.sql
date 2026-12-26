alter table public.printers
  add column connection_state text check (connection_state in
    ('ready','busy','paper_jam','out_of_paper','cover_open','usb_disconnected','paused','communication_error','needs_attention','unavailable'));
alter table public.print_agents
  add column discovered_usb jsonb not null default '[]' check (jsonb_typeof(discovered_usb)='array');

create function public.qp_auto_quote(p_checkout uuid,p_options jsonb,p_files jsonb)
returns jsonb language plpgsql set search_path = '' as $$
declare checkout_shop uuid; selected public.printers; quote jsonb;
begin
  select c.shop_id into checkout_shop from public.checkouts c where c.id=p_checkout and c.expires_at>now();
  if not found then raise exception 'Your checkout expired. Upload your files again.'; end if;
  select p.* into selected
  from public.printers p
  join public.print_agents a on a.id=p.agent_id
  join lateral (
    select r.enabled from public.pricing_rules r
    where r.shop_id=p.shop_id and (r.printer_id=p.id or r.printer_id is null)
      and r.service=p_options->>'service' and r.paper=p_options->>'paper'
      and r.ink=p_options->>'ink' and r.sides=p_options->>'sides'
    order by (r.printer_id is not null) desc limit 1
  ) price on price.enabled
  where p.shop_id=checkout_shop and p.enabled and p.online and a.enabled
    and p.last_seen_at>now()-interval '60 seconds' and a.last_seen_at>now()-interval '60 seconds'
    and p_options->>'service'=any(p.services)
    and p.capabilities->'paper' ? (p_options->>'paper')
    and p.capabilities->'ink' ? (p_options->>'ink')
    and p.capabilities->'sides' ? (p_options->>'sides')
  order by p.is_default desc, (p.connection_state='busy') asc nulls last, p.name, p.id
  limit 1;
  if not found then
    raise exception 'No connected printer matches these settings. Change the settings, check again, or choose a printer manually.';
  end if;
  quote := public.qp_quote(p_checkout,p_options||jsonb_build_object('printerId',selected.id),p_files);
  return jsonb_build_object('printerId',selected.id,'printerName',selected.name,'quote',quote);
end $$;

create function public.qp_use_detected_printer(p_admin uuid,p_agent uuid,p_queue text)
returns uuid language plpgsql set search_path = '' as $$
declare actor public.admins; detected jsonb; printer public.printers;
begin
  select * into actor from public.admins where id=p_admin and role='owner';
  if not found then raise exception 'Owner access is required.'; end if;
  perform 1 from public.shops where id=actor.shop_id for update;
  select device into detected
  from public.print_agents a cross join lateral jsonb_array_elements(a.discovered_usb) device
  where a.id=p_agent and a.shop_id=actor.shop_id and a.enabled
    and a.last_seen_at>now()-interval '60 seconds' and device->>'queue'=p_queue;
  if not found then raise exception 'This USB printer is no longer detected by the Mac. Check its connection and try again.'; end if;
  select p.* into printer from public.printers p
    where p.shop_id=actor.shop_id and p.queue_name=p_queue and (p.agent_id=p_agent or p.agent_id is null)
    order by (p.agent_id is not null) desc, p.is_default desc, p.id limit 1;
  return public.qp_configure(p_admin,'printer',jsonb_build_object(
    'id',printer.id,'agentId',p_agent,'queue',p_queue,'name',coalesce(printer.name,detected->>'model'),
    'model',coalesce(printer.model,detected->>'model'),'connection','USB','enabled',true,'isDefault',true,
    'services',coalesce(printer.services,array['document']::text[])
  ));
end $$;

revoke execute on function public.qp_auto_quote(uuid,jsonb,jsonb),public.qp_use_detected_printer(uuid,uuid,text)
  from public,anon,authenticated;
grant execute on function public.qp_auto_quote(uuid,jsonb,jsonb),public.qp_use_detected_printer(uuid,uuid,text)
  to service_role;
