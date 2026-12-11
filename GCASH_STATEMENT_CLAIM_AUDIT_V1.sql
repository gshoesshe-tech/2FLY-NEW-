-- Protect the same claimed statement transaction even if a later confirmation uses the old manual route.
create function public.statement_claim_guard_v1() returns trigger
language plpgsql security definer set search_path=public,pg_temp as $$
declare ref text:=trim(coalesce(new.reference_number,''));
begin
 if new.status='verified' and ref ~ '^[0-9]{13}$' and exists(select 1 from public.cash_accounts a where a.id=new.cash_account_id and a.account_type='gcash') then
  perform pg_advisory_xact_lock(hashtextextended(ref,1));
  if exists(select 1 from public.gcash_statement_confirmations_v1 c where c.reference_number=ref and c.payment_id<>new.id) then
    raise exception 'This transaction is already claimed by another statement-confirmed payment';
  end if;
 end if;
 return new;
end $$;
revoke all on function public.statement_claim_guard_v1() from public,anon,authenticated;
create trigger statement_claim_guard_v1 before insert or update of status,reference_number,cash_account_id on public.payments
for each row execute function public.statement_claim_guard_v1();

create function public.statement_recent_imports_v1(p_account uuid) returns table(imported_at timestamptz,source_type text,first_at timestamp,last_at timestamp,parsed_count integer,invalid_count integer,inserted_count integer,imported_by_name text)
language sql stable security definer set search_path=public,pg_temp as $$
 select i.imported_at,i.source_type,i.first_at,i.last_at,i.parsed_count,i.invalid_count,i.inserted_count,coalesce(p.full_name,p.email,'Staff')
 from public.gcash_statement_imports_v1 i left join public.profiles p on p.user_id=i.imported_by
 where i.account_id=p_account and public.statement_account_allowed_v1(p_account)
 order by i.imported_at desc,i.id desc limit 20
$$;
revoke all on function public.statement_recent_imports_v1(uuid) from public,anon,authenticated;
grant execute on function public.statement_recent_imports_v1(uuid) to authenticated;