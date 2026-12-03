-- The public view of identifier definitions shows the parts 20261203150000 added.
--
-- public.entity_identifier_definitions was made with SELECT * (00055), which
-- fixes its columns when it is made. The admin identifiers list and the
-- import-map validator read it, and now ask for parent_domain_codes and
-- is_required. Replacing the view adds them at the end; its grants stay.

CREATE OR REPLACE VIEW public.entity_identifier_definitions AS
SELECT * FROM metadata_register.entity_identifier_definitions;

NOTIFY pgrst, 'reload schema';
