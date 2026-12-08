-- Isolated APK storage; existing active team role helper enforces access.
insert into storage.buckets (id,name,public,file_size_limit,allowed_mime_types)
values ('staff-apks','staff-apks',false,25000000,array['application/vnd.android.package-archive'])
on conflict (id) do nothing;
create policy "staff_apks_active_team_read" on storage.objects for select to authenticated
using (bucket_id = 'staff-apks' and name = 'v2/2FLY-STAFF-v2-debug.apk' and (select public.current_app_role()) in ('owner','admin','staff'));
create policy "staff_apks_owner_insert" on storage.objects for insert to authenticated
with check (bucket_id = 'staff-apks' and name = 'v2/2FLY-STAFF-v2-debug.apk' and (select public.current_app_role()) = 'owner');
