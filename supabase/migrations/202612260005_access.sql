do $$
declare tab text;
begin
  foreach tab in array array['admins','shops','printers','print_agents','orders','order_files','print_jobs',
    'pricing_rules','payments','payment_transactions','notifications','audit_logs','checkouts','uploads','rate_limits']
  loop
    execute format('create policy quickprint_server_only on public.%I as restrictive for all to anon, authenticated using (false) with check (false)',tab);
  end loop;
end $$;

-- Keep these buckets private even if the project has a broad Storage policy for a different app.
create policy quickprint_private_assets on storage.objects as restrictive for all to anon, authenticated
  using (bucket_id not in ('print-documents','payment-proofs','shop-assets'))
  with check (bucket_id not in ('print-documents','payment-proofs','shop-assets'));

create index checkouts_expiration on public.checkouts(expires_at);
create index rate_limits_expiration on public.rate_limits(expires_at);

create function public.qp_register_upload(p_checkout uuid,p_id uuid,p_kind text,p_path text,p_name text,p_mime text,p_bytes integer)
returns void language plpgsql set search_path = '' as $$
begin
  perform 1 from public.checkouts where id=p_checkout and expires_at>now() for update;
  if not found then raise exception 'Your checkout expired. Upload your files again.'; end if;
  if exists (select 1 from public.orders where checkout_id=p_checkout) then
    raise exception 'This checkout already has a submitted order.';
  end if;
  if (select count(*) from public.uploads where checkout_id=p_checkout and kind=p_kind) >=
      (case when p_kind='proof' then 4 else 12 end) then
    raise exception 'The upload limit for this checkout was reached. Start a new checkout if needed.';
  end if;
  insert into public.uploads(id,checkout_id,kind,path,name,mime,bytes)
    values (p_id,p_checkout,p_kind,p_path,p_name,p_mime,p_bytes);
end $$;
revoke execute on function public.qp_register_upload(uuid,uuid,text,text,text,text,integer) from public,anon,authenticated;
grant execute on function public.qp_register_upload(uuid,uuid,text,text,text,text,integer) to service_role;
