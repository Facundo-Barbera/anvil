-- Bots were stored as somebody typed them: oscar, Vulcano. Now the name is a handle in lower case without spaces, as
-- botHandle of the website writes it. Two that would get the same handle stay as they are.
update public.clients c
set name = pg_catalog.regexp_replace(lower(c.name), '\s+', '-', 'g')
where c.name <> pg_catalog.regexp_replace(lower(c.name), '\s+', '-', 'g')
  and not exists (
    select 1 from public.clients other
    where other.owner_id = c.owner_id and other.id <> c.id
      and pg_catalog.regexp_replace(lower(other.name), '\s+', '-', 'g') = pg_catalog.regexp_replace(lower(c.name), '\s+', '-', 'g')
  );
