-- ec2-small is now a t4g.large. Machines from before it keep the price of the size they have: null means today's price.
alter table public.machines add column hourly_usd numeric check (hourly_usd > 0);

update public.machines set hourly_usd = 0.0386 where runs_on = 'ec2-small';
