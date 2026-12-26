create function public.qp_rate(p_key text,p_max integer,p_seconds integer)
returns boolean language sql set search_path = '' as $$
  insert into public.rate_limits(key,hits,expires_at) values(p_key,1,now()+make_interval(secs=>p_seconds))
  on conflict(key) do update set
    hits=case when rate_limits.expires_at <= now() then 1 else least(rate_limits.hits+1,p_max+1) end,
    expires_at=case when rate_limits.expires_at <= now() then excluded.expires_at else rate_limits.expires_at end
  returning hits <= p_max;
$$;

create function public.qp_quote(p_checkout uuid,p_options jsonb,p_files jsonb)
returns jsonb language plpgsql set search_path = '' as $$
declare
  shop public.shops; printer public.printers; rule public.pricing_rules;
  file public.uploads; item jsonb; selected integer[]; page_total integer := 0;
  copies integer := (p_options->>'copies')::integer; rush integer := 0; subtotal integer;
  file_count integer := jsonb_array_length(p_files);
begin
  select s.* into shop from public.shops s join public.checkouts c on c.shop_id=s.id
    where c.id=p_checkout and c.expires_at>now();
  if not found then raise exception 'Your checkout expired. Upload your files again.'; end if;
  select * into printer from public.printers
    where shop_id=shop.id and id=(p_options->>'printerId')::uuid and enabled;
  if not found or not (p_options->>'service'=any(printer.services))
    or not coalesce(printer.capabilities->'paper' ? (p_options->>'paper'),false)
    or not coalesce(printer.capabilities->'ink' ? (p_options->>'ink'),false)
    or not coalesce(printer.capabilities->'sides' ? (p_options->>'sides'),false) then
    raise exception 'These print options are unavailable on the selected printer.';
  end if;
  if file_count not between 1 and 5 or copies not between 1 and 50 then
    raise exception 'Choose 1–5 documents and 1–50 copies.';
  end if;
  if (select count(distinct value->>'id') from jsonb_array_elements(p_files)) <> file_count then
    raise exception 'Each uploaded file can only be selected once.';
  end if;
  for item in select value from jsonb_array_elements(p_files) loop
    select * into file from public.uploads where id=(item->>'id')::uuid and checkout_id=p_checkout
      and kind='document' and pages is not null and order_id is null;
    if not found then raise exception 'A document is missing or has not passed validation.'; end if;
    if p_options->>'service'='photo' and file.mime='application/pdf' then
      raise exception 'Choose JPG or PNG images for photo printing.';
    end if;
    selected := array(select value::integer from jsonb_array_elements_text(item->'pages'));
    if cardinality(selected) < 1 or exists(select 1 from unnest(selected) n where n<1 or n>file.pages)
      or (select count(distinct n) from unnest(selected) n) <> cardinality(selected) then
      raise exception 'A selected page range is invalid.';
    end if;
    page_total := page_total + cardinality(selected);
  end loop;
  if page_total>200 or page_total*copies>1000 then raise exception 'Limit each order to 200 selected pages and 1,000 printed pages.'; end if;
  select * into rule from public.pricing_rules
    where shop_id=shop.id and (printer_id=printer.id or printer_id is null)
      and service=p_options->>'service' and paper=p_options->>'paper'
      and ink=p_options->>'ink' and sides=p_options->>'sides'
    order by (printer_id is not null) desc limit 1;
  if not found or not rule.enabled then raise exception 'Pricing is unavailable for this combination.'; end if;
  if p_options->>'speed'='urgent' then
    if shop.urgent_fee is null then raise exception 'Urgent printing is unavailable.'; end if;
    rush := shop.urgent_fee;
  end if;
  -- Calculate in bigint first and cap the order at the stored integer range.
  if rule.price::bigint*page_total*copies+shop.service_fee+rush > 2147483647 then
    raise exception 'This order exceeds the supported amount.';
  end if;
  subtotal := rule.price::bigint * page_total * copies;
  return jsonb_build_object('ruleId',rule.id,'unitPrice',rule.price,'pages',page_total,
    'printedPages',page_total*copies,'subtotal',subtotal,'urgentFee',rush,'serviceFee',shop.service_fee,
    'minimum',shop.minimum,'total',greatest(shop.minimum,subtotal+shop.service_fee+rush));
end $$;

create function public.qp_submit(p_checkout uuid,p_options jsonb,p_files jsonb,p_total integer,
  p_method text,p_reference text,p_proof uuid)
returns jsonb language plpgsql set search_path = '' as $$
declare
  checkout public.checkouts; shop public.shops; snapshot jsonb; order_row public.orders;
  proof public.uploads; item record; pay public.payments;
begin
  select * into checkout from public.checkouts where id=p_checkout and expires_at>now() for update;
  if not found then raise exception 'Your checkout expired. Upload your files again.'; end if;
  select * into order_row from public.orders where checkout_id=p_checkout;
  if found then
    select * into pay from public.payments where order_id=order_row.id;
    return jsonb_build_object('reference',order_row.reference,'total',order_row.amount,'method',pay.method);
  end if;
  select * into shop from public.shops where id=checkout.shop_id for share;
  perform 1 from public.printers where id=(p_options->>'printerId')::uuid and shop_id=shop.id for share;
  snapshot := public.qp_quote(p_checkout,p_options,p_files);
  if p_total<>(snapshot->>'total')::integer then raise exception 'Pricing changed. Review the updated quote before submitting.'; end if;
  if p_method='upi' then
    if not shop.upi_enabled or p_total=0 or p_reference is null or p_reference !~ '^[A-Z0-9]{6,35}$' then
      raise exception 'Enter a valid UPI transaction reference.';
    end if;
    if p_proof is not null then
      select * into proof from public.uploads where id=p_proof and checkout_id=p_checkout and kind='proof' and pages=1 and order_id is null;
      if not found then raise exception 'The payment screenshot is missing or invalid.'; end if;
    end if;
  elsif p_method<>'cash' or not shop.cash_enabled then
    raise exception 'This payment option is unavailable.';
  end if;
  insert into public.orders(shop_id,printer_id,checkout_id,reference,options,pricing_snapshot,amount,page_count)
    values (shop.id,(p_options->>'printerId')::uuid,p_checkout,checkout.reference,p_options,snapshot,p_total,(snapshot->>'pages')::integer)
    returning * into order_row;
  for item in select * from jsonb_array_elements(p_files) with ordinality loop
    insert into public.order_files(order_id,position,path,name,mime,pages,selected_pages)
      select order_row.id,item.ordinality,path,name,mime,pages,
        array(select n::integer from jsonb_array_elements_text(item.value->'pages') n)
      from public.uploads where id=(item.value->>'id')::uuid;
    update public.uploads set order_id=order_row.id where id=(item.value->>'id')::uuid;
  end loop;
  begin
    insert into public.payments(order_id,method,status,reference,proof_path)
      values(order_row.id,p_method,
        case when p_method='upi' then 'pending_verification'::public.payment_state else 'cash_pending'::public.payment_state end,
        case when p_method='upi' then p_reference end,proof.path) returning * into pay;
  exception when unique_violation then raise exception 'This UPI reference has already been submitted.';
  end;
  update public.uploads set order_id=order_row.id where id=proof.id;
  insert into public.payment_transactions(payment_id,status) values(pay.id,pay.status);
  insert into public.audit_logs(shop_id,action,entity_id) values(shop.id,'order.submitted',order_row.id);
  insert into public.notifications(shop_id,order_id,message) values(shop.id,order_row.id,'New order awaiting approval');
  return jsonb_build_object('reference',order_row.reference,'total',order_row.amount,'method',pay.method);
end $$;
