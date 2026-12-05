-- 15 YONETICI IRSALIYE GIRISI (fotografla, siparissiz). Supabase SQL Editor'de bir kez calistirin. Tekrar calistirmak guvenlidir.
-- Yonetici irsaliyenin fotografini cekip sevkiyati kendisi girer; kayit direkt "Teslim Alindi" olur ve emanet stoktan duser.
-- Irsaliye belgesi (fotograf/PDF) sevkiyatla birlikte saklanir. Gemini anahtari Emanet Takip ile ortaktir (et_config).

alter table public.shipments add column if not exists ship_date date;          -- irsaliyedeki sevk tarihi
alter table public.shipments add column if not exists entry_source text;       -- 'irsaliye' = yonetici girdi
alter table public.shipments add column if not exists has_photo boolean not null default false;

create table if not exists public.shipment_photos (
  shipment_id bigint primary key references public.shipments(id) on delete cascade,
  data        text not null,
  created_at  timestamptz not null default now(),
  created_by  text);
alter table public.shipment_photos enable row level security;
do $$ begin execute 'revoke all on table public.shipment_photos from anon, authenticated';
exception when undefined_object then null; end $$;

create table if not exists public.et_config (k text primary key, v text not null);
alter table public.et_config enable row level security;
do $$ begin execute 'revoke all on table public.et_config from anon, authenticated';
exception when undefined_object then null; end $$;

-- Belgeyi kaydet/sil (yonetici). Bos veri = sil.
create or replace function public._portal_set_photo(p_id bigint, p_data text, p_user text)
returns void
language plpgsql security definer set search_path = public
as $$
begin
  if coalesce(p_data, '') = '' then
    delete from shipment_photos where shipment_id = p_id;
    update shipments set has_photo = false where id = p_id;
    return;
  end if;
  if p_data !~ '^data:(image/(jpeg|png|webp)|application/pdf);base64,' then raise exception 'Belge biçimi tanınmadı'; end if;
  if length(p_data) > 3000000 then raise exception 'Belge çok büyük (en fazla 2 MB)'; end if;
  insert into shipment_photos (shipment_id, data, created_by) values (p_id, p_data, p_user)
  on conflict (shipment_id) do update set data = excluded.data, created_at = now(), created_by = excluded.created_by;
  update shipments set has_photo = true where id = p_id;
end $$;

-- Yonetici irsaliye girisi: siparissiz, imzasiz; direkt teslim alindi ve emanetten duser.
create or replace function public.portal_admin_irsaliye(
  p_user text, p_pass text, p_irsaliye text, p_ship_date date, p_prepared_by text,
  p_received_by text, p_note text, p_items jsonb, p_photo text default null)
returns bigint
language plpgsql security definer set search_path = public, extensions
as $$
#variable_conflict use_variable
declare v_sup text; v_id bigint; v_at timestamptz; r record;
begin
  perform _portal_require(p_user, p_pass, true);
  if coalesce(trim(p_irsaliye), '') = '' then raise exception 'İrsaliye numarası zorunlu'; end if;
  if coalesce(trim(p_received_by), '') = '' then raise exception 'Teslim alan kişiyi seçin veya yazın'; end if;
  if p_ship_date is not null and (p_ship_date > (now() at time zone 'Europe/Istanbul')::date + 1 or p_ship_date < date '2000-01-01') then
    raise exception 'Sevk tarihi geçersiz';
  end if;
  v_sup := _portal_check_items(p_items, p_user, 'admin');
  perform _portal_check_irsaliye(v_sup, p_irsaliye, null);
  -- kayit tarihi irsaliyedeki sevk tarihi olur (raporlar bu tarihe gore)
  v_at := case when p_ship_date is null or p_ship_date = (now() at time zone 'Europe/Istanbul')::date then now()
               else (p_ship_date + time '12:00') at time zone 'Europe/Istanbul' end;

  insert into shipments (irsaliye_no, supplier, status, prepared_by, received_by, approve_note,
                         created_at, approved_at, approved_by, ship_date, entry_source)
  values (trim(p_irsaliye), v_sup, 'Teslim Alındı (Onaylı)', nullif(trim(p_prepared_by), ''), trim(p_received_by),
          nullif(trim(p_note), ''), v_at, now(), p_user, p_ship_date, 'irsaliye')
  returning id into v_id;

  insert into shipment_items (shipment_id, product_id, product_name, code, unit, qty, received_qty)
    select v_id, p.id, p.name, p.code, p.unit, x.qty, x.qty
    from rows from (jsonb_to_recordset(p_items) as (product_id bigint, qty numeric)) with ordinality as x(product_id, qty, ord)
    join products p on p.id = x.product_id
    order by x.ord;
  perform _portal_item_flags(v_id, p_items);

  for r in select * from shipment_items where shipment_id = v_id order by id loop
    perform _portal_move(r.product_id, 'Sevkiyat Teslimi', -r.received_qty, v_id, null,
      'İrsaliye ' || trim(p_irsaliye) || ' (irsaliye girişi)', p_user);
  end loop;

  if coalesce(p_photo, '') <> '' then perform _portal_set_photo(v_id, p_photo, p_user); end if;
  return v_id;
end $$;

-- Sevkiyata belge ekle/degistir/sil (yonetici, her sevkiyat icin)
create or replace function public.portal_shipment_photo_set(p_user text, p_pass text, p_id bigint, p_data text)
returns void
language plpgsql security definer set search_path = public, extensions
as $$
begin
  perform _portal_require(p_user, p_pass, true);
  if not exists (select 1 from shipments where id = p_id) then raise exception 'Sevkiyat bulunamadı'; end if;
  perform _portal_set_photo(p_id, p_data, p_user);
end $$;

-- Belgeyi getir: yonetici hepsini, firma yalniz kendi sevkiyatinin belgesini gorur
create or replace function public.portal_shipment_photo(p_user text, p_pass text, p_id bigint)
returns text
language plpgsql security definer set search_path = public, extensions
as $$
#variable_conflict use_variable
declare v_role text;
begin
  v_role := _portal_require(p_user, p_pass);
  return (select ph.data from shipment_photos ph join shipments s on s.id = ph.shipment_id
          where ph.shipment_id = p_id and (v_role = 'admin' or s.supplier = p_user));
end $$;

-- Gemini anahtari (Emanet Takip ile ortak)
create or replace function public.portal_ai_key(p_user text, p_pass text)
returns text
language plpgsql security definer set search_path = public, extensions
as $$
begin
  perform _portal_require(p_user, p_pass, true);
  return (select v from et_config where k = 'gemini_key');
end $$;

create or replace function public.portal_set_ai_key(p_user text, p_pass text, p_key text)
returns void
language plpgsql security definer set search_path = public, extensions
as $$
begin
  perform _portal_require(p_user, p_pass, true);
  if coalesce(trim(p_key), '') = '' then delete from et_config where k = 'gemini_key';
  else insert into et_config (k, v) values ('gemini_key', trim(p_key)) on conflict (k) do update set v = excluded.v; end if;
end $$;

-- Teslim onayi geri alininca irsaliye girisi de normal "onay bekleyen" sevkiyata doner; silinince belge de silinir (cascade).

-- Bildirimler kuruluysa (06-07): yoneticinin girdigi irsaliye icin firmaya "teslim alindi" bildirimi gider,
-- diger yoneticilere "onayinizi bekliyor" gitmez.
do $do$
begin
  if not exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
                 where n.nspname = 'public' and p.proname = '_portal_push') then return; end if;
  execute $f$
create or replace function public._portal_push_event()
returns trigger
language plpgsql security definer set search_path = public, extensions
as $$
declare
  v_actor text := nullif(current_setting('portal.user', true), '');
  v_admins text[]; v_n int; v_l numeric; s shipments; o orders;
begin
  if current_setting('portal.bulk', true) = '1' then return null; end if;
  select array_agg(name) into v_admins from portal_users where role = 'admin' and active and name is distinct from v_actor;

  if tg_table_name = 'shipments' then
    select * into s from shipments where id = new.id;
    if not found then return null; end if;
    if tg_op = 'INSERT' and s.status <> 'Bekliyor' then
      if s.approved_at < now() - interval '10 minutes' then return null; end if;
      select count(*), coalesce(sum(coalesce(received_qty, qty)), 0) into v_n, v_l from shipment_items where shipment_id = s.id;
      perform _portal_push(array[s.supplier], '✅ Sevkiyat teslim alındı',
        'İrsaliye #' || s.irsaliye_no || ' • ' || _portal_num(v_l) || ' L Yıldız Kumlama Boya tarafından teslim alındı',
        'onay-' || s.id);
      return null;
    end if;
    if s.created_at < now() - interval '10 minutes' and tg_op = 'INSERT' then return null; end if;
    if tg_op = 'INSERT' then
      select count(*), coalesce(sum(qty), 0) into v_n, v_l from shipment_items where shipment_id = s.id;
      perform _portal_push(v_admins, '📦 Yeni sevkiyat: ' || s.supplier,
        'İrsaliye #' || s.irsaliye_no || ' • ' || v_n || ' kalem, ' || _portal_num(v_l) || ' L • Onayınızı bekliyor',
        'sevk-' || s.id);
    elsif old.status = 'Bekliyor' and s.status <> 'Bekliyor' then
      select count(*), coalesce(sum(coalesce(received_qty, qty)), 0) into v_n, v_l from shipment_items where shipment_id = s.id;
      perform _portal_push(array[s.supplier], '✅ Sevkiyat teslim alındı',
        'İrsaliye #' || s.irsaliye_no || ' • ' || _portal_num(v_l) || ' L Yıldız Kumlama Boya tarafından teslim alındı',
        'onay-' || s.id);
    end if;
  elsif tg_table_name = 'orders' then
    select * into o from orders where id = new.id;
    if not found or o.cancelled then return null; end if;
    select count(*), coalesce(sum(qty), 0) into v_n, v_l from order_items where order_id = o.id;
    perform _portal_push(array[o.bayi], '🧾 Yeni sipariş: Yıldız Kumlama Boya',
      v_n || ' kalem, ' || _portal_num(v_l) || ' L'
        || coalesce(' • Termin: ' || to_char(o.due_date, 'DD.MM.YYYY'), '')
        || coalesce(' • ' || nullif(trim(o.note), ''), ''),
      'siparis-' || o.id);
  end if;
  return null;
end $$;
$f$;
end $do$;

do $$
declare f record;
begin
  for f in select p.oid::regprocedure as sig, p.proname from pg_proc p join pg_namespace n on n.oid = p.pronamespace
           where n.nspname = 'public' and p.proname in ('_portal_set_photo', 'portal_admin_irsaliye', 'portal_shipment_photo_set',
                                                       'portal_shipment_photo', 'portal_ai_key', 'portal_set_ai_key')
  loop
    execute format('revoke all on function %s from public', f.sig);
    begin
      execute format('revoke all on function %s from anon, authenticated', f.sig);
      if f.proname not like '\_%' then
        execute format('grant execute on function %s to anon, authenticated', f.sig);
      end if;
    exception when undefined_object then null;
    end;
  end loop;
end $$;

notify pgrst, 'reload schema';
