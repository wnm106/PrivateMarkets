-- A review's choices, one change at a time.
--
-- A review is decided as a whole (workflow_review_decide): every change needs
-- a choice, then the review is approved or rejected. A person working through a
-- long proposal, from the run page or from the data quality screen next to the
-- record each change touches, makes those choices one by one. They are kept on
-- the review as they are made, so either place shows what the other chose and
-- nothing is lost between visits. Nothing is applied until the review is
-- decided; deciding it still checks every change, as before.
--
-- draft is { <change id>: { decision: APPROVE | REJECT, answers?, args?, note?, by, at } }.
-- It is not the decision: decision stays what an approval recorded, and a
-- second approver's count is still compared against it.

ALTER TABLE ops.workflow_reviews
    ADD COLUMN IF NOT EXISTS draft JSONB NOT NULL DEFAULT '{}'::jsonb;

COMMENT ON COLUMN ops.workflow_reviews.draft IS
    'Choices made so far on an open review, by change id: { decision: APPROVE | REJECT, answers?, args?, note?, by, at }. Kept until the review is decided.';

-- p_items is { <change id>: { decision, answers?, args?, note? } | null }. A null
-- clears that change's choice. Only a person who may decide the review may choose.
CREATE OR REPLACE FUNCTION public.workflow_review_choose(
    p_review_id UUID,
    p_items JSONB
) RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = ops, tenancy, pg_temp
AS $$
DECLARE
    v_review ops.workflow_reviews;
    v_run ops.workflow_runs;
    v_blocker TEXT;
    v_draft JSONB;
    v_known TEXT[];
    v_entry RECORD;
    v_decision TEXT;
    v_choice JSONB;
    v_changed INTEGER := 0;
BEGIN
    IF p_items IS NULL OR jsonb_typeof(p_items) <> 'object' THEN
        RAISE EXCEPTION 'Choices are given by change id' USING ERRCODE = '22023';
    END IF;
    SELECT * INTO v_review FROM ops.workflow_reviews WHERE id = p_review_id FOR UPDATE;
    IF NOT FOUND OR NOT ops.workflow_can_see(v_review.client_id) THEN
        RAISE EXCEPTION 'Review was not found' USING ERRCODE = 'P0002';
    END IF;
    IF v_review.status <> 'OPEN' THEN
        RAISE EXCEPTION 'This review has already been decided' USING ERRCODE = '22023';
    END IF;
    SELECT * INTO v_run FROM ops.workflow_runs WHERE id = v_review.run_id;
    v_blocker := ops.workflow_review_blocker(v_review, v_run.started_by);
    IF v_blocker IS NOT NULL THEN
        RAISE EXCEPTION '%', v_blocker USING ERRCODE = '42501';
    END IF;
    IF v_run.status NOT IN ('WAITING', 'RUNNING', 'QUEUED') THEN
        RAISE EXCEPTION 'The run is no longer waiting for this review' USING ERRCODE = '22023';
    END IF;

    SELECT COALESCE(array_agg(item ->> 'id'), '{}') INTO v_known
    FROM jsonb_array_elements(CASE WHEN jsonb_typeof(v_review.proposal -> 'items') = 'array' THEN v_review.proposal -> 'items' ELSE '[]'::jsonb END) AS item;

    v_draft := COALESCE(v_review.draft, '{}'::jsonb);
    FOR v_entry IN SELECT key, value FROM jsonb_each(p_items) LOOP
        IF NOT (v_entry.key = ANY (v_known)) THEN
            RAISE EXCEPTION 'This review has no change %', v_entry.key USING ERRCODE = '22023';
        END IF;
        IF v_entry.value IS NULL OR jsonb_typeof(v_entry.value) = 'null' THEN
            v_draft := v_draft - v_entry.key;
        ELSE
            v_decision := upper(COALESCE(v_entry.value ->> 'decision', ''));
            IF v_decision NOT IN ('APPROVE', 'REJECT') THEN
                RAISE EXCEPTION 'A change is approved or rejected' USING ERRCODE = '22023';
            END IF;
            v_choice := jsonb_build_object('decision', v_decision, 'by', auth.uid(), 'at', NOW());
            IF jsonb_typeof(v_entry.value -> 'answers') = 'object' THEN v_choice := v_choice || jsonb_build_object('answers', v_entry.value -> 'answers'); END IF;
            IF jsonb_typeof(v_entry.value -> 'args') = 'object' THEN v_choice := v_choice || jsonb_build_object('args', v_entry.value -> 'args'); END IF;
            IF jsonb_typeof(v_entry.value -> 'note') = 'string' THEN v_choice := v_choice || jsonb_build_object('note', left(v_entry.value ->> 'note', 2000)); END IF;
            v_draft := jsonb_set(v_draft, ARRAY[v_entry.key], v_choice);
        END IF;
        v_changed := v_changed + 1;
    END LOOP;

    UPDATE ops.workflow_reviews SET draft = v_draft WHERE id = p_review_id RETURNING * INTO v_review;
    PERFORM ops.workflow_log(v_review.run_id, v_review.node_id, 'review.choice', 'USER', auth.uid(),
        format('Chose %s %s', v_changed, CASE WHEN v_changed = 1 THEN 'change' ELSE 'changes' END),
        jsonb_build_object('reviewId', v_review.id, 'items', p_items));
    RETURN ops.workflow_review_view(v_review, v_run.started_by);
END;
$$;

REVOKE ALL ON FUNCTION public.workflow_review_choose(UUID, JSONB) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.workflow_review_choose(UUID, JSONB) TO authenticated, service_role;
