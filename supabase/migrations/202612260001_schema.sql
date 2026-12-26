create type public.order_state as enum ('submitted','awaiting_approval','approved','printing','ready_for_collection','completed','rejected','cancelled');
create type public.payment_state as enum ('pending','pending_verification','paid','rejected','cash_pending','cash_received','refunded');
create type public.job_state as enum ('queued','processing','completed','failed');
create table public.shops (
  id uuid primary key default gen_random_uuid(), slug text unique not null, name text not null,
  location text not null default '', cash_enabled boolean not null default false,
  upi_enabled boolean not null default false, upi_vpa text, upi_name text, upi_qr_path text,
  urgent_fee integer check (urgent_fee between 0 and 10000000),
  minimum integer not null default 0 check (minimum between 0 and 10000000),
  service_fee integer not null default 0 check (service_fee between 0 and 10000000),
  created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
  check (not upi_enabled or (upi_vpa is not null and upi_name is not null))
);
create table public.admins (
  id uuid primary key default gen_random_uuid(), user_id uuid not null references auth.users on delete cascade,
  shop_id uuid not null references public.shops, role text not null check (role in ('owner','operator')),
  created_at timestamptz not null default now(), updated_at timestamptz not null default now(), unique (user_id,shop_id)
);
create table public.print_agents (
  id uuid primary key default gen_random_uuid(), shop_id uuid not null references public.shops,
  name text not null, token_hash text not null unique, enabled boolean not null default true,
  last_seen_at timestamptz, created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
  unique (shop_id,id)
);
create table public.printers (
  id uuid primary key default gen_random_uuid(), shop_id uuid not null references public.shops,
  agent_id uuid, name text not null, model text not null, queue_name text not null,
  connection text not null check(connection in ('USB','Network')),
  enabled boolean not null default false, is_default boolean not null default false,
  services text[] not null default '{document}' check(services <@ array['document','photo']::text[]),
  capabilities jsonb not null default '{}', online boolean not null default false, last_seen_at timestamptz,
  created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
  unique (shop_id,id), unique(agent_id,queue_name), foreign key (shop_id,agent_id) references public.print_agents(shop_id,id)
);
create unique index one_default_printer on public.printers(shop_id) where is_default;
create table public.pricing_rules (
  id uuid primary key default gen_random_uuid(), shop_id uuid not null references public.shops, printer_id uuid,
  service text not null check(service in ('document','photo')), paper text not null check(paper in ('A4','A3')),
  ink text not null check(ink in ('mono','colour')), sides text not null check(sides in ('single','double')),
  price integer not null check(price between 0 and 10000000), enabled boolean not null default true,
  created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
  unique nulls not distinct(shop_id,printer_id,service,paper,ink,sides),
  foreign key (shop_id,printer_id) references public.printers(shop_id,id)
);
create table public.checkouts (
  id uuid primary key default gen_random_uuid(), shop_id uuid not null references public.shops,
  reference text not null unique default ('QP-' || upper(substr(replace(gen_random_uuid()::text,'-',''),1,12))),
  expires_at timestamptz not null default now() + interval '90 minutes',
  created_at timestamptz not null default now(), updated_at timestamptz not null default now()
);
create table public.orders (
  id uuid primary key default gen_random_uuid(), shop_id uuid not null references public.shops,
  printer_id uuid not null, checkout_id uuid unique references public.checkouts on delete set null,
  reference text not null unique, status public.order_state not null default 'awaiting_approval',
  options jsonb not null, pricing_snapshot jsonb not null, amount integer not null check(amount >= 0),
  page_count integer not null check(page_count between 1 and 200),
  created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
  foreign key (shop_id,printer_id) references public.printers(shop_id,id)
);
create index orders_shop_created on public.orders(shop_id,created_at desc);
create index orders_shop_status on public.orders(shop_id,status);
create table public.uploads (
  id uuid primary key default gen_random_uuid(), checkout_id uuid not null references public.checkouts on delete cascade,
  kind text not null check(kind in ('document','proof')), path text not null unique, name text not null,
  mime text not null check(mime in ('application/pdf','image/jpeg','image/png')),
  bytes integer not null check(bytes between 1 and 12582912), pages integer check(pages between 1 and 200),
  order_id uuid references public.orders, created_at timestamptz not null default now(), updated_at timestamptz not null default now()
);
create index uploads_checkout on public.uploads(checkout_id);
create table public.order_files (
  id uuid primary key default gen_random_uuid(), order_id uuid not null references public.orders,
  position integer not null, path text not null, name text not null, mime text not null, pages integer not null,
  selected_pages integer[] not null, created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
  unique(order_id,position)
);
create table public.payments (
  id uuid primary key default gen_random_uuid(), order_id uuid not null unique references public.orders,
  method text not null check(method in ('upi','cash')), status public.payment_state not null,
  reference text unique check(reference ~ '^[A-Z0-9]{6,35}$'), proof_path text,
  created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
  check(method = 'upi' or (reference is null and proof_path is null))
);
create table public.payment_transactions (
  id uuid primary key default gen_random_uuid(), payment_id uuid not null references public.payments,
  actor_id uuid references public.admins on delete set null, status public.payment_state not null, note text not null default '',
  created_at timestamptz not null default now(), updated_at timestamptz not null default now()
);
create index payment_transactions_payment on public.payment_transactions(payment_id,created_at desc);
create table public.print_jobs (
  id uuid primary key default gen_random_uuid(), order_id uuid not null references public.orders,
  printer_id uuid not null references public.printers, agent_id uuid references public.print_agents,
  status public.job_state not null default 'queued', attempt integer not null default 1,
  lease_id uuid, lease_until timestamptz, dispatch_started_at timestamptz, cups_id integer check(cups_id > 0),
  retry_safe boolean not null default false, error text,
  created_at timestamptz not null default now(), updated_at timestamptz not null default now(), unique(order_id,attempt)
);
create unique index one_active_print_job on public.print_jobs(order_id) where status in ('queued','processing');
create index printer_jobs on public.print_jobs(printer_id,status,created_at);
create table public.notifications (
  id uuid primary key default gen_random_uuid(), shop_id uuid not null references public.shops,
  order_id uuid references public.orders, message text not null, read_at timestamptz,
  created_at timestamptz not null default now(), updated_at timestamptz not null default now()
);
create table public.audit_logs (
  id uuid primary key default gen_random_uuid(), shop_id uuid not null references public.shops,
  actor_id uuid references public.admins on delete set null, action text not null, entity_id uuid,
  details jsonb not null default '{}', created_at timestamptz not null default now(), updated_at timestamptz not null default now()
);
create index audit_shop_created on public.audit_logs(shop_id,created_at desc);
create table public.rate_limits (key text primary key, hits integer not null, expires_at timestamptz not null);

create function public.touch_updated_at() returns trigger language plpgsql set search_path = '' as $$
begin new.updated_at = now(); return new; end $$;
do $$
declare tab text;
begin
  foreach tab in array array['admins','shops','printers','print_agents','orders','order_files','print_jobs',
    'pricing_rules','payments','payment_transactions','notifications','audit_logs','checkouts','uploads','rate_limits']
  loop
    execute format('alter table public.%I enable row level security',tab);
    execute format('revoke all on public.%I from anon, authenticated',tab);
    execute format('grant all on public.%I to service_role',tab);
    if tab <> 'rate_limits' then
      execute format('create trigger touch_updated_at before update on public.%I for each row execute function public.touch_updated_at()',tab);
    end if;
  end loop;
end $$;
-- The browser has no direct table or object grants. Every read/write goes through a scoped server route.
insert into storage.buckets (id,name,public,file_size_limit,allowed_mime_types) values
 ('print-documents','print-documents',false,12582912,array['application/pdf','image/jpeg','image/png']),
 ('payment-proofs','payment-proofs',false,12582912,array['image/jpeg','image/png']),
 ('shop-assets','shop-assets',false,1048576,array['image/jpeg','image/png']);

insert into public.shops(slug,name) values ('quickprint','QuickPrint');
insert into public.printers(shop_id,name,model,queue_name,connection,is_default)
  select id,'Epson EcoTank L3216','Epson EcoTank L3216','Epson_L3216','USB',true from public.shops where slug='quickprint';
