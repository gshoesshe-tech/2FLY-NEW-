create or replace function public.statement_parse_v1(p_text text,p_wallet text)
returns table(reference_number text,transaction_at timestamp,amount numeric,incoming boolean,issue text,wallet_evidence boolean)
language plpgsql stable set search_path=public,pg_temp set timezone='Asia/Manila' as $$
declare clean text; parts text[]; first_balance text[]; final_balance text[]; tail text[]; stamp text; body text; desc_text text; transfer text[];
 previous numeric; current_balance numeric; delta numeric; known boolean; idx integer; last_at timestamp;
begin
 if p_text is null or length(p_text)>1500000 then raise exception 'Statement empty or too large'; end if;
 clean:=regexp_replace(p_text,'Date[[:space:]]+and[[:space:]]+Time[[:space:]]+Description[[:space:]]+Reference[[:space:]]+No\.[[:space:]]+Debit[[:space:]]+Credit[[:space:]]+Balance','','gi');
 first_balance:=regexp_match(clean,'STARTING[[:space:]]+BALANCE[[:space:]]+([0-9,]+\.[0-9]{2})','i');
 if first_balance is null then raise exception 'Paste the full statement including STARTING BALANCE'; end if;
 previous:=replace(first_balance[1],',','')::numeric;
 final_balance:=regexp_match(clean,'ENDING[[:space:]]+BALANCE[[:space:]]+([0-9,]+\.[0-9]{2})','i');
 if final_balance is null then raise exception 'Paste the full statement including ENDING BALANCE'; end if;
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
 if previous is null or previous<>replace(final_balance[1],',','')::numeric then raise exception 'Last transaction balance does not match the ending balance. Re-export the full statement.';end if;
end $$;


-- One incoming reference cannot be claimed by two statement-assisted confirmations.
create unique index gcash_statement_confirmations_reference_v1 on public.gcash_statement_confirmations_v1(reference_number);
