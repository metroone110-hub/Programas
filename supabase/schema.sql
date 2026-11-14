-- ============================================================================
-- Programas UPGC · CROU Korhogo — Schéma complet Supabase (PostgreSQL + RLS)
-- À exécuter dans Supabase SQL Editor : https://supabase.com/dashboard
-- ============================================================================

create extension if not exists "pgcrypto";

-- Helper Admin
create or replace function public.is_crou_admin()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.profiles
    where id = auth.uid() and role = 'admin'
  );
$$;

-- 1. PROFILES (Profils étudiants, matricule, UFR, restaurant favori, solde, PIN)
create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  matricule text unique,
  display_name text not null default 'Étudiant UPGC',
  email text,
  phone text,
  ufr text,
  campus text default 'Campus UPGC Korhogo',
  university text default 'Université Peleforo Gbon Coulibaly (UPGC)',
  preferred_canteen_id text default 'resto-upgc-1',
  role text not null default 'student' check (role in ('student', 'admin', 'staff')),
  balance integer not null default 0,
  pin_salt text,
  pin_hash text,
  pin_fails integer not null default 0,
  is_blocked boolean not null default false,
  blocked_reason text,
  blocked_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_profiles_matricule on public.profiles (upper(matricule));
create index if not exists idx_profiles_email on public.profiles (lower(email));

alter table public.profiles enable row level security;

drop policy if exists "profiles_select_own_or_admin" on public.profiles;
create policy "profiles_select_own_or_admin"
  on public.profiles for select
  using (auth.uid() = id or public.is_crou_admin());

drop policy if exists "profiles_insert_own" on public.profiles;
create policy "profiles_insert_own"
  on public.profiles for insert
  with check (auth.uid() = id);

drop policy if exists "profiles_update_own_or_admin" on public.profiles;
create policy "profiles_update_own_or_admin"
  on public.profiles for update
  using (auth.uid() = id or public.is_crou_admin())
  with check (auth.uid() = id or public.is_crou_admin());

-- Trigger création automatique de profil après inscription Supabase Auth
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_matricule text;
  v_display_name text;
  v_phone text;
  v_ufr text;
begin
  v_matricule := nullif(upper(trim(coalesce(new.raw_user_meta_data->>'matricule', ''))), '');
  v_display_name := coalesce(
    nullif(trim(new.raw_user_meta_data->>'display_name'), ''),
    nullif(trim(new.raw_user_meta_data->>'full_name'), ''),
    split_part(coalesce(new.email, 'Étudiant'), '@', 1)
  );
  v_phone := nullif(trim(coalesce(new.raw_user_meta_data->>'phone', '')), '');
  v_ufr := nullif(trim(coalesce(new.raw_user_meta_data->>'ufr', '')), '');

  insert into public.profiles (
    id, matricule, display_name, email, phone, ufr, campus, university, role
  )
  values (
    new.id,
    v_matricule,
    v_display_name,
    lower(new.email),
    v_phone,
    v_ufr,
    case when v_ufr is not null then 'UPGC Korhogo - ' || v_ufr else 'Campus UPGC Korhogo' end,
    'Université Peleforo Gbon Coulibaly (UPGC)',
    'student'
  )
  on conflict (id) do update set
    email = excluded.email,
    matricule = coalesce(public.profiles.matricule, excluded.matricule),
    display_name = coalesce(nullif(public.profiles.display_name, ''), excluded.display_name),
    phone = coalesce(public.profiles.phone, excluded.phone),
    ufr = coalesce(public.profiles.ufr, excluded.ufr),
    updated_at = now();

  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute procedure public.handle_new_user();

-- RPC sécurisé : résoudre l'e-mail depuis un matricule pour la connexion par matricule
create or replace function public.resolve_email_by_matricule(p_matricule text)
returns text
language sql
stable
security definer
set search_path = public
as $$
  select email from public.profiles
  where upper(matricule) = upper(trim(p_matricule))
    and is_blocked = false
  limit 1;
$$;

grant execute on function public.resolve_email_by_matricule(text) to anon, authenticated;

-- 2. TICKETS (Tickets repas CROU Korhogo)
create table if not exists public.tickets (
  ticket_number text primary key,
  id text,
  owner_id uuid references auth.users(id) on delete set null,
  student_id text,
  student_name text,
  student_matricule text not null,
  canteen_id text,
  canteen_name text,
  dish_name text not null,
  meal_type text not null default 'dejeuner',
  ticket_date text,
  price integer not null default 200,
  status text not null default 'valid' check (status in ('valid', 'used', 'cancelled')),
  qr_code_data text,
  purchase_time text,
  used_time text,
  transferred_from text,
  transferred_to text,
  transferred_at text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_tickets_owner on public.tickets (owner_id);
create index if not exists idx_tickets_matricule on public.tickets (upper(student_matricule));

alter table public.tickets enable row level security;

drop policy if exists "tickets_select_own_or_admin" on public.tickets;
create policy "tickets_select_own_or_admin"
  on public.tickets for select
  using (auth.uid() = owner_id or public.is_crou_admin());

drop policy if exists "tickets_upsert_own_or_admin" on public.tickets;
create policy "tickets_upsert_own_or_admin"
  on public.tickets for insert
  with check (auth.uid() = owner_id or public.is_crou_admin());

drop policy if exists "tickets_update_own_or_admin" on public.tickets;
create policy "tickets_update_own_or_admin"
  on public.tickets for update
  using (auth.uid() = owner_id or public.is_crou_admin())
  with check (auth.uid() = owner_id or public.is_crou_admin());

-- 3. TRANSACTIONS (Paiements Jeko Wave/OM/MTN/Moov/Djamo & recharges)
create table if not exists public.transactions (
  id text primary key,
  user_id uuid references auth.users(id) on delete set null,
  student_matricule text,
  type text not null default 'ticket_purchase',
  amount integer not null,
  payment_method text not null,
  reference text not null,
  status text not null default 'success',
  metadata jsonb default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create index if not exists idx_transactions_user on public.transactions (user_id);

alter table public.transactions enable row level security;

drop policy if exists "transactions_select_own_or_admin" on public.transactions;
create policy "transactions_select_own_or_admin"
  on public.transactions for select
  using (auth.uid() = user_id or public.is_crou_admin());

drop policy if exists "transactions_insert_own" on public.transactions;
create policy "transactions_insert_own"
  on public.transactions for insert
  with check (auth.uid() = user_id or public.is_crou_admin());

-- 4. TICKET_TRANSFERS (Historique des transferts de tickets entre étudiants)
create table if not exists public.ticket_transfers (
  id uuid primary key default gen_random_uuid(),
  ticket_number text not null,
  from_user_id uuid references auth.users(id) on delete set null,
  from_matricule text not null,
  to_user_id uuid references auth.users(id) on delete set null,
  to_matricule text not null,
  transferred_at timestamptz not null default now()
);

alter table public.ticket_transfers enable row level security;

drop policy if exists "transfers_select_own_or_admin" on public.ticket_transfers;
create policy "transfers_select_own_or_admin"
  on public.ticket_transfers for select
  using (auth.uid() = from_user_id or auth.uid() = to_user_id or public.is_crou_admin());

drop policy if exists "transfers_insert_own" on public.ticket_transfers;
create policy "transfers_insert_own"
  on public.ticket_transfers for insert
  with check (auth.uid() = from_user_id or public.is_crou_admin());

-- 5. FAVORITES (Plats favoris par étudiant)
create table if not exists public.favorites (
  user_id uuid not null references auth.users(id) on delete cascade,
  dish_id text not null,
  created_at timestamptz not null default now(),
  primary key (user_id, dish_id)
);

alter table public.favorites enable row level security;

drop policy if exists "favorites_manage_own" on public.favorites;
create policy "favorites_manage_own"
  on public.favorites for all
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

-- 6. DAILY_LEDGERS (Comptabilité journalière CROU Korhogo)
create table if not exists public.daily_ledgers (
  date text primary key,
  formatted_date text,
  total_tickets_sold integer not null default 0,
  meals_validated integer not null default 0,
  tickets_in_circulation integer not null default 0,
  revenue_collected integer not null default 0,
  served_tickets jsonb not null default '[]'::jsonb,
  closed_at timestamptz,
  updated_at timestamptz not null default now()
);

alter table public.daily_ledgers enable row level security;

drop policy if exists "ledgers_select_authenticated" on public.daily_ledgers;
create policy "ledgers_select_authenticated"
  on public.daily_ledgers for select
  using (auth.role() = 'authenticated');

drop policy if exists "ledgers_admin_write" on public.daily_ledgers;
create policy "ledgers_admin_write"
  on public.daily_ledgers for all
  using (public.is_crou_admin())
  with check (public.is_crou_admin());

-- 7. FRAUD_AUDIT_LOGS (Journal d'audit sécurité & anti-fraude tourniquet)
create table if not exists public.fraud_audit_logs (
  id text primary key,
  user_id uuid references auth.users(id) on delete set null,
  student_matricule text,
  event_type text not null,
  details text,
  metadata jsonb default '{}'::jsonb,
  created_at timestamptz not null default now()
);

alter table public.fraud_audit_logs enable row level security;

drop policy if exists "fraud_insert_authenticated" on public.fraud_audit_logs;
create policy "fraud_insert_authenticated"
  on public.fraud_audit_logs for insert
  with check (auth.uid() = user_id or public.is_crou_admin());

drop policy if exists "fraud_select_admin" on public.fraud_audit_logs;
create policy "fraud_select_admin"
  on public.fraud_audit_logs for select
  using (public.is_crou_admin());
