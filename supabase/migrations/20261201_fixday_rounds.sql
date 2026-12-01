-- ================================================================
-- 픽스데이 가격 분기 (2026-12-01) — 계획서 C:\기능구현\픽스데이_가격분기\IMPLEMENTATION_PLAN.md
-- 운영 적용은 대표의 별도 승인 뒤에만. 배포 순서: 이 파일(1) → 예약 발송 함수(2, 같은 파일 아래) → 화면.
--
--  - fixday_rounds: 회차 하나 = 픽스데이 한 번(시작 시각·자리 수·안내 글 주소·종료 시각). 지난 기록이 저절로 남는다.
--  - applications.fixday_round_id: 이 신청서가 어느 회차의 픽스데이 가격으로 저장됐는지. 관리 창 스위치가 켜진 채 저장될 때만 들어간다.
--  - 열림·찬 수는 저장하지 않고 계산한다(트리거 없음, 입금 확인 코드 무변경).
--      열림 = 가장 최근 회차 + 종료 시각 없음 + 찬 수 < 자리 수
--      찬 수 = 이 회차 신청서 중 입금 확인된 수(삭제 표시 포함 — 한 번 찬 자리는 돌아오지 않음, K26·E11)
--  - 새 표는 바깥 역할이 직접 읽고 쓰지 못한다. 읽기 fixday_status(), 쓰기 fixday_start()/fixday_close()로만.
--    관리자 확인은 지금 공홈 관리 화면과 같은 수준(서버 확인 없음) → 보안작업 묶음 2 넘김 목록.
-- ================================================================
BEGIN;

CREATE TABLE IF NOT EXISTS public.fixday_rounds (
    id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    started_at  timestamptz NOT NULL DEFAULT now(),
    seats       integer     NOT NULL CHECK (seats BETWEEN 1 AND 100),
    info_url    text        NOT NULL CHECK (info_url ~ '^https://[^[:space:]<>"'']+$'),
    started_by  text,
    closed_at   timestamptz,
    closed_by   text
);
ALTER TABLE public.fixday_rounds ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.fixday_rounds FROM PUBLIC, anon, authenticated;

ALTER TABLE public.applications
    ADD COLUMN IF NOT EXISTS fixday_round_id bigint REFERENCES public.fixday_rounds(id);
CREATE INDEX IF NOT EXISTS applications_fixday_round_id_idx
    ON public.applications (fixday_round_id) WHERE fixday_round_id IS NOT NULL;

-- 공개 조회: 메인·학생 화면·관리 화면이 모두 이것 하나를 쓴다. 학생 이름·연락처는 돌려주지 않는다.
--   open     : 지금 열려 있는지
--   current  : 가장 최근 회차 {id, started_at, seats, filled, pending, info_url, closed_at, full_at}
--   rounds   : 모든 회차(최근 순) — 지난 기록
--   pending  : 이 회차 픽스데이 가격 + 승인 + 입금 확인 전 + 삭제 아님 + (동의함 또는 동의 기한 안 지남)
--   full_at  : 마지막 자리를 채운 입금 확인 시각(정원 마감일)
CREATE OR REPLACE FUNCTION public.fixday_status()
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
    WITH r AS (
        SELECT fr.id, fr.started_at, fr.seats, fr.info_url, fr.closed_at,
               (SELECT count(*) FROM applications a
                 WHERE a.fixday_round_id = fr.id AND a.deposit_confirmed_by_admin IS TRUE)::int AS filled,
               (SELECT count(*) FROM applications a
                 WHERE a.fixday_round_id = fr.id
                   AND a.deposit_confirmed_by_admin IS NOT TRUE
                   AND a.analysis_status = '승인'
                   AND a.deleted IS NOT TRUE
                   AND (a.student_agreed_at IS NOT NULL OR analysis_agree_deadline(a) > now()))::int AS pending,
               (SELECT to_timestamp(x.t / 1000.0) FROM (
                    SELECT a.deposit_confirmed_by_admin_at AS t FROM applications a
                     WHERE a.fixday_round_id = fr.id AND a.deposit_confirmed_by_admin IS TRUE
                     ORDER BY a.deposit_confirmed_by_admin_at NULLS LAST
                     OFFSET fr.seats - 1 LIMIT 1) x) AS full_at
          FROM fixday_rounds fr
    ), latest AS (
        SELECT * FROM r ORDER BY id DESC LIMIT 1
    )
    SELECT jsonb_build_object(
        'open', COALESCE((SELECT l.closed_at IS NULL AND l.filled < l.seats FROM latest l), false),
        'current', (SELECT jsonb_build_object('id', l.id, 'started_at', l.started_at, 'seats', l.seats, 'filled', l.filled,
                                              'pending', l.pending, 'info_url', l.info_url, 'closed_at', l.closed_at, 'full_at', l.full_at)
                      FROM latest l),
        'rounds', COALESCE((SELECT jsonb_agg(jsonb_build_object('id', r.id, 'started_at', r.started_at, 'seats', r.seats, 'filled', r.filled,
                                                                'closed_at', r.closed_at, 'full_at', r.full_at) ORDER BY r.id DESC)
                              FROM r), '[]'::jsonb)
    );
$function$;

-- 시작: 가장 최근 회차가 열려 있으면 거절. 주소는 https만. 활성 픽스데이 계약서가 있어야 한다(없으면 학생 동의 때 계약서가 조용히 안 나감).
CREATE OR REPLACE FUNCTION public.fixday_start(p_seats integer, p_info_url text, p_by text DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
    LOCK TABLE fixday_rounds IN SHARE ROW EXCLUSIVE MODE;
    IF (fixday_status()->>'open')::boolean THEN
        RAISE EXCEPTION '이미 진행 중인 픽스데이가 있어요' USING ERRCODE = 'P0001';
    END IF;
    IF p_seats IS NULL OR p_seats < 1 OR p_seats > 100 THEN
        RAISE EXCEPTION '자리 수는 1에서 100 사이로 넣어 주세요' USING ERRCODE = 'P0001';
    END IF;
    IF p_info_url IS NULL OR p_info_url !~ '^https://[^[:space:]<>"'']+$' THEN
        RAISE EXCEPTION '안내 글 주소는 https:// 로 시작해야 해요' USING ERRCODE = 'P0001';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM contracts WHERE contract_type = 'fixday' AND is_active IS TRUE) THEN
        RAISE EXCEPTION '활성 픽스데이 계약서가 없어요. 계약서 관리에서 먼저 등록해 주세요' USING ERRCODE = 'P0001';
    END IF;
    INSERT INTO fixday_rounds (seats, info_url, started_by) VALUES (p_seats, p_info_url, left(p_by, 200));
    RETURN fixday_status();
END;
$function$;

-- 종료: 가장 최근 회차만, 아직 종료 시각이 없을 때만. 되돌리기 없음(다시 시작하면 새 회차).
CREATE OR REPLACE FUNCTION public.fixday_close(p_round_id bigint, p_by text DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
    UPDATE fixday_rounds SET closed_at = now(), closed_by = left(p_by, 200)
     WHERE id = p_round_id AND closed_at IS NULL
       AND id = (SELECT max(id) FROM fixday_rounds);
    RETURN fixday_status();
END;
$function$;

REVOKE ALL ON FUNCTION public.fixday_status() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.fixday_start(integer, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.fixday_close(bigint, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.fixday_status() TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.fixday_start(integer, text, text) TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.fixday_close(bigint, text) TO anon, authenticated, service_role;

-- 권한 확인(줘야 할 역할은 됨, 나머지는 안 됨)
DO $$
BEGIN
    IF has_table_privilege('anon', 'public.fixday_rounds', 'SELECT') OR has_table_privilege('anon', 'public.fixday_rounds', 'INSERT')
       OR has_table_privilege('anon', 'public.fixday_rounds', 'UPDATE') OR has_table_privilege('authenticated', 'public.fixday_rounds', 'SELECT') THEN
        RAISE EXCEPTION 'fixday_rounds 가 바깥 역할에 열려 있음';
    END IF;
    IF NOT has_function_privilege('anon', 'public.fixday_status()', 'EXECUTE') THEN
        RAISE EXCEPTION 'fixday_status 실행 권한 없음';
    END IF;
END $$;

COMMIT;
