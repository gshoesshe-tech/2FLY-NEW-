-- Match the current Numbers Orders / Orders New Operation boundary.
CREATE OR REPLACE FUNCTION dispatch_private.search_orders(p_query text, p_order_id uuid)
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
        'ops_scope',scope.ops_scope,
        'items',COALESCE((SELECT jsonb_agg(jsonb_build_object(
          'product_name',i.product_name,'sku',i.sku,'size',i.size,'quantity',i.quantity
        ) ORDER BY i.line_number,i.id) FROM public.order_items i WHERE i.order_id=o.id),'[]'::jsonb)
      ) AS row_data
    FROM public.orders o
    JOIN public.v_order_ops_scope_v1 scope ON scope.order_id=o.id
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

NOTIFY pgrst, 'reload schema';
