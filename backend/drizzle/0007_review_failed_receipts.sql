-- An owner can settle a message that automatic processing gave up on.
CREATE OR REPLACE FUNCTION "enforce_sms_receipt_state_transition"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
	IF NEW."state" = OLD."state" THEN
		RETURN NEW;
	END IF;

	IF (OLD."state" = 'accepted' AND NEW."state" IN ('processing', 'rejected'))
		OR (OLD."state" = 'processing' AND NEW."state" IN
			('accepted', 'posted', 'needs_review', 'duplicate', 'rejected', 'failed'))
		OR (OLD."state" = 'needs_review' AND NEW."state" IN
			('processing', 'posted', 'duplicate', 'rejected'))
		OR (OLD."state" = 'failed' AND NEW."state" IN ('accepted', 'posted', 'duplicate', 'rejected')) THEN
		RETURN NEW;
	END IF;

	RAISE EXCEPTION USING
		ERRCODE = '23514',
		CONSTRAINT = 'sms_receipt_state_transition',
		MESSAGE = format('invalid SMS receipt state transition: %s -> %s', OLD."state", NEW."state");
END;
$$;
