-- Editors lay out a profile's fields in the order its schema declares them,
-- which jsonb does not keep: it sorts an object's keys by length. json keeps
-- the text as written. Built-in profiles are written again at server start; a
-- registered one keeps the sorted order until an administrator PUTs it again.

alter table body_profiles alter column schema type json using schema::json;
