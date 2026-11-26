-- A client's catalog managed as a tree (20261124140000_client_catalog_tree):
-- a whole entity type turned off, a field called by the client's own name, both
-- for a named client, read back as a tree. One client's settings show to that
-- client only, and only someone who may edit the client can change them.
\set ON_ERROR_STOP on
BEGIN;
SELECT tests.begin('20_client_catalog_tree');

SELECT tests.owner();
INSERT INTO metadata_register.domain_types (domain_code, domain_name) VALUES ('T20_TYPE', 'Test type twenty');
INSERT INTO metadata_register.attribute_register (id, attribute_code, attribute_name, data_type, domain_code, is_required, display_section, display_group) VALUES
    ('20202020-0000-0000-0000-000000000001', 'T20_OPTIONAL', 'Test optional field', 'STRING', 'T20_TYPE', FALSE, 'T20 Section', 10),
    ('20202020-0000-0000-0000-000000000002', 'T20_REQUIRED', 'Test required field', 'STRING', 'T20_TYPE', TRUE, 'T20 Section', 20),
    ('20202020-0000-0000-0000-000000000003', 'T20_OTHER', 'Test other field', 'STRING', 'T20_TYPE', FALSE, NULL, 30);
INSERT INTO metadata_register.attribute_sections (domain_code, section_name, display_order) VALUES
    ('T20_TYPE', 'T20 Section', 5);

CREATE FUNCTION pg_temp.tree_type(p_client uuid, p_domain text) RETURNS jsonb
LANGUAGE sql AS $$ SELECT public.client_catalog_tree(p_client, p_domain) -> 'types' -> 0 $$;
CREATE FUNCTION pg_temp.tree_field(p_client uuid, p_domain text, p_code text) RETURNS jsonb
LANGUAGE sql AS $$
    SELECT f FROM jsonb_array_elements(public.client_catalog_tree(p_client, p_domain) -> 'types' -> 0 -> 'fields') AS f
    WHERE f ->> 'attribute_code' = p_code
$$;
GRANT EXECUTE ON FUNCTION pg_temp.tree_type(uuid, text) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION pg_temp.tree_field(uuid, text, text) TO authenticated, service_role;

-- ---------------------------------------------------------------- reading the tree
SELECT tests.login('a0000000-0000-0000-0000-00000000000b');
SELECT tests.expect_value('The steward reads client A''s tree and may change it',
    $$SELECT (t ->> 'can_edit') || '/' || (t ->> 'session_client')
      FROM public.client_catalog_tree('aaaaaaaa-0000-0000-0000-000000000001') t$$, 'true/true');
SELECT tests.expect_value('The whole tree leaves each type''s fields out and counts them',
    $$SELECT (t ->> 'fields_loaded') || '/' || jsonb_array_length(t -> 'fields') || '/' || (t ->> 'field_count')
      FROM jsonb_array_elements(public.client_catalog_tree('aaaaaaaa-0000-0000-0000-000000000001') -> 'types') t
      WHERE t ->> 'domain_code' = 'T20_TYPE'$$, 'false/0/3');
SELECT tests.expect_value('Asked for one type, it returns that type with its sections and fields',
    $$SELECT (t ->> 'fields_loaded') || '/' || jsonb_array_length(t -> 'fields') || '/' || (t -> 'sections' -> 0 ->> 'section_name')
      FROM pg_temp.tree_type('aaaaaaaa-0000-0000-0000-000000000001', 'T20_TYPE') t$$, 'true/3/T20 Section');
SELECT tests.expect_value('A field is listed under the section it is assigned to',
    $$SELECT (f ->> 'section_name') || '/' || (f ->> 'is_required')
      FROM pg_temp.tree_field('aaaaaaaa-0000-0000-0000-000000000001', 'T20_TYPE', 'T20_REQUIRED') f$$, 'T20 Section/true');
SELECT tests.expect_value('A field with no section is listed under General',
    $$SELECT f ->> 'section_name' FROM pg_temp.tree_field('aaaaaaaa-0000-0000-0000-000000000001', 'T20_TYPE', 'T20_OTHER') f$$, 'General');
SELECT tests.expect_error('The steward cannot read client B''s tree',
    $$SELECT public.client_catalog_tree('bbbbbbbb-0000-0000-0000-000000000001')$$, '42501');
SELECT tests.expect_error('A tree needs a client',
    $$SELECT public.client_catalog_tree(NULL)$$, '42501');
SELECT tests.expect_rows('Client A''s tree holds none of client B''s own entity types or statement templates',
    $$SELECT 1 FROM jsonb_array_elements(public.client_catalog_tree('aaaaaaaa-0000-0000-0000-000000000001') -> 'types') t
      WHERE (t ->> 'client_owned')::boolean$$, 0);

-- ---------------------------------------------------------------- a whole entity type off
SELECT tests.expect_value('The steward turns the type off for client A',
    $$SELECT public.client_set_domains_hidden('aaaaaaaa-0000-0000-0000-000000000001', ARRAY['T20_TYPE'], TRUE)$$, '1');
SELECT tests.expect_value('Client A reads the type as inactive, and the catalog flag is unchanged',
    $$SELECT is_active::text || '/' || catalog_is_active::text || '/' || hidden_for_client::text
      FROM public.domain_types WHERE domain_code = 'T20_TYPE'$$, 'false/true/true');
SELECT tests.expect_value('The tree shows it off',
    $$SELECT pg_temp.tree_type('aaaaaaaa-0000-0000-0000-000000000001', 'T20_TYPE') ->> 'hidden'$$, 'true');
SELECT tests.expect_value('The words list the type as turned off',
    $$SELECT public.session_alias_words() -> 'hidden_domain_codes' ->> 0$$, 'T20_TYPE');
SELECT tests.expect_value('A type that is off can still be named',
    $$SELECT public.set_client_domain_label('T20_TYPE', 'T20 Ticket') ->> 'display_name'$$, 'T20 Ticket');
SELECT tests.expect_value('The steward turns it on again',
    $$SELECT public.client_set_domains_hidden('aaaaaaaa-0000-0000-0000-000000000001', ARRAY['T20_TYPE'], FALSE)$$, '1');
SELECT tests.expect_value('It is active again and keeps its name',
    $$SELECT is_active::text || '/' || domain_name FROM public.domain_types WHERE domain_code = 'T20_TYPE'$$, 'true/T20 Ticket');
SELECT tests.expect_value('The steward clears the name',
    $$SELECT (public.set_client_domain_label('T20_TYPE', '') -> 'display_name')::text$$, 'null');
SELECT tests.expect_rows('No setting is left behind',
    $$SELECT 1 FROM metadata_register.client_domain_settings$$, 0);

-- ---------------------------------------------------------------- a field's own name
SELECT tests.expect_ok('The steward names a field for client A',
    $$SELECT public.client_set_attribute_label('aaaaaaaa-0000-0000-0000-000000000001', '20202020-0000-0000-0000-000000000001', '  Ticket note ')$$);
SELECT tests.expect_value('Client A reads its own name, and the catalog name beside it',
    $$SELECT attribute_name || '/' || catalog_attribute_name || '/' || is_visible::text
      FROM public.attribute_register WHERE attribute_code = 'T20_OPTIONAL'$$, 'Ticket note/Test optional field/true');
SELECT tests.expect_value('The catalog call says the same',
    $$SELECT (e ->> 'attribute_name') || '/' || (e ->> 'catalog_attribute_name')
      FROM jsonb_array_elements(public.get_attributes_with_aggregation('T20_TYPE')) e WHERE e ->> 'attribute_code' = 'T20_OPTIONAL'$$,
    'Ticket note/Test optional field');
SELECT tests.expect_value('A grid column is headed by the client''s name',
    $$SELECT reporting.field_meta('T20_OPTIONAL', '[]'::jsonb) ->> 'name'$$, 'Ticket note');
SELECT tests.expect_value('The tree shows the name',
    $$SELECT (f ->> 'display_name') || '/' || (f ->> 'catalog_name')
      FROM pg_temp.tree_field('aaaaaaaa-0000-0000-0000-000000000001', 'T20_TYPE', 'T20_OPTIONAL') f$$, 'Ticket note/Test optional field');
SELECT tests.expect_rows('The client''s name and the catalog name are both words for the field',
    $$SELECT 1 FROM jsonb_array_elements(public.session_alias_words() -> 'attributes') e
      WHERE e ->> 'attribute_id' = '20202020-0000-0000-0000-000000000001'
        AND e ->> 'alias_label' IN ('Ticket note', 'Test optional field')$$, 2);
SELECT tests.expect_error('Two fields of one entity type cannot share a name',
    $$SELECT public.client_set_attribute_label('aaaaaaaa-0000-0000-0000-000000000001', '20202020-0000-0000-0000-000000000003', 'ticket NOTE')$$, '23505');
SELECT tests.expect_error('Nor can a field take another field''s catalog name',
    $$SELECT public.client_set_attribute_label('aaaaaaaa-0000-0000-0000-000000000001', '20202020-0000-0000-0000-000000000003', 'Test required field')$$, '23505');
SELECT tests.expect_error('An unknown field cannot be named',
    $$SELECT public.client_set_attribute_label('aaaaaaaa-0000-0000-0000-000000000001', '20202020-0000-0000-0000-0000000000ff', 'Thing')$$, 'P0002');
SELECT tests.expect_value('The steward hides the named field',
    $$SELECT public.client_set_attributes_hidden('aaaaaaaa-0000-0000-0000-000000000001', ARRAY['20202020-0000-0000-0000-000000000001'::uuid], TRUE)$$, '1');
SELECT tests.expect_value('And shows it again',
    $$SELECT public.client_set_attributes_hidden('aaaaaaaa-0000-0000-0000-000000000001', ARRAY['20202020-0000-0000-0000-000000000001'::uuid], FALSE)$$, '1');
SELECT tests.expect_value('It is visible and keeps its name',
    $$SELECT attribute_name || '/' || is_visible::text FROM public.attribute_register WHERE attribute_code = 'T20_OPTIONAL'$$, 'Ticket note/true');
SELECT tests.expect_error('A required field still cannot be hidden',
    $$SELECT public.client_set_attributes_hidden('aaaaaaaa-0000-0000-0000-000000000001', ARRAY['20202020-0000-0000-0000-000000000002'::uuid], TRUE)$$, '23514');
SELECT tests.expect_value('The session''s own client is client A, and the steward may edit it',
    $$SELECT (c ->> 'client_id') || '/' || (c ->> 'can_edit') FROM public.session_catalog_client() c$$,
    'aaaaaaaa-0000-0000-0000-000000000001/true');
SELECT tests.expect_error('The session''s name for a field cannot be written through the view',
    $$UPDATE public.attribute_register SET attribute_name = 'Changed' WHERE attribute_code = 'T20_OPTIONAL'$$, '0A000');

-- ---------------------------------------------------------------- other people
SELECT tests.expect_error('The steward cannot turn a type off for client B',
    $$SELECT public.client_set_domains_hidden('bbbbbbbb-0000-0000-0000-000000000001', ARRAY['T20_TYPE'], TRUE)$$, '42501');
SELECT tests.expect_error('The steward cannot name a field for client B',
    $$SELECT public.client_set_attribute_label('bbbbbbbb-0000-0000-0000-000000000001', '20202020-0000-0000-0000-000000000001', 'Leak')$$, '42501');
SELECT tests.expect_error('The steward cannot add a word for client B',
    $$SELECT public.client_add_domain_alias('bbbbbbbb-0000-0000-0000-000000000001', 'T20_TYPE', 'T20 Leak')$$, '42501');

SELECT tests.login('a0000000-0000-0000-0000-00000000000a');
SELECT tests.expect_value('The client A analyst reads the tree but may not change it',
    $$SELECT public.client_catalog_tree('aaaaaaaa-0000-0000-0000-000000000001') ->> 'can_edit'$$, 'false');
SELECT tests.expect_value('The analyst reads the client''s name for the field',
    $$SELECT attribute_name FROM public.attribute_register WHERE attribute_code = 'T20_OPTIONAL'$$, 'Ticket note');
SELECT tests.expect_error('The analyst cannot turn a type off',
    $$SELECT public.client_set_domains_hidden('aaaaaaaa-0000-0000-0000-000000000001', ARRAY['T20_TYPE'], TRUE)$$, '42501');
SELECT tests.expect_error('The analyst cannot name a field',
    $$SELECT public.set_client_attribute_label('20202020-0000-0000-0000-000000000001', 'Other')$$, '42501');

SELECT tests.login('b0000000-0000-0000-0000-00000000000b');
SELECT tests.expect_value('Client B still reads the catalog name',
    $$SELECT attribute_name FROM public.attribute_register WHERE attribute_code = 'T20_OPTIONAL'$$, 'Test optional field');
SELECT tests.expect_value('Client B''s tree shows no name for the field',
    $$SELECT (pg_temp.tree_field('bbbbbbbb-0000-0000-0000-000000000001', 'T20_TYPE', 'T20_OPTIONAL') -> 'display_name')::text$$, 'null');
SELECT tests.expect_ok('Client B may give the field the same name',
    $$SELECT public.client_set_attribute_label('bbbbbbbb-0000-0000-0000-000000000001', '20202020-0000-0000-0000-000000000001', 'Ticket note')$$);
SELECT tests.expect_value('Client B then reads its own name',
    $$SELECT attribute_name FROM public.attribute_register WHERE attribute_code = 'T20_OPTIONAL'$$, 'Ticket note');

-- ---------------------------------------------------------------- staff manage a client without simulating it
SELECT tests.login('c0000000-0000-0000-0000-00000000000c', 'aal2');
SELECT tests.expect_value('Staff read client A''s tree, may change it, and are not working in it',
    $$SELECT (t ->> 'can_edit') || '/' || (t ->> 'session_client')
      FROM public.client_catalog_tree('aaaaaaaa-0000-0000-0000-000000000001') t$$, 'true/false');
SELECT tests.expect_value('Staff turn a type off for client A',
    $$SELECT public.client_set_domains_hidden('aaaaaaaa-0000-0000-0000-000000000001', ARRAY['T20_TYPE'], TRUE)$$, '1');
SELECT tests.expect_value('Staff themselves still read the type as active',
    $$SELECT is_active::text FROM public.domain_types WHERE domain_code = 'T20_TYPE'$$, 'true');
SELECT tests.expect_value('And the field by its catalog name',
    $$SELECT attribute_name FROM public.attribute_register WHERE attribute_code = 'T20_OPTIONAL'$$, 'Test optional field');
SELECT tests.expect_value('Staff have no client of their own to name a field for',
    $$SELECT (public.session_catalog_client() -> 'client_id')::text$$, 'null');
SELECT tests.expect_error('So the field editor''s rename is refused for staff who are not simulating',
    $$SELECT public.set_client_attribute_label('20202020-0000-0000-0000-000000000001', 'Other')$$, '42501');
SELECT tests.expect_rows('A new attribute is added on the catalog table',
    $$INSERT INTO metadata_register.attribute_register (attribute_code, attribute_name, data_type, domain_code)
      VALUES ('T20_ADDED', 'Test added field', 'STRING', 'T20_TYPE') RETURNING 1$$, 1);
SELECT tests.expect_error('The session''s active flag cannot be written through the view',
    $$UPDATE public.domain_types SET is_active = FALSE WHERE domain_code = 'T20_TYPE'$$, '0A000');

SELECT tests.login('a0000000-0000-0000-0000-00000000000a');
SELECT tests.expect_value('Client A now reads the type as off',
    $$SELECT is_active::text FROM public.domain_types WHERE domain_code = 'T20_TYPE'$$, 'false');

-- ---------------------------------------------------------------- server code and signed-out callers
SELECT tests.service();
SELECT tests.expect_value('Server code reads one client''s turned-off types when it names the client',
    $$SELECT (metadata_register.client_hidden_domain_codes('aaaaaaaa-0000-0000-0000-000000000001'))[1]$$, 'T20_TYPE');
SELECT tests.expect_value('And that client''s field names',
    $$SELECT metadata_register.client_attribute_labels('aaaaaaaa-0000-0000-0000-000000000001') ->> '20202020-0000-0000-0000-000000000001'$$, 'Ticket note');
SELECT tests.expect_value('Server code itself reads the catalog',
    $$SELECT (SELECT is_active::text FROM public.domain_types WHERE domain_code = 'T20_TYPE')
             || '/' || (SELECT attribute_name FROM public.attribute_register WHERE attribute_code = 'T20_OPTIONAL')$$, 'true/Test optional field');

SELECT tests.login('a0000000-0000-0000-0000-00000000000b');
SELECT tests.expect_error('A signed-in person cannot ask for a named client''s field names directly',
    $$SELECT metadata_register.client_attribute_labels('aaaaaaaa-0000-0000-0000-000000000001')$$, '42501');

SELECT tests.anon();
SELECT tests.expect_denied('A signed-out caller reads no tree',
    $$SELECT public.client_catalog_tree('aaaaaaaa-0000-0000-0000-000000000001')$$);
SELECT tests.expect_denied('A signed-out caller turns nothing off',
    $$SELECT public.client_set_domains_hidden('aaaaaaaa-0000-0000-0000-000000000001', ARRAY['T20_TYPE'], TRUE)$$);

SELECT tests.done();
ROLLBACK;
