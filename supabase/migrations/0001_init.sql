-- 초안. 실제 DB에는 아직 적용하지 않았다(적용 전 정섭 확인 필요).
-- 공개 읽기 전용: 익명 키로는 select 만 되고, 쓰기는 service_role(수집 스크립트 업로드)만 한다.

create table public.courses (
  code text primary key,
  name text not null,
  category text not null check (category in ('전공필수','전공선택','전공기초','기타')),
  kind text not null check (kind in ('이론','실기','혼합')),
  evaluation text not null default '',
  credits smallint not null check (credits between 0 and 9),
  updated_at timestamptz not null default now()
);

create table public.mileage_results (
  course text not null references public.courses(code),
  section text not null,
  syy smallint not null check (syy between 2000 and 2100),
  smt_div_cd text not null check (smt_div_cd in ('10','11','20','21')),
  capacity integer not null check (capacity >= 0),
  applicants integer not null check (applicants >= 0),
  major_quota integer check (major_quota >= 0),
  max_bid integer check (max_bid >= 0),
  min_mlg integer check (min_mlg >= 0),
  avg_mlg numeric(6,2) check (avg_mlg >= 0),
  max_mlg integer check (max_mlg >= 0),
  cutoff_mlg integer check (cutoff_mlg >= 0), -- 수강 확정자 최저 마일리지(집계값)
  collected_at timestamptz not null default now(),
  primary key (course, section, syy, smt_div_cd),
  check (min_mlg is null or max_mlg is null or min_mlg <= max_mlg)
);

-- 수정 이력
create table public.audit_log (
  id bigint generated always as identity primary key,
  table_name text not null,
  action text not null,
  row_key jsonb,
  old_row jsonb,
  new_row jsonb,
  -- security definer 함수 안에서 current_user 는 함수 소유자가 되므로, 요청자의 JWT 역할을 남긴다
  actor text default coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role', session_user),
  at timestamptz not null default now()
);

create or replace function public.write_audit_log() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  insert into public.audit_log(table_name, action, row_key, old_row, new_row)
  values (
    tg_table_name,
    tg_op,
    (select jsonb_object_agg(k, v) from jsonb_each(to_jsonb(coalesce(new, old))) as e(k, v)
      where k in ('code','course','section','syy','smt_div_cd')),
    case when tg_op in ('UPDATE','DELETE') then to_jsonb(old) end,
    case when tg_op in ('INSERT','UPDATE') then to_jsonb(new) end
  );
  return null; -- after 트리거라 반환값은 쓰이지 않는다
end $$;

create trigger courses_audit after insert or update or delete on public.courses
  for each row execute function public.write_audit_log();
create trigger mileage_results_audit after insert or update or delete on public.mileage_results
  for each row execute function public.write_audit_log();

alter table public.courses enable row level security;
alter table public.mileage_results enable row level security;
alter table public.audit_log enable row level security;

create policy "courses 공개 읽기" on public.courses for select to anon, authenticated using (true);
create policy "mileage 공개 읽기" on public.mileage_results for select to anon, authenticated using (true);
-- audit_log 는 정책 없음 = 익명/로그인 사용자 모두 접근 불가 (service_role 만)

-- Supabase 기본 권한에 기대지 않고 명시한다
grant select on public.courses, public.mileage_results to anon, authenticated;
revoke all on public.audit_log from anon, authenticated;
