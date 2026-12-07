-- Payment statement matching V1. Additive only; existing manual review RPC remains intact.
create table public.gcash_statement_wallets_v1(
 account_id uuid primary key references public.cash_accounts(id),
 wallet_number text not null unique check(wallet_number ~ '^09[0-9]{9}$'),
 configured_by uuid not null, configured_at timestamptz not null default now()
);
create table public.gcash_statement_imports_v1(
 id uuid primary key default gen_random_uuid(), account_id uuid not null references public.cash_accounts(id),
 source_type text not null check(source_type in ('pdf','paste')), imported_by uuid not null,
 imported_at timestamptz not null default now(), first_at timestamp, last_at timestamp,
 parsed_count integer not null, invalid_count integer not null, inserted_count integer not null default 0
);
create table public.gcash_statement_transactions_v1(
 account_id uuid not null references public.cash_accounts(id), reference_number text not null check(reference_number ~ '^[0-9]{13}$'),
 transaction_at timestamp not null, amount numeric(16,2) not null check(amount>0), incoming boolean not null,
 import_id uuid not null references public.gcash_statement_imports_v1(id),
 primary key(account_id,reference_number)
);
create index gcash_statement_ref_v1 on public.gcash_statement_transactions_v1(reference_number);
create table public.gcash_statement_confirmations_v1(
 payment_id uuid primary key references public.payments(id), account_id uuid not null, reference_number text not null,
 confirmed_by uuid not null, confirmed_at timestamptz not null default now(),
 unique(account_id,reference_number), foreign key(account_id,reference_number) references public.gcash_statement_transactions_v1(account_id,reference_number)
);
alter table public.gcash_statement_wallets_v1 enable row level security;
alter table public.gcash_statement_imports_v1 enable row level security;
alter table public.gcash_statement_transactions_v1 enable row level security;
alter table public.gcash_statement_confirmations_v1 enable row level security;
revoke all on public.gcash_statement_wallets_v1,public.gcash_statement_imports_v1,public.gcash_statement_transactions_v1,public.gcash_statement_confirmations_v1 from public,anon,authenticated;

create function public.statement_account_allowed_v1(p_account uuid) returns boolean language sql stable security definer set search_path=public,pg_temp as $$
 select auth.uid() is not null and public.has_daily_ops_permission_v14('confirm_payments') and exists(
 select 1 from public.cash_accounts a where a.id=p_account and a.active and a.account_type='gcash'
 and (a.verifier_user_id is null or a.verifier_user_id=auth.uid() or public.current_app_role() in ('owner','admin')))
$$;
create function public.statement_setup_wallet_v1(p_account uuid,p_wallet text) returns void language plpgsql security definer set search_path=public,pg_temp as $$
begin
 if auth.uid() is null or public.current_app_role() not in ('owner','admin') or not public.statement_account_allowed_v1(p_account) then raise exception 'Management permission required'; end if;
 if p_wallet !~ '^09[0-9]{9}$' then raise exception 'Enter the actual 11-digit receiving wallet number'; end if;
 insert into public.gcash_statement_wallets_v1(account_id,wallet_number,configured_by) values(p_account,p_wallet,auth.uid())
 on conflict(account_id) do update set wallet_number=excluded.wallet_number,configured_by=auth.uid(),configured_at=now()
 where not exists(select 1 from public.gcash_statement_imports_v1 i where i.account_id=p_account);
 if not found then raise exception 'Wallet already has statement history; ask management to review before changing it'; end if;
end $$;

-- Parse a complete, chronological text statement. Preserve leading zeroes and use exact decimal arithmetic.
create function public.statement_parse_v1(p_text text,p_wallet text)
returns table(reference_number text,transaction_at timestamp,amount numeric,incoming boolean,issue text,wallet_evidence boolean)
language plpgsql immutable set search_path=public,pg_temp as $$
declare clean text; parts text[]; first_balance text[]; tail text[]; stamp text; body text; desc_text text; transfer text[];
 previous numeric; current_balance numeric; delta numeric; known boolean; idx integer; last_at timestamp;
begin
 if p_text is null or length(p_text)>1500000 then raise exception 'Statement empty or too large'; end if;
 clean:=regexp_replace(p_text,'Date[[:space:]]+and[[:space:]]+Time[[:space:]]+Description[[:space:]]+Reference[[:space:]]+No\.[[:space:]]+Debit[[:space:]]+Credit[[:space:]]+Balance','','gi');
 first_balance:=regexp_match(clean,'STARTING[[:space:]]+BALANCE[[:space:]]+([0-9,]+\.[0-9]{2})','i');
 if first_balance is null then raise exception 'Paste the full statement including STARTING BALANCE'; end if;
 previous:=replace(first_balance[1],',','')::numeric;
 if clean !~* 'ENDING[[:space:]]+BALANCE' then raise exception 'Paste the full statement including ENDING BALANCE'; end if;
 clean:=regexp_replace(clean,'ENDING[[:space:]]+BALANCE.*$','','is');
 -- Capture timestamp plus all text up to the next timestamp by splitting at a marker.
 clean:=regexp_replace(clean,'([0-9]{4}-[0-9]{2}-[0-9]{2}[[:space:]]+[0-9]{1,2}:[0-9]{2}[[:space:]]+[AP]M)','|||ROW|||\1','gi');
 parts:=string_to_array(clean,'|||ROW|||');
 if cardinality(parts)<2 or cardinality(parts)>10001 then raise exception 'No supported transaction rows, or too many rows'; end if;
 for idx in 2..cardinality(parts) loop
  reference_number:=null;transaction_at:=null;amount:=null;incoming:=null;issue:=null;wallet_evidence:=false;
  stamp:=substring(parts[idx] from '^([0-9]{4}-[0-9]{2}-[0-9]{2}[[:space:]]+[0-9]{1,2}:[0-9]{2}[[:space:]]+[AP]M)');
  transaction_at:=to_timestamp(regexp_replace(stamp,'[[:space:]]+',' ','g'),'YYYY-MM-DD HH12:MI AM')::timestamp;
  if last_at is not null and transaction_at<last_at then raise exception 'Statement is not in chronological order'; end if;
  last_at:=transaction_at;
  body:=btrim(regexp_replace(substr(parts[idx],length(stamp)+1),'[[:space:]]+',' ','g'));
  tail:=regexp_match(body,'(?:^| )([0-9]{13}) ([0-9,]+\.[0-9]{2}) ([0-9,]+\.[0-9]{2})$');
  if tail is null then issue:='Unparsed row';previous:=null;return next;continue;end if;
  reference_number:=tail[1];amount:=replace(tail[2],',','')::numeric;current_balance:=replace(tail[3],',','')::numeric;
  desc_text:=btrim(regexp_replace(body,'(?:^| )[0-9]{13} [0-9,]+\.[0-9]{2} [0-9,]+\.[0-9]{2}$',''));
  delta:=current_balance-previous;previous:=current_balance;
  transfer:=regexp_match(desc_text,'^Transfer from (09[0-9]{9}) to (09[0-9]{9})$','i');
  known:=true;
  if transfer is not null then
   if transfer[1]=p_wallet and transfer[2]<>p_wallet then incoming:=false;wallet_evidence:=true;
   elsif transfer[2]=p_wallet and transfer[1]<>p_wallet then incoming:=true;wallet_evidence:=true;
   else issue:='Wrong wallet or ambiguous transfer';end if;
  elsif desc_text ~* '^Received GCash from ' then incoming:=true;
  elsif desc_text ~* '^(Sent GCash to |Payment to )' then incoming:=false;
  else known:=false;issue:='Unsupported transaction type';end if;
  if issue is null and (delta is null or amount<=0 or delta<>case when incoming then amount else -amount end) then issue:='Running balance discrepancy';end if;
  return next;
 end loop;
end $$;

create function public.statement_import_v1(p_account uuid,p_text text,p_source text,p_save boolean default false,p_accept_issues boolean default false)
returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare wallet text; r record; total int:=0; bad int:=0; credits int:=0; debits int:=0; inserted int:=0; seen boolean:=false;
 first_at timestamp; last_at timestamp; batch uuid; issues jsonb:='[]'::jsonb; duplicates int:=0; existing record; conflict_count int:=0;
begin
 if not public.statement_account_allowed_v1(p_account) then raise exception 'Account verification permission required'; end if;
 if p_source not in ('pdf','paste') then raise exception 'Invalid source'; end if;
 select wallet_number into wallet from public.gcash_statement_wallets_v1 where account_id=p_account;
 if wallet is null then raise exception 'Ask owner/admin to configure this GCash wallet first'; end if;
 -- Serialize imports for this account and make conflicting reimports fail closed.
 perform pg_advisory_xact_lock(hashtextextended(p_account::text,0));
 for r in select * from public.statement_parse_v1(p_text,wallet) loop
  total:=total+1; first_at:=least(first_at,r.transaction_at);last_at:=greatest(last_at,r.transaction_at);
  seen:=seen or r.wallet_evidence;
  if r.issue='Wrong wallet or ambiguous transfer' then raise exception 'Statement contains transfers for a different wallet; check selected account';end if;
  if r.issue is not null then bad:=bad+1;if jsonb_array_length(issues)<30 then issues:=issues||jsonb_build_array(jsonb_build_object('date',r.transaction_at,'reference',right(r.reference_number,5),'issue',r.issue));end if;continue;end if;
  if r.incoming then credits:=credits+1;else debits:=debits+1;end if;
  select * into existing from public.gcash_statement_transactions_v1 t where t.account_id=p_account and t.reference_number=r.reference_number;
  if found then
   if existing.amount<>r.amount or existing.transaction_at<>r.transaction_at or existing.incoming<>r.incoming then conflict_count:=conflict_count+1;else duplicates:=duplicates+1;end if;
  end if;
 end loop;
 if not seen then raise exception 'Cannot establish wallet identity from transfer rows in this statement';end if;
 if exists(select 1 from public.statement_parse_v1(p_text,wallet) where reference_number is not null group by reference_number having count(*)>1) then raise exception 'Duplicate references inside statement; check source';end if;
 if conflict_count>0 then raise exception 'Conflicting previously imported references; no records saved';end if;
 if p_save then
  if bad>0 and not p_accept_issues then raise exception 'Review excluded rows before importing';end if;
  if credits+debits=0 then raise exception 'No eligible rows';end if;
  insert into public.gcash_statement_imports_v1(account_id,source_type,imported_by,first_at,last_at,parsed_count,invalid_count)
  values(p_account,p_source,auth.uid(),first_at,last_at,total,bad) returning id into batch;
  insert into public.gcash_statement_transactions_v1(account_id,reference_number,transaction_at,amount,incoming,import_id)
  select p_account,t.reference_number,t.transaction_at,t.amount,t.incoming,batch from public.statement_parse_v1(p_text,wallet) t where t.issue is null
  on conflict(account_id,reference_number) do nothing;
  get diagnostics inserted=row_count;
  update public.gcash_statement_imports_v1 set inserted_count=inserted where id=batch;
 end if;
 return jsonb_build_object('parsed',total,'invalid',bad,'incoming',credits,'outgoing',debits,'duplicates',duplicates,'inserted',inserted,'first_at',first_at,'last_at',last_at,'issues',issues,'saved',p_save);
end $$;

create function public.statement_accounts_v1() returns table(account_id uuid,account_name text,configured boolean,wallet_last4 text,last_import timestamptz,last_transaction timestamp,stored_count bigint)
language sql stable security definer set search_path=public,pg_temp as $$
 select a.id,a.name,w.account_id is not null,right(w.wallet_number,4),i.last_import,t.last_transaction,coalesce(t.stored_count,0)
 from public.cash_accounts a left join public.gcash_statement_wallets_v1 w on w.account_id=a.id
 left join lateral(select max(imported_at) last_import from public.gcash_statement_imports_v1 x where x.account_id=a.id)i on true
 left join lateral(select max(transaction_at) last_transaction,count(*) stored_count from public.gcash_statement_transactions_v1 x where x.account_id=a.id)t on true
 where public.statement_account_allowed_v1(a.id) order by a.name
$$;
create function public.statement_match_status_v1(p_payment uuid) returns jsonb language plpgsql stable security definer set search_path=public,pg_temp as $$
declare pay public.payments%rowtype; tx public.gcash_statement_transactions_v1%rowtype; latest timestamp; ref text; state text;
begin
 select * into pay from public.payments where id=p_payment;
 if not found or not public.statement_account_allowed_v1(pay.cash_account_id) or pay.status<>'submitted' then return jsonb_build_object('status','unavailable');end if;
 ref:=trim(coalesce(pay.reference_number,''));
 if ref !~ '^[0-9]{13}$' then return jsonb_build_object('status','reference_review');end if;
 select * into tx from public.gcash_statement_transactions_v1 t where t.account_id=pay.cash_account_id and t.reference_number=ref;
 if exists(select 1 from public.payments p where p.id<>pay.id and p.status in ('verified','submitted') and trim(p.reference_number)=ref)
 or exists(select 1 from public.gcash_statement_confirmations_v1 c where c.reference_number=ref) then state:='duplicate_review';
 elsif tx.reference_number is null then
   if exists(select 1 from public.gcash_statement_transactions_v1 t where t.reference_number=ref and t.account_id<>pay.cash_account_id) then state:='account_review';
   else select max(transaction_at) into latest from public.gcash_statement_transactions_v1 t where t.account_id=pay.cash_account_id;
   state:=case when latest is null or pay.payment_date>=latest::date then 'awaiting_statement' else 'not_found' end;end if;
 elsif not tx.incoming then state:='outgoing';
 elsif tx.amount<>pay.amount then state:='amount_review';
 elsif tx.transaction_at::date<>pay.payment_date then state:='date_review';
 else state:='exact';end if;
 return jsonb_build_object('status',state,'transaction_at',tx.transaction_at,'amount',tx.amount,'reference',tx.reference_number,'import_id',tx.import_id);
end $$;
create function public.statement_matches_v1(p_ids uuid[]) returns table(payment_id uuid,result jsonb) language sql stable security definer set search_path=public,pg_temp as $$
 select id,public.statement_match_status_v1(id) from unnest(p_ids[1:250]) id
$$;
create function public.statement_confirm_v1(p_payment uuid) returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare pay public.payments%rowtype; result jsonb; matched jsonb;
begin
 select * into pay from public.payments where id=p_payment for update;
 if not found or not public.statement_account_allowed_v1(pay.cash_account_id) then raise exception 'Permission denied';end if;
 perform pg_advisory_xact_lock(hashtextextended(trim(coalesce(pay.reference_number,'')),1));
 matched:=public.statement_match_status_v1(p_payment);
 if matched->>'status'<>'exact' then raise exception 'Payment is no longer an exact match; refresh and review';end if;
 insert into public.gcash_statement_confirmations_v1(payment_id,account_id,reference_number,confirmed_by)
 values(pay.id,pay.cash_account_id,trim(pay.reference_number),auth.uid());
 result:=public.review_submitted_payment_v16(p_payment,'confirm',null);
 return result;
end $$;
revoke all on function public.statement_account_allowed_v1(uuid),public.statement_setup_wallet_v1(uuid,text),public.statement_parse_v1(text,text),public.statement_import_v1(uuid,text,text,boolean,boolean),public.statement_accounts_v1(),public.statement_match_status_v1(uuid),public.statement_matches_v1(uuid[]),public.statement_confirm_v1(uuid) from public,anon,authenticated;
grant execute on function public.statement_setup_wallet_v1(uuid,text),public.statement_import_v1(uuid,text,text,boolean,boolean),public.statement_accounts_v1(),public.statement_matches_v1(uuid[]),public.statement_confirm_v1(uuid) to authenticated;
