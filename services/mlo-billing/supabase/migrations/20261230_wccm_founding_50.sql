-- WCCM Founding 50. No changes to prices, plans, grants, approval order or records.
SET LOCAL lock_timeout = '3s';
DO $cap$
DECLARE
  fn regprocedure;
  ddl text;
  expected text;
BEGIN
  LOCK TABLE wccm_paypal.approval_order, wccm_paypal.offer IN SHARE ROW EXCLUSIVE MODE;
  IF EXISTS (SELECT FROM wccm_paypal.approval_order WHERE ordinal > 50)
    OR EXISTS (SELECT FROM wccm_paypal.offer WHERE ordinal > 50) THEN
    RAISE EXCEPTION 'Review existing approvals before reducing cap';
  END IF;
  FOREACH fn IN ARRAY ARRAY[
    'wccm_paypal.issue_reviewed(text,uuid,text,text,text,text)'::regprocedure,
    'wccm_paypal.accept_offer(text,uuid,text,text,boolean)'::regprocedure
  ] LOOP
    SELECT pg_get_functiondef(fn), CASE WHEN proname='issue_reviewed' THEN 'rank_no' ELSE 'o.ordinal' END
      INTO ddl, expected FROM pg_proc WHERE oid=fn;
    expected := expected || '<=100 and not o.founding_ended';
    IF coalesce(array_length(string_to_array(ddl,expected),1),0) <> 2 THEN
      RAISE EXCEPTION 'Unexpected WCCM cohort predicate in %', fn;
    END IF;
    EXECUTE replace(ddl,expected,replace(expected,'<=100','<=50'));
  END LOOP;
END $cap$;
