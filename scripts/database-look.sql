\pset footer off
select now();
select calls, round(total_exec_time) ms, round(mean_exec_time::numeric,1) mean, temp_blks_read tr, temp_blks_written tw, left(regexp_replace(query, '\s+', ' ', 'g'), 700) q from extensions.pg_stat_statements where temp_blks_written > 0 order by temp_blks_written desc limit 12;
select calls, shared_blks_hit / calls hit_per_call, shared_blks_hit hits, round(total_exec_time) ms, round(stddev_exec_time::numeric) sd, round(min_exec_time::numeric,2) min, round(mean_exec_time::numeric,1) mean, wal_bytes / calls wal, left(substring(query from '"public"\."[a-z_]+"\(?'), 60) about, left(regexp_replace(query, '\s+', ' ', 'g'), 330) q from extensions.pg_stat_statements order by shared_blks_hit desc limit 25;
select calls, shared_blks_dirtied dirtied, pg_size_pretty(wal_bytes) wal, left(regexp_replace(query, '\s+', ' ', 'g'), 260) q from extensions.pg_stat_statements order by wal_bytes desc limit 12;
select s.name, s.setting, s.unit from pg_settings s where name in ('shared_buffers','work_mem','maintenance_work_mem','autovacuum_max_workers','autovacuum_work_mem','max_worker_processes','wal_buffers','jit','max_parallel_workers_per_gather','effective_io_concurrency','autovacuum_naptime','track_io_timing','temp_file_limit','hash_mem_multiplier','statement_timeout','log_min_duration_statement','checkpoint_timeout','max_wal_size','shared_preload_libraries','superuser_reserved_connections');
select rolname, rolconnlimit, rolconfig from pg_roles where rolname in ('authenticator','anon','authenticated','service_role','postgres');
select extname, extversion from pg_extension;
select pid, backend_type, usename, left(application_name, 20) app, backend_start from pg_stat_activity order by backend_start;
select name, pg_size_pretty(allocated_size) from pg_shmem_allocations order by allocated_size desc nulls last limit 6;
select c.relname, count(*) * 8 / 1024 mb from extensions.pg_buffercache b join pg_class c on b.relfilenode = pg_relation_filenode(c.oid) group by 1 order by 2 desc limit 15;
select relname, n_tup_ins, n_tup_upd, n_tup_hot_upd, autovacuum_count av, autoanalyze_count aa from pg_stat_user_tables order by n_tup_upd + n_tup_ins desc limit 12;
select date_trunc('hour', start_time) h, max(round(extract(epoch from end_time - start_time) * 1000)) max_ms, round(avg(extract(epoch from end_time - start_time) * 1000)) avg_ms, count(*) n from cron.job_run_details where start_time > '2026-12-30 20:00+00' group by 1 order by 1;
