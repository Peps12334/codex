begin;

create table if not exists public.cdek_accounts (
  user_id uuid primary key references auth.users(id) on delete cascade,
  balance integer not null default 1 check (balance >= 0),
  spent integer not null default 0
);
create table if not exists public.cdek_sessions (
  token_hash text primary key,
  user_id uuid not null references public.cdek_accounts(user_id) on delete cascade,
  expires_at timestamptz not null default (now() + interval '7 days')
);
create index if not exists cdek_sessions_expiry on public.cdek_sessions(expires_at);
create table if not exists public.cdek_reservations (
  id uuid primary key,
  user_id uuid not null references public.cdek_accounts(user_id) on delete cascade,
  status text not null default 'held' check (status in ('held', 'completed', 'released')),
  expires_at timestamptz not null
);
create index if not exists cdek_reservations_owner on public.cdek_reservations(user_id, status, expires_at);
create table if not exists public.cdek_purchases (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.cdek_accounts(user_id) on delete cascade,
  provider_id uuid unique,
  status text not null default 'creating' check (status in ('creating', 'pending', 'succeeded', 'canceled')),
  created_at timestamptz not null default now()
);
create unique index if not exists cdek_active_purchase on public.cdek_purchases(user_id) where status in ('creating','pending');
create index if not exists cdek_purchase_owner on public.cdek_purchases(user_id, created_at desc);
create table if not exists public.cdek_purchase_requests (
  user_id uuid not null references public.cdek_accounts(user_id) on delete cascade,
  request_id uuid not null,
  purchase_id uuid not null references public.cdek_purchases(id) on delete cascade,
  primary key (user_id, request_id)
);
create table if not exists public.cdek_auth_limits (
  key text primary key,
  started_at timestamptz not null,
  attempts integer not null
);

alter table public.cdek_accounts enable row level security;
alter table public.cdek_sessions enable row level security;
alter table public.cdek_reservations enable row level security;
alter table public.cdek_purchases enable row level security;
alter table public.cdek_auth_limits enable row level security;
alter table public.cdek_purchase_requests enable row level security;
revoke all on public.cdek_accounts, public.cdek_sessions, public.cdek_reservations, public.cdek_purchases,
  public.cdek_auth_limits, public.cdek_purchase_requests from public, anon, authenticated;
grant select, insert, update, delete on public.cdek_accounts, public.cdek_sessions, public.cdek_reservations,
  public.cdek_purchases, public.cdek_auth_limits, public.cdek_purchase_requests to service_role;

create or replace function public.cdek_rate(p_key text, p_limit integer, p_seconds integer)
returns boolean language sql set search_path = '' as $$
  insert into public.cdek_auth_limits as limits (key, started_at, attempts)
  values (p_key, clock_timestamp(), 1)
  on conflict (key) do update set
    attempts = case when limits.started_at + make_interval(secs => p_seconds) <= clock_timestamp()
                    then 1 else least(limits.attempts, p_limit) + 1 end,
    started_at = case when limits.started_at + make_interval(secs => p_seconds) <= clock_timestamp()
                     then clock_timestamp() else limits.started_at end
  returning attempts <= p_limit;
$$;

create or replace function public.cdek_ledger(p_user uuid, p_action text, p_id uuid default null)
returns jsonb language plpgsql set search_path = '' as $$
declare
  account public.cdek_accounts%rowtype;
  reservation public.cdek_reservations%rowtype;
  live integer;
  outcome text := 'ok';
  at_time timestamptz;
begin
  if p_action = 'init' then
    insert into public.cdek_accounts (user_id) values (p_user) on conflict do nothing;
  end if;
  select * into account from public.cdek_accounts where user_id = p_user for update;
  if not found then return jsonb_build_object('state', 'unknown'); end if;
  at_time := clock_timestamp();
  if p_action in ('reserve','complete','release') then
    if p_id is null then raise exception 'Reservation ID required'; end if;
    select * into reservation from public.cdek_reservations where id = p_id and user_id = p_user;
    if reservation.status = 'completed' then
      outcome := 'completed';
    elsif reservation.status = 'released' or reservation.expires_at <= at_time then
      outcome := 'expired';
    elsif p_action = 'reserve' then
      select count(*) into live from public.cdek_reservations
        where user_id = p_user and status = 'held' and expires_at > at_time;
      if reservation.id is not null then
        outcome := 'held';
      elsif account.balance <= live then
        outcome := 'insufficient';
      else
        insert into public.cdek_reservations values (p_id, p_user, 'held', at_time + interval '3 minutes')
          on conflict do nothing;
        outcome := case when found then 'held' else 'unknown' end;
      end if;
    elsif reservation.id is null then
      outcome := 'unknown';
    elsif p_action = 'release' then
      update public.cdek_reservations set status = 'released' where id = reservation.id;
      outcome := 'released';
    else
      update public.cdek_reservations set status = 'completed' where id = reservation.id;
      update public.cdek_accounts set balance = balance - 1, spent = spent + 1
        where user_id = p_user returning * into account;
      outcome := 'completed';
    end if;
  end if;
  select count(*) into live from public.cdek_reservations
    where user_id = p_user and status = 'held' and expires_at > at_time;
  return jsonb_build_object('state', outcome, 'balance', account.balance - live,
    'free', account.spent = 0 and live = 0);
end;
$$;

create or replace function public.cdek_purchase(p_user uuid, p_action text, p_id uuid default null,
  p_provider uuid default null, p_status text default null)
returns jsonb language plpgsql set search_path = '' as $$
declare
  purchase public.cdek_purchases%rowtype;
begin
  perform 1 from public.cdek_accounts where user_id = p_user for update;
  if not found then return null; end if;
  if p_action = 'start' then
    select p.* into purchase from public.cdek_purchase_requests r
      join public.cdek_purchases p on p.id = r.purchase_id
      where r.user_id = p_user and r.request_id = p_id;
    if not found then
      select * into purchase from public.cdek_purchases
        where user_id = p_user and status in ('creating','pending');
      if not found then
        insert into public.cdek_purchases (user_id) values (p_user) returning * into purchase;
      end if;
      insert into public.cdek_purchase_requests values (p_user, p_id, purchase.id);
    end if;
  elsif p_action = 'latest' then
    select * into purchase from public.cdek_purchases where user_id = p_user order by created_at desc limit 1;
  else
    select * into purchase from public.cdek_purchases where id = p_id and user_id = p_user;
    if not found then return null; end if;
    if p_action = 'sync' then
      if p_provider is null or (purchase.provider_id is not null and purchase.provider_id <> p_provider) then
        return null;
      end if;
      if purchase.status not in ('succeeded','canceled') then
        update public.cdek_purchases set provider_id = p_provider, status = p_status
          where id = purchase.id returning * into purchase;
        if p_status = 'succeeded' then
          update public.cdek_accounts set balance = balance + 1 where user_id = p_user;
        end if;
      end if;
    end if;
  end if;
  if purchase.id is null then return null; end if;
  return to_jsonb(purchase);
end;
$$;

revoke execute on function public.cdek_rate(text,integer,integer), public.cdek_ledger(uuid,text,uuid),
  public.cdek_purchase(uuid,text,uuid,uuid,text) from public, anon, authenticated;
grant execute on function public.cdek_rate(text,integer,integer), public.cdek_ledger(uuid,text,uuid),
  public.cdek_purchase(uuid,text,uuid,uuid,text) to service_role;

commit;
