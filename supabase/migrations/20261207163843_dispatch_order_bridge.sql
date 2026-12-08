-- Read-only bridge for the separate Dispatch website. No order/payment/inventory changes.
-- A Numbers owner/admin connects the existing Worker once through the Orders page.
CREATE SCHEMA IF NOT EXISTS dispatch_private;
REVOKE ALL ON SCHEMA dispatch_private FROM PUBLIC;
GRANT USAGE ON SCHEMA dispatch_private TO anon, authenticated;

CREATE TABLE dispatch_private.bridge_key (
  id boolean PRIMARY KEY DEFAULT true CHECK(id),
  key_hash text NOT NULL CHECK(key_hash ~ '^[a-f0-9]{64}$'),
  configured_by uuid NOT NULL,
  configured_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE dispatch_private.bridge_key ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON dispatch_private.bridge_key FROM PUBLIC, anon, authenticated;

CREATE FUNCTION dispatch_private.register_bridge(p_key_hash text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF auth.uid() IS NULL OR NOT EXISTS (
    SELECT 1 FROM public.profiles
    WHERE user_id=auth.uid() AND active=true AND role IN ('owner','admin')
  ) THEN
    RAISE EXCEPTION 'Only an active Numbers owner or administrator can connect Dispatch' USING ERRCODE='42501';
  END IF;
  IF p_key_hash IS NULL OR p_key_hash !~ '^[a-f0-9]{64}$' THEN
    RAISE EXCEPTION 'Invalid Dispatch key hash' USING ERRCODE='22023';
  END IF;
  INSERT INTO dispatch_private.bridge_key(id,key_hash,configured_by)
  VALUES(true,p_key_hash,auth.uid())
  ON CONFLICT(id) DO UPDATE SET key_hash=excluded.key_hash,
    configured_by=excluded.configured_by,configured_at=now();
  RETURN true;
END;
$$;
REVOKE ALL ON FUNCTION dispatch_private.register_bridge(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION dispatch_private.register_bridge(text) TO authenticated;

CREATE FUNCTION public.dispatch_bridge_register_v1(p_key_hash text)
RETURNS boolean LANGUAGE sql SECURITY INVOKER SET search_path = '' AS $$
  SELECT dispatch_private.register_bridge(p_key_hash);
$$;
REVOKE ALL ON FUNCTION public.dispatch_bridge_register_v1(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.dispatch_bridge_register_v1(text) TO authenticated;

CREATE FUNCTION dispatch_private.search_orders(p_query text, p_order_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  bridge_secret text := COALESCE(NULLIF(current_setting('request.headers',true),'')::jsonb->>'x-dispatch-key','');
  query_text text := btrim(COALESCE(p_query,''));
  found jsonb;
BEGIN
  -- This deliberately does not use a service-role key or grant anonymous table access.
  -- The credential permits only the whitelisted shipment fields returned below.
  IF bridge_secret !~ '^[a-f0-9]{64}$' OR NOT EXISTS (
    SELECT 1 FROM dispatch_private.bridge_key
    WHERE key_hash=encode(sha256(convert_to(bridge_secret,'UTF8')),'hex')
  ) THEN
    RAISE EXCEPTION 'Dispatch connection is not authorized' USING ERRCODE='42501';
  END IF;
  IF length(query_text)>150 THEN
    RAISE EXCEPTION 'Search is too long' USING ERRCODE='22023';
  END IF;
  SELECT COALESCE(jsonb_agg(row_data ORDER BY position),'[]'::jsonb) INTO found
  FROM (
    SELECT row_number() OVER (ORDER BY o.created_at DESC,o.id) AS position,
      jsonb_build_object(
        'id',o.id,'order_number',o.order_number,'customer_name',o.customer_name,
        'fulfillment_method',o.fulfillment_method,'order_date',o.order_date,
        'status',o.status,'tracking_number',o.tracking_number,'updated_at',o.updated_at,
        'items',COALESCE((SELECT jsonb_agg(jsonb_build_object(
          'product_name',i.product_name,'sku',i.sku,'size',i.size,'quantity',i.quantity
        ) ORDER BY i.line_number,i.id) FROM public.order_items i WHERE i.order_id=o.id),'[]'::jsonb)
      ) AS row_data
    FROM public.orders o
    WHERE (p_order_id IS NULL OR o.id=p_order_id)
      AND (p_order_id IS NOT NULL OR query_text=''
        OR strpos(lower(o.order_number),lower(query_text))>0
        OR strpos(lower(o.customer_name),lower(query_text))>0)
    ORDER BY o.created_at DESC,o.id LIMIT 26
  ) selected_orders;
  RETURN jsonb_build_object(
    'orders',CASE WHEN jsonb_array_length(found)>25 THEN found-25 ELSE found END,
    'more',jsonb_array_length(found)>25
  );
END;
$$;
REVOKE ALL ON FUNCTION dispatch_private.search_orders(text,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION dispatch_private.search_orders(text,uuid) TO anon, authenticated;

CREATE FUNCTION public.dispatch_bridge_orders_v1(p_query text DEFAULT '', p_order_id uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE sql SECURITY INVOKER SET search_path = '' AS $$
  SELECT dispatch_private.search_orders(p_query,p_order_id);
$$;
REVOKE ALL ON FUNCTION public.dispatch_bridge_orders_v1(text,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.dispatch_bridge_orders_v1(text,uuid) TO anon, authenticated;
NOTIFY pgrst, 'reload schema';
